import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { NotificationEmailService } from '../notifications/notification-email.service.js';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  TEAM_MODEL,
  NOTIFICATION_MODEL,
  INVITATION_ARCHIVE_MODEL,
  type Team,
  type TeamEvent,
  type TeamNotification,
  type Invitation,
} from './team.schema.js';
import { USER_MODEL, UserStatus, type User } from '../users/user.schema.js';
import { MailService } from '../mail/mail.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import { TeamIntegrationService } from './team-integration.service.js';
@Injectable()
export class TeamNotificationsService {
  private readonly logger = new Logger(TeamNotificationsService.name);
  constructor(
    @InjectModel(TEAM_MODEL) private teams: Model<Team>,
    @InjectModel(NOTIFICATION_MODEL)
    private notifications: Model<TeamNotification>,
    @InjectModel(INVITATION_ARCHIVE_MODEL)
    private archive: Model<Invitation & { _id: string }>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Inject(MailService) private mail: MailService,
    @Inject(ConfigService) private config: ConfigService,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
    @Inject(TeamIntegrationService) private integration: TeamIntegrationService,
    @Optional()
    @Inject(NotificationEmailService)
    private delivery?: NotificationEmailService,
  ) {}
  async drain() {
    const rows = this.teams
      .find({ 'cleanupTasks.0': { $exists: true } })
      .select('cleanupTasks')
      .lean()
      .cursor();
    for await (const team of rows)
      for (const task of team.cleanupTasks)
        if (await this.cleanup.remove(task.keys, `team:${task.id}`))
          await this.teams
            .updateOne(
              { _id: team._id },
              { $pull: { cleanupTasks: { id: task.id } } },
            )
            .exec();
    await this.integration
      .drain()
      .catch(() => this.logger.warn('Team integration delivery will retry.'));
    for (let count = 0; count < 50; count++) {
      const team = await this.teams
        .findOne({ 'events.leaseUntil': { $lte: new Date() } })
        .lean<Team | null>()
        .exec();
      if (!team) break;
      const event = team.events.find(
        (v) => +new Date(v.leaseUntil) <= Date.now(),
      );
      if (!event) break;
      const claim = await this.teams
        .updateOne(
          {
            _id: team._id,
            events: {
              $elemMatch: { id: event.id, leaseUntil: { $lte: new Date() } },
            },
          },
          {
            $set: { 'events.$.leaseUntil': new Date(Date.now() + 120_000) },
            $inc: { 'events.$.attempts': 1 },
          },
        )
        .exec();
      if (!claim.modifiedCount) continue;
      try {
        if (event.kind === 'invited' && !team.live) {
          await this.ack(team._id, event.id);
          continue;
        }
        const recipient = await this.users
          .findOne({
            _id: event.recipientId,
            status: { $in: [UserStatus.Active, UserStatus.Suspended] },
          })
          .select('email status teamInvitationEmails teamMembershipEmails')
          .lean()
          .exec();
        if (!recipient) {
          await this.ack(team._id, event.id);
          continue;
        }
        await this.notifications
          .updateOne(
            { _id: event.id },
            {
              $setOnInsert: {
                userId: event.recipientId,
                teamId: team._id,
                invitationId: event.invitationId,
                kind: event.kind,
                message: event.message,
                createdAt: event.createdAt,
                ...(this.delivery
                  ? {
                      expiresAt: await this.delivery.expiresAt(event.createdAt),
                    }
                  : {}),
              },
            },
            { upsert: true },
          )
          .exec();
        if (!(await this.users.exists({ _id: event.recipientId }))) {
          await this.notifications
            .deleteMany({ userId: event.recipientId })
            .exec();
          await this.ack(team._id, event.id);
          continue;
        }
        if (this.delivery) {
          await this.delivery.enqueue({
            id: event.id,
            userId: event.recipientId,
            actorId: event.actorId,
            category: ['invited', 'accepted', 'declined'].includes(event.kind)
              ? 'invitations'
              : 'teams',
            subjectId: team._id,
            link: event.invitationId
              ? `/team-invitations/${event.invitationId}`
              : `/teams/${team._id}`,
            email: Boolean(
              event.mailKind ||
              event.kind === 'team-inactive' ||
              ['invited', 'accepted', 'declined'].includes(event.kind),
            ),
          });
          await this.ack(team._id, event.id);
        } else if (event.kind === 'invited') {
          const invitation =
            team.invitations.find((v) => v.id === event.invitationId) ??
            (await this.archive.findById(event.invitationId).lean().exec());
          if (
            !team.live ||
            !invitation ||
            invitation.status !== 'Pending' ||
            +new Date(invitation.expiresAt) <= Date.now() ||
            recipient.teamInvitationEmails === false ||
            recipient.status !== UserStatus.Active
          ) {
            await this.ack(team._id, event.id);
            continue;
          }
          const url = new URL(
            `/team-invitations/${invitation.id}`,
            this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:4300',
          ).href;
          await this.mail.enqueue('team-invitation', async () => {
            try {
              await this.mail.sendTeamInvitationEmail(
                recipient.email,
                team.name,
                invitation.message,
                url,
              );
              await this.ack(team._id, event.id);
            } catch {
              await this.retry(team._id, event);
              throw new Error('Team email delivery failed');
            }
          });
        } else if (event.mailKind && recipient.teamMembershipEmails !== false) {
          await this.mail.enqueue('team-update', async () => {
            try {
              await this.mail.sendTeamMembershipEmail(
                recipient.email,
                event.mailKind!,
                event.teamName ?? team.name,
                event.actorName ?? 'Team Lead',
              );
              await this.ack(team._id, event.id);
            } catch {
              await this.retry(team._id, event);
              throw new Error('Team email delivery failed');
            }
          });
        } else await this.ack(team._id, event.id);
      } catch {
        await this.retry(team._id, event);
      }
    }
  }
  private ack(teamId: string, id: string) {
    return this.teams
      .updateOne({ _id: teamId }, { $pull: { events: { id } } })
      .exec();
  }
  private retry(teamId: string, event: TeamEvent) {
    return this.teams
      .updateOne(
        { _id: teamId, 'events.id': event.id },
        {
          $set: {
            'events.$.leaseUntil': new Date(
              Date.now() +
                Math.min(3_600_000, 30_000 * 2 ** Math.min(event.attempts, 7)),
            ),
          },
        },
      )
      .exec();
  }
}
