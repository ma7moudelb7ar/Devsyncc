import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Model, Types, type Connection, type ClientSession } from 'mongoose';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import {
  CASE_MODEL,
  REPORT_MODEL,
  type ModerationCase,
  type ContentReport,
  reportInput,
  reportDecision,
  verificationDecision,
  workingDeadline,
} from './moderation.schema.js';
import { GovernanceService, governanceError } from './governance.service.js';
import { ChatService } from '../messaging/chat.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { AdminUsersService } from './admin-users.service.js';
import {
  USER_MODEL,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import { RealtimeBus } from '../realtime/realtime.module.js';
import { ModerationEvidenceService } from './moderation-evidence.service.js';
import { Interval } from '@nestjs/schedule';
const unavailable = () =>
  governanceError(
    404,
    'CONTENT_UNAVAILABLE',
    'Content unavailable',
    'المحتوى غير متاح',
  );
@Injectable()
export class ModerationService {
  constructor(
    @InjectModel(CASE_MODEL) readonly cases: Model<ModerationCase>,
    @InjectModel(REPORT_MODEL) readonly reports: Model<ContentReport>,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectConnection() readonly connection: Connection,
    @Inject(GovernanceService) readonly governance: GovernanceService,
    @Inject(ChatService) private chat: ChatService,
    @Inject(ProjectsService) private projects: ProjectsService,
    @Inject(AdminUsersService) private adminUsers: AdminUsersService,
    @Inject(RealtimeBus) private realtime: RealtimeBus,
    @Inject(ModerationEvidenceService)
    readonly evidence: ModerationEvidenceService,
  ) {}
  active(user: IdentityUser) {
    if (user.accountType !== 'User' || user.status !== UserStatus.Active)
      throw governanceError(
        403,
        'ACTIVE_USER_REQUIRED',
        'An active regular account is required',
        'يلزم حساب مستخدم نشط',
      );
  }
  async snapshot(
    user: IdentityUser,
    kind: z.output<typeof reportInput>['targetType'],
    id: string,
  ) {
    const db = this.connection.db!;
    if (kind === 'Developer' || kind === 'Client') {
      if (!Types.ObjectId.isValid(id) || id === user.id) throw unavailable();
      const row = await this.users
        .findOne({ _id: id, status: UserStatus.Active, accountType: 'User' })
        .select('fullName role developerProfile clientProfile')
        .lean();
      if (
        !row ||
        row.role !== kind ||
        (kind === 'Developer' && !row.developerProfile)
      )
        throw unavailable();
      const content =
        kind === 'Developer' ? row.developerProfile : row.clientProfile;
      return {
        subjectUserId: id,
        data: { fullName: row.fullName, profile: content ?? {} } as Record<
          string,
          unknown
        >,
      };
    }
    if (kind === 'Team') {
      const row = await db
        .collection('teams')
        .findOne({ _id: id as never, live: true, members: { $ne: user.id } });
      if (!row) throw unavailable();
      if (
        (user.role === 'Client' && row.status !== 'Active') ||
        !(await this.users.exists({
          _id: String(row.leaderId),
          status: UserStatus.Active,
        }))
      )
        throw unavailable();
      return {
        subjectUserId: String(row.leaderId),
        data: {
          name: row.name,
          description: row.description,
          logo: row.logo,
          portfolio: row.portfolio,
        },
      };
    }
    if (kind === 'Project') {
      await this.projects.get(id, user);
      const catalog = await db
        .collection('projectcatalogs')
        .findOne({ 'projects.id': id });
      if (!catalog || String(catalog._id) === user.id) throw unavailable();
      return {
        subjectUserId: String(catalog._id),
        data: (() => {
          const project = catalog.projects.find(
            (project: { id: string }) => project.id === id,
          );
          return {
            title: project.title,
            description: project.description,
            requiredSkills: project.requiredSkills,
            engagementType: project.engagementType,
            budget: project.budget,
            estimatedDuration: project.estimatedDuration,
            files: project.files ?? [],
          };
        })(),
      };
    }
    const row = await this.chat.messages.findById(id).lean();
    if (
      !row ||
      row.senderId === user.id ||
      row.kind === 'System' ||
      row.removedAt
    )
      throw unavailable();
    const history = await this.chat.history(user, row.roomId, { around: id });
    const visible = history.items;
    if (!visible.some((message) => message.id === id)) throw unavailable();
    // The history reader enforces membership cutoffs, including former-member access.
    const older = visible
        .filter((message) => message.sequence < row.seq)
        .slice(-5),
      newer = visible
        .filter((message) => message.sequence > row.seq)
        .slice(0, 5);
    const context = await this.chat.messages
      .find({
        _id: {
          $in: [...older.map((m) => m.id), id, ...newer.map((m) => m.id)],
        },
      })
      .select('text files senderId senderName seq createdAt kind')
      .sort({ seq: 1 })
      .lean();
    return {
      subjectUserId: row.senderId,
      data: { roomId: row.roomId, text: row.text, files: row.files, context },
    };
  }
  async report(user: IdentityUser, input: z.output<typeof reportInput>) {
    this.active(user);
    const snapshot = await this.snapshot(
      user,
      input.targetType,
      input.targetId,
    );
    const canonical = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(canonical)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .filter(
                  ([key]) =>
                    ![
                      'context',
                      'updatedAt',
                      'createdAt',
                      'revision',
                      'actions',
                    ].includes(key),
                )
                .map(([key, item]) => [key, canonical(item)]),
            )
          : value;
    const contentHash = createHash('sha256')
      .update(JSON.stringify(canonical(snapshot.data)))
      .digest('hex');
    const caseId = createHash('sha256')
      .update(`${input.targetType}:${input.targetId}:${contentHash}`)
      .digest('hex');
    const limits = await this.governance.limits();
    const existingCase = await this.cases.exists({ _id: caseId });
    const captured = existingCase
      ? { snapshot: snapshot.data, evidence: [] }
      : await this.evidence.capture(snapshot.data);
    return this.connection.transaction(async (session) => {
      if (
        !(
          await this.users.updateOne(
            { _id: user.id, status: UserStatus.Active },
            { $inc: { profileRevision: 1 } },
            { session },
          )
        ).modifiedCount
      )
        throw governanceError(
          403,
          'ACTIVE_USER_REQUIRED',
          'An active account is required',
          'يلزم حساب نشط',
        );
      const existing = await this.reports
        .exists({
          userId: user.id,
          targetType: input.targetType,
          targetId: input.targetId,
          contentHash,
        })
        .session(session);
      if (existing)
        throw governanceError(
          409,
          'REPORT_DUPLICATE',
          'You already reported this version of the content',
          'سبق الإبلاغ عن هذه النسخة من المحتوى',
        );
      const unresolved = await this.reports
        .aggregate([
          {
            $match: {
              userId: user.id,
              targetType: input.targetType,
              targetId: input.targetId,
            },
          },
          {
            $lookup: {
              from: 'moderationcases',
              localField: 'caseId',
              foreignField: '_id',
              as: 'case',
            },
          },
          { $match: { 'case.status': { $ne: 'Resolved' } } },
        ])
        .session(session);
      if (unresolved.length)
        throw governanceError(
          409,
          'REPORT_PENDING',
          'Your existing report is still open',
          'بلاغك السابق ما زال مفتوحًا',
        );
      const day = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      const counter = this.connection.db!.collection('reportdailycounts');
      await counter.updateOne(
        { _id: `${user.id}:${day}` as never },
        { $setOnInsert: { count: 0 } },
        { upsert: true, session },
      );
      if (
        !(
          await counter.updateOne(
            {
              _id: `${user.id}:${day}` as never,
              count: { $lt: limits.reportsPerDay },
            },
            { $inc: { count: 1 } },
            { session },
          )
        ).modifiedCount
      )
        throw governanceError(
          429,
          'REPORT_DAILY_LIMIT',
          `At most ${limits.reportsPerDay} reports per day`,
          `الحد اليومي ${limits.reportsPerDay} بلاغات`,
        );
      const now = new Date(),
        high = ['Scam', 'Harassment'].includes(input.reason);
      await this.cases.updateOne(
        { _id: caseId },
        {
          $setOnInsert: {
            kind: 'Report',
            targetType: input.targetType,
            targetId: input.targetId,
            subjectUserId: snapshot.subjectUserId,
            status: 'Open',
            priority: high ? 'High' : 'Normal',
            createdAt: now,
            dueAt: high
              ? new Date(+now + limits.priorityReportHours * 3600000)
              : workingDeadline(now, 3),
            revision: 0,
            snapshot: captured.snapshot,
            contentHash,
            participantIds: [],
            evidence: captured.evidence,
          },
          $inc: { reportCount: 1 },
        },
        { upsert: true, session },
      );
      await this.reports.create(
        [
          {
            _id: randomUUID(),
            caseId,
            userId: user.id,
            ...input,
            contentHash,
            createdAt: now,
          },
        ],
        { session },
      );
      const count = await this.reports
        .countDocuments({ caseId })
        .session(session);
      if (high || count >= 5)
        await this.cases.updateOne(
          { _id: caseId },
          {
            $set: {
              priority: 'High',
              dueAt: new Date(+now + limits.priorityReportHours * 3600000),
            },
          },
          { session },
        );
      return { submitted: true, caseId };
    });
  }
  async mine(userId: string, page: number) {
    const reports = await this.reports
      .find({ userId })
      .sort({ createdAt: -1, _id: 1 })
      .skip((page - 1) * 20)
      .limit(20)
      .lean();
    return {
      items: await Promise.all(
        reports.map(async (report) => {
          const current = await this.cases.findById(report.caseId).lean();
          return {
            id: report._id,
            caseId: report.caseId,
            targetType: report.targetType,
            targetId: report.targetId,
            reason: report.reason,
            createdAt: report.createdAt,
            status: current?.status ?? 'Resolved',
            result: current?.decision
              ? current.decision.action === 'Dismiss'
                ? 'NoViolation'
                : 'ActionTaken'
              : undefined,
          };
        }),
      ),
      page,
      total: await this.reports.countDocuments({ userId }),
    };
  }
  async queue(input: {
    search?: string;
    kind?: 'Report' | 'Verification' | 'Dispute';
    status?: ModerationCase['status'];
    page: number;
    priority?: 'Normal' | 'High';
  }) {
    const search = input.search?.trim();
    const matching =
      search && search.length >= 2
        ? await this.users
            .find({
              $or: [
                {
                  fullName: {
                    $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                    $options: 'i',
                  },
                },
                {
                  email: {
                    $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                    $options: 'i',
                  },
                },
              ],
            })
            .select('_id')
            .lean()
        : undefined;
    const filter = {
      ...(matching
        ? { subjectUserId: { $in: matching.map((user) => String(user._id)) } }
        : {}),
      ...(input.kind ? { kind: input.kind } : {}),
      status: input.status ?? 'Open',
      ...(input.priority ? { priority: input.priority } : {}),
    };
    return {
      items: await this.cases
        .find(filter)
        .select('-snapshot -evidence -decision.internalNote')
        .sort({ priority: 1, createdAt: 1, _id: 1 })
        .skip((input.page - 1) * 20)
        .limit(20)
        .lean(),
      total: await this.cases.countDocuments(filter),
      page: input.page,
    };
  }
  async claim(adminId: string, id: string) {
    return this.connection.transaction(async (session) => {
      const row = await this.cases
        .findById(id)
        .select('+snapshot')
        .session(session)
        .lean();
      if (!row || row.status === 'Cancelled') throw unavailable();
      if (
        row.subjectUserId === adminId ||
        row.participantIds.includes(adminId) ||
        (await this.reports
          .exists({ caseId: id, userId: adminId })
          .session(session))
      )
        throw governanceError(
          403,
          'REVIEW_CONFLICT',
          'You cannot review a case involving yourself',
          'لا يمكنك مراجعة قضية تخصك',
        );
      if (row.status === 'Resolved') {
        await this.governance.record(adminId, 'case.opened', id, {}, session);
        return row;
      }
      const now = new Date();
      if (
        row.adminId &&
        row.adminId !== adminId &&
        (row.status === 'Waiting For Information' ||
          (row.leaseUntil && row.leaseUntil > now))
      )
        throw governanceError(
          409,
          'CASE_CLAIMED',
          'Another administrator is reviewing this case',
          'القضية قيد المراجعة بواسطة مسؤول آخر',
        );
      const updated = await this.cases
        .findOneAndUpdate(
          { _id: id, revision: row.revision },
          {
            $set: {
              adminId,
              leaseUntil: new Date(+now + 30 * 60000),
              status:
                row.status === 'Waiting For Information'
                  ? 'Waiting For Information'
                  : 'Under Review',
            },
            $inc: { revision: 1 },
          },
          { session, returnDocument: 'after' },
        )
        .select('+snapshot')
        .lean();
      await this.governance.record(adminId, 'case.opened', id, {}, session);
      return updated;
    });
  }
  async owned(
    adminId: string,
    id: string,
    revision: number,
    session: ClientSession,
  ) {
    const row = await this.cases
      .findById(id)
      .select('+snapshot')
      .session(session)
      .lean();
    if (!row) throw unavailable();
    if (
      row.status === 'Resolved' ||
      row.status === 'Cancelled' ||
      row.revision !== revision
    )
      throw governanceError(
        409,
        'CASE_CHANGED',
        'The case changed or already has a final decision',
        'القضية تغيرت أو صدر قرار نهائي بشأنها',
      );
    if (
      row.adminId !== adminId ||
      (row.status !== 'Waiting For Information' &&
        (!row.leaseUntil || row.leaseUntil <= new Date()))
    )
      throw governanceError(
        409,
        'CASE_LEASE_EXPIRED',
        'Claim the case again before deciding',
        'استلم القضية مجددًا قبل اتخاذ القرار',
      );
    return row;
  }
  async decideReport(
    adminId: string,
    id: string,
    input: z.output<typeof reportDecision>,
  ) {
    return this.connection.transaction(async (session) => {
      const row = await this.owned(
        adminId,
        id,
        input.expectedRevision,
        session,
      );
      if (row.kind !== 'Report') throw unavailable();
      if (input.action.includes('Remove'))
        await this.remove(row, input, session);
      const now = new Date();
      await this.cases.updateOne(
        { _id: id, revision: row.revision },
        {
          $set: {
            status: 'Resolved',
            decision: {
              action: input.action,
              internalNote: input.internalNote,
              publicMessage: input.publicMessage,
              reason: input.rule,
              at: now,
              adminId,
            },
          },
          $inc: { revision: 1 },
        },
        { session },
      );
      await this.governance.record(
        adminId,
        'report.resolved',
        id,
        {
          action: input.action,
          rule: input.rule,
          internalNote: input.internalNote,
        },
        session,
      );
      const reporters = await this.reports
        .distinct('userId', { caseId: id })
        .session(session);
      for (const recipient of reporters)
        await this.adminUsers.notify(
          recipient,
          `report:${id}:${recipient}`,
          {
            en:
              input.action === 'Dismiss'
                ? 'Your report was reviewed; no violation was found.'
                : 'Your report was reviewed and action was taken.',
            ar:
              input.action === 'Dismiss'
                ? 'تمت مراجعة بلاغك ولم تثبت مخالفة.'
                : 'تمت مراجعة بلاغك واتخاذ إجراء.',
          },
          session,
          true,
        );
      if (input.action !== 'Dismiss')
        await this.adminUsers.notify(
          row.subjectUserId,
          `moderation:${id}`,
          {
            en: 'An administrative decision affects your content. Sign in for details.',
            ar: 'صدر قرار إداري يخص محتواك. سجل الدخول للتفاصيل.',
          },
          session,
        );
      return { status: 'Resolved', action: input.action };
    });
  }
  async remove(
    row: ModerationCase,
    input: z.output<typeof reportDecision>,
    session: ClientSession,
  ) {
    const db = this.connection.db!;
    const cleanup = async (keys: string[]) => {
      if (keys.length)
        await db.collection('profileassetcleanups').updateOne(
          { _id: `moderation-remove:${row._id}` as never },
          {
            $setOnInsert: {
              keys: [...new Set(keys)],
              attempts: 0,
              nextAt: new Date(0),
              leaseUntil: new Date(0),
              createdAt: new Date(),
            },
          },
          { upsert: true, session },
        );
    };
    if (row.targetType === 'Message') {
      const message = await this.chat.messages
        .findById(row.targetId)
        .session(session)
        .lean();
      if (!message) return;
      await cleanup(
        message.files.flatMap((file) => [
          file.key,
          ...(file.previewKey ? [file.previewKey] : []),
        ]),
      );
      await this.chat.messages.updateOne(
        { _id: row.targetId },
        {
          $set: {
            text: 'This message was removed by an administrator',
            files: [],
            normalizedTokens: [],
            fileTokens: [],
            removedAt: new Date(),
            pending: true,
          },
        },
        { session },
      );
      return;
    }
    if (row.targetType === 'Project') {
      const catalog = await db
        .collection('projectcatalogs')
        .findOne({ 'projects.id': row.targetId }, { session });
      if (!catalog) return;
      const project = catalog.projects.find(
        (p: { id: string }) => p.id === row.targetId,
      );
      if (project.status === 'In Progress') {
        if (
          !input.fields?.length ||
          input.fields.some(
            (field) => !['description', 'files'].includes(field),
          )
        )
          throw governanceError(
            400,
            'REDACTION_REQUIRED',
            'An In Progress project permits selected description/file redaction only',
            'المشروع الجاري يسمح بإزالة الوصف أو الملفات المخالفة فقط',
          );
        const set: Record<string, unknown> = {
          'projects.$.updatedAt': new Date(),
        };
        if (input.fields.includes('description')) {
          set['projects.$.description'] = 'Content removed by an administrator';
          set['projects.$.normalizedSearch'] = undefined;
        }
        if (input.fields.includes('files')) set['projects.$.files'] = [];
        if (input.fields.includes('files'))
          await cleanup(
            (project.files ?? []).map((file: { key: string }) => file.key),
          );
        await db
          .collection('projectcatalogs')
          .updateOne(
            { _id: catalog._id, 'projects.id': row.targetId },
            { $set: set, $inc: { revision: 1, 'projects.$.revision': 1 } },
            { session },
          );
      } else {
        await cleanup(
          (project.files ?? []).map((file: { key: string }) => file.key),
        );
        const pending = await db
          .collection('applications')
          .find({ projectId: row.targetId, status: 'Pending' }, { session })
          .toArray();
        const affected = new Set(
          pending.flatMap((application) =>
            [
              ...(application.participantIds ?? []),
              application.developerId,
              application.submittedBy,
            ].filter((id): id is string => typeof id === 'string'),
          ),
        );
        const direct = await db
          .collection('projectdirectinvitations')
          .find({ projectId: row.targetId, status: 'Pending' }, { session })
          .toArray();
        for (const invitation of direct) {
          if (invitation.type === 'Individual')
            affected.add(String(invitation.targetId));
          else {
            const team = await db
              .collection('teams')
              .findOne({ _id: invitation.targetId, live: true }, { session });
            if (team) affected.add(String(team.leaderId));
          }
        }
        affected.delete(String(catalog._id));
        for (const userId of affected)
          await this.adminUsers.notify(
            userId,
            `content-unavailable:${row._id}:${userId}`,
            {
              en: 'A project connected to your application or invitation was removed by administration and is no longer available.',
              ar: 'أزيل مشروع مرتبط بطلبك أو دعوتك بقرار إداري ولم يعد متاحًا.',
            },
            session,
            true,
          );
        await db.collection('projectcatalogs').updateOne(
          { _id: catalog._id, 'projects.id': row.targetId },
          {
            $set: {
              'projects.$.status': 'Removed',
              'projects.$.removedAt': new Date(),
              'projects.$.files': [],
            },
            $inc: { revision: 1, 'projects.$.revision': 1 },
          },
          { session },
        );
        await db.collection('applications').updateMany(
          { projectId: row.targetId, status: 'Pending' },
          {
            $set: { status: 'Project Closed', statusChangedAt: new Date() },
            $inc: { revision: 1 },
          },
          { session },
        );
        await db
          .collection('projectdirectinvitations')
          .updateMany(
            { projectId: row.targetId, status: 'Pending' },
            { $set: { status: 'Expired', respondedAt: new Date() } },
            { session },
          );
      }
      return;
    }
    if (!input.fields?.length)
      throw governanceError(
        400,
        'REDACTION_REQUIRED',
        'Select the violating profile fields',
        'حدد حقول الملف المخالفة',
      );
    const allowedFields =
      row.targetType === 'Client'
        ? ['fullName', 'about', 'photo']
        : row.targetType === 'Developer'
          ? ['fullName', 'headline', 'about', 'photo', 'portfolio']
          : ['fullName', 'about', 'photo', 'portfolio'];
    if (input.fields.some((field) => !allowedFields.includes(field)))
      throw governanceError(
        400,
        'REDACTION_INVALID',
        'Select fields belonging to this content type',
        'اختر حقولًا تنتمي إلى نوع المحتوى',
      );
    const set: Record<string, unknown> = {},
      unset: Record<string, string> = {};
    const entity = await db
      .collection(row.targetType === 'Team' ? 'teams' : 'users')
      .findOne(
        {
          _id:
            row.targetType === 'Team'
              ? (row.targetId as never)
              : new Types.ObjectId(row.targetId),
        },
        { session },
      );
    const assetKeys: string[] = [];
    const profile =
      row.targetType === 'Developer' ? 'developerProfile' : 'clientProfile';
    for (const field of input.fields) {
      if (field === 'portfolio' && input.portfolioItemId) {
        const items =
          row.targetType === 'Team'
            ? entity?.portfolio
            : entity?.developerProfile?.portfolio;
        const item = items?.find(
          (item: { id: string }) => item.id === input.portfolioItemId,
        );
        assetKeys.push(
          ...(item?.images ?? []).map((image: { key: string }) => image.key),
        );
        await db
          .collection(row.targetType === 'Team' ? 'teams' : 'users')
          .updateOne(
            {
              _id:
                row.targetType === 'Team'
                  ? (row.targetId as never)
                  : new Types.ObjectId(row.targetId),
            },
            {
              $pull: {
                [row.targetType === 'Team'
                  ? 'portfolio'
                  : 'developerProfile.portfolio']: {
                  id: input.portfolioItemId,
                },
              },
            } as never,
            { session },
          );
        continue;
      }
      if (!['fullName', 'headline', 'about', 'photo'].includes(field))
        throw governanceError(
          400,
          'REDACTION_INVALID',
          'Unsupported profile field',
          'حقل ملف غير صالح',
        );
      if (row.targetType === 'Team') {
        if (field === 'fullName') set.name = 'Content removed';
        else if (field === 'about') set.description = '';
        else if (field === 'photo') {
          unset.logo = '';
          if (entity?.logo?.key) assetKeys.push(entity.logo.key);
        } else throw unavailable();
      } else if (field === 'fullName') set.fullName = 'Content removed';
      else if (field === 'photo') {
        unset[`${profile}.photo`] = '';
        if (entity?.[profile]?.photo?.key)
          assetKeys.push(entity[profile].photo.key);
      } else set[`${profile}.${field}`] = '';
    }
    if (
      row.targetType === 'Developer' &&
      input.fields.some((field) => field === 'fullName' || field === 'headline')
    )
      set.profileComplete = false;
    if (row.targetType !== 'Team') {
      unset.normalizedSearch = '';
      unset.searchPrefixes = '';
    } else if (input.fields.includes('fullName')) {
      set.normalizedName = `removed-${row.targetId}`;
      unset.normalizedSearch = '';
      unset.searchPrefixes = '';
    }
    await cleanup(assetKeys);
    await db
      .collection(row.targetType === 'Team' ? 'teams' : 'users')
      .updateOne(
        {
          _id:
            row.targetType === 'Team'
              ? (row.targetId as never)
              : new Types.ObjectId(row.targetId),
        },
        {
          ...(Object.keys(set).length ? { $set: set } : {}),
          ...(Object.keys(unset).length ? { $unset: unset } : {}),
          $inc: {
            [row.targetType === 'Team' ? 'revision' : 'profileRevision']: 1,
          },
        },
        { session },
      );
  }
  async decideVerification(
    adminId: string,
    id: string,
    input: z.output<typeof verificationDecision>,
  ) {
    return this.connection.transaction(async (session) => {
      const row = await this.owned(
        adminId,
        id,
        input.expectedRevision,
        session,
      );
      if (row.kind !== 'Verification') throw unavailable();
      const user = await this.users
        .findById(row.subjectUserId)
        .session(session)
        .lean();
      if (!user || user.status !== UserStatus.Active) throw unavailable();
      if (input.action === 'Approve')
        await this.users.updateOne(
          { _id: row.subjectUserId, status: UserStatus.Active },
          {
            $set: {
              profileVerified: true,
              ...(user.role === 'Developer' ? { developerVerified: true } : {}),
            },
            $inc: { profileRevision: 1 },
          },
          { session },
        );
      const now = new Date();
      await this.cases.updateOne(
        { _id: id },
        {
          $set: {
            status: 'Resolved',
            decision: {
              action: input.action,
              internalNote: input.note,
              publicMessage: input.action === 'Reject' ? input.note : undefined,
              reason: input.reason,
              at: now,
              adminId,
            },
            evidenceExpiresAt: new Date(+now + 30 * 86400000),
          },
          $inc: { revision: 1 },
        },
        { session },
      );
      await this.governance.record(
        adminId,
        'verification.decided',
        id,
        { action: input.action, reason: input.reason, note: input.note },
        session,
      );
      await this.adminUsers.notify(
        row.subjectUserId,
        `verification:${id}`,
        {
          en: 'Your verification request has a decision. Sign in for details.',
          ar: 'صدر قرار بخصوص طلب توثيقك. سجل الدخول للتفاصيل.',
        },
        session,
      );
      return { status: 'Resolved', action: input.action };
    });
  }
  async currentContent(row: ModerationCase) {
    const db = this.connection.db!;
    if (row.targetType === 'Message')
      return this.chat.messages
        .findById(row.targetId)
        .select('text removedAt kind')
        .lean();
    if (row.targetType === 'Project') {
      const catalog = await db
        .collection('projectcatalogs')
        .findOne({ 'projects.id': row.targetId });
      const project = catalog?.projects.find(
        (project: { id: string }) => project.id === row.targetId,
      );
      return project
        ? {
            title: project.title,
            description: project.description,
            status: project.status,
            revision: project.revision,
          }
        : null;
    }
    if (row.targetType === 'Team') {
      const team = await db
        .collection('teams')
        .findOne({ _id: row.targetId as never, live: true });
      return team
        ? {
            name: team.name,
            description: team.description,
            revision: team.revision,
          }
        : null;
    }
    const user = await this.users
      .findById(row.targetId)
      .select(
        'fullName status developerProfile.headline developerProfile.about clientProfile.about profileRevision',
      )
      .lean();
    return user
      ? {
          fullName: user.fullName,
          status: user.status,
          headline: user.developerProfile?.headline,
          about: user.developerProfile?.about ?? user.clientProfile?.about,
          revision: user.profileRevision,
        }
      : null;
  }
  @Interval(30000)
  async expireLeases() {
    await this.cases
      .updateMany(
        { status: 'Under Review', leaseUntil: { $lte: new Date() } },
        {
          $set: { status: 'Open' },
          $unset: { adminId: '', leaseUntil: '' },
          $inc: { revision: 1 },
        },
      )
      .catch(() => {});
  }
}
