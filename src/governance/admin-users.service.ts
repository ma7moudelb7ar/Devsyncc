import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Model, Types, type Connection, type ClientSession } from 'mongoose';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  USER_MODEL,
  UserStatus,
  UserRole,
  type User,
} from '../users/user.schema.js';
import { GovernanceService, governanceError } from './governance.service.js';
const decisionText = z
  .string()
  .trim()
  .min(20)
  .max(1000)
  .refine(
    (value) => !/<[^>]*>|https?:\/\/|www\./i.test(value),
    'Plain text without links is required',
  );
export const suspensionInput = z
  .object({
    reason: z.enum([
      'Spam',
      'Fraud',
      'Harassment',
      'Inappropriate Content',
      'Repeated Violations',
      'Fake Identity',
      'Security Risk',
      'Other',
    ]),
    durationDays: z.union([
      z.literal(7),
      z.literal(14),
      z.literal(30),
      z.null(),
    ]),
    internalNote: decisionText,
    message: decisionText,
    caseId: z
      .string()
      .regex(/^(?:[a-f0-9]{64}|[a-f0-9-]{36})$/)
      .optional(),
    expectedRevision: z.number().int().nonnegative(),
    confirm: z.literal(true),
  })
  .strict();
export const reactivationInput = z
  .object({
    reason: decisionText,
    expectedRevision: z.number().int().nonnegative(),
    confirm: z.literal(true),
  })
  .strict();
