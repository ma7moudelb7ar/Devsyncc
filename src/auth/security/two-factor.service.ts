import { HttpException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AuthenticationStorage,
  MfaService,
  type MfaStore,
} from '@nestjs/authentication';
import { createHash } from 'node:crypto';
import { UsersRepository } from '../../users/users.repository.js';
import { apiError } from '../../common/api-messages.js';
import { MongoMfaStore } from './mfa-store.js';
import { RateLimitService } from './rate-limit.service.js';

@Injectable()
export class TwoFactorService {
  private lockHandlers = new Set<
    (
      userId: string,
      scope: string,
      device?: { address: string; device: string },
    ) => Promise<void>
  >();
  onLock(
    handler: (
      userId: string,
      scope: string,
      device?: { address: string; device: string },
    ) => Promise<void>,
  ) {
    this.lockHandlers.add(handler);
    return () => this.lockHandlers.delete(handler);
  }
  async assertAccountNotLocked(userId: string) {
    try {
      await this.limits.assertNotBlocked('mfa-account', userId);
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() !== 429)
        throw error;
      const response = error.getResponse();
      const retryAfterSeconds =
        typeof response === 'object' && 'retryAfterSeconds' in response
          ? response.retryAfterSeconds
          : 900;
      throw apiError(429, 'MFA_LOCKED', { retryAfterSeconds });
    }
  }
  async remainingRecoveryCodes(userId: string) {
    return this.store.countRecoveryCodes(userId);
  }
  async recordBadCode(
    userId: string,
    scope: string,
    device?: { address: string; device: string },
  ) {
    await this.limits.recordFailure('mfa-account', userId);
    try {
      await this.assertAccountNotLocked(userId);
    } catch (error) {
      for (const handler of this.lockHandlers)
        await handler(userId, scope, device);
      if (!(error instanceof HttpException) || error.getStatus() !== 429)
        throw error;
      throw apiError(429, 'MFA_LOCKED', { retryAfterSeconds: 900 });
    }
  }
  async clearAccountFailures(userId: string) {
    await this.limits.clearFailures('mfa-account', userId);
  }
  constructor(
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(MongoMfaStore) private readonly store: MongoMfaStore,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
  ) {}

  verifier(scope: string, source: MfaStore = this.store) {
    const scoped: MfaStore = {
      getTotp: (id) => source.getTotp(id),
      saveTotp: (id, record) => source.saveTotp(id, record),
      claimTotpStep: (id, step) => source.claimTotpStep(id, step),
      saveRecoveryCodes: (id, hashes) => source.saveRecoveryCodes(id, hashes),
      consumeRecoveryCode: (id, hash) => source.consumeRecoveryCode(id, hash),
      countRecoveryCodes: (id) => source.countRecoveryCodes(id),
      recordMfaFailure: (id, window, now) =>
        source.recordMfaFailure(`${id}:${scope}`, window, now),
      countMfaFailures: (id, window, now) =>
        source.countMfaFailures(`${id}:${scope}`, window, now),
      clearMfaFailures: (id) => source.clearMfaFailures(`${id}:${scope}`),
    };
    const storage = new AuthenticationStorage();
    storage.registerSource({ mfa: scoped });
    const rawKey =
      this.config.get<string>('TOTP_ENCRYPTION_KEY') ??
      this.config.getOrThrow<string>('SIGNATURE_USER_TOKEN');
    const key = createHash('sha256')
      .update(`DevSync MFA encryption:${rawKey}`)
      .digest();
    return new MfaService(storage, {
      mfa: {
        encryption: { keys: [key] },
        issuer: 'DevSync',
        maxAttempts: 5,
        lockoutWindow: '15m',
        pendingTtl: '5m',
      },
    });
  }

  async verifyForUser(
    userId: string,
    scope: string,
    input: { code?: string; recoveryCode?: string },
    device?: { address: string; device: string },
  ): Promise<void> {
    const user = await this.users.findIdentityById(userId);
    if (!user) throw apiError(401, 'SESSION_INVALID');
    if (!user.twoFactorEnabled) return;
    await this.assertAccountNotLocked(userId);
    if (!input.code && !input.recoveryCode)
      throw apiError(400, 'MFA_CODE_REQUIRED');
    await this.assertNotLocked(userId, scope);
    const verifier = this.verifier(scope);
    if (!(await verifier.isEnrolled(userId)))
      throw apiError(503, 'MFA_UNAVAILABLE');
    if (
      (await this.store.countMfaFailures(
        `${userId}:${scope}`,
        900000,
        Date.now(),
      )) >= 5
    )
      throw apiError(429, 'MFA_LOCKED', { retryAfterSeconds: 900 });
    const valid = input.recoveryCode
      ? await verifier.verifyRecoveryCode(userId, input.recoveryCode)
      : await verifier.verifyTotp(userId, input.code!);
    if (!valid) {
      await this.recordBadCode(userId, scope, device);
      await this.limits.recordFailure(`mfa:${scope}`, userId);
      await this.assertNotLocked(userId, scope);
      throw apiError(
        400,
        input.recoveryCode ? 'MFA_RECOVERY_INVALID' : 'MFA_CODE_INVALID',
      );
    }
    await this.limits.clearFailures(`mfa:${scope}`, userId);
    await this.clearAccountFailures(userId);
  }

  private async assertNotLocked(userId: string, scope: string): Promise<void> {
    try {
      await this.limits.assertNotBlocked(`mfa:${scope}`, userId);
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() !== 429)
        throw error;
      const response = error.getResponse();
      const seconds =
        typeof response === 'object' && 'retryAfterSeconds' in response
          ? response.retryAfterSeconds
          : undefined;
      const retryAfterSeconds = typeof seconds === 'number' ? seconds : 900;
      const minutes = Math.ceil(retryAfterSeconds / 60);
      throw apiError(429, 'MFA_LOCKED', {
        retryAfterSeconds,
        message: {
          en: `Too many wrong codes. Try again in ${minutes} minutes`,
          ar: `رموز خاطئة كثيرة، حاول مرة أخرى بعد ${minutes} دقيقة`,
        },
      });
    }
  }

  async purgeUser(userId: string) {
    await this.store.deleteUser(userId);
  }
}
