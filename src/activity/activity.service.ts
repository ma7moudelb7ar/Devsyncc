import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleInit,
} from '@nestjs/common';
import { NotificationEmailService } from '../notifications/notification-email.service.js';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { Model, type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  ACTIVITY_TASK_MODEL,
  ACTIVITY_NOTIFICATION_MODEL,
  type ActivityTask,
  type ActivityNotification,
} from './activity.schema.js';
import { USER_MODEL, UserStatus, type User } from '../users/user.schema.js';
import { MailService } from '../mail/mail.service.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
import { ConfigService } from '@nestjs/config';
@Injectable()
export class ActivityService implements OnModuleInit {
  private notified = new Map<string, (task: ActivityTask) => Promise<void>>();
  private running?: Promise<void>;
  private logger = new Logger(ActivityService.name);
  private validators = new Map<
    string,
    (task: ActivityTask) => Promise<boolean>
  >();
  constructor(
    @InjectModel(ACTIVITY_TASK_MODEL) readonly tasks: Model<ActivityTask>,
    @InjectModel(ACTIVITY_NOTIFICATION_MODEL)
    readonly notifications: Model<ActivityNotification>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Inject(MailService) private mail: MailService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
    @Inject(ConfigService) private config: ConfigService,
    @Optional()
    @Inject(NotificationEmailService)
    private delivery?: NotificationEmailService,
  ) {}
  onModuleInit() {
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        await this.tasks.deleteMany({ userId: user.id }).exec();
        await this.notifications.deleteMany({ userId: user.id }).exec();
        return true;
      },
    });
  }
  validate(kind: string, validator: (task: ActivityTask) => Promise<boolean>) {
    this.validators.set(kind, validator);
  }
  onNotified(kind: string, handler: (task: ActivityTask) => Promise<void>) {
    this.notified.set(kind, handler);
  }
  async add(
    task: Omit<ActivityTask, 'createdAt' | 'leaseUntil' | 'attempts' | 'done'>,
    session: ClientSession,
  ) {
    await this.tasks
      .updateOne(
        { _id: task._id },
        {
          $setOnInsert: {
            ...task,
            createdAt: new Date(),
            leaseUntil: new Date(0),
            attempts: 0,
            done: false,
          },
        },
        { upsert: true, session },
      )
      .exec();
  }
  @Interval(1000)
  tick() {
    if (!this.running)
      this.running = this.drain()
        .catch(() => this.logger.warn('Activity delivery will retry.'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async beforeApplicationShutdown() {
    await this.running;
  }
  async drain() {
    for (let n = 0; n < 100; n++) {
      const leaseId = randomUUID();
      const task = await this.tasks
        .findOneAndUpdate(
          { done: false, leaseUntil: { $lte: new Date() } },
          {
            $set: { leaseId, leaseUntil: new Date(Date.now() + 120000) },
            $inc: { attempts: 1 },
          },
          { returnDocument: 'after' },
        )
        .sort({ createdAt: 1, _id: 1 })
        .lean()
        .exec();
      if (!task) break;
      try {
        const user = await this.users
          .findOne({
            _id: task.userId,
            status: {
              $in: task.kind.startsWith('account-')
                ? [
                    UserStatus.Active,
                    UserStatus.Suspended,
                    UserStatus.PendingVerification,
                  ]
                : [UserStatus.Active, UserStatus.Suspended],
            },
          })
          .select('email status applicationEmails savedSearchEmails')
          .lean()
          .exec();
        const validator =
          this.validators.get(task.kind) ??
          (task.kind.startsWith('application-')
            ? this.validators.get('application-*')
            : undefined);
        const valid =
          user &&
          (!task.validUntil || task.validUntil > new Date()) &&
          (!validator || (await validator(task)));
        if (valid) {
          await this.notifications
            .updateOne(
              { _id: task._id },
              {
                $setOnInsert: {
                  userId: task.userId,
                  kind: task.kind,
                  message: task.message,
                  link: task.link,
                  createdAt: task.createdAt,
                  ...(this.delivery
                    ? {
                        expiresAt: await this.delivery.expiresAt(
                          task.createdAt,
                        ),
                      }
                    : {}),
                },
              },
              { upsert: true },
            )
            .exec();
          await this.notified.get(task.kind)?.(task);
          if (!(await this.users.exists({ _id: task.userId }))) {
            await this.notifications.deleteMany({ userId: task.userId }).exec();
          } else if (this.delivery && !task.inAppOnly) {
            const category = task.kind.startsWith('account-')
              ? 'account'
              : task.kind.startsWith('direct-') ||
                  task.kind.includes('invitation')
                ? 'invitations'
                : task.preference === 'savedSearchEmails'
                  ? 'savedSearches'
                  : 'applications';
            await this.delivery.enqueue({
              id: task._id,
              userId: task.userId,
              category,
              subjectId: task.projectId ?? task.searchId ?? task.kind,
              link: task.link,
              email: task.email,
              validUntil: task.validUntil,
              immediate:
                category === 'account' ||
                /accepted|rejected|withdrawn|direct-accept|direct-decline/.test(
                  task.kind,
                ),
            });
          } else if (
            !this.delivery &&
            !task.inAppOnly &&
            task.email &&
            user.status !== UserStatus.Suspended &&
            user[task.preference] !== false
          )
            await this.mail.sendActivityEmail(
              user.email,
              task.preference === 'savedSearchEmails'
                ? 'saved-search'
                : 'application',
              `${task.message.en}\n${task.message.ar}`,
              new URL(
                task.link,
                this.config.get<string>('FRONTEND_URL') ??
                  'http://localhost:4300',
              ).href,
              task.kind,
            );
        }
        await this.tasks
          .updateOne(
            { _id: task._id, leaseId },
            { $set: { done: true }, $unset: { leaseId: '' } },
          )
          .exec();
      } catch {
        await this.tasks
          .updateOne(
            { _id: task._id, leaseId },
            {
              $set: {
                leaseUntil: new Date(
                  Date.now() +
                    Math.min(3600000, 30000 * 2 ** Math.min(task.attempts, 7)),
                ),
              },
              $unset: { leaseId: '' },
            },
          )
          .exec();
      }
    }
  }
}
