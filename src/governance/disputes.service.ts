import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  CASE_MODEL,
  type ModerationCase,
  disputeInput,
  disputeInformation,
  disputeReply,
  disputeDecision,
  workingDeadline,
} from './moderation.schema.js';
import { ModerationService } from './moderation.service.js';
import { AdminUsersService } from './admin-users.service.js';
import { governanceError } from './governance.service.js';
import { ModerationEvidenceService } from './moderation-evidence.service.js';
import type { IdentityUser } from '../users/user.schema.js';
import type { ReferenceUpload } from '../projects/project-files.service.js';
import { Interval } from '@nestjs/schedule';
import { completedInformationRound } from './dispute-information.js';
@Injectable()
export class DisputesService {
  private expiring?: Promise<void>;
  constructor(
    @InjectModel(CASE_MODEL) private cases: Model<ModerationCase>,
    @Inject(ModerationService) private moderation: ModerationService,
    @Inject(AdminUsersService) private adminUsers: AdminUsersService,
    @Inject(ModerationEvidenceService)
    private evidence: ModerationEvidenceService,
  ) {}
  async open(
    user: IdentityUser,
    projectId: string,
    input: z.output<typeof disputeInput>,
    files: ReferenceUpload[] = [],
  ) {
    this.moderation.active(user);
    const db = this.moderation.connection.db!,
      catalog = await db
        .collection('projectcatalogs')
        .findOne({ 'projects.id': projectId });
    const project = catalog?.projects.find(
      (p: { id: string }) => p.id === projectId,
    );
    const conversation = await db
      .collection('projectconversations')
      .findOne({ projectId });
    if (
      !project ||
      !catalog ||
      !conversation ||
      !['In Progress', 'Closed'].includes(project.status) ||
      (project.status === 'Closed' &&
        (!project.closedAt || Date.now() - +project.closedAt > 14 * 86400000))
    )
      throw governanceError(
        409,
        'DISPUTE_UNAVAILABLE',
        'Disputes require an In Progress project or a project closed within 14 days',
        'النزاع متاح للمشروع الجاري أو المغلق خلال 14 يومًا',
      );
    const participants = [
      ...new Set([
        String(catalog._id),
        ...conversation.originalParticipantIds,
        ...conversation.participantIds,
      ]),
    ];
    if (!participants.includes(user.id))
      throw governanceError(
        404,
        'DISPUTE_UNAVAILABLE',
        'Project relationship unavailable',
        'علاقة المشروع غير متاحة',
      );
    const agreement = conversation.applicationId
      ? await db
          .collection('applications')
          .findOne({ _id: conversation.applicationId })
      : await db
          .collection('projectdirectinvitations')
          .findOne({ _id: conversation.invitationId });
    const evidence = await this.evidence.upload(files),
      limits = await this.moderation.governance.limits(),
      id = randomUUID(),
      now = new Date();
    return this.moderation.connection.transaction(async (session) => {
      const touched = await db
        .collection('users')
        .updateOne(
          { _id: new Types.ObjectId(user.id), status: 'Active' },
          { $inc: { profileRevision: 1 } },
          { session },
        );
      if (!touched.modifiedCount)
        throw governanceError(
          403,
          'ACTIVE_USER_REQUIRED',
          'An active account is required',
          'يلزم حساب نشط',
        );
      if (
        await this.cases
          .exists({ kind: 'Dispute', projectId, status: { $ne: 'Resolved' } })
          .session(session)
      )
        throw governanceError(
          409,
          'DISPUTE_ALREADY_OPEN',
          'This project already has an open dispute',
          'يوجد نزاع مفتوح بالفعل للمشروع',
        );
      const changed = await db.collection('projectcatalogs').updateOne(
        {
          _id: catalog._id,
          revision: catalog.revision,
          projects: {
            $elemMatch: {
              id: projectId,
              revision: project.revision,
              status: project.status,
            },
          },
        },
        {
          $set: { 'projects.$.inDispute': true },
          $inc: { revision: 1, 'projects.$.revision': 1 },
        },
        { session },
      );
      if (!changed.modifiedCount)
        throw governanceError(
          409,
          'PROJECT_CHANGED',
          'Project changed; reload before opening a dispute',
          'تغير المشروع، أعد تحميله قبل فتح النزاع',
        );
      await this.cases.create(
        [
          {
            _id: id,
            kind: 'Dispute',
            targetType: 'Project',
            targetId: projectId,
            projectId,
            subjectUserId: user.id,
            participantIds: participants,
            status: 'Open',
            priority: 'Normal',
            createdAt: now,
            dueAt: workingDeadline(now, limits.disputeWorkingDays),
            revision: 0,
            reportCount: 0,
            contentHash: id,
            snapshot: {
              reason: input.reason,
              statement: input.statement,
              project: { title: project.title, status: project.status },
              agreement: {
                proposedBudget: agreement?.proposedBudget,
                estimatedDuration: agreement?.estimatedDuration,
                acceptedAt:
                  agreement?.respondedAt ?? agreement?.statusChangedAt,
              },
              conversationId: conversation._id,
            },
            evidence,
          },
        ],
        { session },
      );
      for (const participant of participants)
        await this.adminUsers.notify(
          participant,
          `dispute-open:${id}:${participant}`,
          {
            en: 'A dispute was opened for your project.',
            ar: 'تم فتح نزاع بخصوص مشروعك.',
          },
          session,
        );
      return { id, status: 'Open' };
    });
  }
  async detail(user: IdentityUser, id: string) {
    const row = await this.cases
      .findOne({ _id: id, kind: 'Dispute', participantIds: user.id })
      .select('+snapshot')
      .lean();
    if (!row)
      throw governanceError(
        404,
        'DISPUTE_UNAVAILABLE',
        'Dispute unavailable',
        'النزاع غير متاح',
      );
    return {
      id: row._id,
      projectId: row.projectId,
      status: row.status,
      statement: row.snapshot.statement,
      reason: row.snapshot.reason,
      agreement: row.snapshot.agreement,
      information: row.information?.filter((item) => item.userId === user.id),
      informationRoundId: row.informationRoundId,
      informationHistory: (row.informationHistory ?? []).flatMap((round) => {
        const requests = round.requests.filter(
          (request) => request.userId === user.id,
        );
        return requests.length
          ? [
              {
                id: round.id,
                requestedAt: round.requestedAt,
                dueAt: round.dueAt,
                closedAt: round.closedAt,
                outcome: round.outcome,
                requests,
              },
            ]
          : [];
      }),
      decision: row.decision
        ? {
            action: row.decision.action,
            message: row.decision.publicMessage,
            at: row.decision.at,
          }
        : undefined,
    };
  }
  async request(
    adminId: string,
    id: string,
    input: z.output<typeof disputeInformation>,
  ) {
    return this.moderation.connection.transaction(async (session) => {
      const row = await this.moderation.owned(
        adminId,
        id,
        input.expectedRevision,
        session,
      );
      if (
        row.kind !== 'Dispute' ||
        row.status === 'Waiting For Information' ||
        new Set(input.userIds).size !== input.userIds.length ||
        input.userIds.some((userId) => !row.participantIds.includes(userId))
      )
        throw governanceError(
          409,
          'INFORMATION_REQUEST_INVALID',
          'An information request is pending or the recipients are invalid',
          'طلب معلومات قيد الانتظار أو المستلمون غير صالحين',
        );
      const now = new Date(),
        dueAt = new Date(+now + 3 * 86400000),
        roundId = randomUUID();
      // Preserve a completed round created before history storage was introduced.
      const previous = completedInformationRound(
        { ...row, status: 'Waiting For Information' },
        row.information ?? [],
        now,
      );
      const archivePrevious =
        previous &&
        !(row.informationHistory ?? []).some(
          (round) => round.id === previous.round.id,
        );
      await this.cases.updateOne(
        { _id: id, revision: row.revision },
        {
          $set: {
            status: 'Waiting For Information',
            informationRoundId: roundId,
            informationRequestedBy: adminId,
            information: input.userIds.map((userId) => ({
              userId,
              question: input.question,
              requestedAt: now,
              dueAt,
            })),
          },
          ...(archivePrevious
            ? { $push: { informationHistory: previous.round } }
            : {}),
          $inc: { revision: 1 },
        },
        { session },
      );
      await this.moderation.governance.record(
        adminId,
        'dispute.information-requested',
        id,
        { roundId, recipients: input.userIds, question: input.question },
        session,
      );
      for (const userId of input.userIds)
        await this.adminUsers.notify(
          userId,
          `dispute-question:${id}:${row.revision}:${userId}`,
          {
            en: 'The administrator requested information for your dispute. Reply within three days.',
            ar: 'طلب المسؤول معلومات للنزاع. يرجى الرد خلال ثلاثة أيام.',
          },
          session,
        );
      return {
        status: 'Waiting For Information',
        dueAt,
        revision: row.revision + 1,
        roundId,
      };
    });
  }
  async reply(
    user: IdentityUser,
    id: string,
    input: z.output<typeof disputeReply>,
    files: ReferenceUpload[] = [],
  ) {
    this.moderation.active(user);
    const beforeUpload = await this.cases
      .findOne({
        _id: id,
        kind: 'Dispute',
        participantIds: user.id,
        status: 'Waiting For Information',
      })
      .lean();
    const requested = beforeUpload?.information?.find(
      (item) => item.userId === user.id,
    );
    if (
      !beforeUpload ||
      !requested ||
      requested.reply ||
      requested.dueAt <= new Date() ||
      (input.roundId && input.roundId !== beforeUpload.informationRoundId)
    )
      throw governanceError(
        409,
        'DISPUTE_REPLY_UNAVAILABLE',
        'No matching pending information request is available for you',
        'لا يوجد طلب معلومات مطابق متاح للرد',
      );
    const evidence = await this.evidence.upload(files);
    return this.moderation.connection.transaction(async (session) => {
      const actor = await this.moderation.connection
        .db!.collection('users')
        .updateOne(
          { _id: new Types.ObjectId(user.id), status: 'Active' },
          { $inc: { profileRevision: 1 } },
          { session },
        );
      if (!actor.modifiedCount)
        throw governanceError(
          403,
          'ACTIVE_USER_REQUIRED',
          'An active account is required',
          'يلزم حساب نشط',
        );
      const row = await this.cases
        .findOne({
          _id: id,
          kind: 'Dispute',
          participantIds: user.id,
          status: 'Waiting For Information',
        })
        .session(session)
        .lean();
      const question = row?.information?.find(
        (item) => item.userId === user.id,
      );
      if (
        !row ||
        !question ||
        question.reply ||
        question.dueAt <= new Date() ||
        row.informationRoundId !== beforeUpload.informationRoundId ||
        +question.requestedAt !== +requested.requestedAt
      )
        throw governanceError(
          409,
          'DISPUTE_REPLY_UNAVAILABLE',
          'No pending information request is available for you',
          'لا يوجد طلب معلومات متاح للرد',
        );
      const repliedAt = new Date();
      const information = row.information!.map((item) =>
        item.userId === user.id
          ? {
              ...item,
              reply: input.reply,
              repliedAt,
              evidenceIds: evidence.map((file) => file.id),
            }
          : item,
      );
      const completion = completedInformationRound(row, information, repliedAt);
      await this.cases.updateOne(
        { _id: id, revision: row.revision },
        {
          $set: {
            information,
            ...(completion
              ? {
                  status: 'Under Review',
                  leaseUntil: new Date(+repliedAt + 30 * 60000),
                  dueAt: completion.dueAt,
                }
              : {}),
          },
          $push: {
            evidence: { $each: evidence },
            ...(completion ? { informationHistory: completion.round } : {}),
          },
          $inc: { revision: 1 },
        },
        { session },
      );
      await this.moderation.governance.record(
        user.id,
        'dispute.information-replied',
        id,
        {
          roundId: row.informationRoundId,
          reply: input.reply,
          evidenceIds: evidence.map((file) => file.id),
        },
        session,
      );
      return { replied: true };
    });
  }
  async decide(
    adminId: string,
    id: string,
    input: z.output<typeof disputeDecision>,
  ) {
    return this.moderation.connection.transaction(async (session) => {
      const row = await this.moderation.owned(
        adminId,
        id,
        input.expectedRevision,
        session,
      );
      if (row.kind !== 'Dispute')
        throw governanceError(
          404,
          'DISPUTE_UNAVAILABLE',
          'Dispute unavailable',
          'النزاع غير متاح',
        );
      const now = new Date();
      if (
        row.status === 'Waiting For Information' &&
        row.information?.some((item) => !item.reply && item.dueAt > now)
      )
        throw governanceError(
          409,
          'INFORMATION_PENDING',
          'Wait for the requested replies or deadline',
          'انتظر الردود المطلوبة أو انتهاء المهلة',
        );
      const completion = completedInformationRound(
        row,
        row.information ?? [],
        now,
      );
      const db = this.moderation.connection.db!,
        catalog = await db
          .collection('projectcatalogs')
          .findOne({ 'projects.id': row.projectId }, { session }),
        project = catalog?.projects.find(
          (p: { id: string }) => p.id === row.projectId,
        );
      if (!catalog || !project)
        throw governanceError(
          409,
          'PROJECT_UNAVAILABLE',
          'Project unavailable',
          'المشروع غير متاح',
        );
      const close =
        ['Completed', 'Cancelled'].includes(input.action) &&
        project.status === 'In Progress';
      const set: Record<string, unknown> = { 'projects.$.inDispute': false };
      if (close)
        Object.assign(set, {
          'projects.$.status': 'Closed',
          'projects.$.closedOutcome': input.action,
          'projects.$.closedReason': input.publicMessage,
          'projects.$.closedAt': now,
          'projects.$.updatedAt': now,
        });
      const event = close
        ? {
            _id: randomUUID(),
            projectId: row.projectId,
            ownerId: String(catalog._id),
            kind: 'closed',
            revision: project.revision + 1,
            title: project.title,
            outcome: input.action,
            reason: input.publicMessage,
            teamId: project.assignedTeamId,
            pendingRecipientIds: [],
            hiredRecipientIds: row.participantIds.filter(
              (id) => id !== String(catalog._id),
            ),
            createdAt: now,
            delivered: [],
          }
        : undefined;
      await db.collection('projectcatalogs').updateOne(
        {
          _id: catalog._id,
          revision: catalog.revision,
          'projects.id': row.projectId,
        },
        {
          $set: set,
          $inc: { revision: 1, 'projects.$.revision': 1 },
          ...(event ? { $push: { events: event } } : {}),
        } as never,
        { session },
      );
      await this.cases.updateOne(
        { _id: id, revision: row.revision },
        {
          $set: {
            status: 'Resolved',
            ...(completion ? { dueAt: completion.dueAt } : {}),
            decision: {
              action: input.action,
              internalNote: input.internalNote,
              publicMessage: input.publicMessage,
              at: now,
              adminId,
            },
          },
          ...(completion
            ? { $push: { informationHistory: completion.round } }
            : {}),
          $inc: { revision: 1 },
        },
        { session },
      );
      await this.moderation.governance.record(
        adminId,
        'dispute.resolved',
        id,
        {
          action: input.action,
          internalNote: input.internalNote,
          previousProjectStatus: project.status,
          closedOutcomePreserved: project.status === 'Closed',
        },
        session,
      );
      for (const userId of row.participantIds)
        await this.adminUsers.notify(
          userId,
          `dispute-decision:${id}:${userId}`,
          {
            en: 'Your project dispute has a final decision. Sign in for details.',
            ar: 'صدر قرار نهائي بخصوص نزاع مشروعك. سجل الدخول للتفاصيل.',
          },
          session,
        );
      return {
        status: 'Resolved',
        action: input.action,
        projectStatus: close ? 'Closed' : project.status,
      };
    });
  }
  async chat(adminId: string, id: string, before?: number) {
    const row = await this.cases
      .findOne({ _id: id, kind: 'Dispute', adminId })
      .select('+snapshot')
      .lean();
    if (
      !row ||
      row.status === 'Resolved' ||
      (row.status !== 'Waiting For Information' &&
        (!row.leaseUntil || row.leaseUntil <= new Date()))
    )
      throw governanceError(
        403,
        'REVIEW_LEASE_REQUIRED',
        'Claim this dispute before reading its project chat',
        'استلم النزاع قبل قراءة محادثة المشروع',
      );
    const db = this.moderation.connection.db!,
      room = await db
        .collection('chatrooms')
        .findOne({ kind: 'Project', projectId: row.projectId });
    await this.moderation.governance.record(
      adminId,
      'dispute.chat-opened',
      id,
      { before },
    );
    await this.moderation.connection.transaction(async (session) => {
      for (const userId of row.participantIds)
        await this.adminUsers.notify(
          userId,
          `dispute-chat-review:${id}:${userId}`,
          {
            en: 'The assigned administrator may review this project conversation to resolve the dispute.',
            ar: 'يمكن للمسؤول المعين مراجعة محادثة هذا المشروع لحل النزاع.',
          },
          session,
          true,
        );
    });
    if (!room) return { items: [] };
    const messages = await db
      .collection('chatmessages')
      .find(
        {
          roomId: String(room._id),
          ...(before ? { seq: { $lt: before } } : {}),
        },
        {
          projection: {
            text: 1,
            senderName: 1,
            seq: 1,
            createdAt: 1,
            kind: 1,
            removedAt: 1,
          },
        },
      )
      .sort({ seq: -1 })
      .limit(30)
      .toArray();
    return { items: messages.reverse(), before: messages[0]?.seq };
  }
  @Interval(30000) tick() {
    if (!this.expiring)
      this.expiring = this.expireInformation()
        .catch(() => {})
        .finally(() => {
          this.expiring = undefined;
        });
  }
  async expireInformation() {
    for await (const row of this.cases
      .find({
        kind: 'Dispute',
        status: 'Waiting For Information',
        'information.dueAt': { $lte: new Date() },
      })
      .lean()
      .cursor()) {
      const completion = completedInformationRound(
        row,
        row.information ?? [],
        new Date(),
      );
      if (!completion) continue;
      await this.cases.updateOne(
        {
          _id: row._id,
          revision: row.revision,
          status: 'Waiting For Information',
        },
        {
          $set: {
            status: 'Under Review',
            leaseUntil: new Date(Date.now() + 30 * 60000),
            dueAt: completion.dueAt,
          },
          $push: { informationHistory: completion.round },
          $inc: { revision: 1 },
        },
      );
    }
  }
}
