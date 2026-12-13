import { GovernanceService } from '../governance/governance.service.js';
import { assertMatchAttribution } from '../matching/match-attribution.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional as OptionalLimit } from '@nestjs/common';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { Interval } from '@nestjs/schedule';
import {
  APPLICATION_MODEL,
  CONVERSATION_MODEL,
  APPLICATION_STATUSES,
  type Application,
  type ApplicationStatus,
  type ProjectConversation,
} from './application.schema.js';
import type {
  ApplicationInput,
  TeamApplicationInput,
  ApplicationListInput,
} from './application.schemas.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import {
  TEAM_MODEL,
  type Team,
  type TeamDomainEvent,
} from '../teams/team.schema.js';
import {
  PROJECT_CATALOG_MODEL,
  type ProjectCatalog,
  type Project,
  type ProjectEvent,
} from '../projects/project.schema.js';
import { ProjectIntegrationService } from '../projects/project-integration.service.js';
import { TeamIntegrationService } from '../teams/team-integration.service.js';
import { TransactionService } from '../activity/transaction.service.js';
import { ActivityService } from '../activity/activity.service.js';
import { ClientsService } from '../profiles/clients.service.js';
import { S3Service } from '../storage/s3.service.js';
import { apiError, messages } from '../common/api-messages.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
import {
  APPLICATION_CLEANUP_MODEL,
  type ApplicationCleanup,
} from './application.schema.js';
@Injectable()
export class ApplicationsService {
  private logger = new Logger(ApplicationsService.name);
  private running?: Promise<void>;
  constructor(
    @InjectModel(APPLICATION_CLEANUP_MODEL)
    private cleanups: Model<ApplicationCleanup>,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
    @InjectModel(APPLICATION_MODEL) readonly applications: Model<Application>,
    @InjectModel(CONVERSATION_MODEL)
    readonly conversations: Model<ProjectConversation>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectModel(TEAM_MODEL) private teams: Model<Team>,
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @Inject(TransactionService) readonly transactions: TransactionService,
    @Inject(ActivityService) private activity: ActivityService,
    @Inject(ProjectIntegrationService)
    private projects: ProjectIntegrationService,
    @Inject(TeamIntegrationService) private teamEvents: TeamIntegrationService,
    @Inject(ClientsService) private clients: ClientsService,
    @Inject(S3Service) private s3: S3Service,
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
    await this.applications.init();
    // The original unique applicationId index was nonsparse. Invitations have no
    // applicationId; migrate only this index's options without changing records.
    const indexes = await this.conversations.collection
      .listIndexes()
      .toArray()
      .catch((error: { code?: number }) => {
        if (error.code === 26) return [];
        throw error;
      });
    const legacy = indexes.find(
      (index) => index.name === 'applicationId_1' && !index.sparse,
    );
    if (legacy)
      await this.conversations.collection.dropIndex('applicationId_1');
    await this.conversations.createIndexes();
    await this.conversations.init();
    this.projects.register({
      name: 'applications-v1',
      handlesApplicationNotifications: true,
      applications: (p, v) => this.summary(p, v),
      handle: (e) => this.projectEvent(e),
    });
    this.teamEvents.register({
      name: 'applications-v1',
      handle: (e) => this.teamEvent(e),
    });
    this.activity.validate('application-*', async (task) => {
      const application = await this.applications
        .findById(task.applicationId)
        .lean()
        .exec();
      const user = await this.users
        .findById(task.userId)
        .select('role')
        .lean()
        .exec();
      if (!application || !user) return false;
      if (
        task.kind === 'application-auto-withdrawn' &&
        application.teamId &&
        (await this.teams.exists({
          _id: application.teamId,
          leaderId: task.userId,
        }))
      )
        return true;
      return this.canRead(application, { id: task.userId, role: user.role });
    });
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async (user) => {
        await this.cleanups
          .updateOne(
            { _id: user.id },
            { $set: { createdAt: new Date() } },
            { upsert: true },
          )
          .exec();
      },
      afterDeleted: async (user) => {
        await this.cleanupUser(user.id);
        return true;
      },
    });
  }
  @Interval(30000)
  tick() {
    if (!this.running)
      this.running = this.reconcile()
        .then(() => this.drainCleanup())
        .catch(() => this.logger.warn('Application reconciliation will retry.'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async beforeApplicationShutdown() {
    await this.running;
  }
  private async drainCleanup() {
    const jobs = await this.cleanups.find({}).lean().exec();
    for (const job of jobs) {
      if (!(await this.users.exists({ _id: job._id })))
        await this.cleanupUser(job._id);
      else if (+new Date(job.createdAt) < Date.now() - 86400000)
        await this.cleanups.deleteOne({ _id: job._id }).exec();
    }
  }
  private async cleanupUser(id: string) {
    const rows = await this.applications
      .find({
        $or: [
          { developerId: id },
          { submittedBy: id },
          { participantIds: id },
          { originalParticipantIds: id },
          { ownerId: id },
        ],
      })
      .select('_id')
      .lean()
      .exec();
    for (const row of rows) {
      await this.reconcileOne(row._id);
      await this.transactions.run(async (session) => {
        const current = await this.applications
          .findById(row._id)
          .session(session)
          .lean()
          .exec();
        if (!current) return;
        await this.applications
          .updateOne(
            { _id: row._id },
            {
              $set: {
                participantIds: current.participantIds.filter((v) => v !== id),
                originalParticipantIds: current.originalParticipantIds.filter(
                  (v) => v !== id,
                ),
                ...(current.submittedBy === id
                  ? { submittedBy: '[deleted]' }
                  : {}),
                ...(current.developerId === id
                  ? {
                      coverMessage: '[deleted]',
                      actorKey: `Deleted:${current._id}`,
                    }
                  : {}),
              },
              ...(current.developerId === id
                ? {
                    $unset: { developerId: '', reason: '', proposedBudget: '' },
                  }
                : {}),
              $inc: { revision: 1 },
            },
            { session },
          )
          .exec();
      });
    }
    await this.conversations
      .updateMany(
        { $or: [{ participantIds: id }, { originalParticipantIds: id }] },
        { $pull: { participantIds: id, originalParticipantIds: id } },
      )
      .exec();
    await this.cleanups.deleteOne({ _id: id }).exec();
  }
  private developer(user: IdentityUser, complete = false) {
    if (
      user.role !== UserRole.Developer ||
      user.accountType !== 'User' ||
      user.status !== UserStatus.Active
    )
      throw apiError(403, 'APPLICATION_DEVELOPER_ONLY');
    if (complete && !user.profileComplete)
      throw apiError(403, 'APPLICATION_PROFILE_REQUIRED', {
        nextAction: '/developers/me/profile',
      });
  }
  private client(user: IdentityUser) {
    if (
      user.role !== UserRole.Client ||
      user.accountType !== 'User' ||
      user.status !== UserStatus.Active
    )
      throw apiError(403, 'APPLICATION_OWNER_ONLY');
  }
  async touchUser(
    id: string,
    role: UserRole,
    session: ClientSession,
    complete = false,
  ) {
    const changed = await this.users
      .updateOne(
        {
          _id: id,
          role,
          status: UserStatus.Active,
          accountType: 'User',
          ...(complete ? { profileComplete: true } : {}),
          $or: [
            { 'teamLease.until': { $exists: false } },
            { 'teamLease.until': { $lte: new Date() } },
          ],
        },
        { $inc: { profileRevision: 1 } },
        { session },
      )
      .exec();
    if (!changed.modifiedCount)
      throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
  }
  async locate(id: string, session?: ClientSession) {
    const catalog = await this.catalogs
      .findOne({ 'projects.id': id })
      .session(session ?? null)
      .lean()
      .exec();
    const project = catalog?.projects.find((p) => p.id === id);
    if (!catalog || !project) throw apiError(404, 'PAGE_UNAVAILABLE');
    return { catalog, project };
  }
  async runningCount(id: string, session?: ClientSession) {
    const rows = await this.catalogs
      .aggregate<{ total: number }>([
        { $unwind: '$projects' },
        {
          $match: {
            'projects.status': 'In Progress',
            $or: [
              { 'projects.activeParticipantIds': id },
              { 'projects.historicalParticipantIds': id },
              { 'projects.assignedDeveloperId': id },
            ],
          },
        },
        { $count: 'total' },
      ])
      .session(session ?? null)
      .exec();
    return rows[0]?.total ?? 0;
  }
  async availability(id: string, session?: ClientSession) {
    const user = Types.ObjectId.isValid(id)
      ? await this.users
          .findOne({
            _id: id,
            status: UserStatus.Active,
            role: UserRole.Developer,
            accountType: 'User',
            profileComplete: true,
          })
          .select('fullName developerProfile')
          .session(session ?? null)
          .lean()
          .exec()
      : null;
    return { user, running: await this.runningCount(id, session) };
  }
  open(project: Project, type: 'Individual' | 'Team') {
    if (project.status !== 'Open')
      throw apiError(409, 'APPLICATION_PROJECT_UNAVAILABLE');
    if (project.engagementType !== 'Either' && project.engagementType !== type)
      throw apiError(409, 'APPLICATION_ENGAGEMENT_MISMATCH');
  }
  private async duplicate(
    projectId: string,
    actorKey: string,
    session?: ClientSession,
  ) {
    const rows = await this.applications
      .find({
        projectId,
        actorKey,
        status: { $in: ['Pending', 'Accepted', 'Rejected'] },
      })
      .select('status')
      .session(session ?? null)
      .lean()
      .exec();
    if (rows.some((a) => a.status === 'Rejected'))
      throw apiError(409, 'APPLICATION_REJECTED_BEFORE');
    if (rows.length) throw apiError(409, 'APPLICATION_ALREADY_SUBMITTED');
  }
  private async pending(actorKey: string, session?: ClientSession) {
    return this.applications
      .countDocuments({ actorKey, status: 'Pending' })
      .session(session ?? null)
      .exec();
  }
  async notify(
    application: Application,
    operation: string,
    recipients: string[],
    text: { en: string; ar: string },
    emailIds: string[],
    session: ClientSession,
  ) {
    for (const id of new Set(recipients))
      if (Types.ObjectId.isValid(id))
        await this.activity.add(
          {
            _id: `${operation}:${application._id}:${id}`,
            userId: id,
            kind: `application-${operation}`,
            projectId: application.projectId,
            applicationId: application._id,
            message: text,
            link:
              id === application.ownerId
                ? `/projects/${application.projectId}/applications/${application._id}`
                : `/applications/${application._id}`,
            email:
              emailIds.includes(id) ||
              (operation === 'withdrawn' && id === application.ownerId) ||
              (['rejected', 'accepted'].includes(operation) &&
                id !== application.ownerId),
            preference: 'applicationEmails',
          },
          session,
        );
  }
  private async team(id: string, user: IdentityUser, session?: ClientSession) {
    const team = await this.teams
      .findOne({ _id: id, live: true })
      .session(session ?? null)
      .lean()
      .exec();
    if (!team || team.leaderId !== user.id)
      throw apiError(403, 'TEAM_LEAD_ONLY');
    if (team.status !== 'Active') throw apiError(409, 'TEAM_INACTIVE');
    return team;
  }
  async eligibility(user: IdentityUser, projectId: string) {
    this.developer(user, true);
    const ledIds = (
      await this.teams
        .find({ live: true, leaderId: user.id })
        .select('_id')
        .lean()
        .exec()
    ).map((t) => t._id);
    await this.reconcile({
      $or: [{ actorKey: `Individual:${user.id}` }, { teamId: { $in: ledIds } }],
    });
    const { project } = await this.locate(projectId);
    if (project.status !== 'Open')
      throw apiError(409, 'APPLICATION_PROJECT_UNAVAILABLE');
    const current = await this.availability(user.id),
      individualPending = await this.pending(`Individual:${user.id}`),
      rows = await this.teams
        .find({ live: true, status: 'Active', leaderId: user.id })
        .lean()
        .exec();
    const teams = [];
    for (const team of rows) {
      const pending = await this.pending(`Team:${team._id}`);
      let blocked: string | undefined;
      try {
        await this.duplicate(projectId, `Team:${team._id}`);
      } catch (error) {
        blocked = (error as { getResponse(): { code: string } }).getResponse()
          .code;
      }
      const members = [];
      for (const id of team.members) {
        const { user: member, running } = await this.availability(id);
        members.push({
          id,
          fullName: member?.fullName ?? 'Unavailable Developer',
          photoUrl: member?.developerProfile?.photo
            ? this.s3.getPublicUrl(member.developerProfile.photo.key)
            : null,
          runningProjects: running,
          available:
            Boolean(member) &&
            running < (await this.limits()).developerRunningProjects,
          selected:
            Boolean(member) &&
            running < (await this.limits()).developerRunningProjects,
        });
      }
      teams.push({
        id: team._id,
        name: team.name,
        pending,
        pendingLimit: (await this.limits()).teamPendingApplications,
        members,
        canApply:
          pending < (await this.limits()).teamPendingApplications &&
          !blocked &&
          members.filter((v) => v.available).length >= 2 &&
          (project.engagementType === 'Team' ||
            project.engagementType === 'Either'),
        ...(blocked ? { blockedCode: blocked } : {}),
      });
    }
    let individualBlocked: string | undefined;
    try {
      await this.duplicate(projectId, `Individual:${user.id}`);
    } catch (error) {
      individualBlocked = (
        error as { getResponse(): { code: string } }
      ).getResponse().code;
    }
    return {
      project: { id: project.id, title: project.title },
      individual: {
        canApply:
          Boolean(current.user) &&
          current.running < (await this.limits()).developerRunningProjects &&
          individualPending <
            (await this.limits()).individualPendingApplications &&
          !individualBlocked &&
          (project.engagementType === 'Individual' ||
            project.engagementType === 'Either'),
        pending: individualPending,
        pendingLimit: (await this.limits()).individualPendingApplications,
        runningProjects: current.running,
        runningLimit: (await this.limits()).developerRunningProjects,
        ...(individualBlocked ? { blockedCode: individualBlocked } : {}),
      },
      teams,
      defaultTeamId:
        teams.filter((v) => v.canApply).length === 1
          ? teams.find((v) => v.canApply)!.id
          : null,
    };
  }
  async submit(
    user: IdentityUser,
    projectId: string,
    input: ApplicationInput | TeamApplicationInput,
  ) {
    this.developer(user, true);
    const type = 'teamId' in input ? 'Team' : 'Individual',
      actorKey = `${type}:${'teamId' in input ? input.teamId : user.id}`;
    await this.reconcile({ actorKey });
    if (input.matchingExposureId)
      await assertMatchAttribution(
        this.transactions.connection.db!,
        user.id,
        input.matchingExposureId,
        'teamId' in input
          ? `team:${input.teamId}:projects`
          : `user:${user.id}:projects`,
        projectId,
        'Project',
      );
    return this.transactions.run(async (session) => {
      await this.touchUser(user.id, UserRole.Developer, session, true);
      const { catalog, project } = await this.locate(projectId, session);
      this.open(project, type);
      await this.touchUser(catalog._id, UserRole.Client, session);
      if (catalog.ownerDeleted)
        throw apiError(409, 'APPLICATION_PROJECT_UNAVAILABLE');
      let participants = [user.id],
        team: Team | null = null;
      if ('teamId' in input) {
        team = await this.team(input.teamId, user, session);
        participants = input.participantIds;
        if (participants.some((id) => !team!.members.includes(id)))
          throw apiError(400, 'APPLICATION_PARTICIPANTS_INVALID');
        await this.teams
          .updateOne(
            { _id: team._id, revision: team.revision },
            { $inc: { revision: 1 } },
            { session },
          )
          .exec();
      }
      await this.duplicate(projectId, actorKey, session);
      if (
        (await this.pending(actorKey, session)) >=
        (type === 'Team'
          ? (await this.limits()).teamPendingApplications
          : (await this.limits()).individualPendingApplications)
      )
        throw apiError(
          409,
          type === 'Team'
            ? 'APPLICATION_TEAM_PENDING_LIMIT'
            : 'APPLICATION_PENDING_LIMIT',
        );
      for (const id of [...participants].sort()) {
        if (id !== user.id)
          await this.touchUser(id, UserRole.Developer, session, true);
        const state = await this.availability(id, session);
        if (!state.user)
          throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
        if (state.running >= (await this.limits()).developerRunningProjects)
          throw apiError(409, 'APPLICATION_RUNNING_LIMIT', {
            limit: (await this.limits()).developerRunningProjects,
          });
      }
      const now = new Date(),
        application: Application = {
          matchingExposureId: input.matchingExposureId,
          _id: randomUUID(),
          projectId,
          projectRevisionAtSubmission: project.revision,
          ownerId: catalog._id,
          type,
          actorKey,
          ...(team ? { teamId: team._id } : { developerId: user.id }),
          submittedBy: user.id,
          participantIds: participants,
          originalParticipantIds: participants,
          coverMessage: input.coverMessage,
          proposedBudget: input.proposedBudget,
          estimatedDuration: input.estimatedDuration,
          status: 'Pending',
          history: [{ status: 'Pending', at: now }],
          createdAt: now,
          statusChangedAt: now,
          revision: 0,
        };
      await this.catalogs
        .updateOne(
          {
            _id: catalog._id,
            revision: catalog.revision,
            'projects.id': projectId,
          },
          {
            $set: {
              'projects.$.firstApplicationAt':
                project.firstApplicationAt ?? now,
            },
            $inc: { revision: 1, 'projects.$.revision': 1 },
          },
          { session },
        )
        .exec();
      await this.applications.create([application], { session });
      const actor = team?.name ?? user.fullName;
      await this.notify(
        application,
        'submitted',
        [catalog._id],
        {
          en: `${actor} applied to your project ${project.title}`,
          ar: `تقدّم ${actor} إلى مشروعك ${project.title}`,
        },
        [catalog._id],
        session,
      );
      if (team)
        await this.notify(
          application,
          'team-submitted',
          participants.filter((id) => id !== user.id),
          {
            en: `${team.name} applied to ${project.title} and you are part of the application`,
            ar: `تقدّم فريق ${team.name} إلى ${project.title} وأنت ضمن الطلب`,
          },
          [],
          session,
        );
      return {
        code: 'APPLICATION_SUBMITTED',
        message: messages.APPLICATION_SUBMITTED,
        application: await this.view(application, user, session),
      };
    });
  }
  async change(
    application: Application,
    status: ApplicationStatus,
    reason: string | undefined,
    session: ClientSession,
    extra: Record<string, unknown> = {},
  ) {
    const at = new Date();
    const result = await this.applications
      .updateOne(
        {
          _id: application._id,
          status: 'Pending',
          revision: application.revision,
        },
        {
          $set: {
            status,
            statusChangedAt: at,
            ...(reason ? { reason } : {}),
            ...extra,
          },
          $push: { history: { status, at, ...(reason ? { reason } : {}) } },
          $inc: { revision: 1 },
        },
        { session },
      )
      .exec();
    if (!result.modifiedCount) throw apiError(409, 'APPLICATION_DECIDED');
  }
  async withdraw(user: IdentityUser, id: string, reason: string) {
    this.developer(user);
    await this.reconcileOne(id);
    return this.transactions.run(async (session) => {
      await this.touchUser(user.id, UserRole.Developer, session);
      const application = await this.applications
        .findById(id)
        .session(session)
        .lean()
        .exec();
      if (!application) throw apiError(404, 'APPLICATION_UNAVAILABLE');
      if (application.type === 'Individual') {
        if (application.developerId !== user.id)
          throw apiError(404, 'APPLICATION_UNAVAILABLE');
      } else {
        const team = await this.team(application.teamId!, user, session);
        await this.teams
          .updateOne({ _id: team._id }, { $inc: { revision: 1 } }, { session })
          .exec();
      }
      if (application.status !== 'Pending')
        throw apiError(409, 'APPLICATION_DECIDED');
      await this.change(application, 'Withdrawn', reason, session);
      const { catalog, project } = await this.locate(
        application.projectId,
        session,
      );
      await this.catalogs
        .updateOne({ _id: catalog._id }, { $inc: { revision: 1 } }, { session })
        .exec();
      await this.notify(
        application,
        'withdrawn',
        [
          application.ownerId,
          ...(application.type === 'Team' ? application.participantIds : []),
        ],
        {
          en: `The application for ${project.title} was withdrawn`,
          ar: `تم سحب الطلب على ${project.title}`,
        },
        [],
        session,
      );
      return {
        code: 'APPLICATION_WITHDRAWN',
        message: messages.APPLICATION_WITHDRAWN,
        applicationId: id,
      };
    });
  }
  async reject(user: IdentityUser, id: string, reason: string) {
    this.client(user);
    await this.reconcileOne(id);
    return this.transactions.run(async (session) => {
      await this.touchUser(user.id, UserRole.Client, session);
      const row = await this.applications
        .findById(id)
        .session(session)
        .lean()
        .exec();
      if (!row) throw apiError(404, 'APPLICATION_UNAVAILABLE');
      if (row.ownerId !== user.id)
        throw apiError(403, 'APPLICATION_OWNER_ONLY');
      const { catalog, project } = await this.locate(row.projectId, session);
      if (row.status !== 'Pending' || project.status !== 'Open')
        throw apiError(409, 'APPLICATION_DECIDED');
      await this.catalogs.updateOne(
        { _id: catalog._id },
        { $inc: { revision: 1 } },
        { session },
      );
      await this.change(row, 'Rejected', reason, session);
      await this.notify(
        row,
        'rejected',
        await this.recipients(row, session),
        {
          en: 'Your application for ' + project.title + ' was not selected',
          ar: 'لم يتم اختيار طلبك على مشروع ' + project.title,
        },
        [],
        session,
      );
      return {
        code: 'APPLICATION_REJECTED',
        message: messages.APPLICATION_REJECTED,
        applicationId: id,
      };
    });
  }
  async accept(user: IdentityUser, id: string, message: string) {
    this.client(user);
    const candidate = await this.applications
      .findById(id)
      .select('projectId ownerId')
      .lean()
      .exec();
    if (!candidate) throw apiError(404, 'APPLICATION_UNAVAILABLE');
    if (candidate.ownerId !== user.id)
      throw apiError(403, 'APPLICATION_OWNER_ONLY');
    await this.reconcile({ projectId: candidate.projectId });
    return this.transactions.run(async (session) => {
      await this.touchUser(user.id, UserRole.Client, session);
      const application = await this.applications
        .findById(id)
        .session(session)
        .lean()
        .exec();
      if (!application) throw apiError(404, 'APPLICATION_UNAVAILABLE');
      if (application.ownerId !== user.id)
        throw apiError(403, 'APPLICATION_OWNER_ONLY');
      const { project } = await this.locate(application.projectId, session);
      if (project.status !== 'Open')
        throw apiError(409, 'APPLICATION_PROJECT_UNAVAILABLE');
      if (application.status !== 'Pending')
        throw apiError(409, 'APPLICATION_DECIDED');
      return this.startProject(application, session, message);
    });
  }
  private assignmentHandlers: ((
    projectId: string,
    invitationId: string | undefined,
    session: ClientSession,
  ) => Promise<void>)[] = [];
  onAssigned(
    handler: (
      projectId: string,
      invitationId: string | undefined,
      session: ClientSession,
    ) => Promise<void>,
  ) {
    this.assignmentHandlers.push(handler);
  }
  async startProject(
    application: Application,
    session: ClientSession,
    message = '',
    invitationId?: string,
  ) {
    const id = application._id,
      user = { id: application.ownerId };
    const { catalog, project } = await this.locate(
      application.projectId,
      session,
    );
    this.open(project, application.type);
    let team: Team | null = null;
    if (application.teamId) {
      team = await this.teams
        .findOne({ _id: application.teamId, live: true, status: 'Active' })
        .session(session)
        .lean()
        .exec();
      if (
        !team ||
        application.participantIds.length < 2 ||
        application.participantIds.some((id) => !team!.members.includes(id))
      )
        throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
      if (!application.participantIds.includes(team.leaderId))
        await this.touchUser(team.leaderId, UserRole.Developer, session);
    }
    for (const id of [...application.participantIds].sort()) {
      await this.touchUser(id, UserRole.Developer, session, true);
      const state = await this.availability(id, session);
      if (
        !state.user ||
        state.running >= (await this.limits()).developerRunningProjects
      )
        throw apiError(409, 'APPLICATION_APPLICANT_UNAVAILABLE');
    }
    const conversationId = randomUUID(),
      now = new Date();
    const updated: Project = {
      ...project,
      status: 'In Progress',
      assignedDeveloperId: application.developerId,
      assignedTeamId: application.teamId,
      activeParticipantIds: application.participantIds,
      historicalParticipantIds: application.participantIds,
      revision: project.revision + 1,
      updatedAt: now,
    };
    const changed = await this.catalogs
      .updateOne(
        {
          _id: catalog._id,
          revision: catalog.revision,
          projects: {
            $elemMatch: {
              id: project.id,
              status: 'Open',
              revision: project.revision,
            },
          },
        },
        { $set: { 'projects.$': updated }, $inc: { revision: 1 } },
        { session },
      )
      .exec();
    if (!changed.modifiedCount)
      throw apiError(409, 'APPLICATION_PROJECT_UNAVAILABLE');
    if (team)
      await this.teams
        .updateOne(
          { _id: team._id, live: true, revision: team.revision },
          {
            $addToSet: { runningProjectIds: project.id },
            $inc: { revision: 1 },
          },
          { session },
        )
        .exec();
    if (!invitationId)
      await this.change(application, 'Accepted', undefined, session, {
        conversationId,
        acceptedMessage: message,
      });
    const others = await this.applications
      .find({ projectId: project.id, status: 'Pending', _id: { $ne: id } })
      .session(session)
      .lean()
      .exec();
    for (const other of others) {
      await this.change(
        other,
        invitationId && other.actorKey === application.actorKey
          ? 'Withdrawn'
          : 'Rejected',
        messages.APPLICATION_OTHER_SELECTED.en,
        session,
      );
      const recipients = await this.recipients(other, session);
      await this.notify(
        other,
        'not-selected',
        recipients,
        {
          en: `The client selected another applicant for ${project.title}`,
          ar: `اختار العميل متقدمًا آخر لمشروع ${project.title}`,
        },
        [],
        session,
      );
    }
    await this.conversations.create(
      [
        {
          _id: conversationId,
          projectId: project.id,
          ...(invitationId ? { invitationId } : { applicationId: id }),
          teamId: application.teamId,
          clientId: user.id,
          participantIds: application.participantIds,
          originalParticipantIds: application.participantIds,
          readOnly: false,
          createdAt: now,
          ...(message
            ? {
                firstMessage: {
                  senderId: user.id,
                  text: message,
                  createdAt: now,
                },
              }
            : {}),
        },
      ],
      { session },
    );
    for (const handler of this.assignmentHandlers)
      await handler(project.id, invitationId, session);
    const recipients = await this.recipients(application, session);
    if (!invitationId)
      await this.notify(
        application,
        'accepted',
        recipients,
        {
          en: `Your application for ${project.title} was accepted`,
          ar: `تم قبول طلبك على مشروع ${project.title}`,
        },
        [team?.leaderId ?? application.developerId!],
        session,
      );
    return {
      code: 'APPLICATION_ACCEPTED',
      message: messages.APPLICATION_ACCEPTED,
      applicationId: id,
      projectId: project.id,
      conversationId,
    };
  }
  async recipients(application: Application, session?: ClientSession) {
    const team = application.teamId
      ? await this.teams
          .findById(application.teamId)
          .select('leaderId')
          .session(session ?? null)
          .lean()
          .exec()
      : null;
    return [
      ...new Set([
        ...application.participantIds,
        ...(team ? [team.leaderId] : []),
      ]),
    ];
  }
  private async canRead(
    application: Application,
    user: Pick<IdentityUser, 'id' | 'role'>,
    session?: ClientSession,
  ) {
    if (application.ownerId === user.id && user.role === UserRole.Client)
      return true;
    if (user.role !== UserRole.Developer) return false;
    if (application.type === 'Individual')
      return application.developerId === user.id;
    const team = await this.teams
      .findOne({ _id: application.teamId, live: true })
      .select('leaderId members')
      .session(session ?? null)
      .lean()
      .exec();
    return Boolean(
      team?.leaderId === user.id ||
      (team?.members.includes(user.id) &&
        application.participantIds.includes(user.id)) ||
      (application.status === 'Accepted' &&
        application.originalParticipantIds.includes(user.id)),
    );
  }
  private async view(
    application: Application,
    user: IdentityUser,
    session?: ClientSession,
  ) {
    const catalog = await this.catalogs
        .findOne({ 'projects.id': application.projectId })
        .session(session ?? null)
        .lean()
        .exec(),
      project = catalog?.projects.find((p) => p.id === application.projectId);
    const team = application.teamId
      ? await this.teams
          .findOne({ _id: application.teamId, live: true })
          .session(session ?? null)
          .lean()
          .exec()
      : null;
    const ids = application.participantIds.filter((id) =>
      Types.ObjectId.isValid(id),
    );
    const people = await this.users
      .find({
        _id: { $in: ids },
        status: UserStatus.Active,
        accountType: 'User',
        role: UserRole.Developer,
      })
      .select('fullName developerProfile')
      .session(session ?? null)
      .lean()
      .exec();
    const participants = ids.map((id) => {
      const row = people.find((p) => String(p._id) === id),
        p = row?.developerProfile;
      return row
        ? {
            id,
            fullName: row.fullName,
            headline: p?.headline ?? '',
            skills: p?.skills.slice(0, 5) ?? [],
            yearsOfExperience: p?.yearsOfExperience ?? 0,
            path: `/developers/${id}/profile`,
          }
        : { fullName: 'Unavailable Developer', unavailable: true };
    });
    const owner = user.id === application.ownerId,
      active = user.status === UserStatus.Active;
    return {
      id: application._id,
      project: project
        ? {
            id: project.id,
            title: project.title,
            status: project.status,
            path: `/projects/${project.id}`,
          }
        : { title: 'Project unavailable', unavailable: true },
      client: (await this.clients.displayName(application.ownerId)) ?? {
        displayName: 'Deleted Client',
        unavailable: true,
      },
      type: application.type,
      ...(application.teamId
        ? {
            team: team
              ? {
                  id: team._id,
                  name: team.name,
                  path: `/teams/${team._id}/profile`,
                }
              : { name: 'Disbanded Team', unavailable: true },
          }
        : {}),
      participants,
      coverMessage: application.coverMessage,
      ...(application.proposedBudget
        ? { proposedBudget: application.proposedBudget }
        : {}),
      ...(application.estimatedDuration
        ? { estimatedDuration: application.estimatedDuration }
        : {}),
      status: application.status,
      createdAt: application.createdAt,
      statusChangedAt: application.statusChangedAt,
      history: application.history,
      ...(application.reason ? { reason: application.reason } : {}),
      isNew: owner && !application.seenAt,
      actions: {
        withdraw: Boolean(
          project &&
          active &&
          application.status === 'Pending' &&
          (application.developerId === user.id || team?.leaderId === user.id),
        ),
        accept: Boolean(
          owner &&
          active &&
          project?.status === 'Open' &&
          application.status === 'Pending',
        ),
        reject: Boolean(
          owner &&
          active &&
          project?.status === 'Open' &&
          application.status === 'Pending',
        ),
        openProject: Boolean(project),
        openConversation: Boolean(
          application.status === 'Accepted' &&
          application.conversationId &&
          (owner || application.participantIds.includes(user.id)),
        ),
      },
      ...(application.conversationId &&
      (owner || application.participantIds.includes(user.id))
        ? { conversationId: application.conversationId }
        : {}),
    };
  }
  async get(user: IdentityUser, id: string) {
    await this.reconcileOne(id);
    const application = await this.applications.findById(id).lean().exec();
    if (!application || !(await this.canRead(application, user)))
      throw apiError(404, 'APPLICATION_UNAVAILABLE');
    if (application.ownerId === user.id && !application.seenAt)
      await this.applications
        .updateOne(
          { _id: id, ownerId: user.id, seenAt: { $exists: false } },
          { $set: { seenAt: new Date() } },
        )
        .exec();
    const result = await this.view(application, user);
    if (application.ownerId === user.id) result.isNew = false;
    return { application: result };
  }
  async list(
    user: IdentityUser,
    input: ApplicationListInput,
    projectId?: string,
  ) {
    if (projectId) {
      this.client(user);
      const { catalog, project } = await this.locate(projectId);
      if (catalog._id !== user.id)
        throw apiError(403, 'APPLICATION_OWNER_ONLY');
      if (project.status === 'Draft')
        throw apiError(404, 'APPLICATION_UNAVAILABLE');
    } else this.developer(user);
    const ledIds = (
      await this.teams
        .find({ live: true, leaderId: user.id })
        .select('_id')
        .lean()
        .exec()
    ).map((t) => t._id);
    const visibility = projectId
      ? { projectId }
      : {
          $or: [
            { developerId: user.id },
            { participantIds: user.id },
            { originalParticipantIds: user.id },
            { teamId: { $in: ledIds } },
          ],
        };
    await this.reconcile(visibility);
    const cursor = this.applications.find(visibility).lean().cursor();
    const visible: Application[] = [];
    for await (const a of cursor)
      if (projectId || (await this.canRead(a, user))) visible.push(a);
    const counts = Object.fromEntries(
      ['All', ...APPLICATION_STATUSES].map((status) => [
        status,
        visible.filter(
          (a) =>
            (status === 'All' || a.status === status) &&
            (input.type === 'All' || a.type === input.type),
        ).length,
      ]),
    );
    const rows = visible.filter(
      (a) =>
        (input.status === 'All' || a.status === input.status) &&
        (input.type === 'All' || a.type === input.type),
    );
    rows.sort((a, b) => {
      let order = 0;
      if (input.sort.includes('budget')) {
        if (!a.proposedBudget || !b.proposedBudget)
          order = Number(!a.proposedBudget) - Number(!b.proposedBudget);
        else
          order =
            ['USD', 'EGP'].indexOf(a.proposedBudget.currency) -
              ['USD', 'EGP'].indexOf(b.proposedBudget.currency) ||
            (input.sort === 'lowest-budget' ? 1 : -1) *
              (a.proposedBudget.amount - b.proposedBudget.amount);
      } else
        order =
          input.sort === 'status-changed'
            ? +new Date(b.statusChangedAt) - +new Date(a.statusChangedAt)
            : (input.sort === 'oldest' ? 1 : -1) *
              (+new Date(a.createdAt) - +new Date(b.createdAt));
      return order || a._id.localeCompare(b._id);
    });
    const items = [];
    for (const a of rows.slice((input.page - 1) * 10, input.page * 10))
      items.push(await this.view(a, user));
    const led = await this.teams
        .find({ live: true, leaderId: user.id })
        .select('_id name')
        .lean()
        .exec(),
      teamCounters = [];
    for (const t of led)
      teamCounters.push({
        teamId: t._id,
        name: t.name,
        pending: await this.pending(`Team:${t._id}`),
        limit: (await this.limits()).teamPendingApplications,
      });
    return {
      items,
      counts,
      total: rows.length,
      page: input.page,
      limit: 10,
      filters: input,
      counters: {
        individual: {
          pending: await this.pending(`Individual:${user.id}`),
          limit: (await this.limits()).individualPendingApplications,
        },
        teams: teamCounters,
      },
      ...(rows.length
        ? {}
        : {
            message: visible.length
              ? messages.APPLICATIONS_FILTER_EMPTY
              : projectId
                ? messages.PROJECT_APPLICATIONS_EMPTY
                : messages.APPLICATIONS_EMPTY,
          }),
    };
  }
  async conversation(user: IdentityUser, id: string) {
    if (this.conversationReader) return this.conversationReader(user, id);
    const row = await this.conversations.findById(id).lean().exec();
    if (
      !row ||
      !(
        row.clientId === user.id || row.originalParticipantIds.includes(user.id)
      )
    )
      throw apiError(404, 'PAGE_UNAVAILABLE');
    let project: Project | undefined;
    try {
      project = (await this.locate(row.projectId)).project;
    } catch {}
    const application = await this.applications
      .findById(row.applicationId)
      .select('teamId')
      .lean()
      .exec();
    const member = application?.teamId
      ? Boolean(
          await this.teams.exists({
            _id: application.teamId,
            live: true,
            members: user.id,
          }),
        )
      : true;
    const current =
      user.status === UserStatus.Active &&
      (row.clientId === user.id ||
        (row.participantIds.includes(user.id) &&
          member &&
          Boolean(project?.activeParticipantIds.includes(user.id))));
    return {
      conversation: {
        id: row._id,
        projectId: row.projectId,
        applicationId: row.applicationId,
        createdAt: row.createdAt,
        readOnly: row.readOnly || project?.status !== 'In Progress' || !current,
        ...(row.firstMessage ? { firstMessage: row.firstMessage } : {}),
      },
      messagingAvailable: false,
    };
  }
  private conversationReader?: (
    user: IdentityUser,
    id: string,
  ) => Promise<unknown>;
  registerConversationReader(
    reader: (user: IdentityUser, id: string) => Promise<unknown>,
  ) {
    this.conversationReader = reader;
  }
  private async summary(project: Project, user?: IdentityUser) {
    const rows = await this.applications
      .find({
        projectId: project.id,
        status: { $in: ['Pending', 'Accepted', 'Rejected'] },
      })
      .lean()
      .exec();
    const recipients = [];
    for (const a of rows.filter((v) => v.status === 'Pending'))
      recipients.push(...(await this.recipients(a)));
    return {
      hasEverApplied: Boolean(project.firstApplicationAt) || rows.length > 0,
      pendingCount:
        project.status === 'Open'
          ? rows.filter((v) => v.status === 'Pending').length
          : 0,
      pendingRecipientIds: recipients,
      individualApplied: rows.some((a) => a.developerId === user?.id),
      appliedTeamIds: rows.filter((a) => a.teamId).map((a) => a.teamId!),
    };
  }
  async reconcile(filter: Record<string, unknown> = {}) {
    if (!(await this.transactions.supported())) return;
    const cursor = this.applications
      .find({ ...filter, status: 'Pending' })
      .select('_id')
      .lean()
      .cursor();
    for await (const a of cursor) await this.reconcileOne(a._id);
  }
  async reconcileOne(id: string) {
    const old = await this.applications
      .findOne({ _id: id, status: 'Pending' })
      .lean()
      .exec();
    if (!old) return;
    return this.transactions.run(async (session) => {
      const application = await this.applications
        .findOne({ _id: id, status: 'Pending' })
        .session(session)
        .lean()
        .exec();
      if (!application) return;
      const catalog = await this.catalogs
          .findOne({ 'projects.id': application.projectId })
          .session(session)
          .lean()
          .exec(),
        project = catalog?.projects.find((p) => p.id === application.projectId);
      if (!project || project.status === 'Closed' || catalog?.ownerDeleted) {
        await this.change(application, 'Project Closed', undefined, session);
        await this.notify(
          application,
          'project-closed',
          await this.recipients(application, session),
          {
            en: `Project ${project?.title ?? 'unavailable'} was closed`,
            ar: `تم إغلاق المشروع ${project?.title ?? 'غير متاح'}`,
          },
          [],
          session,
        );
        return;
      }
      if (application.type === 'Team') {
        const team = await this.teams
          .findOne({ _id: application.teamId, live: true })
          .session(session)
          .lean()
          .exec();
        const people = await this.users
          .find({
            _id: {
              $in: application.participantIds.filter((v) =>
                Types.ObjectId.isValid(v),
              ),
            },
            status: { $in: [UserStatus.Active, UserStatus.Suspended] },
            accountType: 'User',
            role: UserRole.Developer,
          })
          .select('_id')
          .session(session)
          .lean()
          .exec();
        const retained = application.participantIds.filter(
          (v) =>
            team?.members.includes(v) &&
            people.some((p) => String(p._id) === v),
        );
        if (!team || team.status !== 'Active' || retained.length < 2) {
          if (team)
            await this.teams
              .updateOne(
                { _id: team._id, revision: team.revision },
                { $inc: { revision: 1 } },
                { session },
              )
              .exec();
          await this.change(
            application,
            'Withdrawn',
            'Team no longer has two eligible participants',
            session,
            { participantIds: retained },
          );
          await this.notify(
            application,
            'auto-withdrawn',
            [
              application.ownerId,
              ...(await this.recipients(application, session)),
            ],
            {
              en: 'The team application was automatically withdrawn',
              ar: 'تم سحب طلب الفريق تلقائيًا',
            },
            [],
            session,
          );
        } else if (retained.length !== application.participantIds.length) {
          await this.teams
            .updateOne(
              { _id: team._id, revision: team.revision },
              { $inc: { revision: 1 } },
              { session },
            )
            .exec();
          await this.applications
            .updateOne(
              { _id: id, revision: application.revision },
              { $set: { participantIds: retained }, $inc: { revision: 1 } },
              { session },
            )
            .exec();
          await this.notify(
            application,
            `participants-${application.revision}`,
            [team.leaderId],
            {
              en: 'Participating members of your application changed',
              ar: 'تغير الأعضاء المشاركون في طلب فريقك',
            },
            [],
            session,
          );
        }
      } else if (
        !application.developerId ||
        !(await this.users
          .exists({ _id: application.developerId })
          .session(session))
      ) {
        await this.change(
          application,
          'Withdrawn',
          'Applicant account deleted',
          session,
          { participantIds: [] },
        );
        await this.notify(
          application,
          'account-deleted',
          [application.ownerId],
          {
            en: 'An applicant deleted their account and withdrew the application',
            ar: 'حذف متقدم حسابه وتم سحب طلبه',
          },
          [],
          session,
        );
      }
    });
  }
  private async projectEvent(event: ProjectEvent) {
    if (event.kind === 'closed') {
      const rows = await this.applications
        .find({ projectId: event.projectId, status: 'Pending' })
        .select('_id')
        .lean()
        .exec();
      for (const a of rows) await this.reconcileOne(a._id);
      await this.conversations
        .updateMany(
          { projectId: event.projectId },
          { $set: { readOnly: true } },
        )
        .exec();
    } else {
      const rows = await this.applications
        .find({
          projectId: event.projectId,
          status: 'Pending',
          $or: [
            { projectRevisionAtSubmission: { $lt: event.revision } },
            {
              projectRevisionAtSubmission: { $exists: false },
              createdAt: { $lte: event.createdAt },
            },
          ],
        })
        .lean()
        .exec();
      for (const a of rows)
        await this.transactions.run(async (session) => {
          await this.notify(
            a,
            `edited-${event._id}`,
            await this.recipients(a, session),
            {
              en: `Project updated: ${event.title}`,
              ar: `تم تعديل المشروع: ${event.title}`,
            },
            [],
            session,
          );
        });
    }
  }
  private async teamEvent(event: TeamDomainEvent) {
    const rows = await this.applications
      .find({ teamId: event.teamId, status: 'Pending' })
      .select('_id')
      .lean()
      .exec();
    for (const a of rows) await this.reconcileOne(a._id);
    if (event.kind === 'member-departed' && event.memberId) {
      await this.conversations
        .updateMany(
          {
            projectId: {
              $in: (
                await this.applications
                  .find({ teamId: event.teamId, status: 'Accepted' })
                  .select('projectId')
                  .lean()
                  .exec()
              ).map((a) => a.projectId),
            },
          },
          { $pull: { participantIds: event.memberId } },
        )
        .exec();
    }
  }
}
