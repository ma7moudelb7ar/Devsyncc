import { GovernanceService } from '../governance/governance.service.js';
import { assertMatchAttribution } from '../matching/match-attribution.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional as OptionalLimit } from '@nestjs/common';
import {
  normalizeSearch,
  namePrefixes,
} from '../search/search-normalization.js';
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';

import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { domainEvent } from './team-events.js';
import { apiError, messages } from '../common/api-messages.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import { ProfilesRepository } from '../profiles/profiles.repository.js';
import { ProfileEventsService } from '../profiles/profile-events.service.js';
import { ProfileMediaService } from '../profiles/profile-media.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
import {
  S3Service,
  type ImageFile,
  type UploadedFile,
} from '../storage/s3.service.js';

import {
  TEAM_MODEL,
  INVITATION_ARCHIVE_MODEL,
  NOTIFICATION_MODEL,
  type Team,
  type Invitation,
  type TeamEvent,
  type TeamNotification,
} from './team.schema.js';
import type { SaveTeamInput } from './team.schemas.js';
import { TEAM_DELETION_MODEL, type TeamDeletionJob } from './team.schema.js';
import { TeamAccessService } from './team-access.service.js';
import { TeamNotificationsService } from './team-notifications.service.js';
const DAY = 86_400_000;
type Row = Team;
@Injectable()
export class TeamsService
  implements OnModuleInit, OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(TeamsService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private stopping = false;
  constructor(
    @InjectModel(TEAM_MODEL) private teams: Model<Team>,
    @InjectModel(INVITATION_ARCHIVE_MODEL)
    private archive: Model<Invitation & { _id: string }>,
    @InjectModel(NOTIFICATION_MODEL)
    private notifications: Model<TeamNotification>,
    @InjectModel(TEAM_DELETION_MODEL)
    private deletionJobs: Model<TeamDeletionJob>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Inject(ProfilesRepository) private profiles: ProfilesRepository,
    @Inject(ProfileEventsService) private profileEvents: ProfileEventsService,
    @Inject(ProfileMediaService) private media: ProfileMediaService,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
    @Inject(S3Service) private s3: S3Service,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
    @Inject(TeamAccessService) private access: TeamAccessService,
    @Inject(TeamNotificationsService)
    private dispatcher: TeamNotificationsService,
    @OptionalLimit()
    @Inject(GovernanceService)
    private governance?: GovernanceService,
  ) {}
  private currentLimits = defaultLimits();
  private async limits() {
    return (this.currentLimits = this.governance
      ? await this.governance.limits()
      : defaultLimits());
  }

  async onModuleInit() {
    await this.access.initialize();
    await Promise.all([
      this.teams.init(),
      this.archive.init(),
      this.notifications.init(),
      this.deletionJobs.init(),
    ]);
    this.profileEvents.registerTeamSkills(this);
    this.profileEvents.registerPublicContext(this);
    this.cleanup.registerReferences(async (keys) => {
      const rows = await this.teams
        .find({
          live: true,
          $or: [
            { 'logo.key': { $in: keys } },
            { 'portfolio.images.key': { $in: keys } },
          ],
        })
        .select('logo portfolio')
        .lean()
        .exec();
      return rows.flatMap((row) => [
        ...(row.logo ? [row.logo.key] : []),
        ...(row.portfolio ?? []).flatMap((item) =>
          item.images.map((image) => image.key),
        ),
      ]);
    });
    this.deletion.register({
      assertAllowed: async (user) => {
        if (await this.teams.exists({ live: true, leaderId: user.id }))
          throw apiError(409, 'DELETE_BLOCKED_TEAM_LEAD');
      },
      deleteOrAnonymize: async (user) => {
        await this.deletionJobs
          .updateOne(
            { _id: user.id },
            { $set: { createdAt: new Date() } },
            { upsert: true },
          )
          .exec();
      },
      afterDeleted: async (user) => {
        await this.removeDeletedUser(user.id);
        await this.deletionJobs.deleteOne({ _id: user.id }).exec();
        return true;
      },
    });
  }
  onApplicationBootstrap() {
    this.timer = setInterval(() => this.kick(), 30_000);
    this.timer.unref();
    this.kick();
  }
  async beforeApplicationShutdown() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }
  private kick() {
    if (this.stopping || this.running) return;
    void this.drain().catch(() =>
      this.logger.warn('Team background processing will retry.'),
    );
  }
  private assertDeveloper(user: IdentityUser) {
    if (
      user.role !== 'Developer' ||
      user.accountType !== 'User' ||
      user.status !== 'Active'
    )
      throw apiError(403, 'DEVELOPER_ONLY');
  }
  private async row(id: string) {
    return this.access.row(id);
  }
  private async lead(user: IdentityUser, id: string) {
    this.assertDeveloper(user);
    await this.limits();
    const team = await this.row(id);
    if (!team) throw apiError(404, 'PAGE_UNAVAILABLE');
    if (team.leaderId !== user.id) throw apiError(403, 'TEAM_LEAD_ONLY');
    return team;
  }
  private async lease<T>(
    id: string,
    complete: boolean,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.access.operations.run(
      id,
      UserRole.Developer,
      complete,
      operation,
    );
  }
  private asset(file: UploadedFile) {
    return { key: file.key, size: file.size, contentType: file.contentType };
  }
  private async leases<T>(
    actors: { id: string; complete: boolean }[],
    operation: () => Promise<T>,
  ): Promise<T> {
    const ordered = actors.slice().sort((a, b) => a.id.localeCompare(b.id));
    const acquire = (index: number): Promise<T> =>
      index === ordered.length
        ? operation()
        : this.lease(ordered[index].id, ordered[index].complete, () =>
            acquire(index + 1),
          );
    return acquire(0);
  }
  private async union(ids: string[]) {
    return [
      ...new Set(
        (await this.profiles.candidates(ids)).flatMap(
          (row) => row.profile?.skills ?? [],
        ),
      ),
    ].sort();
  }
  private view(team: Row) {
    return {
      id: team._id,
      name: team.name,
      description: team.description,
      ...(team.logo
        ? {
            logo: {
              url: this.s3.getPublicUrl(team.logo.key),
              size: team.logo.size,
              contentType: team.logo.contentType,
            },
          }
        : {}),
      leaderId: team.leaderId,
      memberIds: team.members,
      memberCount: team.members.length,
      memberLimit: this.currentLimits.teamMaxMembers,
      status: team.status,
      skills: team.skills,
      appearInRecommendations: team.appearInRecommendations,
      eligibleForRecommendations:
        team.status === 'Active' && team.appearInRecommendations,
      eligibleForProjects: team.status === 'Active',
      path: `/teams/${team._id}`,
      createdAt: team.createdAt,
      updatedAt: team.updatedAt,
    };
  }
  async mine(user: IdentityUser) {
    this.assertDeveloper(user);
    await this.limits();
    const teams = await this.teams
      .find({ live: true, members: user.id })
      .sort({ createdAt: -1 })
      .lean<Row[]>()
      .exec();
    return {
      teams: teams.map((t) => ({
        ...this.view(t),
        myTeamRole: t.leaderId === user.id ? 'Lead' : 'Member',
      })),
      ledCount: teams.filter((t) => t.leaderId === user.id).length,
      leadLimit: this.currentLimits.teamsLed,
    };
  }
  /** Revalidate cached/ranked IDs against live status and opt-outs. */
  async candidates(ids: readonly string[], recommendations = false) {
    const requested = [...new Set(ids)];
    const rows = await this.teams
      .find({
        _id: { $in: requested },
        live: true,
        status: 'Active',
        ...(recommendations ? { appearInRecommendations: true } : {}),
      })
      .lean<Row[]>()
      .exec();
    const live = new Map(rows.map((row) => [row._id, row]));
    return requested.flatMap((id) =>
      live.has(id) ? [this.view(live.get(id)!)] : [],
    );
  }
  async get(user: IdentityUser, id: string) {
    this.assertDeveloper(user);
    await this.limits();
    const team = await this.row(id);
    if (!team || !team.members.includes(user.id))
      throw apiError(404, 'PAGE_UNAVAILABLE');
    await this.refresh(team);
    return { team: this.view((await this.row(id))!) };
  }
  async create(user: IdentityUser, input: SaveTeamInput, logo?: ImageFile) {
    this.assertDeveloper(user);
    await this.limits();
    if (!user.profileComplete) throw apiError(409, 'TEAM_PROFILE_REQUIRED');
    if (logo && input.removeLogo) throw apiError(400, 'INVALID_REQUEST');
    const prepared = await this.media.prepare(
      logo ? [logo] : [],
      'logo',
      'PROFILE_PHOTO_INVALID',
    );
    const id = randomUUID();
    let uploaded: UploadedFile | undefined;
    try {
      if (prepared[0])
        uploaded = await this.s3.uploadImage(prepared[0], `teams/${id}/logo`);
      return await this.lease(user.id, true, async () => {
        for (let retry = 0; retry < 4; retry++) {
          const existing = await this.teams
            .find({ live: true, leaderId: user.id })
            .select('leadSlot')
            .lean()
            .exec();
          const slot = Array.from(
            { length: (await this.limits()).teamsLed },
            (_, i) => i,
          ).find((v) => !existing.some((t) => t.leadSlot === v));
          if (slot === undefined)
            throw apiError(409, 'TEAM_LEAD_LIMIT', {
              limit: (await this.limits()).teamsLed,
            });
          try {
            const team = await this.teams.create({
              _id: id,
              name: input.name,
              searchPrefixes: namePrefixes(input.name),
              normalizedSearch: {
                primary: normalizeSearch(input.name),
                secondary: normalizeSearch(input.description),
              },
              contentUpdatedAt: new Date(),
              normalizedName: input.name.normalize('NFKC').toLowerCase(),
              description: input.description,
              ...(uploaded ? { logo: this.asset(uploaded) } : {}),
              leaderId: user.id,
              leadSlot: slot,
              members: [user.id],
              domainEvents: [
                domainEvent(id, user.id, 'team-created', user.id, [user.id]),
              ],
              skills: await this.union([user.id]),
              status: 'Inactive',
              appearInRecommendations: input.appearInRecommendations ?? true,
            });
            return {
              code: 'TEAM_CREATED',
              message: messages.TEAM_CREATED,
              team: this.view(team.toObject()),
            };
          } catch (error) {
            if (this.duplicate(error, 'normalizedName'))
              throw apiError(409, 'TEAM_NAME_TAKEN');
            if (this.duplicate(error, 'leaderId')) continue;
            throw error;
          }
        }
        throw apiError(409, 'TEAM_LEAD_LIMIT', {
          limit: (await this.limits()).teamsLed,
        });
      });
    } catch (error) {
      if (uploaded) await this.cleanup.remove([uploaded.key]);
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'TEAM_SAVE_FAILED');
    }
  }
  private duplicate(error: unknown, key: string) {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 11000 &&
      'keyPattern' in error &&
      typeof error.keyPattern === 'object' &&
      error.keyPattern !== null &&
      key in error.keyPattern
    );
  }
  async edit(
    user: IdentityUser,
    id: string,
    input: SaveTeamInput,
    logo?: ImageFile,
  ) {
    await this.lead(user, id);
    if (logo && input.removeLogo) throw apiError(400, 'INVALID_REQUEST');
    const prepared = await this.media.prepare(
      logo ? [logo] : [],
      'logo',
      'PROFILE_PHOTO_INVALID',
    );
    let uploaded: UploadedFile | undefined;
    try {
      if (prepared[0])
        uploaded = await this.s3.uploadImage(prepared[0], `teams/${id}/logo`);
      return await this.lease(user.id, false, async () => {
        for (let retry = 0; retry < 15; retry++) {
          const old = await this.lead(user, id);
          const row = await this.teams
            .findOneAndUpdate(
              { _id: id, leaderId: user.id, revision: old.revision },
              {
                $set: {
                  name: input.name,
                  searchPrefixes: namePrefixes(input.name),
                  normalizedSearch: {
                    primary: normalizeSearch(input.name),
                    secondary: normalizeSearch(input.description),
                  },
                  contentUpdatedAt: new Date(),
                  normalizedName: input.name.normalize('NFKC').toLowerCase(),
                  description: input.description,
                  ...(input.appearInRecommendations !== undefined
                    ? { appearInRecommendations: input.appearInRecommendations }
                    : {}),
                  ...(uploaded ? { logo: this.asset(uploaded) } : {}),
                },
                ...(input.removeLogo ? { $unset: { logo: '' } } : {}),
                $inc: { revision: 1 },
              },
              { returnDocument: 'after', runValidators: true },
            )
            .lean<Row | null>()
            .exec();
          if (!row) continue;
          const clean =
            old.logo && (uploaded || input.removeLogo)
              ? await this.cleanup.remove([old.logo.key])
              : true;
          return {
            code: 'TEAM_UPDATED',
            message: messages.TEAM_UPDATED,
            team: this.view(row),
            ...(!clean ? { cleanupPending: true } : {}),
          };
        }
        throw apiError(409, 'TEAM_BUSY');
      });
    } catch (error) {
      if (uploaded) await this.cleanup.remove([uploaded.key]);
      if (this.duplicate(error, 'normalizedName'))
        throw apiError(409, 'TEAM_NAME_TAKEN');
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'TEAM_SAVE_FAILED');
    }
  }
  private status(invite: Invitation, now = Date.now()) {
    return invite.status === 'Pending' &&
      new Date(invite.expiresAt).getTime() <= now
      ? 'Expired'
      : invite.status;
  }
  private invitationView(invite: Invitation) {
    return {
      id: invite.id,
      teamId: invite.teamId,
      recipientId: invite.recipientId,
      senderId: invite.senderId,
      message: invite.message,
      status: this.status(invite),
      createdAt: invite.createdAt,
      expiresAt: invite.expiresAt,
      ...(invite.respondedAt ? { respondedAt: invite.respondedAt } : {}),
    };
  }
  private event(invite: Invitation, kind: TeamEvent['kind']): TeamEvent {
    return {
      id: `${invite.id}:${kind}`,
      recipientId: kind === 'invited' ? invite.recipientId : invite.senderId,
      invitationId: invite.id,
      kind,
      createdAt: new Date(),
      leaseUntil: new Date(0),
      attempts: 0,
    };
  }
  async search(user: IdentityUser, teamId: string, query: string) {
    await this.lead(user, teamId);
    const text = query.trim().slice(0, 100);
    if (!text) return { developers: [] };
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rows = await this.users
      .find({
        role: UserRole.Developer,
        accountType: 'User',
        status: UserStatus.Active,
        profileComplete: true,
        fullName: { $regex: escaped, $options: 'i' },
      })
      .select('fullName developerProfile')
      .sort({ fullName: 1, _id: 1 })
      .limit(20)
      .lean()
      .exec();
    return {
      developers: rows.map((row) => ({
        id: String(row._id),
        fullName: row.fullName,
        headline: row.developerProfile?.headline,
        ...(row.developerProfile?.photo
          ? {
              photo: {
                url: this.s3.getPublicUrl(row.developerProfile.photo.key),
              },
            }
          : {}),
      })),
    };
  }
  async invite(
    user: IdentityUser,
    teamId: string,
    developerId: string,
    message: string,
    matchingExposureId?: string,
  ) {
    if (matchingExposureId)
      await assertMatchAttribution(
        this.teams.db.db!,
        user.id,
        matchingExposureId,
        `team:${teamId}:members`,
        developerId,
        'Developer',
      );
    const original = await this.lead(user, teamId);
    if (original.members.includes(developerId))
      throw apiError(409, 'TEAM_MEMBER_EXISTS');
    // The recipient lease also coordinates deletion; direct invites ignore recommendation/availability filters.
    return this.leases(
      [
        { id: developerId, complete: true },
        { id: user.id, complete: false },
      ],
      async () => {
        for (let retry = 0; retry < 15; retry++) {
          let team = await this.lead(user, teamId);
          team = await this.compact(team);
          if (team.members.length >= (await this.limits()).teamMaxMembers)
            throw apiError(409, 'TEAM_FULL', {
              limit: (await this.limits()).teamMaxMembers,
            });
          if (team.members.includes(developerId))
            throw apiError(409, 'TEAM_MEMBER_EXISTS');
          const pending = team.invitations.filter(
            (v) => this.status(v) === 'Pending',
          );
          if (pending.some((v) => v.recipientId === developerId))
            throw apiError(409, 'INVITATION_PENDING');
          if (pending.length >= 10) throw apiError(409, 'INVITATION_LIMIT');
          const declined =
            team.invitations.some(
              (v) =>
                v.recipientId === developerId &&
                v.status === 'Declined' &&
                v.respondedAt &&
                new Date(v.respondedAt).getTime() > Date.now() - 7 * DAY,
            ) ||
            (await this.archive.exists({
              teamId,
              recipientId: developerId,
              status: 'Declined',
              respondedAt: { $gt: new Date(Date.now() - 7 * DAY) },
            }));
          if (declined) throw apiError(429, 'INVITATION_COOLDOWN');
          if (team.events.length >= 500)
            throw apiError(503, 'TEAM_SAVE_FAILED');
          const invitation: Invitation = {
            matchingExposureId,
            id: randomUUID(),
            teamId,
            recipientId: developerId,
            senderId: user.id,
            message,
            status: 'Pending',
            createdAt: new Date(),
            expiresAt: new Date(
              Date.now() + (await this.limits()).invitationDays * DAY,
            ),
          };
          const result = await this.teams
            .updateOne(
              { _id: teamId, leaderId: user.id, revision: team.revision },
              {
                $push: {
                  invitations: invitation,
                  events: this.event(invitation, 'invited'),
                },
                $inc: { revision: 1 },
              },
            )
            .exec();
          if (!result.modifiedCount) continue;
          setImmediate(() => this.kick());
          return {
            code: 'INVITATION_SENT',
            message: messages.INVITATION_SENT,
            invitation: this.invitationView(invitation),
          };
        }
        throw apiError(409, 'TEAM_BUSY');
      },
    );
  }
  async leadInvitations(user: IdentityUser, teamId: string) {
    const team = await this.lead(user, teamId);
    const old = await this.archive.find({ teamId }).lean().exec();
    const all = new Map([...old, ...team.invitations].map((v) => [v.id, v]));
    return {
      invitations: [...all.values()]
        .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
        .map((v) => this.invitationView(v)),
      pendingCount: team.invitations.filter((v) => this.status(v) === 'Pending')
        .length,
      pendingLimit: 10,
    };
  }
  async pending(user: IdentityUser) {
    this.assertDeveloper(user);
    await this.limits();
    const teams = await this.teams
      .find({
        live: true,
        invitations: {
          $elemMatch: {
            recipientId: user.id,
            status: 'Pending',
            expiresAt: { $gt: new Date() },
          },
        },
      })
      .lean<Row[]>()
      .exec();
    return {
      invitations: teams
        .flatMap((t) =>
          t.invitations
            .filter(
              (v) => v.recipientId === user.id && this.status(v) === 'Pending',
            )
            .map((v) => ({
              ...this.invitationView(v),
              team: { id: t._id, name: t.name, memberCount: t.members.length },
            })),
        )
        .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)),
    };
  }
  private async locate(user: IdentityUser, id: string) {
    this.assertDeveloper(user);
    await this.limits();
    const team = await this.teams
      .findOne({ invitations: { $elemMatch: { id, recipientId: user.id } } })
      .lean<Row | null>()
      .exec();
    const invitation =
      team?.invitations.find((v) => v.id === id && v.recipientId === user.id) ??
      (await this.archive
        .findOne({ _id: id, recipientId: user.id })
        .lean()
        .exec());
    if (!invitation) throw apiError(404, 'PAGE_UNAVAILABLE');
    const current = team ?? (await this.row(invitation.teamId));
    if (!current || !current.live)
      throw apiError(404, 'INVITATION_UNAVAILABLE');
    return { team: current, invitation };
  }
  async detail(user: IdentityUser, id: string) {
    const { team, invitation } = await this.locate(user, id);
    const leader = await this.profiles.get(team.leaderId);
    const status = this.status(invitation);
    return {
      invitation: this.invitationView(invitation),
      team: this.view(team),
      leader: leader ? { id: leader.id, fullName: leader.fullName } : null,
      canRespond: status === 'Pending',
      path: `/teams/${team._id}`,
    };
  }
  async respond(
    user: IdentityUser,
    id: string,
    response: 'Accept' | 'Decline',
  ) {
    this.assertDeveloper(user);
    await this.limits();
    const initial = await this.locate(user, id);
    return this.leases(
      [
        { id: user.id, complete: true },
        ...(response === 'Accept'
          ? [{ id: initial.team.leaderId, complete: false }]
          : []),
      ],
      async () => {
        for (let retry = 0; retry < 20; retry++) {
          const { team, invitation } = await this.locate(user, id);
          if (response === 'Accept' && team.leaderId !== initial.team.leaderId)
            throw apiError(409, 'TEAM_BUSY');
          if (this.status(invitation) === 'Expired')
            throw apiError(410, 'INVITATION_EXPIRED');
          if (invitation.status !== 'Pending')
            throw apiError(409, 'INVITATION_ANSWERED');
          if (team.members.includes(user.id))
            throw apiError(409, 'TEAM_MEMBER_EXISTS');
          const full =
            response === 'Accept' &&
            team.members.length >= (await this.limits()).teamMaxMembers;
          const updated = {
            ...invitation,
            status: full
              ? 'Expired'
              : response === 'Accept'
                ? 'Accepted'
                : 'Declined',
            respondedAt: new Date(),
          } satisfies Invitation;
          const members =
            response === 'Accept' && !full
              ? [...team.members, user.id]
              : team.members;
          const skills =
            response === 'Accept' && !full
              ? await this.union(members)
              : team.skills;
          const result = await this.teams
            .updateOne(
              {
                _id: team._id,
                revision: team.revision,
                invitations: {
                  $elemMatch: {
                    id,
                    recipientId: user.id,
                    status: 'Pending',
                    expiresAt: { $gt: new Date() },
                  },
                },
              },
              {
                $set: {
                  'invitations.$': updated,
                  members,
                  skills,
                  status:
                    members.length >= (await this.limits()).teamMinActiveMembers
                      ? 'Active'
                      : 'Inactive',
                },
                ...(!full
                  ? {
                      $push: {
                        ...(response === 'Accept'
                          ? {
                              domainEvents: domainEvent(
                                team._id,
                                user.id,
                                'member-joined',
                                user.id,
                              ),
                            }
                          : {}),
                        events: {
                          ...this.event(
                            updated,
                            response === 'Accept' ? 'accepted' : 'declined',
                          ),
                          recipientId: team.leaderId,
                        },
                      },
                    }
                  : {}),
                $inc: { revision: 1 },
              },
            )
            .exec();
          if (!result.modifiedCount) continue;
          if (full)
            throw apiError(409, 'TEAM_FULL', {
              limit: (await this.limits()).teamMaxMembers,
            });
          setImmediate(() => this.kick());
          const code =
            response === 'Accept'
              ? 'INVITATION_ACCEPTED'
              : 'INVITATION_DECLINED';
          return {
            code,
            message: messages[code],
            invitation: this.invitationView(updated),
            team: this.view({
              ...team,
              members,
              skills,
              status:
                members.length >= (await this.limits()).teamMinActiveMembers
                  ? 'Active'
                  : 'Inactive',
            }),
          };
        }
        throw apiError(409, 'TEAM_BUSY');
      },
    );
  }
  async refreshMemberTeams(userId: string) {
    const teams = await this.teams
      .find({ live: true, members: userId })
      .lean<Row[]>()
      .exec();
    for (const team of teams) await this.refresh(team);
  }
  private async refresh(team: Row) {
    for (let retry = 0; retry < 8; retry++) {
      const skills = await this.union(team.members);
      if (skills.join(',') === team.skills.join(',')) return;
      const result = await this.teams
        .updateOne(
          { _id: team._id, revision: team.revision },
          { $set: { skills }, $inc: { revision: 1 } },
        )
        .exec();
      if (result.modifiedCount) return;
      const current = await this.row(team._id);
      if (!current) return;
      team = current;
    }
    throw apiError(409, 'TEAM_BUSY');
  }
  async publicContext(userId: string, viewer?: IdentityUser) {
    const teams = await this.teams
      .find({ live: true, members: userId })
      .select('name')
      .lean()
      .exec();
    const owner = viewer?.id === userId;
    const active = viewer?.status === 'Active' && viewer.accountType === 'User';
    const led =
      active && viewer.role === 'Developer' && !owner
        ? await this.teams
            .find({ live: true, leaderId: viewer.id })
            .select('name')
            .lean()
            .exec()
        : [];
    return {
      teams: teams.map((t) => ({
        id: t._id,
        name: t.name,
        path: `/teams/${t._id}`,
      })),
      actions: {
        editProfile: Boolean(owner && active),
        inviteToProject: Boolean(active && !owner && viewer?.role === 'Client'),
        inviteToTeam: Boolean(led.length),
        report: Boolean(active && !owner),
        loginHint: !viewer,
      },
      invitableTeams: led.map((t) => ({ id: t._id, name: t.name })),
      robots: 'noindex, nofollow',
      ...(!teams.length ? { hideTeamsSection: true } : {}),
    };
  }
  async notificationList(user: IdentityUser) {
    const items = await this.notifications
      .find({ userId: user.id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean()
      .exec();
    return {
      notifications: items.map((v) => ({
        id: v._id,
        teamId: v.teamId,
        invitationId: v.invitationId,
        kind: v.kind,
        ...(v.message ? { message: v.message } : {}),
        createdAt: v.createdAt,
        readAt: v.readAt,
        path:
          v.kind === 'invited'
            ? `/team-invitations/${v.invitationId}`
            : v.kind === 'team-disbanded'
              ? '/teams'
              : `/teams/${v.teamId}`,
      })),
    };
  }
  async readNotification(user: IdentityUser, id: string) {
    const result = await this.notifications
      .updateOne({ _id: id, userId: user.id }, { $set: { readAt: new Date() } })
      .exec();
    if (!result.matchedCount) throw apiError(404, 'PAGE_UNAVAILABLE');
    return { read: true };
  }
  async preferences(user: IdentityUser, value?: boolean) {
    this.assertDeveloper(user);
    await this.limits();
    if (value !== undefined)
      await this.users
        .updateOne(
          { _id: user.id, status: UserStatus.Active },
          { $set: { teamInvitationEmails: value } },
        )
        .exec();
    const row = await this.users
      .findById(user.id)
      .select('teamInvitationEmails')
      .lean()
      .exec();
    return { teamInvitationEmails: row?.teamInvitationEmails !== false };
  }
  private async compact(team: Row) {
    const closed = team.invitations.filter((v) => this.status(v) !== 'Pending');
    if (closed.length < 50) return team;
    const copy = closed.slice(0, closed.length - 20);
    for (const invitation of copy)
      await this.archive
        .updateOne(
          { _id: invitation.id },
          { $setOnInsert: { ...invitation, status: this.status(invitation) } },
          { upsert: true },
        )
        .exec();
    await this.teams
      .updateOne(
        { _id: team._id },
        {
          $pull: { invitations: { id: { $in: copy.map((v) => v.id) } } },
          $inc: { revision: 1 },
        },
      )
      .exec();
    return (await this.row(team._id))!;
  }
  private async removeDeletedUser(id: string) {
    const teams = await this.teams
      .find({
        $or: [
          { members: id },
          { 'invitations.recipientId': id },
          { 'invitations.senderId': id },
        ],
      })
      .lean<Row[]>()
      .exec();
    for (const original of teams) {
      let completed = false;
      for (let retry = 0; retry < 15; retry++) {
        const team = await this.row(original._id);
        if (!team) {
          completed = true;
          break;
        }
        const members = team.members.filter((v) => v !== id);
        if (!members.length) throw apiError(409, 'TEAM_BUSY');
        const invitations = team.invitations.map((v) =>
          v.recipientId === id || v.senderId === id
            ? {
                ...v,
                status:
                  v.recipientId === id && v.status === 'Pending'
                    ? ('Expired' as const)
                    : v.status,
                recipientId: v.recipientId === id ? '[deleted]' : v.recipientId,
                senderId: v.senderId === id ? '[deleted]' : v.senderId,
                message: '',
              }
            : v,
        );
        const result = await this.teams
          .updateOne(
            { _id: team._id, revision: team.revision },
            {
              $set: {
                members,
                skills: await this.union(members),
                status:
                  members.length >= (await this.limits()).teamMinActiveMembers
                    ? 'Active'
                    : 'Inactive',
                invitations,
              },
              $pull: { events: { recipientId: id } },
              $inc: { revision: 1 },
            },
          )
          .exec();
        if (result.modifiedCount) {
          completed = true;
          break;
        }
      }
      if (!completed) throw apiError(409, 'TEAM_BUSY');
    }
    await this.archive
      .deleteMany({ $or: [{ recipientId: id }, { senderId: id }] })
      .exec();
    await this.notifications.deleteMany({ userId: id }).exec();
  }
  /** Durable team-local outbox: the business change and event are one Mongo write. */
  async drain() {
    while (this.running) await this.running;
    const running = this.processJobs();
    this.running = running;
    try {
      await running;
    } finally {
      if (this.running === running) this.running = undefined;
    }
  }
  private async processJobs() {
    // Repair aggregate skills and account cleanup after crashes, without relying on process events.
    const jobs = await this.deletionJobs.find({}).lean().exec();
    for (const job of jobs) {
      if (!(await this.users.exists({ _id: job._id }))) {
        await this.removeDeletedUser(job._id);
        await this.deletionJobs.deleteOne({ _id: job._id }).exec();
      } else if (+new Date(job.createdAt) < Date.now() - DAY)
        await this.deletionJobs.deleteOne({ _id: job._id }).exec();
    }
    const teams = this.teams
      .find({ live: true })
      .lean<Row[]>()
      .cursor({ batchSize: 50 });
    for await (const team of teams) {
      await this.refresh(team);
      await this.compact(team);
    }
    await this.dispatcher.drain();
  }
}
