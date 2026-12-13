import { GovernanceService } from '../governance/governance.service.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { TeamAccessService } from './team-access.service.js';
import { TeamIntegrationService } from './team-integration.service.js';
import { membershipEvents, domainEvent } from './team-events.js';
import { apiError, messages } from '../common/api-messages.js';
import {
  USER_MODEL,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
@Injectable()
export class TeamMembershipService {
  constructor(
    @Inject(TeamAccessService) private access: TeamAccessService,
    @Inject(TeamIntegrationService) private integration: TeamIntegrationService,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Optional()
    @Inject(GovernanceService)
    private governance?: GovernanceService,
  ) {}
  private async limits() {
    return this.governance ? this.governance.limits() : defaultLimits();
  }
  async eligibility(user: IdentityUser, id: string) {
    const team = await this.access.row(id);
    if (!team) throw apiError(404, 'TEAM_GONE');
    const member = team.members.includes(user.id),
      lead = team.leaderId === user.id,
      active =
        user.status === 'Active' &&
        user.accountType === 'User' &&
        user.role === 'Developer';
    if (!member) throw apiError(404, 'PAGE_UNAVAILABLE');
    let blocked = Boolean(team.runningProjectIds?.length);
    if (active && lead && !blocked) {
      try {
        await this.integration.assertCanDisband(id);
      } catch (error) {
        if (error instanceof Error && 'getStatus' in error) {
          blocked = true;
        } else throw error;
      }
    }
    const targets = await this.users
      .find({
        _id: { $in: team.members.filter((v) => v !== team.leaderId) },
        status: UserStatus.Active,
        accountType: 'User',
      })
      .select('fullName')
      .lean()
      .exec();
    const candidates = await Promise.all(
      targets.map(async (row) => ({
        id: String(row._id),
        fullName: row.fullName,
        canLead: (await this.access.leadSlot(String(row._id))) !== undefined,
      })),
    );
    return {
      teamId: id,
      memberCount: team.members.length,
      canLeave: active && !lead,
      canRemoveMembers: active && lead,
      canTransfer: active && lead && candidates.some((v) => v.canLead),
      transferCandidates: lead ? candidates : [],
      canDisband: active && lead && !blocked,
      disbandBlockedByProject: blocked,
      wouldBecomeInactiveOnDeparture: team.members.length === 2,
      ...(lead && team.members.length === 1
        ? { message: messages.TEAM_TRANSFER_EMPTY }
        : {}),
    };
  }
  async depart(user: IdentityUser, id: string, removedId?: string) {
    this.access.assertDeveloper(user);
    return this.access.operations.developers([user.id], async () => {
      for (let retry = 0; retry < 20; retry++) {
        const team = removedId
          ? await this.access.lead(user, id)
          : await this.access.row(id);
        if (!team) throw apiError(404, 'TEAM_GONE');
        const memberId = removedId ?? user.id;
        if (team.leaderId === memberId)
          throw apiError(
            409,
            removedId ? 'TEAM_LEAD_CANNOT_REMOVE' : 'TEAM_LEAD_CANNOT_LEAVE',
          );
        if (!team.members.includes(memberId))
          throw apiError(409, 'TEAM_MEMBER_GONE');
        if (!removedId && !team.members.includes(user.id))
          throw apiError(403, 'TEAM_MEMBER_GONE');
        const member = Types.ObjectId.isValid(memberId)
          ? await this.users.findById(memberId).select('fullName').lean().exec()
          : null;
        const members = team.members.filter((v) => v !== memberId),
          events = membershipEvents(
            removedId ? 'member-removed' : 'member-left',
            team,
            user,
            { id: memberId, fullName: member?.fullName ?? 'Developer' },
          );
        if (
          team.status === 'Active' &&
          members.length < (await this.limits()).teamMinActiveMembers
        )
          for (const recipientId of members.filter((id) => id !== user.id))
            events.push({
              id: randomUUID(),
              recipientId,
              kind: 'team-inactive',
              message: {
                en: `Your team ${team.name} became Inactive`,
                ar: `أصبح فريق ${team.name} غير نشط`,
              },
              createdAt: new Date(),
              leaseUntil: new Date(0),
              attempts: 0,
            });
        const result = await this.access.teams
          .updateOne(
            {
              _id: id,
              live: true,
              revision: team.revision,
              ...(removedId
                ? { leaderId: user.id }
                : { members: user.id, leaderId: { $ne: user.id } }),
            },
            {
              $set: {
                members,
                skills: await this.access.union(members),
                status:
                  members.length >= (await this.limits()).teamMinActiveMembers
                    ? 'Active'
                    : 'Inactive',
              },
              $push: {
                events: { $each: events },
                domainEvents: domainEvent(
                  id,
                  user.id,
                  'member-departed',
                  memberId,
                ),
              },
              $inc: { revision: 1 },
            },
          )
          .exec();
        if (!result.modifiedCount) continue;
        return {
          code: removedId ? 'TEAM_MEMBER_REMOVED' : 'TEAM_LEFT',
          message: removedId
            ? messages.TEAM_MEMBER_REMOVED
            : messages.TEAM_LEFT,
          teamId: id,
          memberId,
          memberCount: members.length,
          status:
            members.length >= (await this.limits()).teamMinActiveMembers
              ? 'Active'
              : 'Inactive',
          nextAction: removedId ? 'refresh-members' : 'my-teams',
        };
      }
      throw apiError(409, 'TEAM_BUSY');
    });
  }
  async transfer(user: IdentityUser, id: string, target: string) {
    const initial = await this.access.lead(user, id);
    if (target === user.id) throw apiError(400, 'TEAM_TRANSFER_TARGET');
    if (!initial.members.includes(target))
      throw apiError(409, 'TEAM_MEMBER_GONE');
    return this.access.operations.developers([user.id, target], async () => {
      for (let retry = 0; retry < 20; retry++) {
        const team = await this.access.lead(user, id);
        if (!team.members.includes(target))
          throw apiError(409, 'TEAM_MEMBER_GONE');
        const slot = await this.access.leadSlot(target);
        if (slot === undefined) throw apiError(409, 'TEAM_TRANSFER_LIMIT');
        const row = await this.users
          .findById(target)
          .select('fullName')
          .lean()
          .exec();
        if (!row) throw apiError(400, 'TEAM_TRANSFER_TARGET');
        try {
          const result = await this.access.teams
            .updateOne(
              {
                _id: id,
                live: true,
                revision: team.revision,
                leaderId: user.id,
                members: target,
              },
              {
                $set: { leaderId: target, leadSlot: slot },
                $push: {
                  events: {
                    $each: membershipEvents(
                      'leadership-transferred',
                      team,
                      user,
                      { id: target, fullName: row.fullName },
                    ),
                  },
                  domainEvents: domainEvent(
                    id,
                    user.id,
                    'leadership-transferred',
                    target,
                  ),
                },
                $inc: { revision: 1 },
              },
            )
            .exec();
          if (!result.modifiedCount) continue;
          return {
            code: 'TEAM_TRANSFERRED',
            message: messages.TEAM_TRANSFERRED,
            teamId: id,
            leaderId: target,
            previousLeadRole: 'Member',
          };
        } catch (error) {
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 11000
          )
            continue;
          throw error;
        }
      }
      throw apiError(409, 'TEAM_BUSY');
    });
  }
  async disband(user: IdentityUser, id: string, typedName: string) {
    await this.access.lead(user, id);
    return this.access.operations.developers([user.id], async () => {
      for (let retry = 0; retry < 20; retry++) {
        const team = await this.access.lead(user, id);
        if (typedName.toLowerCase() !== team.name.toLowerCase())
          throw apiError(400, 'TEAM_NAME_CONFIRM_MISMATCH');
        if (team.runningProjectIds?.length)
          throw apiError(409, 'TEAM_RUNNING_PROJECT');
        await this.integration.assertCanDisband(id);
        const keys = [
          ...(team.logo ? [team.logo.key] : []),
          ...(team.portfolio ?? []).flatMap((item) =>
            item.images.map((image) => image.key),
          ),
        ];
        const result = await this.access.teams
          .updateOne(
            {
              _id: id,
              live: true,
              revision: team.revision,
              leaderId: user.id,
              'runningProjectIds.0': { $exists: false },
            },
            {
              $set: {
                live: false,
                status: 'Disbanded',
                disbandedAt: new Date(),
                members: [],
                skills: [],
                portfolio: [],
                description: '',
                invitations: team.invitations.map((v) =>
                  v.status === 'Pending'
                    ? { ...v, status: 'Expired' as const }
                    : v,
                ),
              },
              $unset: { logo: '' },
              $push: {
                events: {
                  $each: membershipEvents('team-disbanded', team, user),
                },
                domainEvents: domainEvent(
                  id,
                  user.id,
                  'team-disbanded',
                  undefined,
                  team.members,
                ),
                ...(keys.length
                  ? { cleanupTasks: { id: randomUUID(), keys } }
                  : {}),
              },
              $inc: { revision: 1 },
            },
          )
          .exec();
        if (!result.modifiedCount) continue;
        return {
          code: 'TEAM_DISBANDED',
          message: messages.TEAM_DISBANDED,
          teamId: id,
          nextAction: 'my-teams',
          ...(keys.length ? { cleanupPending: true } : {}),
        };
      }
      throw apiError(409, 'TEAM_BUSY');
    });
  }
  async preferences(user: IdentityUser, value?: boolean) {
    this.access.assertDeveloper(user);
    if (value !== undefined)
      await this.users
        .updateOne({ _id: user.id }, { $set: { teamMembershipEmails: value } })
        .exec();
    const row = await this.users
      .findById(user.id)
      .select('teamMembershipEmails')
      .lean()
      .exec();
    return { teamMembershipEmails: row?.teamMembershipEmails !== false };
  }
}
