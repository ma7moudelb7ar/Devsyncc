import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { Types, type Connection, type ClientSession } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import type { User, IdentityUser } from '../users/user.schema.js';
import { UserStatus } from '../users/user.schema.js';
import type { Team } from '../teams/team.schema.js';
import type { ProjectCatalog } from '../projects/project.schema.js';
import { S3Service } from '../storage/s3.service.js';
import { SkillsRepository } from '../skills/skills.repository.js';
import {
  GovernanceService,
  governanceError,
} from '../governance/governance.service.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
import {
  DEFAULT_WEIGHTS,
  type Weights,
  type feedbackInput,
  type missingInput,
} from './matching.schemas.js';
import {
  MATCH_ALGORITHM_VERSION,
  matchScore,
  type MatchProfile,
} from './matching-score.js';
import type { z } from 'zod';

type Person = User & { _id: Types.ObjectId };
type Candidate = {
  id: string;
  type: 'Developer' | 'Team';
  name: string;
  headline: string;
  photo: string | null;
  updatedAt: Date;
  verified: boolean;
  profile: MatchProfile;
  availability: string;
  memberIds: string[];
};
type Entry = {
  id: string;
  type: 'Developer' | 'Team' | 'Project';
  score: ReturnType<typeof matchScore>;
};
interface Cache {
  _id: string;
  fingerprint: string;
  entries: Entry[];
  updatedAt: Date;
  expiresAt: Date;
}
interface Exposure {
  _id: string;
  actorId: string;
  scope: string;
  teamId?: string;
  context: string;
  targetId: string;
  targetType: Entry['type'];
  shownAt: Date;
  expiresAt: Date;
}
interface Feedback {
  _id: string;
  scope: string;
  actorId: string;
  teamId?: string;
  context: string;
  targetId: string;
  targetType: Entry['type'];
  value?: 'Good' | 'Bad';
  reason?: string;
  comment?: string;
  revision: number;
  updatedAt: Date;
  expiresAt: Date;
}
const failure = (status: number, code: string, en: string, ar: string) =>
  governanceError(status, code, en, ar);
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
@Injectable()
export class MatchingService {
  private lastConversions = 0;
  private running = false;
  private logger = new Logger(MatchingService.name);
  constructor(
    @InjectConnection() private connection: Connection,
    @Inject(GovernanceService) private governance: GovernanceService,
    @Inject(S3Service) private s3: S3Service,
    @Inject(SkillsRepository) private skills: SkillsRepository,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
  ) {}
  private get db() {
    return this.connection.db!;
  }
  async onModuleInit() {
    for (const name of [
      'matchcaches',
      'matchexposures',
      'matchfeedback',
      'matchsignals',
      'matchlimits',
    ])
      await this.db
        .collection(name)
        .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.db
      .collection('matchfeedback')
      .createIndex({ scope: 1, value: 1 });
    await this.db
      .collection('matchexposures')
      .createIndex({ actorId: 1, scope: 1, targetId: 1 });
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        for (const name of ['matchfeedback', 'matchexposures', 'matchsignals'])
          await this.db.collection(name).deleteMany({ actorId: user.id });
        await this.db.collection('matchjobs').deleteMany({ actorId: user.id });
        await this.db
          .collection('matchcaches')
          .deleteMany({ _id: { $regex: `^user:${user.id}:` } as never });
        return true;
      },
    });
  }
  active(user: IdentityUser) {
    if (user.status !== 'Active' || user.accountType !== 'User')
      throw failure(
        403,
        'MATCHING_ACCOUNT_REQUIRED',
        'An active regular account is required',
        'يلزم حساب مستخدم نشط',
      );
  }
  private async touch(user: IdentityUser, session: ClientSession) {
    const result = await this.db.collection('users').updateOne(
      {
        _id: new Types.ObjectId(user.id),
        status: 'Active',
        accountType: 'User',
      },
      { $inc: { profileRevision: 1 } },
      { session },
    );
    if (!result.modifiedCount)
      throw failure(
        403,
        'MATCHING_ACCOUNT_REQUIRED',
        'An active account is required',
        'يلزم حساب نشط',
      );
  }
  private async touchTeam(
    user: IdentityUser,
    teamId: string,
    session: ClientSession,
  ) {
    const result = await this.db
      .collection<Team>('teams')
      .updateOne(
        { _id: teamId, leaderId: user.id, live: true },
        { $inc: { revision: 1 } },
        { session },
      );
    if (!result.modifiedCount)
      throw failure(
        403,
        'MATCH_TEAM_LEAD_REQUIRED',
        'Only the current Team Lead can use this feature',
        'الميزة متاحة لقائد الفريق الحالي فقط',
      );
  }
  async defaults() {
    const row = await this.db
      .collection('matchdefaults')
      .findOne({ _id: 'platform' as never });
    return {
      weights: (row?.weights ?? DEFAULT_WEIGHTS) as Weights,
      version: Number(row?.version ?? 0),
      presets: {
        Balanced: row?.weights ?? DEFAULT_WEIGHTS,
        SkillsFirst: {
          requiredSkills: 60,
          preferredSkills: 15,
          experience: 10,
          availability: 10,
          quality: 5,
        },
        AvailabilityFirst: {
          requiredSkills: 35,
          preferredSkills: 5,
          experience: 10,
          availability: 40,
          quality: 10,
        },
      },
    };
  }
  async changeDefaults(
    actorId: string,
    input: { weights: Weights; expectedVersion: number; reason: string },
  ) {
    await this.db
      .collection('matchdefaults')
      .updateOne(
        { _id: 'platform' as never },
        { $setOnInsert: { weights: DEFAULT_WEIGHTS, version: 0 } },
        { upsert: true },
      );
    return this.connection.transaction(async (session) => {
      const result = await this.db
        .collection('matchdefaults')
        .findOneAndUpdate(
          { _id: 'platform' as never, version: input.expectedVersion },
          { $set: { weights: input.weights }, $inc: { version: 1 } },
          { session, returnDocument: 'after' },
        );
      if (!result)
        throw failure(
          409,
          'MATCH_WEIGHTS_CHANGED',
          'Weights changed; reload',
          'تغيرت الأوزان، أعد التحميل',
        );
      await this.governance.record(
        actorId,
        'matching.defaults-changed',
        'platform',
        {
          weights: input.weights,
          reason: input.reason,
          version: result.version,
        },
        session,
      );
      return { weights: result.weights, version: result.version };
    });
  }
  async ownedProject(user: IdentityUser, id: string) {
    this.active(user);
    const catalog = await this.db
      .collection<ProjectCatalog>('projectcatalogs')
      .findOne({ _id: user.id, ownerDeleted: false, 'projects.id': id });
    const project = catalog?.projects.find((p) => p.id === id);
    if (!project || user.role !== 'Client')
      throw failure(
        404,
        'MATCH_PROJECT_UNAVAILABLE',
        'Project unavailable',
        'المشروع غير متاح',
      );
    if (project.status !== 'Open')
      throw failure(
        409,
        'MATCH_PROJECT_NOT_OPEN',
        'Matches require an open project',
        'المطابقات متاحة للمشاريع المفتوحة فقط',
      );
    return { catalog: catalog!, project };
  }
  async weights(user: IdentityUser, id: string) {
    const { project } = await this.ownedProject(user, id),
      defaults = await this.defaults();
    const row = await this.db
      .collection('matchprojectweights')
      .findOne({ _id: id as never });
    return {
      ...defaults,
      weights: (row?.weights ?? defaults.weights) as Weights,
      custom: Boolean(row?.weights),
      revision: project.revision,
    };
  }
  private async quota(
    id: string,
    limit: number,
    window: number,
    session?: ClientSession,
  ) {
    const now = Date.now(),
      key = id;
    const recent = {
      $filter: {
        input: { $ifNull: ['$events', []] },
        as: 'at',
        cond: { $gt: ['$$at', now - window] },
      },
    };
    await this.db.collection('matchlimits').updateOne(
      { _id: key as never },
      {
        $setOnInsert: { events: [], expiresAt: new Date(now + 2 * window) },
      },
      { upsert: true, session },
    );
    const claim = await this.db.collection('matchlimits').updateOne(
      { _id: key as never, $expr: { $lt: [{ $size: recent }, limit] } },
      [
        {
          $set: {
            events: { $concatArrays: [recent, [now]] },
            expiresAt: new Date(now + 2 * window),
          },
        },
      ],
      { session },
    );
    if (!claim.modifiedCount)
      throw failure(
        429,
        'MATCH_RATE_LIMIT',
        'Too many actions; retry later',
        'محاولات كثيرة، حاول لاحقًا',
      );
  }
  async setWeights(
    user: IdentityUser,
    id: string,
    expectedRevision: number,
    weights: Weights | null,
  ) {
    await this.ownedProject(user, id);
    const output = await this.connection.transaction(async (session) => {
      await this.touch(user, session);
      const result = await this.db
        .collection<ProjectCatalog>('projectcatalogs')
        .updateOne(
          {
            _id: user.id,
            projects: {
              $elemMatch: { id, status: 'Open', revision: expectedRevision },
            },
          },
          { $inc: { revision: 1, 'projects.$.revision': 1 } },
          { session },
        );
      if (!result.modifiedCount)
        throw failure(
          409,
          'MATCH_PROJECT_CHANGED',
          'The project changed; reload',
          'تم تعديل المشروع، أعد التحميل',
        );
      const old = await this.db
        .collection('matchprojectweights')
        .findOne({ _id: id as never }, { session });
      const previousWeights = (old?.weights ??
        (await this.defaults()).weights) as Weights;
      const unchanged =
        weights === null
          ? !old?.weights
          : Object.keys(weights).every(
              (key) =>
                weights[key as keyof Weights] ===
                previousWeights[key as keyof Weights],
            );
      if (unchanged)
        throw failure(
          400,
          'MATCH_WEIGHTS_UNCHANGED',
          'Weights are unchanged',
          'الأوزان لم تتغير',
        );
      await this.quota(`weights:${id}`, 10, 3600000, session);
      await this.db
        .collection('matchprojectweights')
        .updateOne(
          { _id: id as never },
          { $set: { weights, actorId: user.id } },
          { upsert: true, session },
        );
      await this.queue(
        `project:${id}`,
        user.id,
        { kind: 'project', projectId: id },
        session,
      );
      return { revision: expectedRevision + 1, preparing: true };
    });
    return output;
  }
  private async dataset() {
    const [people, teams, catalogs, limits] = await Promise.all([
      this.db
        .collection<Person>('users')
        .find({ status: UserStatus.Active, accountType: 'User' })
        .project<Person>({ passwordHash: 0, googleSubject: 0, authVersion: 0 })
        .toArray(),
      this.db.collection<Team>('teams').find({ live: true }).toArray(),
      this.db
        .collection<ProjectCatalog>('projectcatalogs')
        .find({ ownerDeleted: false })
        .toArray(),
      this.governance.limits(),
    ]);
    const developers = people.filter(
      (p) => p.role === 'Developer' && p.profileComplete && p.developerProfile,
    );
    const running = (id: string) =>
      catalogs.reduce(
        (n, c) =>
          n +
          c.projects.filter(
            (p) =>
              p.status === 'In Progress' &&
              (p.assignedDeveloperId === id ||
                p.activeParticipantIds?.includes(id)),
          ).length,
        0,
      );
    const individual = (p: Person): Candidate => {
      const profile = p.developerProfile!,
        atLimit = running(String(p._id)) >= limits.developerRunningProjects;
      return {
        id: String(p._id),
        type: 'Developer',
        name: p.fullName,
        headline: profile.headline,
        photo: profile.photo ? this.s3.getPublicUrl(profile.photo.key) : null,
        updatedAt: profile.updatedAt,
        verified: Boolean(p.developerVerified),
        availability: profile.availability,
        memberIds: [String(p._id)],
        profile: {
          skills: profile.skills,
          experience: profile.yearsOfExperience,
          availability:
            profile.availability === 'Available'
              ? 1
              : profile.availability === 'Busy'
                ? 0.5
                : 0,
          quality:
            0.3 +
            (p.developerVerified ? 0.3 : 0) +
            Math.min(profile.portfolio.length, 2) * 0.2,
          atLimit,
        },
      };
    };
    const candidates: Candidate[] = developers
      .filter((p) => p.developerProfile!.appearInRecommendations !== false)
      .map(individual);
    for (const team of teams) {
      const members = developers.filter((p) =>
        team.members.includes(String(p._id)),
      );
      if (
        team.status !== 'Active' ||
        !team.appearInRecommendations ||
        members.length < limits.teamMinActiveMembers ||
        !members.some((p) => String(p._id) === team.leaderId)
      )
        continue;
      const profiles = members.map(individual),
        atLimit = profiles.every((p) => p.profile.atLimit);
      candidates.push({
        id: team._id,
        type: 'Team',
        name: team.name,
        headline: team.description ?? '',
        photo: team.logo ? this.s3.getPublicUrl(team.logo.key) : null,
        updatedAt: team.contentUpdatedAt ?? team.updatedAt,
        verified: false,
        memberIds: members.map((p) => String(p._id)),
        availability: profiles.some((p) => p.availability === 'Available')
          ? 'Available'
          : profiles.some((p) => p.availability === 'Busy')
            ? 'Busy'
            : 'Not Available',
        profile: {
          skills: [...new Set(profiles.flatMap((p) => p.profile.skills))],
          experience:
            profiles.reduce((n, p) => n + p.profile.experience, 0) /
            profiles.length,
          availability:
            profiles.reduce(
              (n, p) => n + (p.profile.atLimit ? 0 : p.profile.availability),
              0,
            ) / profiles.length,
          quality:
            profiles.reduce((n, p) => n + p.profile.quality, 0) /
            profiles.length,
          atLimit,
        },
      });
    }
    const projects = catalogs
      .filter((c) =>
        people.some((p) => String(p._id) === c._id && p.role === 'Client'),
      )
      .flatMap((c) =>
        c.projects
          .filter((p) => p.status === 'Open')
          .map((p) => ({
            ...p,
            ownerId: c._id,
            clientName:
              people.find((u) => String(u._id) === c._id)?.clientProfile
                ?.companyName ||
              people.find((u) => String(u._id) === c._id)!.fullName,
          })),
      );
    return {
      people,
      developers,
      teams,
      candidates,
      projects,
      limits,
      individual,
    };
  }
  private async team(user: IdentityUser, id: string) {
    const team = await this.db
      .collection<Team>('teams')
      .findOne({ _id: id, leaderId: user.id, live: true });
    if (!team)
      throw failure(
        403,
        'MATCH_TEAM_LEAD_REQUIRED',
        'Only the current Team Lead can use this feature',
        'الميزة متاحة لقائد الفريق الحالي فقط',
      );
    return team;
  }
  private async authorizeScope(user: IdentityUser, scope: string) {
    this.active(user);
    if (scope.startsWith('project:')) {
      if (
        !(await this.db
          .collection<ProjectCatalog>('projectcatalogs')
          .findOne({ _id: user.id, 'projects.id': scope.slice(8) }))
      )
        throw failure(
          403,
          'MATCH_SCOPE_FORBIDDEN',
          'Project ownership required',
          'يلزم امتلاك المشروع',
        );
    } else if (scope.startsWith('team:'))
      await this.team(user, scope.split(':')[1]);
    else if (scope !== `user:${user.id}:projects`)
      throw failure(
        403,
        'MATCH_SCOPE_FORBIDDEN',
        'Suggestions unavailable',
        'الترشيحات غير متاحة',
      );
  }
  private async queue(
    id: string,
    actorId: string,
    params: Record<string, unknown>,
    session?: ClientSession,
  ) {
    await this.db.collection('matchjobs').updateOne(
      { _id: id as never },
      {
        $set: { actorId, params, requestedAt: new Date() },
        $setOnInsert: { leaseUntil: new Date(0) },
      },
      { upsert: true, session },
    );
  }
  private async context(
    user: IdentityUser,
    params: { kind: string; projectId?: string; teamId?: string },
  ) {
    const owned =
      params.kind === 'project'
        ? await this.ownedProject(user, params.projectId!)
        : undefined;
    if (params.kind !== 'project' && user.role !== 'Developer')
      throw failure(
        403,
        'MATCH_DEVELOPER_REQUIRED',
        'Developer account required',
        'يلزم حساب مطور',
      );
    if (params.teamId) await this.team(user, params.teamId);
    const data = await this.dataset(),
      defaults = await this.defaults();
    if (params.kind === 'project') {
      const { project } = owned!;
      const config = await this.weights(user, project.id);
      const candidates = data.candidates.filter(
        (c) =>
          c.id !== user.id &&
          (project.engagementType === 'Either' ||
            project.engagementType ===
              (c.type === 'Team' ? 'Team' : 'Individual')),
      );
      return {
        scope: `project:${project.id}`,
        data,
        entries: candidates.map((c) => ({
          id: c.id,
          type: c.type,
          score: matchScore(project, c.profile, config.weights),
        })),
        fingerprint: digest([
          MATCH_ALGORITHM_VERSION,
          project,
          config.weights,
          candidates.map((c) => [c.id, c.profile, c.updatedAt]),
        ]),
        context: project.id,
        project,
      };
    }
    if (user.role !== 'Developer')
      throw failure(
        403,
        'MATCH_DEVELOPER_REQUIRED',
        'Developer account required',
        'يلزم حساب مطور',
      );
    const person = data.developers.find((p) => String(p._id) === user.id);
    if (!person)
      throw failure(
        409,
        'MATCH_PROFILE_INCOMPLETE',
        'Complete your profile to get recommendations',
        'أكمل ملفك الشخصي للحصول على ترشيحات',
      );
    let candidate = data.individual(person),
      team: Team | undefined;
    if (params.teamId) {
      team = await this.team(user, params.teamId);
      candidate =
        data.candidates.find((c) => c.type === 'Team' && c.id === team!._id) ??
        this.teamCandidateForOwn(team, data);
    }
    const scope = params.teamId
      ? `team:${params.teamId}:projects`
      : `user:${user.id}:projects`;
    const blockedApps = await this.db
      .collection('applications')
      .find(
        params.teamId
          ? { teamId: params.teamId }
          : { developerId: user.id, type: 'Individual' },
      )
      .toArray();
    const invites = await this.db
      .collection('projectdirectinvitations')
      .find({
        targetId: params.teamId ?? user.id,
        status: 'Pending',
        expiresAt: { $gt: new Date() },
      })
      .toArray();
    const projects = data.projects.filter(
      (p) =>
        p.ownerId !== user.id &&
        (p.engagementType === 'Either' ||
          p.engagementType === (params.teamId ? 'Team' : 'Individual')) &&
        !blockedApps.some((a) => a.projectId === p.id) &&
        !invites.some((i) => i.projectId === p.id),
    );
    return {
      scope,
      data,
      entries: projects.map((p) => ({
        id: p.id,
        type: 'Project' as const,
        score: matchScore(p, candidate.profile, defaults.weights),
      })),
      fingerprint: digest([
        MATCH_ALGORITHM_VERSION,
        projects,
        candidate.profile,
        defaults.weights,
      ]),
      context: params.teamId ?? user.id,
      candidate,
      team,
    };
  }
  private teamCandidateForOwn(
    team: Team,
    data: Awaited<ReturnType<MatchingService['dataset']>>,
  ): Candidate {
    const members = data.developers.filter((p) =>
      team.members.includes(String(p._id)),
    );
    if (
      team.status !== 'Active' ||
      members.length < data.limits.teamMinActiveMembers
    )
      throw failure(
        409,
        'MATCH_TEAM_INACTIVE',
        'Your team needs more active members',
        'يحتاج الفريق إلى أعضاء نشطين أكثر',
      );
    const profiles = members.map((p) => data.individual(p).profile);
    return {
      id: team._id,
      type: 'Team',
      name: team.name,
      headline: '',
      photo: null,
      updatedAt: team.updatedAt,
      verified: false,
      memberIds: team.members,
      availability: 'Available',
      profile: {
        skills: [...new Set(profiles.flatMap((p) => p.skills))],
        experience:
          profiles.reduce((n, p) => n + p.experience, 0) / profiles.length,
        availability:
          profiles.reduce((n, p) => n + (p.atLimit ? 0 : p.availability), 0) /
          profiles.length,
        quality: profiles.reduce((n, p) => n + p.quality, 0) / profiles.length,
        atLimit: profiles.every((p) => p.atLimit),
      },
    };
  }
  async list(
    user: IdentityUser,
    params: { kind: string; projectId?: string; teamId?: string },
    page = 1,
    type = 'All',
  ) {
    this.active(user);
    const current = await this.context(user, params),
      cached = await this.db
        .collection<Cache>('matchcaches')
        .findOne({ _id: current.scope });
    if (
      'project' in current &&
      current.project &&
      !current.project.requiredSkills.length
    )
      return {
        status: 'Ready',
        updatedAt: null,
        items: [],
        page,
        total: 0,
        hint: {
          en: 'Add required skills to your project to see matches',
          ar: 'أضف المهارات المطلوبة لمشروعك لعرض المطابقات',
        },
        editPath: `/projects/${current.project.id}`,
      };
    const stale =
      !cached ||
      cached.fingerprint !== current.fingerprint ||
      Date.now() - +cached.updatedAt >
        (params.kind === 'project' ? 86400000 : 3600000);
    if (stale) await this.queue(current.scope, user.id, params);
    const hidden = await this.db
      .collection<Feedback>('matchfeedback')
      .find({ scope: current.scope, value: 'Bad' })
      .toArray();
    const available = new Map(
      current.entries.map((e) => [`${e.type}:${e.id}`, e]),
    );
    // Re-check canonical eligibility even while returning an older score snapshot.
    const eligible = (cached?.entries ?? []).filter(
      (e) =>
        available.has(`${e.type}:${e.id}`) &&
        !hidden.some((f) => f.targetId === e.id && f.targetType === e.type),
    );
    const selected = eligible.filter(
      (e) =>
        type === 'All' ||
        (type === 'Teams' ? e.type === 'Team' : e.type === 'Developer'),
    );
    const filtered = type === 'All' ? eligible : selected;
    const items = await Promise.all(
      filtered.slice((page - 1) * 10, page * 10).map(async (e) => {
        const feedback = await this.db
          .collection<Feedback>('matchfeedback')
          .findOne({ _id: this.feedbackKey(current.scope, e.type, e.id) });
        const exposureId = await this.expose(
          user,
          current.scope,
          current.context,
          e.id,
          e.type,
          params.teamId,
        );
        if (e.type === 'Project') {
          const p = current.data.projects.find((p) => p.id === e.id)!;
          const pending = await this.db
            .collection('applications')
            .countDocuments({
              status: 'Pending',
              ...(params.teamId
                ? { teamId: params.teamId }
                : { developerId: user.id, type: 'Individual' }),
            });
          const atLimit =
            'candidate' in current && current.candidate?.profile.atLimit;
          const pendingLimit = params.teamId
            ? current.data.limits.teamPendingApplications
            : current.data.limits.individualPendingApplications;
          return {
            ...e,
            id: p.id,
            exposureId,
            feedback: feedback
              ? {
                  id: feedback._id,
                  value: feedback.value,
                  revision: feedback.revision,
                }
              : null,
            title: p.title,
            clientName: p.clientName,
            description: p.description.slice(0, 150),
            requiredSkills: p.requiredSkills,
            budget: p.budget,
            publishedAt: p.publishedAt,
            path: `/projects/${p.id}`,
            canApply: !atLimit && pending < pendingLimit,
            blockedReason: atLimit
              ? 'APPLICATION_RUNNING_LIMIT'
              : pending >= pendingLimit
                ? 'APPLICATION_PENDING_LIMIT'
                : null,
          };
        }
        const c = current.data.candidates.find(
          (c) => c.id === e.id && c.type === e.type,
        )!;
        const [applied, invited] = await Promise.all([
          this.db.collection('applications').findOne({
            projectId: params.projectId,
            ...(c.type === 'Team'
              ? { teamId: c.id }
              : { developerId: c.id, type: 'Individual' }),
          }),
          this.db.collection('projectdirectinvitations').findOne({
            projectId: params.projectId,
            targetId: c.id,
            status: 'Pending',
            expiresAt: { $gt: new Date() },
          }),
        ]);
        return {
          ...e,
          exposureId,
          name: c.name,
          photo: c.photo,
          headline: c.headline,
          availability: c.availability,
          experience: c.profile.experience,
          verified: c.verified,
          atLimit: c.profile.atLimit,
          applied: Boolean(applied),
          invited: Boolean(invited),
          canInvite: !applied && !invited,
          feedback: feedback
            ? {
                id: feedback._id,
                value: feedback.value,
                revision: feedback.revision,
              }
            : null,
          path:
            c.type === 'Team'
              ? `/teams/${c.id}/profile`
              : `/developers/${c.id}/profile`,
        };
      }),
    );
    return {
      status: stale ? 'Preparing' : 'Ready',
      updatedAt: cached?.updatedAt ?? null,
      items,
      page,
      total: filtered.length,
      typeOptions: {
        Developers: eligible.some((e) => e.type === 'Developer'),
        Teams: eligible.some((e) => e.type === 'Team'),
      },
      customWeights:
        params.kind === 'project'
          ? (await this.weights(user, params.projectId!)).custom
          : false,
    };
  }
  async refresh(user: IdentityUser, id: string) {
    await this.ownedProject(user, id);
    await this.quota(`refresh:${id}`, 1, 600000);
    await this.queue(`project:${id}`, user.id, {
      kind: 'project',
      projectId: id,
    });
    return { preparing: true };
  }
  private feedbackKey(scope: string, type: string, id: string) {
    return digest([scope, type, id]);
  }
  private async expose(
    user: IdentityUser,
    scope: string,
    context: string,
    targetId: string,
    targetType: Entry['type'],
    teamId?: string,
  ) {
    const hash = digest([user.id, scope, context, targetId, targetType]);
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    await this.db.collection<Exposure>('matchexposures').updateOne(
      { _id: id },
      {
        $setOnInsert: {
          actorId: user.id,
          scope,
          context,
          targetId,
          targetType,
          teamId,
        },
        $set: {
          shownAt: new Date(),
          expiresAt: new Date(Date.now() + 90 * 86400000),
        },
      },
      { upsert: true },
    );
    return id;
  }
  async feedback(user: IdentityUser, input: z.output<typeof feedbackInput>) {
    this.active(user);
    const exposure = await this.db
      .collection<Exposure>('matchexposures')
      .findOne({
        _id: input.exposureId,
        actorId: user.id,
        expiresAt: { $gt: new Date() },
      });
    if (!exposure)
      throw failure(
        404,
        'MATCH_EXPOSURE_REQUIRED',
        'Only shown matches can receive feedback',
        'التقييم متاح للمطابقات التي عُرضت لك فقط',
      );
    // A shown project may have closed; ownership remains required, not Open status.
    if (exposure.teamId) await this.team(user, exposure.teamId);
    if (
      exposure.scope.startsWith('project:') &&
      !(await this.db
        .collection<ProjectCatalog>('projectcatalogs')
        .findOne({ _id: user.id, 'projects.id': exposure.context }))
    )
      throw failure(
        403,
        'MATCH_SCOPE_FORBIDDEN',
        'Project ownership required',
        'يلزم امتلاك المشروع',
      );
    return this.connection.transaction(async (session) => {
      await this.touch(user, session);
      await this.quota(`feedback:${user.id}`, 60, 3600000, session);
      if (exposure.teamId) await this.touchTeam(user, exposure.teamId, session);
      const id = this.feedbackKey(
          exposure.scope,
          exposure.targetType,
          exposure.targetId,
        ),
        collection = this.db.collection<Feedback>('matchfeedback');
      const old = await collection.findOne({ _id: id }, { session });
      if ((old?.revision ?? 0) !== input.expectedRevision)
        throw failure(
          409,
          'MATCH_FEEDBACK_CHANGED',
          'Feedback changed; reload',
          'تغير التقييم، أعد التحميل',
        );
      const now = new Date(),
        next = {
          _id: id,
          scope: exposure.scope,
          actorId: user.id,
          teamId: exposure.teamId,
          context: exposure.context,
          targetId: exposure.targetId,
          targetType: exposure.targetType,
          value: input.value,
          reason: input.reason,
          comment: input.comment.replace(
            /<[^>]*>|https?:\/\/\S+|www\.\S+/gi,
            '',
          ),
          revision: (old?.revision ?? 0) + 1,
          updatedAt: now,
          expiresAt: new Date(+now + 365 * 86400000),
        };
      await collection.replaceOne({ _id: id }, next, { upsert: true, session });
      return {
        id,
        revision: next.revision,
        hidden: input.value === 'Bad',
        undoUntil: new Date(+now + 10000),
      };
    });
  }
  async hidden(user: IdentityUser, scope: string, page: number) {
    await this.authorizeScope(user, scope);
    const rows = await this.db
      .collection<Feedback>('matchfeedback')
      .find({ scope, value: 'Bad' })
      .sort({ updatedAt: -1, _id: 1 })
      .skip((page - 1) * 10)
      .limit(10)
      .toArray();
    return {
      items: rows.map((r) => ({
        id: r._id,
        targetId: r.targetId,
        targetType: r.targetType,
        revision: r.revision,
        updatedAt: r.updatedAt,
      })),
      page,
    };
  }
  async removeFeedback(
    user: IdentityUser,
    id: string,
    revision: number,
    undo: boolean,
  ) {
    this.active(user);
    const row = await this.db
      .collection<Feedback>('matchfeedback')
      .findOne({ _id: id });
    if (!row)
      throw failure(
        404,
        'MATCH_FEEDBACK_UNAVAILABLE',
        'Feedback unavailable',
        'التقييم غير متاح',
      );
    if (row.teamId) await this.team(user, row.teamId);
    else if (row.actorId !== user.id)
      throw failure(
        404,
        'MATCH_FEEDBACK_UNAVAILABLE',
        'Feedback unavailable',
        'التقييم غير متاح',
      );
    return this.connection.transaction(async (session) => {
      await this.touch(user, session);
      if (row.teamId) await this.touchTeam(user, row.teamId, session);
      await this.quota(`feedback:${user.id}`, 60, 3600000, session);
      const result = await this.db
        .collection<Feedback>('matchfeedback')
        .updateOne(
          {
            _id: id,
            revision,
            ...(undo
              ? { updatedAt: { $gte: new Date(Date.now() - 10000) } }
              : {}),
          },
          {
            $unset: { value: '', reason: '', comment: '' },
            $inc: { revision: 1 },
          },
          { session },
        );
      if (!result.modifiedCount)
        throw failure(
          409,
          'MATCH_FEEDBACK_CHANGED',
          'Feedback changed or undo expired',
          'تغير التقييم أو انتهت مهلة التراجع',
        );
      return { removed: true, revision: revision + 1 };
    });
  }
  async missingProjects(user: IdentityUser, teamId: string) {
    this.active(user);
    await this.team(user, teamId);
    const data = await this.dataset();
    const applied = await this.db
      .collection('applications')
      .find({ teamId })
      .toArray();
    return {
      items: data.projects
        .filter(
          (p) =>
            p.engagementType !== 'Individual' &&
            !applied.some((a) => a.projectId === p.id),
        )
        .slice(0, 100)
        .map((p) => ({ id: p.id, title: p.title })),
    };
  }
  async missing(
    user: IdentityUser,
    teamId: string,
    input: z.output<typeof missingInput>,
  ) {
    this.active(user);
    const team = await this.team(user, teamId),
      data = await this.dataset();
    if (team.members.length >= data.limits.teamMaxMembers)
      throw failure(409, 'MATCH_TEAM_FULL', 'Your team is full', 'فريقك مكتمل');
    let target = input.skills ?? [];
    if (input.projectId) {
      const options = await this.missingProjects(user, teamId);
      if (!options.items.some((p) => p.id === input.projectId))
        throw failure(
          409,
          'MATCH_PROJECT_UNAVAILABLE',
          'Project is unavailable',
          'المشروع غير متاح',
        );
      target = data.projects.find(
        (p) => p.id === input.projectId,
      )!.requiredSkills;
    }
    if (!(await this.skills.validIds(target)))
      throw failure(
        400,
        'SKILL_INVALID',
        'Choose valid catalog skills',
        'اختر مهارات صالحة من القائمة',
      );
    const members = data.developers.filter((p) =>
      team.members.includes(String(p._id)),
    );
    const covered = target.filter((s) =>
        members.some((p) => p.developerProfile!.skills.includes(s)),
      ),
      missing = target.filter((s) => !covered.includes(s));
    const hidden = await this.db
      .collection<Feedback>('matchfeedback')
      .find({
        scope: `team:${teamId}:members`,
        value: 'Bad',
      })
      .toArray();
    const ranked = data.candidates
      .filter(
        (c) =>
          c.type === 'Developer' &&
          !team.members.includes(c.id) &&
          c.id !== user.id &&
          !team.invitations.some(
            (i) =>
              i.recipientId === c.id &&
              i.status === 'Pending' &&
              i.expiresAt > new Date(),
          ) &&
          missing.some((s) => c.profile.skills.includes(s)) &&
          !hidden.some((h) => h.targetId === c.id),
      )
      .map((c) => ({
        candidate: c,
        result: matchScore(
          { requiredSkills: missing, minimumYearsOfExperience: 5 },
          c.profile,
          {
            requiredSkills: 60,
            preferredSkills: 0,
            experience: 10,
            availability: 20,
            quality: 10,
          },
        ),
      }))
      .sort(
        (a, b) =>
          b.result.score - a.result.score ||
          +b.candidate.updatedAt - +a.candidate.updatedAt ||
          a.candidate.id.localeCompare(b.candidate.id),
      )
      .slice(0, 20);
    const items = await Promise.all(
      ranked
        .slice((input.page - 1) * 10, input.page * 10)
        .map(async ({ candidate: c, result }) => {
          const feedback = await this.db
            .collection<Feedback>('matchfeedback')
            .findOne({
              _id: this.feedbackKey(
                `team:${teamId}:members`,
                'Developer',
                c.id,
              ),
            });
          return {
            id: c.id,
            name: c.name,
            photo: c.photo,
            headline: c.headline,
            availability: c.availability,
            atLimit: c.profile.atLimit,
            score: result,
            exposureId: await this.expose(
              user,
              `team:${teamId}:members`,
              digest([...target].sort()),
              c.id,
              'Developer',
              teamId,
            ),
            canInvite: true,
            feedback: feedback
              ? {
                  id: feedback._id,
                  value: feedback.value,
                  revision: feedback.revision,
                }
              : null,
          };
        }),
    );
    return {
      covered: covered.map((skill) => ({
        skill,
        members: members
          .filter((p) => p.developerProfile!.skills.includes(skill))
          .map((p) => ({ id: String(p._id), name: p.fullName })),
      })),
      missing,
      items,
      page: input.page,
      total: ranked.length,
    };
  }
  async signal(
    user: IdentityUser,
    exposureId: string,
    action: 'Opened' | 'ApplicationStarted',
  ) {
    this.active(user);
    const e = await this.db.collection<Exposure>('matchexposures').findOne({
      _id: exposureId,
      actorId: user.id,
      expiresAt: { $gt: new Date() },
    });
    if (!e)
      throw failure(
        404,
        'MATCH_EXPOSURE_REQUIRED',
        'Exposure unavailable',
        'سجل العرض غير متاح',
      );
    if (e.teamId) await this.team(user, e.teamId);
    if (action === 'ApplicationStarted' && e.targetType !== 'Project')
      throw failure(
        400,
        'MATCH_SIGNAL_INVALID',
        'Invalid action',
        'إجراء غير صالح',
      );
    await this.db.collection('matchsignals').updateOne(
      { _id: `${e._id}:${action}` as never },
      {
        $setOnInsert: {
          actorId: user.id,
          scope: e.scope,
          targetId: e.targetId,
          targetType: e.targetType,
          action,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
      { upsert: true },
    );
    return { recorded: true };
  }
  async totals() {
    return {
      items: await this.db
        .collection<Feedback>('matchfeedback')
        .aggregate([
          {
            $match: {
              value: { $exists: true },
              expiresAt: { $gt: new Date() },
            },
          },
          {
            $group: {
              _id: { type: '$targetType', value: '$value', reason: '$reason' },
              count: { $sum: 1 },
            },
          },
        ])
        .toArray(),
      signals: await this.db
        .collection('matchsignals')
        .aggregate([{ $group: { _id: '$action', count: { $sum: 1 } } }])
        .toArray(),
    };
  }
  async captureConversions() {
    for (const collection of ['applications', 'projectdirectinvitations']) {
      for await (const row of this.db
        .collection(collection)
        .find({
          matchingExposureId: { $type: 'string' },
          matchingSignalRecorded: { $ne: true },
        })
        .limit(100)) {
        const exposure = await this.db
          .collection<Exposure>('matchexposures')
          .findOne({ _id: row.matchingExposureId });
        if (exposure) {
          const action =
            collection === 'applications'
              ? 'ApplicationSubmitted'
              : 'InvitationSent';
          await this.db.collection('matchsignals').updateOne(
            { _id: `${collection}:${String(row._id)}` as never },
            {
              $setOnInsert: {
                actorId: exposure.actorId,
                scope: exposure.scope,
                targetId: exposure.targetId,
                targetType: exposure.targetType,
                action,
                createdAt: row.createdAt,
                expiresAt: new Date(Date.now() + 365 * 86400000),
              },
            },
            { upsert: true },
          );
        }
        await this.db
          .collection(collection)
          .updateOne(
            { _id: row._id },
            { $set: { matchingSignalRecorded: true } },
          );
      }
    }
    for await (const team of this.db
      .collection<Team>('teams')
      .find({
        invitations: {
          $elemMatch: {
            matchingExposureId: { $type: 'string' },
            matchingSignalRecorded: { $ne: true },
          },
        },
      })
      .limit(100))
      for (const invitation of team.invitations.filter(
        (i) => i.matchingExposureId && !i.matchingSignalRecorded,
      )) {
        const exposure = await this.db
          .collection<Exposure>('matchexposures')
          .findOne({ _id: invitation.matchingExposureId! });
        if (!exposure) {
          await this.db
            .collection<Team>('teams')
            .updateOne(
              { _id: team._id, 'invitations.id': invitation.id },
              { $set: { 'invitations.$.matchingSignalRecorded': true } },
            );
          continue;
        }
        await this.db.collection('matchsignals').updateOne(
          { _id: `team-invitation:${invitation.id}` as never },
          {
            $setOnInsert: {
              actorId: exposure.actorId,
              scope: exposure.scope,
              targetId: exposure.targetId,
              targetType: exposure.targetType,
              action: 'InvitationSent',
              createdAt: invitation.createdAt,
              expiresAt: new Date(Date.now() + 365 * 86400000),
            },
          },
          { upsert: true },
        );
        await this.db
          .collection<Team>('teams')
          .updateOne(
            { _id: team._id, 'invitations.id': invitation.id },
            { $set: { 'invitations.$.matchingSignalRecorded': true } },
          );
      }
    for await (const invitation of this.db
      .collection('teaminvitationarchives')
      .find({
        matchingExposureId: { $type: 'string' },
        matchingSignalRecorded: { $ne: true },
      })
      .limit(100)) {
      const exposure = await this.db
        .collection<Exposure>('matchexposures')
        .findOne({ _id: invitation.matchingExposureId });
      if (exposure)
        await this.db.collection('matchsignals').updateOne(
          { _id: `team-invitation:${String(invitation._id)}` as never },
          {
            $setOnInsert: {
              actorId: exposure.actorId,
              scope: exposure.scope,
              targetId: exposure.targetId,
              targetType: exposure.targetType,
              action: 'InvitationSent',
              createdAt: invitation.createdAt,
              expiresAt: new Date(Date.now() + 365 * 86400000),
            },
          },
          { upsert: true },
        );
      await this.db
        .collection('teaminvitationarchives')
        .updateOne(
          { _id: invitation._id },
          { $set: { matchingSignalRecorded: true } },
        );
    }
  }
  @Interval(1000) tick() {
    if (!this.running) {
      this.running = true;
      void this.work()
        .catch(() => this.logger.warn('Match preparation will retry'))
        .finally(() => {
          this.running = false;
        });
    }
  }
  async work() {
    if (Date.now() - this.lastConversions >= 30000) {
      await this.captureConversions();
      this.lastConversions = Date.now();
    }
    for (let i = 0; i < 10; i++) {
      const lease = randomUUID(),
        job = await this.db
          .collection('matchjobs')
          .findOneAndUpdate(
            { leaseUntil: { $lte: new Date() } },
            { $set: { leaseUntil: new Date(Date.now() + 60000), lease } },
            { returnDocument: 'after', sort: { requestedAt: 1 } },
          );
      if (!job) break;
      try {
        const person = await this.db.collection<Person>('users').findOne({
          _id: new Types.ObjectId(job.actorId),
          status: UserStatus.Active,
        });
        if (!person) {
          await this.db
            .collection('matchjobs')
            .deleteOne({ _id: job._id, lease });
          continue;
        }
        const current = await this.context(
          { ...person, id: String(person._id) } as IdentityUser,
          job.params,
        );
        const entries = current.entries
          .filter((e) => e.score.score >= 30)
          .sort(
            (a, b) =>
              b.score.score - a.score.score ||
              this.recency(current, b.id) - this.recency(current, a.id) ||
              a.id.localeCompare(b.id),
          )
          .slice(0, job.params.kind === 'project' ? 50 : 30);
        await this.db.collection<Cache>('matchcaches').replaceOne(
          { _id: current.scope },
          {
            fingerprint: current.fingerprint,
            entries,
            updatedAt: new Date(),
            expiresAt: new Date(Date.now() + 7 * 86400000),
          },
          { upsert: true },
        );
        await this.db
          .collection('matchjobs')
          .deleteOne({ _id: job._id, lease, requestedAt: job.requestedAt });
        await this.db
          .collection('matchjobs')
          .updateOne(
            { _id: job._id, lease },
            { $set: { leaseUntil: new Date(0) } },
          );
      } catch (error) {
        if (
          error instanceof HttpException &&
          [403, 404, 409].includes(error.getStatus())
        ) {
          await this.db
            .collection('matchjobs')
            .deleteOne({ _id: job._id, lease });
          continue;
        }
        await this.db.collection('matchjobs').updateOne(
          { _id: job._id, lease },
          {
            $set: {
              leaseUntil: new Date(Date.now() + 30000),
              failedAt: new Date(),
            },
          },
        );
      }
    }
  }
  private recency(
    current: Awaited<ReturnType<MatchingService['context']>>,
    id: string,
  ) {
    return +(
      current.data.candidates.find((c) => c.id === id)?.updatedAt ??
      current.data.projects.find((p) => p.id === id)?.publishedAt ??
      new Date(0)
    );
  }
}
