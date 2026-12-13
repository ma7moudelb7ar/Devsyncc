import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ChatService } from '../messaging/chat.service.js';
import { PushService } from './push.service.js';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { Model } from 'mongoose';
import {
  ACTIVITY_NOTIFICATION_MODEL,
  type ActivityNotification,
} from '../activity/activity.schema.js';
import {
  NOTIFICATION_MODEL,
  type TeamNotification,
} from '../teams/team.schema.js';
import {
  PROJECT_NOTIFICATION_MODEL,
  type ProjectNotification,
} from '../projects/project.schema.js';
import { RealtimeBus } from '../realtime/realtime.module.js';
import { ApplicationsService } from '../applications/applications.service.js';
import { DirectInvitationsService } from '../invitations/direct-invitations.service.js';
import type { IdentityUser } from '../users/user.schema.js';
import { apiError } from '../common/api-messages.js';
import { ProjectsService } from '../projects/projects.service.js';
import { TeamsService } from '../teams/teams.service.js';
import { SavedSearchService } from '../search/saved-search.service.js';
import { USER_MODEL, type User } from '../users/user.schema.js';
import {
  PROJECT_CATALOG_MODEL,
  type ProjectCatalog,
} from '../projects/project.schema.js';
type NotificationRow = {
  id: string;
  source: string;
  kind: string;
  message: { en: string; ar: string };
  link: string;
  createdAt: Date;
  readAt?: Date;
};
@Injectable()
export class NotificationCenterService {
  private snapshots = new Map<string, string>();
  private running?: Promise<void>;
  private logger = new Logger(NotificationCenterService.name);
  constructor(
    @InjectModel(ACTIVITY_NOTIFICATION_MODEL)
    private activity: Model<ActivityNotification>,
    @InjectModel(NOTIFICATION_MODEL) private team: Model<TeamNotification>,
    @InjectModel(PROJECT_NOTIFICATION_MODEL)
    private project: Model<ProjectNotification>,
    @Inject(RealtimeBus) private bus: RealtimeBus,
    @Inject(ApplicationsService) private apps: ApplicationsService,
    @Inject(DirectInvitationsService) private direct: DirectInvitationsService,
    @Inject(ProjectsService) private projects: ProjectsService,
    @Inject(TeamsService) private teams: TeamsService,
    @Inject(SavedSearchService) private saved: SavedSearchService,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @Optional() @Inject(ChatService) private chat?: ChatService,
    @Optional() @Inject(PushService) private push?: PushService,
  ) {}
  onModuleInit() {
    this.push?.registerBadgeReader(async (userId) => {
      const unread = (await this.rows(userId)).filter(
        (row) => !row.readAt,
      ).length;
      const user = await this.users.findById(userId).lean();
      if (!user || user.accountType !== 'User' || !this.chat) return unread;
      return (
        unread +
        (
          await this.chat.list(
            { ...user, id: userId },
            { tab: 'Active', unread: false, page: 1 },
          )
        ).totalUnread
      );
    });
  }
  private cutoff() {
    return new Date(Date.now() - 90 * 86400000);
  }
  private models() {
    return [
      ['activity', this.activity],
      ['team', this.team],
      ['project', this.project],
    ] as const;
  }
  async rows(userId: string) {
    await this.materialize(userId);
    const all: NotificationRow[] = [];
    for (const row of await this.activity
      .find({
        userId,
        createdAt: { $gte: this.cutoff() },
        $or: [
          { expiresAt: { $exists: false } },
          { expiresAt: { $gt: new Date() } },
        ],
      })
      .lean())
      all.push({
        id: `activity:${row._id}`,
        source: 'activity',
        kind: row.kind,
        message: row.message,
        link: row.link,
        createdAt: row.createdAt,
        readAt: row.readAt,
      });
    for (const row of await this.team
      .find({
        userId,
        createdAt: { $gte: this.cutoff() },
        $or: [
          { expiresAt: { $exists: false } },
          { expiresAt: { $gt: new Date() } },
        ],
      })
      .lean())
      all.push({
        id: `team:${row._id}`,
        source: 'team',
        kind: `team-${row.kind}`,
        message: row.message ?? {
          en:
            row.kind === 'invited'
              ? 'You received a team invitation'
              : `Team invitation ${row.kind}`,
          ar:
            row.kind === 'invited'
              ? 'وصلتك دعوة للانضمام إلى فريق'
              : `تم تحديث دعوة الفريق`,
        },
        link: row.invitationId
          ? `/team-invitations/${row.invitationId}`
          : `/teams/${row.teamId}`,
        createdAt: row.createdAt,
        readAt: row.readAt,
      });
    for (const row of await this.project
      .find({
        userId,
        createdAt: { $gte: this.cutoff() },
        $or: [
          { expiresAt: { $exists: false } },
          { expiresAt: { $gt: new Date() } },
        ],
      })
      .lean())
      all.push({
        id: `project:${row._id}`,
        source: 'project',
        kind: `project-${row.kind}`,
        message: row.message,
        link: `/projects/${row.projectId}`,
        createdAt: row.createdAt,
        readAt: row.readAt,
      });
    return all.sort(
      (a, b) => +b.createdAt - +a.createdAt || a.id.localeCompare(b.id),
    );
  }
  private async materialize(userId: string) {
    const user = await this.users
      .findById(userId)
      .select('emailVerifiedAt')
      .lean();
    if (!user) return;
    const items: {
      id: string;
      kind: string;
      message: { en: string; ar: string };
      link: string;
      at: Date;
    }[] = [];
    if (user.emailVerifiedAt)
      items.push({
        id: `email-verified:${userId}`,
        kind: 'account-email-verified',
        message: {
          en: 'Your email was verified',
          ar: 'تم تأكيد بريدك الإلكتروني',
        },
        link: '/settings/account',
        at: user.emailVerifiedAt,
      });
    const catalog = await this.catalogs.findById(userId).lean();
    for (const p of catalog?.projects ?? []) {
      if (p.publishedAt)
        items.push({
          id: `project-published:${p.id}`,
          kind: 'project-published',
          message: {
            en: `Your project was published: ${p.title}`,
            ar: `تم نشر مشروعك: ${p.title}`,
          },
          link: `/projects/${p.id}`,
          at: p.publishedAt,
        });
      if (p.closedAt)
        items.push({
          id: `project-owner-closed:${p.id}`,
          kind: 'project-closed',
          message: {
            en: `Your project was closed: ${p.title}`,
            ar: `تم إغلاق مشروعك: ${p.title}`,
          },
          link: `/projects/${p.id}`,
          at: p.closedAt,
        });
    }
    for (const item of items)
      if (+item.at >= +this.cutoff())
        await this.activity.updateOne(
          { _id: item.id },
          {
            $setOnInsert: {
              userId,
              kind: item.kind,
              message: item.message,
              link: item.link,
              createdAt: item.at,
            },
          },
          { upsert: true },
        );
  }
  async list(
    user: IdentityUser,
    input: { filter: 'All' | 'Unread'; page: number },
    language = 'both',
  ) {
    const all = await this.rows(user.id),
      unread = all.filter((r) => !r.readAt).length,
      filtered = input.filter === 'Unread' ? all.filter((r) => !r.readAt) : all;
    return {
      items: filtered
        .slice((input.page - 1) * 20, input.page * 20)
        .map((r) => ({
          ...r,
          text:
            language === 'ar'
              ? r.message.ar
              : language === 'en'
                ? r.message.en
                : undefined,
        })),
      total: filtered.length,
      unread,
      unreadLabel: unread > 99 ? '99+' : String(unread),
      page: input.page,
      pageSize: 20,
    };
  }
  async mark(user: IdentityUser, id: string, read: boolean) {
    const pos = id.indexOf(':'),
      source = id.slice(0, pos),
      raw = id.slice(pos + 1),
      entry = this.models().find(([name]) => name === source);
    if (!entry) throw apiError(404, 'PAGE_UNAVAILABLE');
    const model = entry[1] as Model<ActivityNotification>;
    const changed = await model.updateOne(
      { _id: raw, userId: user.id, createdAt: { $gte: this.cutoff() } },
      read ? { $set: { readAt: new Date() } } : { $unset: { readAt: '' } },
    );
    if (!changed.matchedCount) throw apiError(404, 'PAGE_UNAVAILABLE');
    this.bus.publish(user.id, 'notifications:changed', { notificationId: id });
    return { id, read };
  }
  async markAll(user: IdentityUser) {
    const through = new Date();
    for (const [, model] of this.models())
      await (model as Model<ActivityNotification>).updateMany(
        {
          userId: user.id,
          createdAt: { $gte: this.cutoff(), $lte: through },
          readAt: { $exists: false },
        },
        { $set: { readAt: through } },
      );
    this.bus.publish(user.id, 'notifications:changed', {});
    return { read: true, through };
  }
  async open(user: IdentityUser, id: string) {
    const row = (await this.rows(user.id)).find((r) => r.id === id);
    if (!row) throw apiError(404, 'PAGE_UNAVAILABLE');
    await this.mark(user, id, true);
    let available = true;
    try {
      if (row.link.startsWith('/applications/'))
        await this.apps.get(user, row.link.slice('/applications/'.length));
      else if (row.link.startsWith('/project-invitations/'))
        await this.direct.detail(
          user,
          row.link.slice('/project-invitations/'.length),
        );
      else if (row.link.startsWith('/projects/'))
        await this.projects.get(row.link.slice('/projects/'.length), user);
      else if (row.link.startsWith('/team-invitations/'))
        await this.teams.detail(
          user,
          row.link.slice('/team-invitations/'.length),
        );
      else if (row.link.startsWith('/teams/'))
        await this.teams.get(user, row.link.slice('/teams/'.length));
      else if (row.link.startsWith('/saved-searches/'))
        await this.saved.open(user, row.link.split('/')[2]!);
    } catch {
      available = false;
    }
    return {
      id,
      link: available ? row.link : undefined,
      available,
      ...(!available
        ? {
            message: {
              en: 'This item is no longer available',
              ar: 'هذا العنصر لم يعد متاحًا',
            },
          }
        : {}),
    };
  }
  @Interval(2000) tick() {
    if (!this.running)
      this.running = this.poll()
        .catch(() => this.logger.warn('Notification live refresh will retry.'))
        .finally(() => {
          this.running = undefined;
        });
  }
  private async poll() {
    const online = this.bus.onlineUserIds();
    for (const id of this.snapshots.keys())
      if (!online.includes(id)) this.snapshots.delete(id);
    for (const userId of online) {
      const rows = await this.rows(userId),
        fingerprint = JSON.stringify(rows.map((r) => [r.id, r.readAt]));
      if (this.snapshots.get(userId) !== fingerprint) {
        this.snapshots.set(userId, fingerprint);
        this.bus.publish(userId, 'notifications:changed', {
          unread: rows.filter((r) => !r.readAt).length,
          latestId: rows[0]?.id,
        });
      }
    }
    // MongoDB TTL indexes remove physical records; the list cutoff is exact.
  }
  async beforeApplicationShutdown() {
    await this.running;
  }
}
