import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types, Model, type ClientSession, type Connection } from 'mongoose';
import type { MfaStore } from '@nestjs/authentication';
import { compare } from 'bcrypt';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { TwoFactorService } from './two-factor.service.js';
import { MFA_MODEL, MongoMfaStore, type MfaDocument } from './mfa-store.js';
import { RateLimitService } from './rate-limit.service.js';
import { GoogleIdentityVerifier } from '../google/google-identity.verifier.js';
import { UsersRepository } from '../../users/users.repository.js';
import { SessionEventsService } from '../session/session-events.service.js';
import type { AuthContext } from '../session/auth-context.js';
import { AccountDeletionPolicy } from '../account/account-deletion.policy.js';
import {
  GovernanceService,
  governanceError,
} from '../../governance/governance.service.js';
import { AdminUsersService } from '../../governance/admin-users.service.js';
export const factorIdentity = z
  .object({
    currentPassword: z.string().min(1).max(72).optional(),
    googleIdToken: z.string().min(1).max(12000).optional(),
  })
  .strict()
  .refine(
    (v) => Boolean(v.currentPassword) !== Boolean(v.googleIdToken),
    'Confirm with password or Google',
  );
export const factorCode = z
  .string()
  .transform((v) => v.replace(/\s/g, ''))
  .pipe(z.string().regex(/^\d{6}$/));
export const setupVerify = z
  .object({ setupId: z.uuid(), code: factorCode })
  .strict();
export const setupFinish = z
  .object({
    setupId: z.uuid(),
    savedRecoveryCodes: z.literal(true, {
      error: 'MFA_RECOVERY_SAVE_REQUIRED',
    }),
  })
  .strict();
export const factorChange = z
  .object({
    currentPassword: z.string().min(1).max(72).optional(),
    googleIdToken: z.string().min(1).max(12000).optional(),
    code: factorCode.optional(),
    recoveryCode: z
      .string()
      .regex(/^[A-Z0-9]{5}-[A-Z0-9]{5}$/i)
      .optional(),
    confirm: z.literal(true),
  })
  .strict()
  .refine(
    (v) => Boolean(v.currentPassword) !== Boolean(v.googleIdToken),
    'Confirm identity',
  )
  .refine(
    (v) => Boolean(v.code) !== Boolean(v.recoveryCode),
    'Choose one second factor',
  );
