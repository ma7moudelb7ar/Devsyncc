import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Model, Types, type Connection, type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  CASE_MODEL,
  type ModerationCase,
  workingDeadline,
} from './moderation.schema.js';
import { GovernanceService, governanceError } from './governance.service.js';
import { AdminUsersService } from './admin-users.service.js';
import { ModerationEvidenceService } from './moderation-evidence.service.js';
import {
  ProjectFilesService,
  type ReferenceUpload,
} from '../projects/project-files.service.js';
import type { IdentityUser } from '../users/user.schema.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
export const verificationSubmit = z
  .object({
    requestId: z.uuid(),
    uploadId: z.uuid(),
    legalName: z
      .string()
      .trim()
      .min(2)
      .max(100)
      .regex(/^[\p{Script=Arabic}A-Za-z .'-]+$/u)
      .refine((v) => /\p{L}/u.test(v) && !/[٠-٩۰-۹]/u.test(v)),
    documentType: z.literal('ProfessionalProof'),
    links: z
      .array(
        z
          .url()
          .max(200)
          .refine((v) => /^https?:\/\//i.test(v)),
      )
      .max(3)
      .refine((v) => new Set(v).size === v.length)
      .default([]),
    consent: z.literal(true, { error: 'VERIFICATION_CONSENT_REQUIRED' }),
  })
  .strict();
interface Upload {
  _id: string;
  userId: string;
  file: ModerationCase['evidence'][number];
  expiresAt: Date;
  consumedBy?: string;
}
@Injectable()
export class VerificationRequestsService {
  constructor(
    @InjectConnection() private connection: Connection,
    @InjectModel(CASE_MODEL) private cases: Model<ModerationCase>,
    @Inject(GovernanceService) private governance: GovernanceService,
    @Inject(AdminUsersService) private notifications: AdminUsersService,
    @Inject(ModerationEvidenceService)
    private evidence: ModerationEvidenceService,
    @Inject(ProjectFilesService) private validator: ProjectFilesService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
  ) {}
  private get db() {
    return this.connection.db!;
  }
  async onModuleInit() {
    await this.db
      .collection('verificationuploads')
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        await this.cases.updateMany(
          { kind: 'Verification', subjectUserId: user.id },
          {
            $set: {
              status: 'Cancelled',
              evidenceExpiresAt: new Date(),
              snapshot: { deleted: true },
            },
            $inc: { revision: 1 },
          },
        );
        await this.db
          .collection('verificationuploads')
          .updateMany({ userId: user.id }, { $set: { expiresAt: new Date() } });
        return true;
      },
    });
  }
  private async eligible(user: IdentityUser, session?: ClientSession) {
    const current = await this.db.collection('users').findOne(
      {
        _id: new Types.ObjectId(user.id),
        status: 'Active',
        accountType: 'User',
      },
      { session },
    );
    if (!current)
      throw governanceError(
        403,
        'VERIFICATION_ACTIVE_REQUIRED',
        'An active account is required',
        'يلزم حساب نشط',
      );
    if (current.profileVerified || current.developerVerified)
      throw governanceError(
        409,
        'VERIFICATION_ALREADY_VERIFIED',
        'Your profile is already verified',
        'ملفك موثق بالفعل',
      );
    if (
      current.role === 'Developer'
        ? !current.profileComplete
        : !String(current.fullName ?? '').trim()
    )
      throw governanceError(
        409,
        'VERIFICATION_PROFILE_INCOMPLETE',
        'Complete your profile first',
        'أكمل ملفك الشخصي أولًا',
      );
    if (
      await this.cases
        .exists({
          kind: 'Verification',
          subjectUserId: user.id,
          status: { $in: ['Open', 'Under Review', 'Waiting For Information'] },
        })
        .session(session ?? null)
    )
      throw governanceError(
        409,
        'VERIFICATION_PENDING',
        'You already have a verification request in progress',
        'لديك طلب توثيق قيد المعالجة',
      );
    const rejected = await this.cases
      .findOne({
        kind: 'Verification',
        subjectUserId: user.id,
        'decision.action': 'Reject',
      })
      .sort({ 'decision.at': -1 })
      .session(session ?? null)
      .lean();
    if (rejected?.decision && Date.now() < +rejected.decision.at + 7 * 86400000)
      throw governanceError(
        429,
        'VERIFICATION_COOLDOWN',
        'Wait seven days after rejection',
        'انتظر سبعة أيام بعد الرفض',
        { reapplyAfter: new Date(+rejected.decision.at + 7 * 86400000) },
      );
    if (
      (await this.cases
        .countDocuments({
          kind: 'Verification',
          subjectUserId: user.id,
          createdAt: { $gte: new Date(Date.now() - 30 * 86400000) },
        })
        .session(session ?? null)) >= 3
    )
      throw governanceError(
        429,
        'VERIFICATION_REQUEST_LIMIT',
        'At most three requests in thirty days',
        'الحد الأقصى ثلاثة طلبات خلال ثلاثين يومًا',
      );
    return current;
  }
  async upload(user: IdentityUser, file?: ReferenceUpload) {
    await this.eligible(user);
    if (
      !file ||
      !file.buffer.length ||
      file.buffer.length > 5 * 1024 * 1024 ||
      !/\.(?:jpe?g|png|pdf)$/i.test(file.originalname)
    )
      throw governanceError(
        400,
        'VERIFICATION_DOCUMENT_INVALID',
        'Upload one JPG, PNG or PDF up to 5 MiB',
        'ارفع ملف JPG أو PNG أو PDF واحدًا حتى 5 ميبي بايت',
      );
    // Escaped PDF names and comments must not conceal an encryption dictionary.
    if (/\.pdf$/i.test(file.originalname)) {
      const pdf = file.buffer
        .toString('latin1')
        .replace(/#([a-f0-9]{2})/gi, (_, hex: string) =>
          String.fromCharCode(parseInt(hex, 16)),
        );
      if (/\/Encrypt\b/.test(pdf))
        throw governanceError(
          400,
          'VERIFICATION_ENCRYPTED_PDF',
          'Password-protected PDF files are not allowed',
          'ملفات PDF المحمية بكلمة مرور غير مسموحة',
        );
    }
    await this.validator.validate(file, 5 * 1024 * 1024);
    const [saved] = await this.evidence.upload([file]),
      id = randomUUID(),
      expiresAt = new Date(Date.now() + 24 * 3600000);
    // The existing durable upload journal owns cleanup even if this insert fails.
    await this.db
      .collection('moderationuploadjournals')
      .updateMany({ keys: saved.key }, { $set: { expiresAt } });
    await this.db
      .collection<Upload>('verificationuploads')
      .insertOne({ _id: id, userId: user.id, file: saved, expiresAt });
    return { uploadId: id, filename: saved.filename, expiresAt };
  }
  async discard(user: IdentityUser, id: string) {
    const row = await this.db
      .collection<Upload>('verificationuploads')
      .findOneAndDelete({
        _id: id,
        userId: user.id,
        consumedBy: { $exists: false },
      });
    if (row)
      await this.db
        .collection('moderationuploadjournals')
        .updateMany(
          { keys: row.file.key },
          { $set: { expiresAt: new Date() } },
        );
    return { discarded: true };
  }
  async submit(user: IdentityUser, input: z.output<typeof verificationSubmit>) {
    return this.connection.transaction(async (session) => {
      const existing = await this.cases
        .findById(input.requestId)
        .session(session)
        .lean();
      if (existing) {
        if (
          existing.kind !== 'Verification' ||
          existing.subjectUserId !== user.id
        )
          throw governanceError(
            409,
            'VERIFICATION_REQUEST_ID_USED',
            'Request ID already used',
            'معرف الطلب مستخدم بالفعل',
          );
        return { id: existing._id, status: this.status(existing) };
      }
      const current = await this.eligible(user, session);
      const touched = await this.db
        .collection('users')
        .updateOne(
          { _id: current._id, status: 'Active' },
          { $inc: { profileRevision: 1 } },
          { session },
        );
      if (!touched.modifiedCount)
        throw governanceError(
          409,
          'VERIFICATION_ACCOUNT_CHANGED',
          'Account changed; retry',
          'تغير الحساب، أعد المحاولة',
        );
      const upload = await this.db
        .collection<Upload>('verificationuploads')
        .findOneAndUpdate(
          {
            _id: input.uploadId,
            userId: user.id,
            expiresAt: { $gt: new Date() },
            consumedBy: { $exists: false },
          },
          { $set: { consumedBy: input.requestId } },
          { session, returnDocument: 'after' },
        );
      if (!upload)
        throw governanceError(
          409,
          'VERIFICATION_UPLOAD_EXPIRED',
          'Upload a new document',
          'ارفع مستندًا جديدًا',
        );
      const now = new Date(),
        dueAt = workingDeadline(
          now,
          (await this.governance.limits(session)).verificationWorkingDays,
        );
      await this.cases.create(
        [
          {
            _id: input.requestId,
            kind: 'Verification',
            targetType: current.role === 'Developer' ? 'Developer' : 'Client',
            targetId: user.id,
            subjectUserId: user.id,
            status: 'Open',
            priority: 'Normal',
            createdAt: now,
            dueAt,
            revision: 0,
            contentHash: input.requestId,
            reportCount: 0,
            participantIds: [],
            evidence: [upload.file],
            snapshot: {
              legalName: input.legalName,
              documentType: input.documentType,
              links: input.links,
              consentAt: now,
              consentVersion: 'professional-proof-v1',
              badgeMeaning: {
                en: 'The platform reviewed professional proof; this is not an identity or quality guarantee',
                ar: 'راجعت المنصة إثباتًا مهنيًا؛ ليست ضمانًا للهوية أو جودة العمل',
              },
            },
          },
        ],
        { session },
      );
      await this.notifications.notify(
        user.id,
        `verification-received:${input.requestId}`,
        {
          en: 'Your verification request was received',
          ar: 'تم استلام طلب توثيقك',
        },
        session,
        true,
      );
      await this.governance.record(
        user.id,
        'verification.submitted',
        input.requestId,
        { consentAt: now, consentVersion: 'professional-proof-v1' },
        session,
      );
      return {
        id: input.requestId,
        status: 'Pending',
        createdAt: now,
        expectedAt: dueAt,
      };
    });
  }
  status(row: ModerationCase) {
    return row.status === 'Cancelled'
      ? 'Cancelled'
      : row.status === 'Resolved'
        ? row.decision?.action === 'Approve'
          ? 'Approved'
          : 'Rejected'
        : row.status === 'Open'
          ? 'Pending'
          : 'In Review';
  }
  async cancel(user: IdentityUser, id: string, revision: number) {
    return this.connection.transaction(async (session) => {
      await this.eligibleForCancel(user, session);
      const row = await this.cases
        .findOneAndUpdate(
          {
            _id: id,
            kind: 'Verification',
            subjectUserId: user.id,
            status: 'Open',
            revision,
          },
          {
            $set: {
              status: 'Cancelled',
              evidenceExpiresAt: new Date(Date.now() + 7 * 86400000),
            },
            $inc: { revision: 1 },
          },
          { session, returnDocument: 'after' },
        )
        .lean();
      if (!row)
        throw governanceError(
          409,
          'VERIFICATION_CANNOT_CANCEL',
          'Request changed or is already in review',
          'تغير الطلب أو بدأت مراجعته بالفعل',
        );
      await this.governance.record(
        user.id,
        'verification.cancelled',
        id,
        {},
        session,
      );
      return { id, status: 'Cancelled', revision: row.revision };
    });
  }
  private async eligibleForCancel(user: IdentityUser, session: ClientSession) {
    const touched = await this.db
      .collection('users')
      .updateOne(
        { _id: new Types.ObjectId(user.id), status: 'Active' },
        { $inc: { profileRevision: 1 } },
        { session },
      );
    if (!touched.modifiedCount)
      throw governanceError(
        403,
        'VERIFICATION_ACTIVE_REQUIRED',
        'An active account is required',
        'يلزم حساب نشط',
      );
  }
}
