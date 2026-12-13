import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Types, type Connection } from 'mongoose';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { MailService } from '../mail/mail.service.js';
import {
  GovernanceService,
  governanceError,
} from '../governance/governance.service.js';
import {
  NotificationPreferencesService,
  type NotificationCategory,
} from './notification-preferences.service.js';
import { PushService } from './push.service.js';
type DeliveryEvent = {
  validUntil?: Date;
  id: string;
  userId: string;
  category: NotificationCategory;
  subjectId: string;
  link: string;
  email: boolean;
  actorId?: string;
  immediate?: boolean;
  roomId?: string;
  messageId?: string;
};
@Injectable()
export class NotificationEmailService {
  private logger = new Logger(NotificationEmailService.name);
  private running?: Promise<void>;
  constructor(
    @InjectConnection() private connection: Connection,
    @Inject(ConfigService) private config: ConfigService,
    @Inject(MailService) private mail: MailService,
    @Inject(GovernanceService) private governance: GovernanceService,
    @Inject(NotificationPreferencesService)
    private preferences: NotificationPreferencesService,
    @Inject(PushService) private push: PushService,
  ) {}
  async onModuleInit() {
    const db = this.connection.db!;
    await db
      .collection('notificationemailsuppression')
      .createIndex({ userId: 1 });
    await db
      .collection('notificationemailbatches')
      .createIndex({ done: 1, dueAt: 1 });
    await db
      .collection('notificationemailbatches')
      .createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 });
    await db
      .collection('notificationunsubscribes')
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await db
      .collection('notificationemailquotas')
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  }
  async expiresAt(createdAt: Date) {
    return new Date(
      +createdAt +
        (await this.governance.limits()).notificationRetentionDays * 86400000,
    );
  }
  async status(userId: string) {
    const user = await this.connection
      .db!.collection('users')
      .findOne(
        { _id: new Types.ObjectId(userId) },
        { projection: { email: 1, emailVerifiedAt: 1 } },
      );
    const row = await this.suppression(
      userId,
      user
        ? { email: user.email, emailVerifiedAt: user.emailVerifiedAt }
        : null,
    );
    return {
      suppressed: Boolean(row),
      ...(row
        ? {
            code: 'SMTP_PERMANENT_REJECTION',
            message: {
              en: 'Notification email delivery is paused. Verify your address or request a test.',
              ar: 'إيميلات الإشعارات متوقفة. تحقق من عنوانك أو اطلب رسالة اختبار.',
            },
            since: row.at,
          }
        : {}),
    };
  }
  private addressHash(email: string) {
    return createHash('sha256')
      .update(email.trim().toLowerCase())
      .digest('hex');
  }
  private suppression(
    userId: string,
    user: { email?: string; emailVerifiedAt?: unknown } | null,
  ) {
    // Address-specific records prevent a late failure for an old address from
    // overwriting a newer address's rejection. Legacy records require a test.
    const addressId = user?.email
      ? `${userId}:${this.addressHash(user.email)}`
      : userId;
    return this.connection
      .db!.collection('notificationemailsuppression')
      .findOne({
        $or: [
          { _id: userId as never },
          ...(user?.emailVerifiedAt
            ? [{ _id: addressId as never }]
            : [{ userId }]),
        ],
      });
  }
  async test(userId: string) {
    const db = this.connection.db!;
    const user = await db.collection('users').findOne({
      _id: new Types.ObjectId(userId),
      status: 'Active',
      emailVerifiedAt: { $exists: true },
    });
    if (!user)
      throw governanceError(
        403,
        'VERIFIED_ACTIVE_REQUIRED',
        'An active verified account is required',
        'يلزم حساب نشط ببريد مؤكد',
      );
    const claim = await db
      .collection('notificationemailtestlimits')
      .findOneAndUpdate(
        { _id: userId as never },
        { $setOnInsert: { nextAt: new Date(0) } },
        { upsert: true, returnDocument: 'after' },
      );
    if (
      !claim ||
      claim.nextAt > new Date() ||
      !(
        await db
          .collection('notificationemailtestlimits')
          .updateOne(
            { _id: userId as never, nextAt: { $lte: new Date() } },
            { $set: { nextAt: new Date(Date.now() + 3600000) } },
          )
      ).modifiedCount
    )
      throw governanceError(
        429,
        'EMAIL_TEST_COOLDOWN',
        'One test email is allowed per hour',
        'رسالة اختبار واحدة كل ساعة',
      );
    const suppressed = await db
      .collection('notificationemailsuppression')
      .find({
        $or: [
          { _id: userId as never },
          { _id: `${userId}:${this.addressHash(user.email)}` as never },
        ],
      })
      .toArray();
    await this.mail.sendNotificationEmail(user.email, {
      language: (await this.preferences.get(userId)).language,
      firstName: String(user.fullName).split(/\s+/)[0],
      category: 'account',
      count: 1,
      actionUrl: new URL(
        '/settings/notifications',
        this.config.getOrThrow<string>('FRONTEND_URL'),
      ).href,
      preferencesUrl: new URL(
        '/settings/notifications',
        this.config.getOrThrow<string>('FRONTEND_URL'),
      ).href,
      messageId: `delivery-test:${userId}:${randomUUID()}`,
    });
    const current = await db.collection('users').findOne({
      _id: new Types.ObjectId(userId),
      email: user.email,
      emailVerifiedAt: { $exists: true },
    });
    if (current)
      for (const row of suppressed)
        await db.collection('notificationemailsuppression').deleteOne({
          _id: row._id,
          at: row.at,
          ...(row.failureId
            ? { failureId: row.failureId }
            : { failureId: { $exists: false } }),
        });
    return { sent: true };
  }
  async enqueue(event: DeliveryEvent) {
    if (event.actorId === event.userId) return;
    if (
      event.category !== 'account' &&
      !(await this.connection
        .db!.collection('users')
        .findOne({ _id: new Types.ObjectId(event.userId), status: 'Active' }))
    )
      return;
    await this.push.enqueue({
      _id: event.id,
      userId: event.userId,
      category: event.category,
      link: event.link,
      roomId: event.roomId,
      messageId: event.messageId,
      validUntil: event.validUntil,
    });
    if (!event.email || event.category === 'messages') return;
    const now = Date.now(),
      window = 15 * 60000;
    const immediate = event.immediate || event.category === 'account';
    const saved = event.category === 'savedSearches';
    const day = saved
      ? new Intl.DateTimeFormat('en-CA', {
          timeZone: (await this.preferences.get(event.userId)).timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(now))
      : undefined;
    const id = immediate
      ? event.id
      : createHash('sha256')
          .update(
            saved
              ? `${event.userId}:saved-search-daily:${day}`
              : `${event.userId}:${event.category}:${event.subjectId}:${Math.floor(now / window)}`,
          )
          .digest('hex');
    await this.connection.db!.collection('notificationemailbatches').updateOne(
      { _id: id as never },
      {
        $setOnInsert: {
          userId: event.userId,
          category: event.category,
          link: saved ? '/saved-searches' : event.link,
          createdAt: new Date(now),
          dueAt: new Date(
            immediate
              ? now
              : saved
                ? now + 60000
                : (Math.floor(now / window) + 1) * window,
          ),
          attempts: 0,
          done: false,
        },
        $addToSet: { eventIds: event.id },
        ...(event.validUntil ? { $min: { validUntil: event.validUntil } } : {}),
      },
      { upsert: true },
    );
  }
  @Interval(1000)
  tick() {
    if (!this.running)
      this.running = this.drain()
        .catch(() => this.logger.warn('Notification email delivery will retry'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async unsubscribe(token: string, apply: boolean) {
    if (!/^[a-f0-9]{64}$/.test(token))
      throw governanceError(
        400,
        'UNSUBSCRIBE_INVALID',
        'Invalid or expired link',
        'الرابط غير صالح أو منتهي',
      );
    const row = await this.connection
      .db!.collection('notificationunsubscribes')
      .findOne({
        _id: createHash('sha256').update(token).digest('hex') as never,
        expiresAt: { $gt: new Date() },
      });
    if (!row)
      throw governanceError(
        400,
        'UNSUBSCRIBE_INVALID',
        'Invalid or expired link',
        'الرابط غير صالح أو منتهي',
      );
    if (apply)
      await this.preferences.patch(row.userId, {
        email: { [row.category]: false },
      });
    return { category: row.category, disabled: apply };
  }
  async drain() {
    const db = this.connection.db!;
    for (let index = 0; index < 100; index++) {
      const leaseId = randomUUID();
      const batch = await db
        .collection('notificationemailbatches')
        .findOneAndUpdate(
          { done: false, dueAt: { $lte: new Date() }, attempts: { $lt: 3 } },
          {
            $inc: { attempts: 1 },
            $set: { leaseId, dueAt: new Date(Date.now() + 120000) },
          },
          { sort: { createdAt: 1 }, returnDocument: 'after' },
        );
      if (!batch) break;
      let attemptedAddress: string | undefined;
      try {
        const user = await db.collection('users').findOne(
          { _id: new Types.ObjectId(batch.userId) },
          {
            projection: {
              fullName: 1,
              email: 1,
              emailVerifiedAt: 1,
              status: 1,
            },
          },
        );
        const category = batch.category as Exclude<
          NotificationCategory,
          'messages'
        >;
        const pref = user
          ? await this.preferences.get(batch.userId)
          : undefined;
        const account = category === 'account';
        const suppressed = await this.suppression(
          batch.userId,
          user
            ? { email: user.email, emailVerifiedAt: user.emailVerifiedAt }
            : null,
        );
        let allowed = Boolean(
          user &&
          (!batch.validUntil || batch.validUntil > new Date()) &&
          pref &&
          (account ||
            (user.status === 'Active' &&
              user.emailVerifiedAt &&
              pref.email[category] &&
              !suppressed)),
        );
        if (allowed && !account && !batch.quotaCharged) {
          const limits = await this.governance.limits();
          const day = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Africa/Cairo',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date());
          const quotaId = `${batch.userId}:${day}`;
          await db.collection('notificationemailquotas').updateOne(
            { _id: quotaId as never },
            {
              $setOnInsert: {
                count: 0,
                expiresAt: new Date(Date.now() + 3 * 86400000),
              },
            },
            { upsert: true },
          );
          allowed = await this.connection.transaction(async (session) => {
            const claim = await db
              .collection('notificationemailquotas')
              .updateOne(
                {
                  _id: quotaId as never,
                  count: { $lt: limits.notificationEmailsPerDay },
                },
                { $inc: { count: 1 } },
                { session },
              );
            if (!claim.modifiedCount) return false;
            await db
              .collection('notificationemailbatches')
              .updateOne(
                { _id: batch._id, leaseId },
                { $set: { quotaCharged: true } },
                { session },
              );
            return true;
          });
        }
        if (allowed) {
          let unsubscribeUrl: string | undefined;
          if (!account) {
            const token = randomBytes(32).toString('hex');
            await db.collection('notificationunsubscribes').insertOne({
              _id: createHash('sha256').update(token).digest('hex') as never,
              userId: batch.userId,
              category,
              expiresAt: new Date(Date.now() + 30 * 86400000),
            });
            unsubscribeUrl = new URL(
              `/notifications/email/unsubscribe?token=${token}`,
              this.config.getOrThrow<string>('APP_URL'),
            ).href;
          }
          attemptedAddress = user!.email;
          await this.mail.sendNotificationEmail(user!.email, {
            language: pref!.language,
            firstName: String(user!.fullName).split(/\s+/)[0],
            category,
            count: batch.eventIds.length,
            actionUrl: new URL(
              batch.link,
              this.config.getOrThrow<string>('FRONTEND_URL'),
            ).href,
            preferencesUrl: new URL(
              '/settings/notifications',
              this.config.getOrThrow<string>('FRONTEND_URL'),
            ).href,
            unsubscribeUrl,
            messageId: batch._id.toString(),
          });
        }
        await db.collection('notificationemailbatches').updateOne(
          { _id: batch._id, leaseId },
          {
            $set: { done: true, outcome: allowed ? 'sent' : 'suppressed' },
            $unset: { leaseId: '' },
          },
        );
      } catch (error) {
        const response = (error as { responseCode?: number }).responseCode;
        if (attemptedAddress && response && [550, 551, 553].includes(response))
          await db.collection('notificationemailsuppression').updateOne(
            {
              _id: `${batch.userId}:${this.addressHash(attemptedAddress)}` as never,
            },
            {
              $set: {
                userId: batch.userId,
                addressHash: this.addressHash(attemptedAddress),
                failureId: randomUUID(),
                at: new Date(),
                code: 'SMTP_PERMANENT_REJECTION',
              },
            },
            { upsert: true },
          );
        await db.collection('notificationemailbatches').updateOne(
          { _id: batch._id, leaseId },
          {
            $set: {
              dueAt: new Date(Date.now() + batch.attempts * 15 * 60000),
              done:
                Boolean(response && [550, 551, 553].includes(response)) ||
                batch.attempts >= 3,
              outcome: 'delivery-failed',
            },
            $unset: { leaseId: '' },
          },
        );
      }
    }
  }
}