interface Setup {
  _id: string;
  setupId: string;
  sessionId: string;
  authVersion: number;
  expiresAt: Date;
  verifiedAt?: Date;
}
@Injectable()
export class TwoFactorManagementService {
  constructor(
    @InjectConnection() private connection: Connection,
    @InjectModel(MFA_MODEL) private records: Model<MfaDocument>,
    @Inject(MongoMfaStore) private store: MongoMfaStore,
    @Inject(TwoFactorService) private factors: TwoFactorService,
    @Inject(RateLimitService) private limits: RateLimitService,
    @Inject(GoogleIdentityVerifier) private google: GoogleIdentityVerifier,
    @Inject(UsersRepository) private users: UsersRepository,
    @Inject(SessionEventsService) private sessions: SessionEventsService,
    @Inject(GovernanceService) private governance: GovernanceService,
    @Inject(AdminUsersService) private notifications: AdminUsersService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
  ) {}
  private get db() {
    return this.connection.db!;
  }
  async onModuleInit() {
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async () => {},
      afterDeleted: async (user) => {
        await this.db
          .collection('mfasetups')
          .deleteOne({ _id: user.id as never });
        await this.db
          .collection('mfametadata')
          .deleteOne({ _id: user.id as never });
        await this.store.deleteUser(user.id);
        return true;
      },
    });
    await this.db
      .collection('mfasetups')
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    this.factors.onLock(async (userId, scope, device) => {
      const key = `mfa-locked:${userId}:${Math.floor(Date.now() / 900000)}`;
      await this.connection.transaction(async (session) => {
        await this.notifications.notify(
          userId,
          key,
          {
            en: 'Sign-in temporarily locked after incorrect security codes',
            ar: 'تم قفل الدخول مؤقتًا بعد رموز أمان خاطئة',
          },
          session,
        );
        await this.governance.record(
          userId,
          'mfa.locked',
          userId,
          {
            scope,
            device: device?.device ?? 'Unavailable',
            address: device?.address ?? 'Unavailable',
          },
          session,
        );
      });
    });
  }
  private async identity(
    context: AuthContext,
    input: { currentPassword?: string; googleIdToken?: string },
  ) {
    const user = await this.users.findIdentityById(context.user.id);
    if (!user || !['Active', 'Suspended'].includes(user.status))
      throw governanceError(
        403,
        'MFA_ACCOUNT_UNAVAILABLE',
        'Account unavailable',
        'الحساب غير متاح',
      );
    await this.factors.assertAccountNotLocked(user.id);
    await this.limits.assertNotBlocked('mfa-identity', user.id);
    let valid = false;
    if (user.passwordHash)
      valid =
        Boolean(input.currentPassword) &&
        Buffer.byteLength(input.currentPassword!, 'utf8') <= 72 &&
        (await compare(input.currentPassword!, user.passwordHash));
    else if (input.googleIdToken) {
      const identity = await this.google.verify(input.googleIdToken);
      valid =
        identity.subject === user.googleSubject &&
        identity.email === user.email &&
        identity.issuedAt <= Date.now() / 1000 + 30 &&
        Date.now() / 1000 - identity.issuedAt <= 300;
    }
    if (!valid) {
      await this.limits.recordFailure('mfa-identity', user.id);
      throw governanceError(
        401,
        'MFA_IDENTITY_INVALID',
        'Confirm your current password or sign in again with Google',
        'أكد كلمة المرور الحالية أو سجل الدخول مجددًا بجوجل',
      );
    }
    await this.limits.clearFailures('mfa-identity', user.id);
    return user;
  }
  private staged(source: MfaStore, id: string): MfaStore {
    const key = `${id}:setup`;
    return {
      getTotp: () => source.getTotp(key),
      saveTotp: (_, record) => source.saveTotp(key, record),
      claimTotpStep: (_, step) => source.claimTotpStep(key, step),
      saveRecoveryCodes: (_, hashes) => source.saveRecoveryCodes(key, hashes),
      consumeRecoveryCode: (_, hash) => source.consumeRecoveryCode(key, hash),
      countRecoveryCodes: () => source.countRecoveryCodes(key),
      recordMfaFailure: (_, window, now) =>
        source.recordMfaFailure(`${key}:failures`, window, now),
      countMfaFailures: (_, window, now) =>
        source.countMfaFailures(`${key}:failures`, window, now),
      clearMfaFailures: () => source.clearMfaFailures(`${key}:failures`),
    };
  }
  private async touch(
    context: AuthContext,
    session: ClientSession,
    enabled?: boolean,
  ) {
    const result = await this.db.collection('users').updateOne(
      {
        _id: new Types.ObjectId(context.user.id),
        ...(context.user.authVersion === 0
          ? { $or: [{ authVersion: 0 }, { authVersion: { $exists: false } }] }
          : { authVersion: context.user.authVersion }),
        status: { $in: ['Active', 'Suspended'] },
        ...(enabled === undefined
          ? {}
          : { twoFactorEnabled: enabled ? true : { $ne: true } }),
      },
      { $inc: { profileRevision: 1 } },
      { session },
    );
    const current = await this.db.collection('authsessions').findOne(
      {
        _id: context.sessionId as never,
        userId: context.user.id,
        revokedAt: { $exists: false },
        expiresAt: { $gt: new Date() },
      },
      { session },
    );
    if (!result.modifiedCount || !current)
      throw governanceError(
        409,
        'MFA_ACCOUNT_CHANGED',
        'Security state changed; sign in again',
        'تغيرت إعدادات الأمان، سجل الدخول مجددًا',
      );
  }
  async status(context: AuthContext) {
    const user = await this.users.findIdentityById(context.user.id),
      remaining = await this.store.countRecoveryCodes(context.user.id);
    return {
      enabled: Boolean(user?.twoFactorEnabled),
      remainingRecoveryCodes: remaining,
      lowRecoveryCodes: Boolean(user?.twoFactorEnabled) && remaining <= 2,
      enabledAt: (
        await this.db
          .collection('mfametadata')
          .findOne({ _id: context.user.id as never })
      )?.enabledAt,
    };
  }
  async start(context: AuthContext, input: z.output<typeof factorIdentity>) {
    const user = await this.identity(context, input);
    if (user.twoFactorEnabled)
      throw governanceError(
        409,
        'MFA_ALREADY_ENABLED',
        'Two-factor authentication is already enabled',
        'التحقق بخطوتين مفعل بالفعل',
      );
    const expiresAt = new Date(Date.now() + 600000),
      setupId = randomUUID();
    const result = await this.connection.transaction(async (session) => {
      await this.touch(context, session, false);
      await this.records
        .deleteMany({
          _id: { $in: [`${user.id}:setup`, `${user.id}:setup:failures`] },
        })
        .session(session);
      const enrollment = await this.factors
        .verifier(
          'setup',
          this.staged(this.store.withSession(session), user.id),
        )
        .enroll(user.id, user.email);
      await this.records.updateOne(
        { _id: `${user.id}:setup` },
        { $set: { expiresAt } },
        { session },
      );
      await this.db.collection<Setup>('mfasetups').replaceOne(
        { _id: user.id },
        {
          setupId,
          sessionId: context.sessionId,
          authVersion: user.authVersion,
          expiresAt,
        },
        { upsert: true, session },
      );
      return enrollment;
    });
    return {
      setupId,
      secret: result.secret,
      uri: result.uri,
      qrCode: await QRCode.toDataURL(result.uri),
      expiresAt,
    };
  }
  private async setup(
    context: AuthContext,
    id: string,
    session: ClientSession,
  ) {
    const setup = await this.db.collection<Setup>('mfasetups').findOne(
      {
        _id: context.user.id,
        setupId: id,
        sessionId: context.sessionId,
        authVersion: context.user.authVersion,
        expiresAt: { $gt: new Date() },
      },
      { session },
    );
    if (!setup)
      throw governanceError(
        409,
        'MFA_SETUP_EXPIRED',
        'Setup expired; start again',
        'انتهى الإعداد، ابدأ من جديد',
      );
    return setup;
  }
  async verify(
    context: AuthContext,
    input: z.output<typeof setupVerify>,
    device?: { address: string; device: string },
  ) {
    await this.factors.assertAccountNotLocked(context.user.id);
    const result = await this.connection.transaction(async (session) => {
      await this.touch(context, session, false);
      const setup = await this.setup(context, input.setupId, session);
      if (setup.verifiedAt)
        throw governanceError(
          409,
          'MFA_SETUP_ALREADY_VERIFIED',
          'Recovery codes were already shown; finish or start again',
          'عُرضت رموز الاسترداد، أكمل أو ابدأ من جديد',
        );
      const verifier = this.factors.verifier(
        'setup',
        this.staged(this.store.withSession(session), context.user.id),
      );
      if (!(await verifier.confirm(context.user.id, input.code))) return null;
      const codes = await verifier.generateRecoveryCodes(context.user.id);
      await this.db
        .collection<Setup>('mfasetups')
        .updateOne(
          { _id: context.user.id, setupId: input.setupId },
          { $set: { verifiedAt: new Date() } },
          { session },
        );
      return codes;
    });
    if (!result) {
      await this.factors.recordBadCode(context.user.id, 'setup', device);
      throw governanceError(
        400,
        'MFA_CODE_INVALID',
        'The code is incorrect or expired',
        'الرمز غير صحيح أو منتهي',
      );
    }
    await this.factors.clearAccountFailures(context.user.id);
    return { recoveryCodes: result, requiresSavedConfirmation: true };
  }
  private async finishAction(
    context: AuthContext,
    action: string,
    session: ClientSession,
    device: { address: string; device: string },
  ) {
    await this.db
      .collection('users')
      .updateOne(
        { _id: new Types.ObjectId(context.user.id) },
        { $inc: { authVersion: 1 } },
        { session },
      );
    await this.db
      .collection('authsessions')
      .updateMany(
        { userId: context.user.id, _id: { $ne: context.sessionId } as never },
        { $set: { revokedAt: new Date() }, $unset: { refreshHash: '' } },
        { session },
      );
    await this.db
      .collection('authchallenges')
      .deleteMany({ userId: context.user.id }, { session });
    await this.db
      .collection('authsessions')
      .updateOne(
        { _id: context.sessionId as never, userId: context.user.id },
        { $set: { mfa: true, authVersion: context.user.authVersion + 1 } },
        { session },
      );
    await this.notifications.notify(
      context.user.id,
      `mfa:${action}:${randomUUID()}`,
      {
        en: `Account security updated: ${action}`,
        ar:
          action === 'enabled'
            ? 'تم تفعيل التحقق بخطوتين'
            : action === 'disabled'
              ? 'تم إيقاف التحقق بخطوتين'
              : 'تم إنشاء رموز استرداد جديدة',
      },
      session,
    );
    await this.governance.record(
      context.user.id,
      `mfa.${action}`,
      context.user.id,
      device,
      session,
    );
  }
  async finish(
    context: AuthContext,
    input: z.output<typeof setupFinish>,
    device: { address: string; device: string },
  ) {
    await this.factors.assertAccountNotLocked(context.user.id);
    await this.connection.transaction(async (session) => {
      await this.touch(context, session, false);
      const setup = await this.setup(context, input.setupId, session);
      const staged = await this.records
        .findById(`${context.user.id}:setup`)
        .session(session)
        .lean();
      if (
        !setup.verifiedAt ||
        !staged?.totp?.confirmed ||
        staged.recoveryCodes.length !== 10
      )
        throw governanceError(
          409,
          'MFA_SETUP_UNVERIFIED',
          'Verify the setup code first',
          'تحقق من رمز الإعداد أولًا',
        );
      await this.records.updateOne(
        { _id: context.user.id },
        {
          $set: {
            totp: staged.totp,
            recoveryCodes: staged.recoveryCodes,
            failures: [],
          },
        },
        { upsert: true, session },
      );
      await this.db
        .collection('users')
        .updateOne(
          { _id: new Types.ObjectId(context.user.id) },
          { $set: { twoFactorEnabled: true } },
          { session },
        );
      await this.db
        .collection('mfametadata')
        .updateOne(
          { _id: context.user.id as never },
          { $set: { enabledAt: new Date() } },
          { upsert: true, session },
        );
      await this.records
        .deleteMany({
          _id: {
            $in: [
              `${context.user.id}:setup`,
              `${context.user.id}:setup:failures`,
            ],
          },
        })
        .session(session);
      await this.db
        .collection<Setup>('mfasetups')
        .deleteOne({ _id: context.user.id }, { session });
      await this.finishAction(context, 'enabled', session, device);
    });
    await this.sessions.endUserSessions(context.user.id, context.sessionId);
    return { enabled: true };
  }
  async change(
    context: AuthContext,
    input: z.output<typeof factorChange>,
    action: 'disabled' | 'recovery-regenerated',
    device: { address: string; device: string },
  ) {
    const user = await this.identity(context, input);
    if (!user.twoFactorEnabled)
      throw governanceError(
        409,
        'MFA_NOT_ENABLED',
        'Two-factor authentication is not enabled',
        'التحقق بخطوتين غير مفعل',
      );
    const result = await this.connection.transaction(async (session) => {
      await this.touch(context, session, true);
      const verifier = this.factors.verifier(
        'login',
        this.store.withSession(session),
      );
      const valid = input.recoveryCode
        ? await verifier.verifyRecoveryCode(user.id, input.recoveryCode)
        : await verifier.verifyTotp(user.id, input.code!);
      if (!valid) return { valid: false, codes: [] as string[] };
      let codes: string[] = [];
      if (action === 'disabled') {
        await verifier.disable(user.id);
        await this.db
          .collection('users')
          .updateOne(
            { _id: new Types.ObjectId(user.id) },
            { $set: { twoFactorEnabled: false } },
            { session },
          );
        await this.db
          .collection('mfametadata')
          .deleteOne({ _id: user.id as never }, { session });
      } else codes = await verifier.generateRecoveryCodes(user.id);
      await this.finishAction(context, action, session, device);
      return { valid: true, codes };
    });
    if (!result.valid) {
      await this.factors.recordBadCode(user.id, 'management', device);
      throw governanceError(
        400,
        'MFA_CODE_INVALID',
        'The code is incorrect or already used',
        'الرمز غير صحيح أو مستخدم',
      );
    }
    await this.factors.clearAccountFailures(user.id);
    await this.sessions.endUserSessions(user.id, context.sessionId);
    return action === 'disabled'
      ? { enabled: false }
      : { recoveryCodes: result.codes };
  }
}