@Injectable()
export class AdminUsersService {
  private running?: Promise<void>;
  private logger = new Logger(AdminUsersService.name);
  constructor(
    @InjectModel(USER_MODEL) readonly users: Model<User>,
    @InjectConnection() private connection: Connection,
    @Inject(GovernanceService) private governance: GovernanceService,
  ) {}
  async list(input: {
    page: number;
    search?: string;
    status?: UserStatus;
    role?: 'Developer' | 'Client';
  }) {
    const search = input.search?.trim();
    const literal =
      search && search.length >= 2
        ? search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        : undefined;
    const filter = {
      accountType: 'User' as const,
      ...(input.status ? { status: input.status } : {}),
      ...(input.role ? { role: input.role as UserRole } : {}),
      ...(literal
        ? {
            $or: [
              { fullName: { $regex: literal, $options: 'i' } },
              { email: { $regex: literal, $options: 'i' } },
            ],
          }
        : {}),
    };
    return {
      items: await this.users
        .find(filter)
        .select(
          'fullName email role status suspension profileRevision createdAt',
        )
        .sort({ createdAt: -1, _id: 1 })
        .skip((input.page - 1) * 20)
        .limit(20)
        .lean(),
      total: await this.users.countDocuments(filter),
      page: input.page,
    };
  }
  async target(id: string, session?: ClientSession) {
    if (!Types.ObjectId.isValid(id))
      throw governanceError(
        404,
        'USER_UNAVAILABLE',
        'Regular user not found',
        'حساب المستخدم غير موجود',
      );
    const user = await this.users
      .findById(id)
      .session(session ?? null)
      .select(
        'fullName email role status suspension profileRevision emailVerifiedAt accountType',
      )
      .lean();
    if (!user || user.accountType !== 'User')
      throw governanceError(
        404,
        'USER_UNAVAILABLE',
        'Regular user not found',
        'حساب المستخدم غير موجود',
      );
    return user;
  }
  async impact(id: string, session?: ClientSession) {
    const user = await this.target(id, session);
    const db = this.connection.db!;
    const [ledTeams, pendingApplications, pendingInvitations, projects] =
      await Promise.all([
        db
          .collection('teams')
          .countDocuments({ leaderId: id, live: true }, { session }),
        db.collection('applications').countDocuments(
          {
            status: 'Pending',
            $or: [{ developerId: id }, { participantIds: id }, { ownerId: id }],
          },
          { session },
        ),
        db
          .collection('projectdirectinvitations')
          .countDocuments(
            { status: 'Pending', $or: [{ targetId: id }, { ownerId: id }] },
            { session },
          ),
        db
          .collection('projectcatalogs')
          .aggregate(
            [
              { $unwind: '$projects' },
              {
                $match: {
                  $or: [
                    { _id: id },
                    { 'projects.assignedDeveloperId': id },
                    { 'projects.activeParticipantIds': id },
                  ],
                },
              },
              { $group: { _id: '$projects.status', count: { $sum: 1 } } },
            ],
            { session },
          )
          .toArray(),
      ]);
    return {
      affectedOtherUsers: (await this.affected(id, session)).length,
      revision: user.profileRevision ?? 0,
      status: user.status,
      ledTeams,
      pendingApplications,
      pendingInvitations,
      openProjectsHidden:
        user.role === 'Client'
          ? (projects.find((p) => p._id === 'Open')?.count ?? 0)
          : 0,
      runningProjectsContinue:
        projects.find((p) => p._id === 'In Progress')?.count ?? 0,
      sessionsRemainValid: true,
    };
  }
  private async affected(id: string, session?: ClientSession) {
    const db = this.connection.db!,
      teams = await db
        .collection('teams')
        .find({ leaderId: id, live: true }, { projection: { _id: 1 }, session })
        .toArray();
    const catalogs = await db
      .collection('projectcatalogs')
      .find(
        {
          $or: [
            { _id: id as never, 'projects.status': 'In Progress' },
            {
              projects: {
                $elemMatch: {
                  status: 'In Progress',
                  $or: [
                    { assignedDeveloperId: id },
                    { activeParticipantIds: id },
                    {
                      assignedTeamId: {
                        $in: teams.map((team) => String(team._id)),
                      },
                    },
                  ],
                },
              },
            },
          ],
        },
        { projection: { _id: 1, projects: 1 }, session },
      )
      .toArray();
    const recipients = new Set<string>();
    for (const catalog of catalogs)
      for (const project of catalog.projects)
        if (
          project.status === 'In Progress' &&
          (String(catalog._id) === id ||
            project.assignedDeveloperId === id ||
            project.activeParticipantIds?.includes(id) ||
            teams.some((team) => String(team._id) === project.assignedTeamId))
        ) {
          recipients.add(String(catalog._id));
          for (const participant of project.activeParticipantIds ?? [])
            recipients.add(String(participant));
          if (project.assignedDeveloperId)
            recipients.add(String(project.assignedDeveloperId));
        }
    recipients.delete(id);
    return [...recipients];
  }
  async detail(actorId: string, id: string) {
    const user = await this.target(id);
    await this.governance.record(actorId, 'user.opened', id, {});
    const warnings = await this.connection
      .db!.collection('moderationcases')
      .countDocuments({
        kind: 'Report',
        subjectUserId: id,
        status: 'Resolved',
        'decision.action': { $in: ['Warn', 'WarnAndRemove'] },
      });
    return {
      warnings,
      suspensionSuggested: warnings >= 3,
      user,
      impact: await this.impact(id),
      history: await this.governance.audit
        .find({
          targetId: id,
          action: {
            $in: [
              'user.suspended',
              'user.reactivated',
              'user.auto-reactivated',
            ],
          },
        })
        .sort({ at: -1 })
        .limit(100)
        .lean(),
    };
  }
  async notify(
    userId: string,
    eventId: string,
    message: { en: string; ar: string },
    session: ClientSession,
    inAppOnly = false,
  ) {
    await this.connection.db!.collection('activitytasks').updateOne(
      { _id: eventId as never },
      {
        $setOnInsert: {
          userId,
          inAppOnly,
          kind: 'account-status',
          message,
          link: '/account/status',
          email: !inAppOnly,
          preference: 'applicationEmails',
          createdAt: new Date(),
          leaseUntil: new Date(0),
          attempts: 0,
          done: false,
        },
      },
      { upsert: true, session },
    );
  }
  async suspend(
    actorId: string,
    id: string,
    input: z.output<typeof suspensionInput>,
  ) {
    if (id === actorId)
      throw governanceError(
        403,
        'SELF_ACTION_FORBIDDEN',
        'You cannot suspend yourself',
        'لا يمكنك تعليق حسابك',
      );
    return this.connection.transaction(async (session) => {
      const user = await this.target(id, session);
      const busy = await this.users
        .exists({ _id: id, 'teamLease.until': { $gt: new Date() } })
        .session(session);
      if (busy)
        throw governanceError(
          409,
          'USER_OPERATION_IN_PROGRESS',
          'A user operation is in progress; refresh the impact and retry',
          'توجد عملية جارية للمستخدم، أعد تحميل الأثر وحاول مجددًا',
        );
      if (user.status === UserStatus.Suspended)
        throw governanceError(
          409,
          'ALREADY_SUSPENDED',
          'Account is already suspended',
          'الحساب معلق بالفعل',
        );
      if ((user.profileRevision ?? 0) !== input.expectedRevision)
        throw governanceError(
          409,
          'IMPACT_CHANGED',
          'Reload the impact preview before confirming',
          'أعد تحميل معاينة الأثر قبل التأكيد',
        );
      const impact = await this.impact(id, session),
        now = new Date(),
        suspensionId = randomUUID();
      const suspension: NonNullable<User['suspension']> = {
        id: suspensionId,
        reason: input.reason,
        message: input.message,
        startedAt: now,
        previousStatus: user.status,
        adminId: actorId,
        ...(input.durationDays
          ? { endsAt: new Date(+now + input.durationDays * 86400000) }
          : {}),
      };
      const result = await this.users.updateOne(
        {
          _id: id,
          status: user.status,
          profileRevision: input.expectedRevision,
        },
        {
          $set: { status: UserStatus.Suspended, suspension },
          $inc: { profileRevision: 1 },
        },
        { session },
      );
      if (!result.modifiedCount)
        throw governanceError(
          409,
          'IMPACT_CHANGED',
          'Reload the impact preview',
          'أعد تحميل معاينة الأثر',
        );
      await this.governance.record(
        actorId,
        'user.suspended',
        id,
        {
          suspensionId,
          reason: input.reason,
          internalNote: input.internalNote,
          message: input.message,
          caseId: input.caseId,
          endsAt: suspension.endsAt,
          impact,
        },
        session,
      );
      if (input.caseId) {
        const db = this.connection.db!;
        const source = await db.collection('moderationcases').findOne(
          {
            _id: input.caseId as never,
            kind: 'Report',
            adminId: actorId,
            subjectUserId: id,
            status: 'Under Review',
            leaseUntil: { $gt: new Date() },
          },
          { session },
        );
        if (!source)
          throw governanceError(
            409,
            'REVIEW_LEASE_REQUIRED',
            'Claim the matching report case before suspending from it',
            'استلم قضية البلاغ المطابقة قبل التعليق من خلالها',
          );
        await db.collection('moderationcases').updateOne(
          { _id: source._id, revision: source.revision },
          {
            $set: {
              status: 'Resolved',
              decision: {
                action: 'Suspend',
                publicMessage: input.message,
                internalNote: input.internalNote,
                reason: input.reason,
                at: now,
                adminId: actorId,
              },
            },
            $inc: { revision: 1 },
          },
          { session },
        );
        const reporters = await db
          .collection('contentreports')
          .distinct('userId', { caseId: input.caseId }, { session });
        for (const reporter of reporters)
          await this.notify(
            String(reporter),
            `report:${input.caseId}:${String(reporter)}`,
            {
              en: 'Your report was reviewed and action was taken.',
              ar: 'تمت مراجعة بلاغك واتخاذ إجراء.',
            },
            session,
            true,
          );
      }
      await this.notify(
        id,
        suspensionId,
        {
          en: 'Your account has been suspended. Sign in to view the decision.',
          ar: 'تم تعليق حسابك. سجل الدخول للاطلاع على القرار.',
        },
        session,
      );
      for (const recipient of await this.affected(id, session))
        await this.notify(
          recipient,
          `suspension-party:${suspensionId}:${recipient}`,
          {
            en: 'A participant in your running project is temporarily unavailable. The project remains active.',
            ar: 'أحد أطراف مشروعك الجاري غير متاح مؤقتًا. يستمر المشروع دون إغلاق.',
          },
          session,
          true,
        );
      return {
        status: UserStatus.Suspended,
        suspension,
        revision: input.expectedRevision + 1,
        impact,
      };
    });
  }
  async reactivate(
    actorId: string,
    id: string,
    input: z.output<typeof reactivationInput>,
    automaticId?: string,
  ) {
    return this.connection.transaction(async (session) => {
      const user = await this.target(id, session);
      if (
        user.status !== UserStatus.Suspended ||
        (automaticId &&
          (user.suspension?.id !== automaticId ||
            !user.suspension.endsAt ||
            user.suspension.endsAt > new Date()))
      ) {
        if (automaticId) return { unchanged: true };
        throw governanceError(
          409,
          'NOT_SUSPENDED',
          'Account is not suspended',
          'الحساب غير معلق',
        );
      }
      if (
        !automaticId &&
        (user.profileRevision ?? 0) !== input.expectedRevision
      )
        throw governanceError(
          409,
          'IMPACT_CHANGED',
          'Reload the account before confirming',
          'أعد تحميل الحساب قبل التأكيد',
        );
      const status = user.emailVerifiedAt
        ? UserStatus.Active
        : UserStatus.PendingVerification;
      const result = await this.users.updateOne(
        {
          _id: id,
          status: UserStatus.Suspended,
          'suspension.id': user.suspension?.id,
          profileRevision: user.profileRevision,
        },
        {
          $set: { status },
          $unset: { suspension: '' },
          $inc: { profileRevision: 1 },
        },
        { session },
      );
      if (!result.modifiedCount)
        throw governanceError(
          409,
          'IMPACT_CHANGED',
          'Account changed',
          'تم تغيير الحساب',
        );
      const eventId = randomUUID();
      await this.governance.record(
        actorId,
        automaticId ? 'user.auto-reactivated' : 'user.reactivated',
        id,
        { suspensionId: user.suspension?.id, reason: input.reason, status },
        session,
      );
      await this.notify(
        id,
        eventId,
        { en: 'Your account suspension has ended.', ar: 'انتهى تعليق حسابك.' },
        session,
      );
      return { status, revision: (user.profileRevision ?? 0) + 1 };
    });
  }
  @Interval(30000)
  tick() {
    if (!this.running)
      this.running = this.expire()
        .catch(() => this.logger.warn('Suspension expiry will retry'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async expire() {
    for await (const user of this.users
      .find({
        status: UserStatus.Suspended,
        'suspension.endsAt': { $lte: new Date() },
        'suspension.id': { $exists: true },
      })
      .select('suspension profileRevision')
      .lean()
      .cursor())
      await this.reactivate(
        'system',
        String(user._id),
        {
          expectedRevision: user.profileRevision ?? 0,
          reason: 'Temporary suspension expired automatically',
          confirm: true,
        },
        user.suspension!.id,
      );
  }
}
