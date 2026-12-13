import { GovernanceService } from '../governance/governance.service.js';
import { assertMatchAttribution } from '../matching/match-attribution.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional as OptionalLimit } from '@nestjs/common';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { Interval } from '@nestjs/schedule';
import {
  DIRECT_MODEL,
  type DirectInvitation,
  type DirectSend,
  type DirectResponse,
} from './direct-invitation.schema.js';
import { ApplicationsService } from '../applications/applications.service.js';
import type { Application } from '../applications/application.schema.js';
import { ActivityService } from '../activity/activity.service.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type IdentityUser,
  type User,
} from '../users/user.schema.js';
import { TEAM_MODEL, type Team } from '../teams/team.schema.js';
import {
  PROJECT_CATALOG_MODEL,
  type ProjectCatalog,
} from '../projects/project.schema.js';
import { apiError, messages } from '../common/api-messages.js';
import { ProjectIntegrationService } from '../projects/project-integration.service.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
@Injectable()
export class DirectInvitationsService {
  private logger = new Logger(DirectInvitationsService.name);
  private running?: Promise<void>;
  constructor(
    @InjectModel(DIRECT_MODEL) readonly invitations: Model<DirectInvitation>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectModel(TEAM_MODEL) private teams: Model<Team>,
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @Inject(ApplicationsService) private applications: ApplicationsService,
    @Inject(ActivityService) private activity: ActivityService,
    @Inject(ProjectIntegrationService)
    private events: ProjectIntegrationService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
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
    await this.invitations.init();
    this.applications.onAssigned((id, selected, session) =>
      this.expireProject(id, selected, session),
    );
    this.events.register({
      name: 'direct-invitations-v1',
      handle: async (e) => {
        if (e.kind === 'closed') await this.expireProject(e.projectId);
      },
    });
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        await this.reconcile();
        await this.invitations.updateMany(
          {
            $or: [
              { ownerId: user.id },
              { type: 'Individual', targetId: user.id },
            ],
          },
          {
            $set: { message: '[deleted]' },
            $unset: { reason: '', proposedBudget: '' },
          },
        );
        return true;
      },
    });
  }
  @Interval(30000) tick() {
    if (!this.running)
      this.running = this.reconcile()
        .catch(() =>
          this.logger.warn('Direct invitations reconciliation will retry.'),
        )
        .finally(() => {
          this.running = undefined;
        });
  }
  async beforeApplicationShutdown() {
    await this.running;
  }
  private active(user: IdentityUser, role?: UserRole) {
    if (
      user.status !== UserStatus.Active ||
      user.accountType !== 'User' ||
      (role && user.role !== role)
    )
      throw apiError(403, 'DIRECT_UNAVAILABLE');
  }
  private async target(
    type: 'Individual' | 'Team',
    id: string,
    session?: ClientSession,
  ) {
    if (type === 'Individual') {
      if (!/^[a-f\d]{24}$/i.test(id))
        throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
      const row = await this.users
        .findOne({
          _id: id,
          role: UserRole.Developer,
          status: UserStatus.Active,
          accountType: 'User',
          profileComplete: true,
        })
        .session(session ?? null)
        .lean();
      if (!row) throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
      return { recipientId: String(row._id), name: row.fullName, team: null };
    }
    const team = await this.teams
      .findOne({ _id: id, live: true, status: 'Active' })
      .session(session ?? null)
      .lean();
    if (!team || team.members.length < 2)
      throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
    const leader = await this.users
      .findOne({
        _id: team.leaderId,
        status: UserStatus.Active,
        accountType: 'User',
      })
      .session(session ?? null)
      .lean();
    if (!leader) throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
    return { recipientId: team.leaderId, name: team.name, team };
  }
  private async notify(
    row: DirectInvitation,
    suffix: string,
    ids: string[],
    message: { en: string; ar: string },
    email: boolean,
    session: ClientSession,
  ) {
    for (const id of new Set(ids))
      await this.activity.add(
        {
          _id: `direct:${row._id}:${suffix}:${id}`,
          userId: id,
          kind: `direct-${suffix}`,
          projectId: row.projectId,
          message,
          link: `/project-invitations/${row._id}`,
          email,
          preference: 'applicationEmails',
        },
        session,
      );
  }
  async send(user: IdentityUser, projectId: string, input: DirectSend) {
    if (input.matchingExposureId)
      await assertMatchAttribution(
        this.applications.transactions.connection.db!,
        user.id,
        input.matchingExposureId,
        `project:${projectId}`,
        input.targetId,
        input.type === 'Team' ? 'Team' : 'Developer',
      );
    this.active(user, UserRole.Client);
    await this.reconcile(projectId);
    return this.applications.transactions.run(async (session) => {
      await this.applications.touchUser(user.id, UserRole.Client, session);
      const { catalog, project } = await this.applications.locate(
        projectId,
        session,
      );
      if (catalog._id !== user.id || catalog.ownerDeleted)
        throw apiError(403, 'APPLICATION_OWNER_ONLY');
      this.applications.open(project, input.type);
      const target = await this.target(input.type, input.targetId, session),
        actorKey = `${input.type}:${input.targetId.toLowerCase()}`;
      if (target.recipientId === user.id) throw apiError(403, 'DIRECT_INVALID');
      await this.applications.touchUser(
        target.recipientId,
        UserRole.Developer,
        session,
        input.type === 'Individual',
      );
      if (target.team)
        await this.teams.updateOne(
          { _id: target.team._id, revision: target.team.revision },
          { $inc: { revision: 1 } },
          { session },
        );
      if (
        (await this.invitations
          .exists({ projectId, actorKey, status: 'Pending' })
          .session(session)) ||
        (await this.applications.applications
          .exists({
            projectId,
            actorKey,
            status: { $in: ['Pending', 'Accepted'] },
          })
          .session(session))
      )
        throw apiError(409, 'DIRECT_DUPLICATE');
      if (
        (await this.invitations
          .countDocuments({ projectId, status: 'Pending' })
          .session(session)) >= (await this.limits()).projectPendingInvitations
      )
        throw apiError(409, 'DIRECT_LIMIT');
      if (
        input.proposedBudget &&
        project.budget &&
        input.proposedBudget.currency !== project.budget.currency
      )
        throw apiError(400, 'DIRECT_INVALID');
      await this.catalogs.updateOne(
        { _id: catalog._id },
        { $inc: { revision: 1 } },
        { session },
      );
      const now = new Date();
      const row: DirectInvitation = {
        matchingExposureId: input.matchingExposureId,
        _id: randomUUID(),
        projectId,
        ownerId: user.id,
        type: input.type,
        targetId:
          input.type === 'Individual'
            ? input.targetId.toLowerCase()
            : input.targetId,
        actorKey,
        message: input.message,
        proposedBudget: input.proposedBudget,
        estimatedDuration: input.estimatedDuration,
        status: 'Pending',
        createdAt: now,
        expiresAt: new Date(
          +now + (await this.limits()).invitationDays * 86400000,
        ),
        revision: 0,
      };
      await this.invitations.create([row], { session });
      await this.notify(
        row,
        'received',
        [target.recipientId],
        {
          en: `${user.fullName} invited ${target.name} to ${project.title}`,
          ar: `دعا ${user.fullName} ${target.name} إلى مشروع ${project.title}`,
        },
        true,
        session,
      );
      return {
        code: 'DIRECT_SENT',
        message: messages.DIRECT_SENT,
        invitation: this.dto(row, project.title, true),
      };
    }, 'DIRECT_DUPLICATE');
  }
  private dto(row: DirectInvitation, title: string, canRespond: boolean) {
    return {
      id: row._id,
      projectId: row.projectId,
      project: { id: row.projectId, title, path: `/projects/${row.projectId}` },
      type: row.type,
      targetId: row.targetId,
      message: row.message,
      proposedBudget: row.proposedBudget,
      estimatedDuration: row.estimatedDuration,
      status: row.status,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      respondedAt: row.respondedAt,
      reason: row.reason,
      conversationId: row.conversationId,
      canRespond:
        canRespond && row.status === 'Pending' && +row.expiresAt > Date.now(),
    };
  }
  async list(
    user: IdentityUser,
    input: { status: string; page: number },
    projectId?: string,
  ) {
    await this.reconcile(projectId);
    const led = await this.teams
      .find({ live: true, members: user.id })
      .select('_id leaderId')
      .lean();
    let scope: Record<string, unknown>;
    if (projectId) {
      const { catalog } = await this.applications.locate(projectId);
      if (catalog._id !== user.id)
        throw apiError(403, 'APPLICATION_OWNER_ONLY');
      scope = { projectId, ownerId: user.id };
    } else
      scope = {
        $or: [
          { type: 'Individual', targetId: user.id },
          { type: 'Team', targetId: { $in: led.map((t) => t._id) } },
        ],
      };
    const query: Record<string, unknown> = {
      ...scope,
      ...(input.status === 'All' ? {} : { status: input.status }),
    };
    const total = await this.invitations.countDocuments(query),
      pending = await this.invitations.countDocuments({
        ...scope,
        status: 'Pending',
      });
    const rows = await this.invitations
      .find(query)
      .sort({ createdAt: -1, _id: 1 })
      .skip((input.page - 1) * 10)
      .limit(10)
      .lean();
    const items = [];
    for (const row of rows) {
      let title = 'Project unavailable';
      try {
        title = (await this.applications.locate(row.projectId)).project.title;
      } catch {}
      const client = await this.users
        .findById(row.ownerId)
        .select('fullName clientProfile')
        .lean();
      items.push({
        ...this.dto(
          row,
          title,
          user.status === UserStatus.Active &&
            (row.type === 'Individual'
              ? row.targetId === user.id
              : led.some(
                  (t) => t._id === row.targetId && t.leaderId === user.id,
                )),
        ),
        client: {
          displayName:
            client?.clientProfile?.companyName ||
            client?.fullName ||
            'Deleted Client',
        },
      });
    }
    return { items, total, pending, page: input.page, pageSize: 10 };
  }
  async detail(user: IdentityUser, id: string) {
    const initial = await this.invitations.findById(id).lean();
    if (!initial) throw apiError(404, 'DIRECT_UNAVAILABLE');
    await this.reconcile(initial.projectId);
    const row = (await this.invitations.findById(id).lean())!;
    const team =
      row.type === 'Team'
        ? await this.teams.findOne({ _id: row.targetId, live: true }).lean()
        : null;
    if (
      row.ownerId !== user.id &&
      !(row.type === 'Individual'
        ? row.targetId === user.id
        : team?.members.includes(user.id))
    )
      throw apiError(404, 'DIRECT_UNAVAILABLE');
    const { project } = await this.applications
      .locate(row.projectId)
      .catch(() => ({ project: undefined }));
    const members = [];
    if (team)
      for (const id of team.members) {
        const state = await this.applications.availability(id);
        members.push({
          id,
          fullName: state.user?.fullName ?? 'Unavailable',
          runningProjects: state.running,
          canParticipate:
            !!state.user &&
            state.running < (await this.limits()).developerRunningProjects,
        });
      }
    const client = await this.users
      .findById(row.ownerId)
      .select('fullName clientProfile')
      .lean();
    return {
      invitation: {
        ...this.dto(
          row,
          project?.title ?? 'Project unavailable',
          user.status === UserStatus.Active &&
            (row.type === 'Individual'
              ? row.targetId === user.id
              : team?.leaderId === user.id) &&
            project?.status === 'Open',
        ),
        client: {
          displayName:
            client?.clientProfile?.companyName ||
            client?.fullName ||
            'Deleted Client',
        },
        team: team ? { id: team._id, name: team.name } : undefined,
      },
      members,
    };
  }
  async options(
    user: IdentityUser,
    target: { type: 'Individual' | 'Team'; targetId: string },
  ) {
    this.active(user, UserRole.Client);
    await this.target(target.type, target.targetId);
    const catalog = await this.catalogs.findById(user.id).lean(),
      items = [];
    for (const p of catalog?.projects ?? []) {
      if (
        p.status !== 'Open' ||
        (p.engagementType !== 'Either' && p.engagementType !== target.type)
      )
        continue;
      await this.reconcile(p.id);
      const actorKey = `${target.type}:${target.targetId.toLowerCase()}`;
      const duplicate =
        !!(await this.invitations.exists({
          projectId: p.id,
          actorKey,
          status: 'Pending',
        })) ||
        !!(await this.applications.applications.exists({
          projectId: p.id,
          actorKey,
          status: { $in: ['Pending', 'Accepted'] },
        }));
      const full =
        (await this.invitations.countDocuments({
          projectId: p.id,
          status: 'Pending',
        })) >= (await this.limits()).projectPendingInvitations;
      items.push({
        id: p.id,
        title: p.title,
        canInvite: !duplicate && !full,
        reason: duplicate
          ? 'DIRECT_DUPLICATE'
          : full
            ? 'DIRECT_LIMIT'
            : undefined,
        currency: p.budget?.currency,
      });
    }
    return { items };
  }
  async respond(user: IdentityUser, id: string, input: DirectResponse) {
    this.active(user, UserRole.Developer);
    const initial = await this.invitations.findById(id).lean();
    if (!initial) throw apiError(404, 'DIRECT_UNAVAILABLE');
    await this.reconcile(initial.projectId);
    return this.applications.transactions.run(async (session) => {
      await this.applications.touchUser(user.id, UserRole.Developer, session);
      const row = await this.invitations.findById(id).session(session).lean();
      if (!row) throw apiError(404, 'DIRECT_UNAVAILABLE');
      const team =
        row.type === 'Team'
          ? await this.teams
              .findOne({ _id: row.targetId, live: true })
              .session(session)
              .lean()
          : null;
      if (
        row.type === 'Individual'
          ? row.targetId !== user.id
          : team?.leaderId !== user.id
      )
        throw apiError(403, 'TEAM_LEAD_ONLY');
      if (row.status !== 'Pending' || +row.expiresAt <= Date.now())
        throw apiError(409, 'DIRECT_DECIDED');
      const { catalog, project } = await this.applications.locate(
        row.projectId,
        session,
      );
      if (project.status !== 'Open' || catalog.ownerDeleted)
        throw apiError(409, 'APPLICATION_PROJECT_UNAVAILABLE');
      if (team)
        await this.teams.updateOne(
          { _id: team._id },
          { $inc: { revision: 1 } },
          { session },
        );
      await this.applications.touchUser(row.ownerId, UserRole.Client, session);
      let conversationId: string | undefined;
      const now = new Date();
      if (input.response === 'Accept') {
        await this.target(row.type, row.targetId, session);
        const participants =
          row.type === 'Individual' ? [row.targetId] : input.participantIds;
        if (
          !participants ||
          participants.length < (row.type === 'Team' ? 2 : 1) ||
          participants.some((id) => team && !team.members.includes(id))
        )
          throw apiError(400, 'APPLICATION_PARTICIPANTS_INVALID');
        const application: Application = {
          _id: row._id,
          projectId: row.projectId,
          projectRevisionAtSubmission: project.revision,
          ownerId: row.ownerId,
          type: row.type,
          actorKey: row.actorKey,
          developerId: row.type === 'Individual' ? row.targetId : undefined,
          teamId: row.type === 'Team' ? row.targetId : undefined,
          submittedBy: user.id,
          participantIds: participants,
          originalParticipantIds: participants,
          coverMessage: row.message,
          status: 'Pending',
          history: [],
          createdAt: row.createdAt,
          statusChangedAt: now,
          revision: 0,
        };
        const result = await this.applications.startProject(
          application,
          session,
          '',
          row._id,
        );
        conversationId = result.conversationId;
        await this.notify(
          row,
          'accepted',
          participants,
          {
            en: `Your team accepted the invitation to ${project.title}`,
            ar: `قبل فريقك الدعوة إلى ${project.title}`,
          },
          false,
          session,
        );
      } else
        await this.catalogs.updateOne(
          { _id: catalog._id },
          { $inc: { revision: 1 } },
          { session },
        );
      const changed = await this.invitations.updateOne(
        { _id: id, status: 'Pending', revision: row.revision },
        {
          $set: {
            status: input.response === 'Accept' ? 'Accepted' : 'Declined',
            respondedAt: now,
            ...(input.response === 'Decline'
              ? { reason: input.reason }
              : { conversationId }),
          },
          $inc: { revision: 1 },
        },
        { session },
      );
      if (!changed.modifiedCount) throw apiError(409, 'DIRECT_DECIDED');
      await this.notify(
        row,
        input.response.toLowerCase(),
        [row.ownerId],
        {
          en: `${user.fullName} ${input.response === 'Accept' ? 'accepted' : 'declined'} your invitation to ${project.title}`,
          ar: `${input.response === 'Accept' ? 'قبل' : 'رفض'} ${user.fullName} دعوتك إلى ${project.title}`,
        },
        true,
        session,
      );
      return {
        code:
          input.response === 'Accept' ? 'DIRECT_ACCEPTED' : 'DIRECT_DECLINED',
        message:
          input.response === 'Accept'
            ? messages.DIRECT_ACCEPTED
            : messages.DIRECT_DECLINED,
        invitationId: id,
        projectId: row.projectId,
        conversationId,
      };
    }, 'APPLICATION_PROJECT_UNAVAILABLE');
  }
  async expireProject(
    projectId: string,
    selected?: string,
    session?: ClientSession,
  ): Promise<void> {
    if (!session)
      return this.applications.transactions.run((s) =>
        this.expireProject(projectId, selected, s),
      );
    const rows = await this.invitations
      .find({
        projectId,
        status: 'Pending',
        ...(selected ? { _id: { $ne: selected } } : {}),
      })
      .session(session)
      .lean();
    for (const row of rows) {
      await this.expire(row, session);
    }
  }
  private async expire(row: DirectInvitation, session: ClientSession) {
    const changed = await this.invitations.updateOne(
      { _id: row._id, status: 'Pending' },
      {
        $set: { status: 'Expired', respondedAt: new Date() },
        $inc: { revision: 1 },
      },
      { session },
    );
    if (!changed.modifiedCount) return;
    const recipient =
      row.type === 'Individual'
        ? row.targetId
        : (await this.teams.findById(row.targetId).session(session).lean())
            ?.leaderId;
    if (recipient)
      await this.notify(
        row,
        'expired',
        [recipient],
        {
          en: 'The project invitation is no longer available',
          ar: 'لم تعد دعوة المشروع متاحة',
        },
        false,
        session,
      );
  }
  async reconcile(projectId?: string) {
    const rows = this.invitations
      .find({ status: 'Pending', ...(projectId ? { projectId } : {}) })
      .lean()
      .cursor();
    for await (const row of rows) {
      let invalid = +row.expiresAt <= Date.now();
      try {
        const { project, catalog } = await this.applications.locate(
          row.projectId,
        );
        if (project.status !== 'Open' || catalog.ownerDeleted) invalid = true;
        const exists =
          row.type === 'Individual'
            ? await this.users.exists({ _id: row.targetId })
            : await this.teams.exists({ _id: row.targetId, live: true });
        if (!exists) invalid = true;
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'getStatus' in error &&
          (error as { getStatus(): number }).getStatus() === 404
        )
          invalid = true;
        else throw error;
      }
      if (invalid)
        await this.applications.transactions.run(async (session) => {
          await this.expire(row, session);
        });
    }
  }
}
