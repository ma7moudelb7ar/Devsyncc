import { Inject, Injectable, Optional } from '@nestjs/common';
import { NotificationEmailService } from '../notifications/notification-email.service.js';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  PROJECT_CATALOG_MODEL,
  PROJECT_EVENT_MODEL,
  PROJECT_NOTIFICATION_MODEL,
  type ProjectCatalog,
  type ProjectEvent,
  type ProjectNotification,
  type Project,
} from './project.schema.js';
import {
  USER_MODEL,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import { TeamAccessService } from '../teams/team-access.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import { MailService } from '../mail/mail.service.js';
export interface ApplicationSummary {
  hasEverApplied: boolean;
  pendingCount: number;
  pendingRecipientIds: string[];
  individualApplied: boolean;
  appliedTeamIds: string[];
}
/** Future Applications/Chat consumers must dedupe event._id and use canonical
 * project state/revision for authorization. No HTTP endpoint can forge this state. */
export interface ProjectDomainAdapter {
  name: string;
  handlesApplicationNotifications?: boolean;
  handle(event: ProjectEvent): Promise<void>;
  applications?(
    project: Project,
    viewer?: IdentityUser,
  ): Promise<ApplicationSummary>;
}
@Injectable()
export class ProjectIntegrationService {
  private adapters = new Map<string, ProjectDomainAdapter>();
  constructor(
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @InjectModel(PROJECT_EVENT_MODEL) private events: Model<ProjectEvent>,
    @InjectModel(PROJECT_NOTIFICATION_MODEL)
    private notifications: Model<ProjectNotification>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Inject(TeamAccessService) private teams: TeamAccessService,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
    @Inject(MailService) private mail: MailService,
    @Optional() @Inject(NotificationEmailService) private delivery?: NotificationEmailService,
  ) {}
  register(adapter: ProjectDomainAdapter) {
    if (!/^[a-z0-9-]{1,64}$/.test(adapter.name))
      throw new Error('Invalid project adapter name');
    if (this.adapters.has(adapter.name))
      throw new Error('Duplicate project adapter');
    this.adapters.set(adapter.name, adapter);
    return () => this.adapters.delete(adapter.name);
  }
  async applications(
    project: Project,
    viewer?: IdentityUser,
  ): Promise<ApplicationSummary> {
    const values = [];
    for (const adapter of this.adapters.values())
      if (adapter.applications)
        values.push(await adapter.applications(project, viewer));
    return {
      hasEverApplied:
        Boolean(project.firstApplicationAt) ||
        values.some((v) => v.hasEverApplied),
      pendingCount: values.reduce((n, v) => n + v.pendingCount, 0),
      pendingRecipientIds: [
        ...new Set(values.flatMap((v) => v.pendingRecipientIds)),
      ],
      individualApplied: values.some((v) => v.individualApplied),
      appliedTeamIds: [...new Set(values.flatMap((v) => v.appliedTeamIds))],
    };
  }
  async cleanupUser(id: string) {
    await this.notifications.deleteMany({ userId: id }).exec();
  }
  async drain() {
    const rows = this.catalogs
      .find({
        $or: [
          { 'cleanupTasks.0': { $exists: true } },
          { 'events.0': { $exists: true } },
        ],
      })
      .lean()
      .cursor();
    for await (const row of rows) {
      for (const task of row.cleanupTasks ?? [])
        if (await this.cleanup.remove(task.keys, `project:${task.id}`))
          await this.catalogs
            .updateOne(
              { _id: row._id },
              { $pull: { cleanupTasks: { id: task.id } } },
            )
            .exec();
      for (const event of row.events ?? []) {
        await this.events
          .updateOne(
            { _id: event._id },
            { $setOnInsert: { ...event, delivered: [] } },
            { upsert: true },
          )
          .exec();
        await this.catalogs
          .updateOne(
            { _id: row._id },
            { $pull: { events: { _id: event._id } } },
          )
          .exec();
      }
    }
    for (const adapter of [
      {
        name: 'project-notifications-v1',
        handle: (e: ProjectEvent) => this.notify(e),
      },
      ...this.adapters.values(),
    ]) {
      const events = this.events
        .find({ delivered: { $ne: adapter.name } })
        .sort({ createdAt: 1, _id: 1 })
        .limit(100)
        .lean()
        .cursor();
      for await (const event of events) {
        const leaseKey = `leases.${adapter.name}`;
        const claim = await this.events
          .updateOne(
            {
              _id: event._id,
              delivered: { $ne: adapter.name },
              $or: [
                { [leaseKey]: { $exists: false } },
                { [leaseKey]: { $lte: new Date() } },
              ],
            },
            { $set: { [leaseKey]: new Date(Date.now() + 120000) } },
          )
          .exec();
        if (!claim.modifiedCount) continue;
        try {
          await adapter.handle(event);
          await this.events
            .updateOne(
              { _id: event._id },
              {
                $addToSet: { delivered: adapter.name },
                $unset: { [leaseKey]: '' },
              },
            )
            .exec();
        } catch (error) {
          await this.events
            .updateOne({ _id: event._id }, { $unset: { [leaseKey]: '' } })
            .exec();
          throw error;
        }
      }
    }
  }
  private async notify(event: ProjectEvent) {
    if (event.kind === 'closed' && event.teamId) {
      // A closed assignment no longer holds the team's concurrency/disband fence.
      await this.teams.teams
        .updateOne(
          { _id: event.teamId },
          {
            $pull: { runningProjectIds: event.projectId },
            $inc: { revision: 1 },
          },
        )
        .exec();
    }
    const recipients = [
      ...new Set([
        ...(Array.from(this.adapters.values()).some(
          (a) => a.handlesApplicationNotifications,
        )
          ? []
          : event.pendingRecipientIds),
        ...event.hiredRecipientIds,
      ]),
    ];
    for (const id of recipients) {
      const user = await this.users
        .findOne({
          _id: id,
          status: { $in: [UserStatus.Active, UserStatus.Suspended] },
        })
        .select('email projectUpdateEmails')
        .lean()
        .exec();
      if (!user) continue;
      const hired = event.hiredRecipientIds.includes(id);
      const en =
        event.kind === 'edited'
          ? `Project updated: ${event.title}`
          : `Project ${event.outcome}: ${event.title}${hired && event.reason ? `. ${event.reason}` : ''}`;
      const ar =
        event.kind === 'edited'
          ? `تم تعديل المشروع: ${event.title}`
          : `تم إغلاق المشروع (${event.outcome === 'Completed' ? 'مكتمل' : 'ملغى'}): ${event.title}${hired && event.reason ? `. ${event.reason}` : ''}`;
      const notificationId = `${event._id}:${id}`;
      await this.notifications
        .updateOne(
          { _id: notificationId },
          {
            $setOnInsert: {
              userId: id,
              projectId: event.projectId,
              kind: event.kind,
              message: { en, ar },
              createdAt: event.createdAt,
              ...(this.delivery?{expiresAt:await this.delivery.expiresAt(event.createdAt)}:{}),
            },
          },
          { upsert: true },
        )
        .exec();
      if (!(await this.users.exists({ _id: id }))) {
        await this.notifications.deleteMany({ userId: id }).exec();
        continue;
      }
      // SMTP runs in this background worker after commit; opt-out affects email only.
      if (this.delivery) {
        await this.delivery.enqueue({ id: notificationId, userId: id, category: 'projects', subjectId: event.projectId, link: `/projects/${event.projectId}`, email: hired && event.kind === 'closed', actorId: event.ownerId, immediate: true });
      } else if (
        hired &&
        event.kind === 'closed' &&
        user.projectUpdateEmails !== false
      ) {
        const receipt = `mail:${id}`;
        if (
          !(await this.events.exists({ _id: event._id, delivered: receipt }))
        ) {
          await this.mail.sendProjectUpdateEmail(user.email, `${en}\n${ar}`);
          await this.events
            .updateOne(
              { _id: event._id },
              { $addToSet: { delivered: receipt } },
            )
            .exec();
        }
      }
    }
  }
}
