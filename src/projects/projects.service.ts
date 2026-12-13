import {
  GovernanceService,
  governanceError,
} from '../governance/governance.service.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional as OptionalLimit } from '@nestjs/common';
import {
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
import {
  normalizeSearch,
  namePrefixes,
} from '../search/search-normalization.js';
import { ProjectIntegrationService } from './project-integration.service.js';
import {
  ProjectFilesService,
  type ReferenceUpload,
} from './project-files.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import { S3Service } from '../storage/s3.service.js';
import { saveDraftSchema, type EditProjectInput } from './project.schemas.js';
import {
  PROJECT_CATALOG_MODEL,
  PROJECT_CLEANUP_MODEL,
  type Project,
  type ProjectCatalog,
  type ProjectCleanupJob,
} from './project.schema.js';
import {
  publishProjectSchema,
  type SaveDraftInput,
  type PublishNewInput,
  type PublishDraftInput,
} from './project.schemas.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import { UserOperationService } from '../users/user-operation.service.js';
import { SkillsRepository } from '../skills/skills.repository.js';
import { ClientsService } from '../profiles/clients.service.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
import { TeamIntegrationService } from '../teams/team-integration.service.js';
import { TeamAccessService } from '../teams/team-access.service.js';
import type { TeamDomainEvent } from '../teams/team.schema.js';
import {
  apiError,
  fieldError,
  messages,
  type MessageCode,
} from '../common/api-messages.js';
@Injectable()
export class ProjectsService
  implements OnModuleInit, OnApplicationBootstrap, BeforeApplicationShutdown
{
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private logger = new Logger(ProjectsService.name);
  constructor(
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @InjectModel(PROJECT_CLEANUP_MODEL)
    private cleanupJobs: Model<ProjectCleanupJob>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Inject(UserOperationService) private operations: UserOperationService,
    @Inject(SkillsRepository) private skills: SkillsRepository,
    @Inject(ClientsService) private clients: ClientsService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
    @Inject(TeamIntegrationService) private integration: TeamIntegrationService,
    @Inject(TeamAccessService) private teamAccess: TeamAccessService,
    @Inject(ProjectIntegrationService)
    private projectIntegration: ProjectIntegrationService,
    @Inject(ProjectFilesService) private media: ProjectFilesService,
    @Inject(AssetCleanupService) private assetCleanup: AssetCleanupService,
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
    await Promise.all([this.catalogs.init(), this.cleanupJobs.init()]);
    this.assetCleanup.registerReferences(async (keys) => {
      const rows = await this.catalogs
        .find({ 'projects.files.key': { $in: keys } })
        .select('projects.files')
        .lean()
        .exec();
      return rows.flatMap((v) =>
        v.projects.flatMap((p) => (p.files ?? []).map((f) => f.key)),
      );
    });
    this.integration.register({
      name: 'projects-v1',
      handle: (event) => this.departure(event),
      assertCanDisband: async (teamId) => {
        if (
          await this.catalogs.exists({
            projects: {
              $elemMatch: { assignedTeamId: teamId, status: 'In Progress' },
            },
          })
        )
          throw apiError(409, 'TEAM_RUNNING_PROJECT');
      },
    });
    this.deletion.register({
      assertAllowed: async (user) => {
        if (
          await this.catalogs.exists({
            $or: [
              {
                _id: user.id,
                projects: { $elemMatch: { status: 'In Progress' } },
              },
              {
                projects: {
                  $elemMatch: {
                    status: 'In Progress',
                    historicalParticipantIds: user.id,
                  },
                },
              },
              {
                projects: {
                  $elemMatch: {
                    status: 'In Progress',
                    activeParticipantIds: user.id,
                  },
                },
              },
            ],
          })
        )
          throw apiError(409, 'DELETE_BLOCKED_PROJECT');
      },
      deleteOrAnonymize: async (user) => {
        await this.cleanupJobs
          .updateOne(
            { _id: user.id },
            { $set: { createdAt: new Date() } },
            { upsert: true },
          )
          .exec();
      },
      afterDeleted: async (user) => {
        await this.cleanupAccount(user.id);
        await this.cleanupJobs.deleteOne({ _id: user.id }).exec();
        return true;
      },
    });
  }
  onApplicationBootstrap() {
    this.timer = setInterval(() => this.kick(), 30000);
    this.timer.unref();
    this.kick();
  }
  private kick() {
    if (this.running) return;
    this.running = this.drainCleanup()
      .then(() => this.media.drain())
      .then(() => this.projectIntegration.drain())
      .catch(() => this.logger.warn('Project account cleanup will retry.'))
      .finally(() => {
        this.running = undefined;
      });
  }
  async beforeApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }
  async drain() {
    await this.running;
    this.kick();
    await this.running;
  }
  private assertClient(user: IdentityUser, readOnly = false) {
    if (
      user.role !== UserRole.Client ||
      user.accountType !== 'User' ||
      (user.status !== 'Active' && !(readOnly && user.status === 'Suspended'))
    )
      throw apiError(403, 'PROJECT_CLIENT_ONLY');
  }
  private async catalog(ownerId: string, create = false) {
    if (create)
      await this.catalogs
        .updateOne(
          { _id: ownerId },
          {
            $setOnInsert: {
              revision: 0,
              publishedCount: 0,
              projects: [],
              ownerDeleted: false,
            },
          },
          { upsert: true },
        )
        .exec();
    return this.catalogs.findById(ownerId).lean<ProjectCatalog | null>().exec();
  }
  private async validateSkills(
    ids: readonly string[],
    preferred: readonly string[] = [],
  ) {
    for (const [field, values] of [
      ['requiredSkills', ids],
      ['preferredSkills', preferred],
    ] as const)
      if (values.length && !(await this.skills.validIds(values)))
        throw apiError(400, 'VALIDATION_FAILED', {
          errors: [fieldError(field, 'SKILL_INVALID')],
        });
  }
  private validatePublish(input: unknown) {
    const result = publishProjectSchema.safeParse(input);
    if (!result.success)
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: result.error.issues.map((issue) =>
          fieldError(
            issue.path.join('.'),
            Object.hasOwn(messages, issue.message)
              ? (issue.message as MessageCode)
              : 'INVALID_REQUEST',
          ),
        ),
      });
    return result.data;
  }
  private view(project: Project) {
    return {
      id: project.id,
      title: project.title,
      description: project.description,
      requiredSkills: project.requiredSkills,
      preferredSkills: project.preferredSkills ?? [],
      minimumYearsOfExperience: project.minimumYearsOfExperience,
      ...(project.engagementType
        ? { engagementType: project.engagementType }
        : {}),
      ...(project.budget ? { budget: project.budget } : {}),
      ...(project.estimatedDuration
        ? { estimatedDuration: project.estimatedDuration }
        : {}),
      status: project.status,
      revision: project.revision,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      ...(project.publishedAt ? { publishedAt: project.publishedAt } : {}),
      ...(project.closedOutcome
        ? {
            closedOutcome: project.closedOutcome,
            statusLabel: {
              en: 'Closed: ' + project.closedOutcome,
              ar:
                project.closedOutcome === 'Completed'
                  ? 'مغلق: مكتمل'
                  : 'مغلق: ملغى',
            },
          }
        : {}),
      ...(project.closedAt ? { closedAt: project.closedAt } : {}),
    };
  }
  async mine(user: IdentityUser, status = 'All', page = 1) {
    this.assertClient(user, true);
    const catalog = await this.catalog(user.id),
      all = catalog?.projects ?? [];
    const counts = Object.fromEntries(
      ['All', 'Draft', 'Open', 'In Progress', 'Closed', 'Removed'].map((v) => [
        v,
        v === 'All' ? all.length : all.filter((p) => p.status === v).length,
      ]),
    );
    const rows = all
      .filter((p) => status === 'All' || p.status === status)
      .sort(
        (a, b) =>
          +new Date(b.updatedAt) - +new Date(a.updatedAt) ||
          a.id.localeCompare(b.id),
      );
    const projects = await Promise.all(
      rows.slice((page - 1) * 10, page * 10).map(async (p) => ({
        ...this.view(p),
        pendingApplicationCount: (await this.projectIntegration.applications(p))
          .pendingCount,
        ...(p.status === 'In Progress' || p.closedOutcome === 'Completed'
          ? { hiredParty: await this.hiredParty(p) }
          : {}),
        actions:
          user.status === 'Active'
            ? this.ownerActions(p)
            : {
                view: true,
                edit: false,
                publish: false,
                delete: false,
                close: false,
                viewApplications: false,
              },
      })),
    );
    const draftCount = counts.Draft,
      publishedCount = catalog?.publishedCount ?? 0;
    return {
      projects,
      counts,
      total: rows.length,
      page,
      limit: 10,
      status,
      emptyMessage: all.length
        ? messages.PROJECTS_TAB_EMPTY
        : messages.PROJECTS_EMPTY,
      draftCount,
      draftLimit: (await this.limits()).projectDrafts,
      canCreateDraft:
        user.status === 'Active' &&
        draftCount < (await this.limits()).projectDrafts,
      canPublishNew:
        user.status === 'Active' &&
        publishedCount < (await this.limits()).freePostings,
      publishedCount,
      freePostingsRemaining: Math.max(
        0,
        (await this.limits()).freePostings - publishedCount,
      ),
    };
  }
  private ownerActions(p: Project) {
    return {
      edit: p.status === 'Draft' || p.status === 'Open',
      publish: p.status === 'Draft',
      delete: p.status === 'Draft',
      close:
        !p.inDispute && (p.status === 'Open' || p.status === 'In Progress'),
      viewApplications: p.status === 'Open' || p.status === 'In Progress',
      view: true,
    };
  }
  private async hiredParty(p: Project) {
    if (p.assignedTeamId)
      return { type: 'Team', ...(await this.teamHistory(p.assignedTeamId)) };
    if (p.assignedDeveloperId) {
      const user = await this.users
        .findOne({
          _id: p.assignedDeveloperId,
          status: UserStatus.Active,
          accountType: 'User',
          role: UserRole.Developer,
        })
        .select('fullName')
        .lean()
        .exec();
      return user
        ? {
            type: 'Individual',
            id: p.assignedDeveloperId,
            displayName: user.fullName,
            path: '/developers/' + p.assignedDeveloperId + '/profile',
          }
        : {
            type: 'Individual',
            displayName: 'Deleted User',
            unavailable: true,
          };
    }
    return null;
  }
  async saveDraft(
    user: IdentityUser,
    input: SaveDraftInput,
    files: ReferenceUpload[] = [],
  ) {
    this.assertClient(user);
    await this.validateSkills(input.requiredSkills, input.preferredSkills);
    return this.media.write(user.id, files, (uploaded) =>
      this.operations.run(user.id, UserRole.Client, false, async () => {
        for (let retry = 0; retry < 20; retry++) {
          const catalog = (await this.catalog(user.id, true))!;
          if (
            catalog.projects.filter((v) => v.status === 'Draft').length >=
            (await this.limits()).projectDrafts
          )
            throw apiError(409, 'PROJECT_DRAFT_LIMIT', {
              limit: (await this.limits()).projectDrafts,
            });
          const project: Project = {
            id: randomUUID(),
            ...input,
            searchPrefixes: namePrefixes(input.title),
            normalizedSearch: {
              primary: normalizeSearch(input.title),
              secondary: normalizeSearch(input.description),
            },
            status: 'Draft',
            revision: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
            activeParticipantIds: [],
            historicalParticipantIds: [],
            files: uploaded,
          };
          const result = await this.catalogs
            .updateOne(
              { _id: user.id, revision: catalog.revision, ownerDeleted: false },
              { $push: { projects: project }, $inc: { revision: 1 } },
              { runValidators: true },
            )
            .exec();
          if (!result.modifiedCount) continue;
          return {
            code: 'PROJECT_DRAFT_SAVED',
            message: messages.PROJECT_DRAFT_SAVED,
            project: this.view(project),
          };
        }
        throw apiError(409, 'PROJECT_CHANGED');
      }),
    );
  }
  async publishNew(
    user: IdentityUser,
    input: PublishNewInput,
    files: ReferenceUpload[] = [],
  ) {
    this.assertClient(user);
    const fields = this.validatePublish(input);
    await this.validateSkills(fields.requiredSkills, fields.preferredSkills);
    return this.media.write(user.id, files, (uploaded) =>
      this.operations.run(user.id, UserRole.Client, false, async () => {
        for (let retry = 0; retry < 20; retry++) {
          const catalog = (await this.catalog(user.id, true))!;
          if (catalog.projects.some((v) => v.requestId === input.requestId))
            throw apiError(409, 'PROJECT_ALREADY_PUBLISHED');
          if (catalog.publishedCount >= (await this.limits()).freePostings)
            throw apiError(403, 'PROJECT_PUBLISH_LIMIT', {
              limit: (await this.limits()).freePostings,
            });
          const project: Project = {
            id: randomUUID(),
            requestId: input.requestId,
            ...fields,
            searchPrefixes: namePrefixes(fields.title),
            normalizedSearch: {
              primary: normalizeSearch(fields.title),
              secondary: normalizeSearch(fields.description),
            },
            status: 'Open',
            revision: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
            publishedAt: new Date(),
            activeParticipantIds: [],
            historicalParticipantIds: [],
            files: uploaded,
          };
          const result = await this.catalogs
            .updateOne(
              {
                _id: user.id,
                revision: catalog.revision,
                publishedCount: { $lt: (await this.limits()).freePostings },
                ownerDeleted: false,
              },
              {
                $push: { projects: project },
                $inc: { publishedCount: 1, revision: 1 },
              },
              { runValidators: true },
            )
            .exec();
          if (!result.modifiedCount) continue;
          return {
            code: 'PROJECT_PUBLISHED',
            message: messages.PROJECT_PUBLISHED,
            project: this.view(project),
            freePostingsRemaining:
              (await this.limits()).freePostings - catalog.publishedCount - 1,
          };
        }
        throw apiError(409, 'PROJECT_CHANGED');
      }),
    );
  }
  async eligibility(user: IdentityUser, id: string) {
    this.assertClient(user);
    const catalog = await this.catalog(user.id),
      project = catalog?.projects.find((v) => v.id === id);
    if (!project) throw apiError(404, 'PROJECT_DRAFT_GONE');
    if (project.status !== 'Draft')
      throw apiError(409, 'PROJECT_ALREADY_PUBLISHED');
    this.validatePublish(project);
    await this.validateSkills(project.requiredSkills, project.preferredSkills);
    if (catalog!.publishedCount >= (await this.limits()).freePostings)
      throw apiError(403, 'PROJECT_PUBLISH_LIMIT', {
        limit: (await this.limits()).freePostings,
      });
    return {
      canPublish: true,
      expectedRevision: project.revision,
      freePostingsRemaining:
        (await this.limits()).freePostings - catalog!.publishedCount,
      includesThisPublication: true,
    };
  }
  async publishDraft(
    user: IdentityUser,
    id: string,
    input: PublishDraftInput,
    files: ReferenceUpload[] = [],
  ) {
    this.assertClient(user);
    return this.media.write(user.id, files, (uploaded) =>
      this.operations.run(user.id, UserRole.Client, false, async () => {
        for (let retry = 0; retry < 20; retry++) {
          const catalog = await this.catalog(user.id),
            old = catalog?.projects.find((v) => v.id === id);
          if (!old) throw apiError(404, 'PROJECT_DRAFT_GONE');
          if (old.status !== 'Draft')
            throw apiError(409, 'PROJECT_ALREADY_PUBLISHED');
          if (old.revision !== input.expectedRevision)
            throw apiError(409, 'PROJECT_CHANGED');
          const overrides = Object.fromEntries(
            Object.entries(input).filter(
              ([key, value]) =>
                value !== undefined &&
                !['confirm', 'expectedRevision'].includes(key),
            ),
          );
          const fields = this.validatePublish({ ...old, ...overrides });
          await this.validateSkills(
            fields.requiredSkills,
            fields.preferredSkills,
          );
          if (catalog!.publishedCount >= (await this.limits()).freePostings)
            throw apiError(403, 'PROJECT_PUBLISH_LIMIT', {
              limit: (await this.limits()).freePostings,
            });
          const merged = await this.media.merge(
            old,
            input.retainedFileIds,
            uploaded,
          );
          const project: Project = {
            ...old,
            ...fields,
            files: merged.files,
            searchPrefixes: namePrefixes(fields.title),
            normalizedSearch: {
              primary: normalizeSearch(fields.title),
              secondary: normalizeSearch(fields.description),
            },
            status: 'Open',
            publishedAt: new Date(),
            updatedAt: new Date(),
            revision: old.revision + 1,
          };
          const result = await this.catalogs
            .updateOne(
              {
                _id: user.id,
                revision: catalog!.revision,
                ownerDeleted: false,
                publishedCount: { $lt: (await this.limits()).freePostings },
                projects: {
                  $elemMatch: {
                    id,
                    status: 'Draft',
                    revision: input.expectedRevision,
                  },
                },
              },
              {
                $set: { 'projects.$': project },
                $inc: { revision: 1, publishedCount: 1 },
                ...(merged.removed.length
                  ? {
                      $push: {
                        cleanupTasks: {
                          id: randomUUID(),
                          keys: merged.removed,
                        },
                      },
                    }
                  : {}),
              },
              { runValidators: true },
            )
            .exec();
          if (!result.modifiedCount) continue;
          return {
            code: 'PROJECT_PUBLISHED',
            message: messages.PROJECT_PUBLISHED,
            project: this.view(project),
            freePostingsRemaining:
              (await this.limits()).freePostings - catalog!.publishedCount - 1,
          };
        }
        throw apiError(409, 'PROJECT_CHANGED');
      }),
    );
  }
  async edit(
    user: IdentityUser,
    id: string,
    input: EditProjectInput,
    files: ReferenceUpload[] = [],
  ) {
    this.assertClient(user);
    return this.media.write(user.id, files, (uploaded) =>
      this.operations.run(user.id, UserRole.Client, false, async () => {
        for (let retry = 0; retry < 20; retry++) {
          const catalog = await this.catalog(user.id),
            old = catalog?.projects.find((p) => p.id === id);
          if (!old) throw apiError(404, 'PAGE_UNAVAILABLE');
          if (!['Draft', 'Open'].includes(old.status))
            throw apiError(409, 'PROJECT_EDIT_BLOCKED');
          if (old.revision !== input.expectedRevision)
            throw apiError(409, 'PROJECT_CHANGED');
          const fields =
            old.status === 'Open'
              ? this.validatePublish(input)
              : saveDraftSchema.parse(input);
          await this.validateSkills(
            fields.requiredSkills,
            fields.preferredSkills,
          );
          const applications = await this.projectIntegration.applications(old);
          if (
            applications.hasEverApplied &&
            fields.engagementType !== old.engagementType
          )
            throw apiError(409, 'PROJECT_ENGAGEMENT_LOCKED');
          const merged = await this.media.merge(
            old,
            input.retainedFileIds,
            uploaded,
          );
          const material =
            old.status === 'Open' &&
            [
              'title',
              'description',
              'requiredSkills',
              'budget',
              'estimatedDuration',
            ].some(
              (key) =>
                JSON.stringify(old[key as keyof Project]) !==
                JSON.stringify(fields[key as keyof typeof fields]),
            );
          const project: Project = {
            ...old,
            ...fields,
            budget: fields.budget,
            estimatedDuration: fields.estimatedDuration,
            minimumYearsOfExperience: fields.minimumYearsOfExperience,
            preferredSkills: fields.preferredSkills,
            engagementType: fields.engagementType,
            searchPrefixes: namePrefixes(fields.title),
            normalizedSearch: {
              primary: normalizeSearch(fields.title),
              secondary: normalizeSearch(fields.description),
            },
            files: merged.files,
            updatedAt: new Date(),
            revision: old.revision + 1,
            ...(applications.hasEverApplied && !old.firstApplicationAt
              ? { firstApplicationAt: new Date() }
              : {}),
          };
          const result = await this.catalogs
            .updateOne(
              {
                _id: user.id,
                revision: catalog!.revision,
                ownerDeleted: false,
                projects: {
                  $elemMatch: {
                    id,
                    revision: input.expectedRevision,
                    status: old.status,
                  },
                },
              },
              {
                $set: { 'projects.$': project },
                $inc: { revision: 1 },
                ...(merged.removed.length || material
                  ? {
                      $push: {
                        ...(merged.removed.length
                          ? {
                              cleanupTasks: {
                                id: randomUUID(),
                                keys: merged.removed,
                              },
                            }
                          : {}),
                        ...(material
                          ? {
                              events: {
                                _id: randomUUID(),
                                projectId: id,
                                ownerId: user.id,
                                kind: 'edited',
                                revision: project.revision,
                                title: project.title,
                                pendingRecipientIds:
                                  applications.pendingRecipientIds,
                                hiredRecipientIds: [],
                                createdAt: new Date(),
                                delivered: [],
                              },
                            }
                          : {}),
                      },
                    }
                  : {}),
              },
              { runValidators: true },
            )
            .exec();
          if (!result.modifiedCount) continue;
          this.kick();
          return {
            code: 'PROJECT_EDITED',
            message: messages.PROJECT_EDITED,
            project: {
              ...this.view(project),
              files: project.files!.map((f) => this.media.view(f, id)),
            },
          };
        }
        throw apiError(409, 'PROJECT_CHANGED');
      }),
    );
  }
  async close(
    user: IdentityUser,
    id: string,
    input: { outcome: 'Completed' | 'Cancelled'; reason: string },
  ) {
    this.assertClient(user);
    return this.operations.run(user.id, UserRole.Client, false, async () => {
      for (let retry = 0; retry < 20; retry++) {
        const catalog = await this.catalog(user.id),
          old = catalog?.projects.find((p) => p.id === id);
        if (!old) throw apiError(404, 'PAGE_UNAVAILABLE');
        if (old.status === 'Closed')
          throw apiError(409, 'PROJECT_ALREADY_CLOSED');
        if (old.inDispute)
          throw governanceError(
            409,
            'PROJECT_IN_DISPUTE',
            'This project has an open dispute',
            'يوجد نزاع مفتوح على المشروع',
          );
        if (
          old.status === 'Draft' ||
          (input.outcome === 'Completed' && old.status !== 'In Progress')
        )
          throw apiError(409, 'PROJECT_CLOSE_BLOCKED');
        const applications = await this.projectIntegration.applications(old);
        const project: Project = {
          ...old,
          status: 'Closed',
          closedOutcome: input.outcome,
          closedReason: input.reason,
          closedAt: new Date(),
          updatedAt: new Date(),
          revision: old.revision + 1,
        };
        const hired =
          old.status === 'In Progress'
            ? [
                ...new Set([
                  ...(old.assignedDeveloperId ? [old.assignedDeveloperId] : []),
                  ...old.activeParticipantIds,
                ]),
              ]
            : [];
        const event = {
          _id: randomUUID(),
          projectId: id,
          ownerId: user.id,
          kind: 'closed',
          revision: project.revision,
          title: old.title,
          outcome: input.outcome,
          reason: input.reason,
          teamId: old.assignedTeamId,
          pendingRecipientIds: applications.pendingRecipientIds,
          hiredRecipientIds: hired,
          createdAt: new Date(),
          delivered: [],
        };
        const result = await this.catalogs
          .updateOne(
            {
              _id: user.id,
              revision: catalog!.revision,
              ownerDeleted: false,
              projects: {
                $elemMatch: { id, status: old.status, revision: old.revision },
              },
            },
            {
              $set: { 'projects.$': project },
              $inc: { revision: 1 },
              $push: { events: event },
            },
            { runValidators: true },
          )
          .exec();
        if (!result.modifiedCount) continue;
        // Immediate best effort; the durable event retries if the team write fails.
        if (old.assignedTeamId)
          await this.teamAccess.teams
            .updateOne(
              { _id: old.assignedTeamId },
              { $pull: { runningProjectIds: id }, $inc: { revision: 1 } },
            )
            .exec()
            .catch(() => {});
        this.kick();
        return {
          code: 'PROJECT_CLOSED',
          message: messages.PROJECT_CLOSED,
          project: this.view(project),
        };
      }
      throw apiError(409, 'PROJECT_CHANGED');
    });
  }
  async deleteDraft(user: IdentityUser, id: string) {
    this.assertClient(user);
    return this.operations.run(user.id, UserRole.Client, false, async () => {
      for (let retry = 0; retry < 20; retry++) {
        const catalog = await this.catalog(user.id),
          old = catalog?.projects.find((p) => p.id === id);
        if (!old) throw apiError(404, 'PROJECT_DRAFT_GONE');
        if (old.status !== 'Draft')
          throw apiError(409, 'PROJECT_ALREADY_PUBLISHED');
        const keys = (old.files ?? []).map((f) => f.key);
        const result = await this.catalogs
          .updateOne(
            {
              _id: user.id,
              revision: catalog!.revision,
              ownerDeleted: false,
              projects: {
                $elemMatch: { id, status: 'Draft', revision: old.revision },
              },
            },
            {
              $pull: { projects: { id } },
              $inc: { revision: 1 },
              ...(keys.length
                ? { $push: { cleanupTasks: { id: randomUUID(), keys } } }
                : {}),
            },
          )
          .exec();
        if (!result.modifiedCount) continue;
        this.kick();
        return {
          code: 'PROJECT_DRAFT_DELETED',
          message: messages.PROJECT_DRAFT_DELETED,
          projectId: id,
          nextAction: 'my-projects',
        };
      }
      throw apiError(409, 'PROJECT_CHANGED');
    });
  }
  async download(user: IdentityUser, id: string, fileId: string) {
    const catalog = await this.catalogs
        .findOne({ 'projects.id': id })
        .lean()
        .exec(),
      project = catalog?.projects.find((p) => p.id === id);
    if (
      !project ||
      catalog?.ownerDeleted ||
      project.status === 'Removed' ||
      (project.status === 'Draft' && catalog!._id !== user.id) ||
      !(await this.users.exists({ _id: catalog!._id }))
    )
      throw apiError(404, 'PAGE_UNAVAILABLE');
    const file = project.files?.find((f) => f.id === fileId);
    if (!file) throw apiError(404, 'PAGE_UNAVAILABLE');
    return {
      stream: await this.s3.getFile(file.key),
      filename: file.filename,
      size: file.size,
      contentType: file.contentType,
    };
  }
  async get(id: string, viewer?: IdentityUser) {
    const catalog = await this.catalogs
        .findOne({ 'projects.id': id })
        .lean<ProjectCatalog | null>()
        .exec(),
      project = catalog?.projects.find((v) => v.id === id);
    const owner = Boolean(
      viewer?.id === catalog?._id && viewer?.role === UserRole.Client,
    );
    if (
      project?.status === 'Open' &&
      !owner &&
      !(await this.users.exists({
        _id: catalog!._id,
        status: UserStatus.Active,
      }))
    )
      throw apiError(404, 'PAGE_UNAVAILABLE');
    if (
      !project ||
      (project.status !== 'Open' &&
        project.status !== 'In Progress' &&
        !(project.status === 'Closed' && project.publishedAt) &&
        !owner)
    )
      throw apiError(404, 'PAGE_UNAVAILABLE');
    const applications = await this.projectIntegration.applications(
      project,
      viewer,
    );
    const developer = Boolean(
      viewer?.accountType === 'User' &&
      viewer?.role === UserRole.Developer &&
      viewer?.status === 'Active',
    );
    const profile = developer
      ? await this.users
          .findById(viewer!.id)
          .select('profileComplete')
          .lean()
          .exec()
      : null;
    const teams = developer
      ? await this.teamAccess.teams
          .find({ live: true, status: 'Active', leaderId: viewer!.id })
          .select('_id name')
          .lean()
          .exec()
      : [];
    const myTeams = developer
      ? await this.teamAccess.teams
          .find({
            live: true,
            members: viewer!.id,
            _id: { $in: applications.appliedTeamIds },
          })
          .select('_id')
          .lean()
          .exec()
      : [];
    const individual =
        project.engagementType === 'Individual' ||
        project.engagementType === 'Either',
      teamAllowed =
        project.engagementType === 'Team' ||
        project.engagementType === 'Either';
    const open = project.status === 'Open';
    const hiredViewer =
      viewer &&
      (project.assignedDeveloperId === viewer.id ||
        project.activeParticipantIds.includes(viewer.id) ||
        (project.assignedTeamId &&
          (await this.teamAccess.teams.exists({
            _id: project.assignedTeamId,
            members: viewer.id,
          }))));
    const client = (await this.clients.displayName(catalog!._id)) ?? {
      displayName: 'Deleted Client',
      unavailable: true,
    };
    const hints: { code: string; message: { en: string; ar: string } }[] = [];
    const hint = (condition: boolean, code: string, en: string, ar: string) => {
      if (condition) hints.push({ code, message: { en, ar } });
    };
    hint(
      !viewer,
      'LOGIN_REQUIRED',
      'Log in to see available actions and reference files',
      'سجل الدخول لعرض الإجراءات المتاحة وملفات المراجع',
    );
    if (open && developer) {
      hint(
        !profile?.profileComplete,
        'COMPLETE_PROFILE',
        'Complete your Developer profile before applying',
        'أكمل ملف المطور قبل التقديم',
      );
      hint(
        teamAllowed && !teams.length,
        'ACTIVE_TEAM_REQUIRED',
        'An Active team that you lead is required to apply as a team',
        'يلزم فريق نشط تقوده للتقديم باسم الفريق',
      );
      hint(
        !teamAllowed,
        'INDIVIDUALS_ONLY',
        'This project accepts individuals only',
        'هذا المشروع يقبل الأفراد فقط',
      );
      hint(
        !individual,
        'TEAMS_ONLY',
        'This project accepts teams only',
        'هذا المشروع يقبل الفرق فقط',
      );
      hint(
        applications.individualApplied,
        'ALREADY_APPLIED',
        'You have already applied to this project',
        'سبق لك التقديم على هذا المشروع',
      );
      hint(
        myTeams.length > 0,
        'TEAM_ALREADY_APPLIED',
        'A team you belong to has already applied',
        'سبق لفريق أنت عضو فيه التقديم',
      );
    }
    return {
      hints,
      project: {
        ...this.view(project),
        ...(viewer
          ? {
              files: ('unavailable' in client || catalog!.ownerDeleted
                ? []
                : (project.files ?? [])
              ).map((f) => this.media.view(f, id)),
            }
          : {}),
        ...((owner || hiredViewer) && project.closedReason
          ? { closedReason: project.closedReason }
          : {}),
        ...(owner
          ? {
              pendingApplicationCount: applications.pendingCount,
              engagementTypeLocked: applications.hasEverApplied,
            }
          : {}),
      },
      ...(project.assignedTeamId
        ? { team: await this.teamHistory(project.assignedTeamId) }
        : {}),
      client: {
        ...client,
        ...(viewer && 'id' in client
          ? { path: `/clients/${client.id}/profile` }
          : {}),
      },
      actions: {
        ...(owner && viewer?.status === 'Active'
          ? this.ownerActions(project)
          : {}),
        publish: Boolean(
          owner && project.status === 'Draft' && viewer?.status === 'Active',
        ),
        apply: Boolean(
          !owner &&
          project.status === 'Open' &&
          viewer?.status === 'Active' &&
          developer &&
          profile?.profileComplete &&
          individual &&
          !applications.individualApplied,
        ),
        applyAsTeam:
          !owner &&
          open &&
          developer &&
          Boolean(profile?.profileComplete) &&
          teamAllowed &&
          teams.some((t) => !applications.appliedTeamIds.includes(t._id)),
        eligibleTeams:
          open && teamAllowed
            ? teams
                .filter((t) => !applications.appliedTeamIds.includes(t._id))
                .map((t) => ({ id: t._id, name: t.name }))
            : [],
        alreadyApplied: open && applications.individualApplied,
        alreadyAppliedAsTeam: open && myTeams.length > 0,
        completeProfileHint: open && developer && !profile?.profileComplete,
        activeTeamRequiredHint:
          open && developer && teamAllowed && teams.length === 0,
        individualsOnlyHint: open && developer && !teamAllowed,
        teamsOnlyHint: open && developer && !individual,
        report: Boolean(viewer && !owner),
        attachmentLoginHint: !viewer && Boolean(project.files?.length),
        loginHint: !viewer,
      },
    };
  }
  async list(search: string, page: number, limit: number) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = {
      'projects.status': 'Open',
      ...(search
        ? { 'projects.title': { $regex: escaped, $options: 'i' } }
        : {}),
    };
    const [result] = await this.catalogs
      .aggregate<{
        items: { ownerId: string; project: Project }[];
        count: { total: number }[];
      }>([
        {
          $lookup: {
            from: 'users',
            let: { ownerId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $toString: '$_id' }, '$$ownerId'] },
                      { $eq: ['$status', 'Active'] },
                    ],
                  },
                },
              },
            ],
            as: 'eligibleOwner',
          },
        },
        { $match: { 'eligibleOwner.0': { $exists: true } } },
        { $unwind: '$projects' },
        { $match: match },
        { $sort: { 'projects.publishedAt': -1, 'projects.id': 1 } },
        {
          $facet: {
            items: [
              { $skip: (page - 1) * limit },
              { $limit: limit },
              { $project: { _id: 0, ownerId: '$_id', project: '$projects' } },
            ],
            count: [{ $count: 'total' }],
          },
        },
      ])
      .exec();
    return {
      projects: await Promise.all(
        (result?.items ?? []).map(async (row) => ({
          ...this.view(row.project),
          client: (await this.clients.displayName(row.ownerId)) ?? {
            displayName: 'Deleted Client',
            unavailable: true,
          },
        })),
      ),
      total: result?.count[0]?.total ?? 0,
      page,
      limit,
    };
  }
  private async teamHistory(id: string) {
    const team = await this.teamAccess.row(id);
    return team
      ? { id: team._id, displayName: team.name, path: `/teams/${team._id}` }
      : {
          displayName: 'Disbanded Team',
          message: { en: 'Disbanded Team', ar: 'فريق مفكوك' },
          unavailable: true,
        };
  }
  private async departure(event: TeamDomainEvent) {
    if (event.kind !== 'member-departed' || !event.memberId) return;
    const rows = await this.catalogs
      .find({
        projects: {
          $elemMatch: {
            assignedTeamId: event.teamId,
            status: 'In Progress',
            activeParticipantIds: event.memberId,
          },
        },
      })
      .select('_id')
      .lean()
      .exec();
    for (const row of rows) {
      for (let retry = 0; retry < 20; retry++) {
        const catalog = await this.catalog(row._id);
        if (!catalog) break;
        const projects = catalog.projects.map((project) =>
          project.assignedTeamId === event.teamId &&
          project.status === 'In Progress'
            ? {
                ...project,
                activeParticipantIds: project.activeParticipantIds.filter(
                  (id) => id !== event.memberId,
                ),
                historicalParticipantIds: [
                  ...new Set([
                    ...project.historicalParticipantIds,
                    event.memberId!,
                  ]),
                ],
              }
            : project,
        );
        const result = await this.catalogs
          .updateOne(
            { _id: row._id, revision: catalog.revision },
            { $set: { projects }, $inc: { revision: 1 } },
          )
          .exec();
        if (result.modifiedCount) break;
        if (retry === 19) throw apiError(409, 'PROJECT_CHANGED');
      }
    }
  }
  async drainCleanup() {
    const jobs = await this.cleanupJobs.find({}).lean().exec();
    for (const job of jobs) {
      if (!(await this.users.exists({ _id: job._id }))) {
        await this.cleanupAccount(job._id);
        await this.cleanupJobs.deleteOne({ _id: job._id }).exec();
      } else if (+new Date(job.createdAt) < Date.now() - 86_400_000)
        await this.cleanupJobs.deleteOne({ _id: job._id }).exec();
    }
  }
  private async cleanupAccount(id: string) {
    await this.projectIntegration.cleanupUser(id);
    const rows = await this.catalogs
      .find({
        $or: [
          { _id: id },
          { 'projects.historicalParticipantIds': id },
          { 'projects.activeParticipantIds': id },
        ],
      })
      .select('_id')
      .lean()
      .exec();
    for (const row of rows) {
      for (let retry = 0; retry < 20; retry++) {
        const catalog = await this.catalog(row._id);
        if (!catalog) break;
        const owner = row._id === id;
        const removedKeys = owner
          ? catalog.projects.flatMap((p) => (p.files ?? []).map((f) => f.key))
          : [];
        const projects = catalog.projects
          .filter((v) => !owner || v.status !== 'Draft')
          .map((project) => ({
            ...project,
            ...(owner ? { files: [] } : {}),
            ...(owner && project.status === 'Open'
              ? {
                  status: 'Closed' as const,
                  closedReason: 'Client account deleted',
                  closedOutcome: 'Cancelled' as const,
                  closedAt: new Date(),
                }
              : {}),
            activeParticipantIds: project.activeParticipantIds.filter(
              (v) => v !== id,
            ),
            historicalParticipantIds: project.historicalParticipantIds.map(
              (v) => (v === id ? '[deleted]' : v),
            ),
          }));
        const result = await this.catalogs
          .updateOne(
            { _id: row._id, revision: catalog.revision },
            {
              $set: { projects, ...(owner ? { ownerDeleted: true } : {}) },
              ...(removedKeys.length
                ? {
                    $push: {
                      cleanupTasks: { id: randomUUID(), keys: removedKeys },
                    },
                  }
                : {}),
              $inc: { revision: 1 },
            },
          )
          .exec();
        if (result.modifiedCount) break;
        if (retry === 19) throw apiError(409, 'PROJECT_CHANGED');
      }
    }
  }
}
