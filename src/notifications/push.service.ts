import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { Model, Schema, type Connection, type ClientSession } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { FirebasePushTransport } from './firebase-push.transport.js';
import { RealtimeBus } from '../realtime/realtime.module.js';
import { SessionEventsService } from '../auth/session/session-events.service.js';
import { USER_MODEL, UserStatus, type User } from '../users/user.schema.js';
import { governanceError } from '../governance/governance.service.js';
import {
  NotificationPreferencesService,
  quietNow,
  type NotificationCategory,
} from './notification-preferences.service.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
export interface PushDevice {
  _id: string;
  installationId: string;
  userId: string;
  sessionId: string;
  token: string;
  platform: 'android' | 'ios';
  appVersion: string;
  language: 'ar' | 'en';
  registeredAt: Date;
  lastUsedAt: Date;
  foregroundRoom?: string;
  foregroundUntil?: Date;
  permissionAskedAt?: Date;
}
export const PUSH_DEVICE = 'PushDevice';
export const PushDeviceSchema = new Schema<PushDevice>({
  _id: String,
  installationId: String,
  userId: String,
  sessionId: String,
  token: { type: String, select: false },
  platform: String,
  appVersion: String,
  language: String,
  registeredAt: Date,
  lastUsedAt: Date,
  foregroundRoom: String,
  foregroundUntil: Date,
  permissionAskedAt: Date,
});
PushDeviceSchema.index({ userId: 1, lastUsedAt: -1 });
PushDeviceSchema.index({ installationId: 1 }, { unique: true });
export interface PushJob {
  validUntil?: Date;
  deliveredDeviceIds?: string[];
  _id: string;
  userId: string;
  category: NotificationCategory;
  roomId?: string;
  messageId?: string;
  link: string;
  attempts: number;
  nextAt: Date;
  leaseId?: string;
  done: boolean;
  createdAt: Date;
}
export const PUSH_JOB = 'PushJob';
export const PushJobSchema = new Schema<PushJob>({
  validUntil: Date,
  deliveredDeviceIds: { type: [String], default: [] },
  _id: String,
  userId: String,
  category: String,
  roomId: String,
  messageId: String,
  link: String,
  attempts: Number,
  nextAt: Date,
  leaseId: String,
  done: Boolean,
  createdAt: Date,
});
PushJobSchema.index({ done: 1, nextAt: 1 });
PushJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 86400 });
@Injectable()
export class PushService implements OnModuleInit {
  private logger = new Logger(PushService.name);
  private running?: Promise<void>;
  private badgeReader?: (userId: string) => Promise<number>;
  registerBadgeReader(reader: (userId: string) => Promise<number>) {
    this.badgeReader = reader;
  }
  async badge(userId: string) {
    const unread = this.badgeReader ? await this.badgeReader(userId) : 0;
    return {
      unread,
      badge: Math.min(99, unread),
      label: unread > 99 ? '99+' : String(unread),
    };
  }
  private badgeSyncs = new Map<string, Promise<void>>();
  private badgeEvent = (event: { userId: string; event: string }) => {
    if (
      !this.transport.enabled ||
      !this.badgeReader ||
      !['notifications:changed', 'receipts:changed'].includes(event.event)
    )
      return;
    const prior = this.badgeSyncs.get(event.userId) ?? Promise.resolve();
    const next = prior
      .catch(() => {})
      .then(() => this.syncBadge(event.userId))
      .catch(() =>
        this.logger.warn(
          'Push badge update will refresh on the next client read',
        ),
      )
      .finally(() => {
        if (this.badgeSyncs.get(event.userId) === next)
          this.badgeSyncs.delete(event.userId);
      });
    this.badgeSyncs.set(event.userId, next);
  };
  private async syncBadge(userId: string) {
    const badge = await this.badge(userId);
    for (const device of await this.devices
      .find({ userId })
      .select('+token')
      .lean())
      await this.transport.send({
        token: device.token,
        data: {
          type: 'badge',
          badge: String(badge.badge),
          unread: String(badge.unread),
        },
        apns: {
          headers: { 'apns-push-type': 'background', 'apns-priority': '5' },
          payload: { aps: { badge: badge.badge, contentAvailable: true } },
        },
      });
  }
  constructor(
    @InjectModel(PUSH_DEVICE) readonly devices: Model<PushDevice>,
    @InjectModel(PUSH_JOB) readonly jobs: Model<PushJob>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectConnection() private connection: Connection,
    @Inject(FirebasePushTransport) private transport: FirebasePushTransport,
    @Inject(NotificationPreferencesService)
    private preferences: NotificationPreferencesService,
    @Inject(SessionEventsService) private sessions: SessionEventsService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
    @Inject(RealtimeBus) private bus: RealtimeBus,
  ) {}
  onModuleInit() {
    this.bus.on('delivery', this.badgeEvent);
    this.sessions.register({
      endSession: async (sessionId) => {
        await this.devices.deleteMany({ sessionId });
      },
      endUserSessions: async (userId, except) => {
        await this.devices.deleteMany({
          userId,
          ...(except ? { sessionId: { $ne: except } } : {}),
        });
      },
    });
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        await this.devices.deleteMany({ userId: user.id });
        await this.jobs.deleteMany({ userId: user.id });
        return true;
      },
    });
  }
  async register(
    userId: string,
    sessionId: string,
    input: {
      token: string;
      installationId: string;
      platform: 'android' | 'ios';
      appVersion: string;
      language: 'ar' | 'en';
    },
  ) {
    const id = createHash('sha256').update(input.token).digest('hex');
    await this.connection.transaction(async (session) => {
      const user = await this.users.updateOne(
        {
          _id: userId,
          status: { $in: [UserStatus.Active, UserStatus.Suspended] },
        },
        { $inc: { profileRevision: 1 } },
        { session },
      );
      if (!user.matchedCount)
        throw governanceError(
          403,
          'PUSH_ACCOUNT_INACTIVE',
          'Account unavailable',
          'الحساب غير متاح',
        );
      await this.devices.deleteMany(
        { installationId: input.installationId, _id: { $ne: id } },
        { session },
      );
      await this.devices.updateOne(
        { _id: id },
        {
          $set: { ...input, userId, sessionId, lastUsedAt: new Date() },
          $setOnInsert: { registeredAt: new Date() },
          $unset: { foregroundRoom: '', foregroundUntil: '' },
        },
        { upsert: true, session },
      );
      const excess = await this.devices
        .find({ userId })
        .sort({ lastUsedAt: -1, _id: 1 })
        .skip(5)
        .session(session)
        .select('_id')
        .lean();
      await this.devices.deleteMany(
        { _id: { $in: excess.map((d) => d._id) }, userId },
        { session },
      );
    });
    return { id, enabled: this.transport.enabled, maxDevices: 5 };
  }
  async presence(
    userId: string,
    sessionId: string,
    id: string,
    roomId?: string,
  ) {
    const result = await this.devices.updateOne(
      { _id: id, userId, sessionId },
      roomId
        ? {
            $set: {
              foregroundRoom: roomId,
              foregroundUntil: new Date(Date.now() + 45000),
              lastUsedAt: new Date(),
            },
          }
        : {
            $unset: { foregroundRoom: '', foregroundUntil: '' },
            $set: { lastUsedAt: new Date() },
          },
    );
    if (!result.matchedCount)
      throw governanceError(
        404,
        'DEVICE_UNAVAILABLE',
        'Device not found in this session',
        'الجهاز غير موجود في هذه الجلسة',
      );
    return { expiresInSeconds: 45 };
  }
  async enqueue(
    input: Pick<PushJob, '_id' | 'userId' | 'category' | 'link'> &
      Partial<Pick<PushJob, 'roomId' | 'messageId' | 'validUntil'>>,
    session?: ClientSession,
  ) {
    if (!this.transport.enabled) return; // Disabled installations do not accumulate a backlog for later delivery.
    await this.jobs.updateOne(
      { _id: input._id },
      {
        $setOnInsert: {
          ...input,
          attempts: 0,
          nextAt: new Date(),
          done: false,
          createdAt: new Date(),
        },
      },
      { upsert: true, session },
    );
  }
  @Interval(1000)
  tick() {
    if (this.transport.enabled && !this.running)
      this.running = this.drain()
        .catch(() => this.logger.warn('Push delivery will retry'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async drain() {
    if (!this.transport.enabled) return;
    for (let count = 0; count < 100; count++) {
      const leaseId = randomUUID();
      const job = await this.jobs
        .findOneAndUpdate(
          { done: false, nextAt: { $lte: new Date() }, attempts: { $lt: 3 } },
          {
            $set: { leaseId, nextAt: new Date(Date.now() + 120000) },
            $inc: { attempts: 1 },
          },
          { returnDocument: 'after' },
        )
        .sort({ createdAt: 1 })
        .lean();
      if (!job) break;
      try {
        const user = await this.users
          .findById(job.userId)
          .select('status')
          .lean();
        if (
          user &&
          (!job.validUntil || job.validUntil > new Date()) &&
          (user.status === 'Active' || job.category === 'account')
        ) {
          const pref = await this.preferences.get(job.userId);
          if (
            job.category === 'account' ||
            (pref.push[job.category] && !quietNow(pref))
          ) {
            let text =
              pref.language === 'ar'
                ? 'لديك تحديث جديد في DevSync'
                : 'You have a new DevSync update';
            let visible = true;
            if (job.messageId) {
              const message = await this.connection
                .db!.collection('chatmessages')
                .findOne({
                  _id: job.messageId as never,
                  recipientIds: job.userId,
                });
              const member = await this.connection
                .db!.collection('chatmemberships')
                .findOne({
                  roomId: job.roomId,
                  userId: job.userId,
                  active: true,
                });
              visible = Boolean(
                message &&
                member &&
                !message.removedAt &&
                message.senderId !== job.userId,
              );
              if (visible)
                visible = await this.currentMember(job.userId, job.roomId!);
              if (visible && pref.showMessagePreview)
                text =
                  message!.kind === 'Files'
                    ? pref.language === 'ar'
                      ? 'تم إرسال ملف'
                      : 'Sent a file'
                    : String(message!.text ?? '').slice(0, 100) +
                      (String(message!.text ?? '').length > 100 ? '…' : '');
              else
                text =
                  pref.language === 'ar'
                    ? 'رسالة جديدة في المحادثة'
                    : 'New conversation message';
            }
            if (visible)
              for (const device of await this.devices
                .find({ userId: job.userId })
                .select('+token')
                .lean()) {
                if (job.deliveredDeviceIds?.includes(device._id)) continue;
                if (
                  job.roomId &&
                  device.foregroundRoom === job.roomId &&
                  device.foregroundUntil &&
                  device.foregroundUntil > new Date()
                )
                  continue;
                try {
                  const badge = this.badgeReader
                    ? Math.min(99, await this.badgeReader(job.userId))
                    : undefined;
                  await this.transport.send({
                    token: device.token,
                    notification: { title: 'DevSync', body: text },
                    data: {
                      eventId: job._id,
                      link: job.link,
                      ...(job.roomId ? { conversationId: job.roomId } : {}),
                    },
                    android: {
                      collapseKey: job.roomId ?? job.category,
                      ...(badge !== undefined
                        ? { notification: { notificationCount: badge } }
                        : {}),
                    },
                    apns: {
                      headers: {
                        'apns-collapse-id': (job.roomId ?? job.category).slice(
                          0,
                          64,
                        ),
                      },
                      payload: {
                        aps: {
                          sound: 'default',
                          ...(badge !== undefined ? { badge } : {}),
                        },
                      },
                    },
                  });
                  await this.jobs.updateOne(
                    { _id: job._id, leaseId },
                    { $addToSet: { deliveredDeviceIds: device._id } },
                  );
                } catch (error) {
                  const code = (error as { code?: string }).code;
                  if (
                    code === 'messaging/registration-token-not-registered' ||
                    code === 'messaging/invalid-registration-token'
                  )
                    await this.devices.deleteOne({
                      _id: device._id,
                      userId: job.userId,
                    });
                  else throw error;
                }
              }
          }
        }
        await this.jobs.updateOne(
          { _id: job._id, leaseId },
          { $set: { done: true }, $unset: { leaseId: '' } },
        );
      } catch {
        await this.jobs.updateOne(
          { _id: job._id, leaseId },
          {
            $set: { nextAt: new Date(Date.now() + job.attempts * 600000) },
            $unset: { leaseId: '' },
          },
        );
      }
    }
  }
  async beforeApplicationShutdown() {
    this.bus.off('delivery', this.badgeEvent);
    await this.running;
    await Promise.allSettled(this.badgeSyncs.values());
  }
  private async currentMember(userId: string, roomId: string) {
    const db = this.connection.db!,
      room = await db.collection('chatrooms').findOne({ _id: roomId as never });
    if (!room) return false;
    if (room.kind === 'Team')
      return Boolean(
        await db
          .collection('teams')
          .findOne({ _id: room.teamId, live: true, members: userId }),
      );
    const catalog = await db
        .collection('projectcatalogs')
        .findOne({ 'projects.id': room.projectId, ownerDeleted: false }),
      project = catalog?.projects.find(
        (project: { id: string }) => project.id === room.projectId,
      );
    if (!project || project.status !== 'In Progress') return false;
    if (room.clientId === userId) return true;
    if (!project.activeParticipantIds?.includes(userId)) return false;
    return (
      !project.assignedTeamId ||
      Boolean(
        await db
          .collection('teams')
          .findOne({
            _id: project.assignedTeamId,
            live: true,
            members: userId,
          }),
      )
    );
  }
}
