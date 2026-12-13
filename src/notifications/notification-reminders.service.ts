import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import type { Connection } from 'mongoose';
@Injectable()
export class NotificationRemindersService {
  private running?: Promise<void>;
  private logger = new Logger(NotificationRemindersService.name);
  constructor(@InjectConnection() private connection: Connection) {}
  @Interval(60000) tick() {
    if (!this.running)
      this.running = this.drain()
        .catch(() => this.logger.warn('Invitation reminders will retry'))
        .finally(() => {
          this.running = undefined;
        });
  }
  private async reminder(
    id: string,
    userId: string,
    kind: string,
    link: string,
    expiresAt: Date,
  ) {
    await this.connection
      .db!.collection('activitytasks')
      .updateOne(
        { _id: `invitation-expiring:${id}:${userId}` as never },
        {
          $setOnInsert: {
            userId,
            kind,
            link,
            validUntil: expiresAt,
            message: {
              en: 'Your invitation expires within two days.',
              ar: 'تنتهي صلاحية دعوتك خلال يومين.',
            },
            email: true,
            preference: 'applicationEmails',
            createdAt: new Date(),
            leaseUntil: new Date(0),
            attempts: 0,
            done: false,
          },
        },
        { upsert: true },
      );
  }
  async drain(now = new Date()) {
    const db = this.connection.db!,
      expiresAt = {
        $gt: new Date(+now + 3600000),
        $lte: new Date(+now + 2 * 86400000),
      };
    for await (const invitation of db
      .collection('projectdirectinvitations')
      .find({ status: 'Pending', expiresAt })) {
      const catalog = await db
        .collection('projectcatalogs')
        .findOne({
          projects: {
            $elemMatch: { id: invitation.projectId, status: 'Open' },
          },
        });
      if (!catalog) continue;
      let userId = String(invitation.targetId);
      if (invitation.type === 'Team') {
        const team = await db
          .collection('teams')
          .findOne({ _id: invitation.targetId, live: true, status: 'Active' });
        if (!team) continue;
        userId = String(team.leaderId);
      }
      await this.reminder(
        String(invitation._id),
        userId,
        'direct-expiring',
        `/project-invitations/${String(invitation._id)}`,
        invitation.expiresAt,
      );
    }
    for await (const team of db
      .collection('teams')
      .find({
        live: true,
        invitations: { $elemMatch: { status: 'Pending', expiresAt } },
      }))
      for (const invitation of team.invitations ?? [])
        if (
          invitation.status === 'Pending' &&
          invitation.expiresAt > expiresAt.$gt &&
          invitation.expiresAt <= expiresAt.$lte
        )
          await this.reminder(
            invitation.id,
            invitation.recipientId,
            'team-invitation-expiring',
            `/team-invitations/${invitation.id}`,
            invitation.expiresAt,
          );
  }
  async beforeApplicationShutdown() {
    await this.running;
  }
}
