import { ConfigService } from '@nestjs/config';
import {
  AuthenticationStorage,
  MfaService,
  type MfaStore,
  type TotpRecord,
} from '@nestjs/authentication';
import { createHash, createHmac } from 'node:crypto';
import { apiError } from '../../common/api-messages.js';
import { UsersRepository } from '../../users/users.repository.js';
import { MongoMfaStore } from './mfa-store.js';
import { RateLimitService } from './rate-limit.service.js';
import { TwoFactorService } from './two-factor.service.js';

class MemoryMfa implements MfaStore {
  readonly authenticators = new Map<string, TotpRecord>();
  readonly recovery = new Map<string, Set<string>>();
  readonly failures = new Map<string, number[]>();
  async getTotp(id: string) {
    const value = this.authenticators.get(id);
    return value ? { ...value } : undefined;
  }
  async saveTotp(id: string, record: TotpRecord | null) {
    if (!record) {
      this.authenticators.delete(id);
      return;
    }
    const previous = this.authenticators.get(id)?.lastUsedStep ?? -1;
    this.authenticators.set(id, {
      ...record,
      lastUsedStep: Math.max(previous, record.lastUsedStep ?? -1),
    });
  }
  async claimTotpStep(id: string, step: number) {
    const record = this.authenticators.get(id);
    if (!record || (record.lastUsedStep ?? -1) >= step) return false;
    record.lastUsedStep = step;
    return true;
  }
  async saveRecoveryCodes(id: string, hashes: string[]) {
    this.recovery.set(id, new Set(hashes));
  }
  async consumeRecoveryCode(id: string, hash: string) {
    return this.recovery.get(id)?.delete(hash) ?? false;
  }
  async countRecoveryCodes(id: string) {
    return this.recovery.get(id)?.size ?? 0;
  }
  async recordMfaFailure(id: string, window: number, now: number) {
    const events = [
      ...(this.failures.get(id) ?? []).filter((at) => at > now - window),
      now,
    ];
    this.failures.set(id, events);
    return events.length;
  }
  async countMfaFailures(id: string, window: number, now: number) {
    return (this.failures.get(id) ?? []).filter((at) => at > now - window)
      .length;
  }
  async clearMfaFailures(id: string) {
    this.failures.delete(id);
  }
  async deleteUser(id: string) {
    this.authenticators.delete(id);
    this.recovery.delete(id);
    this.failures.delete(`${id}:login`);
    this.failures.delete(`${id}:delete-account`);
  }
}

// RFC 6238 test client, independent from the server's first-party verifier.
function authenticatorCode(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = secret
    .split('')
    .map((character) =>
      alphabet.indexOf(character).toString(2).padStart(5, '0'),
    )
    .join('');
  const bytes = Buffer.from(
    bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac('sha1', bytes).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    '0',
  );
}

describe('TwoFactorService with the first-party encrypted verifier', () => {
  const userId = '123456789012345678901234';
  const rawKey = 'isolated-test-signing-secret';
  let store: MemoryMfa;
  let service: TwoFactorService;
  let setup: MfaService;
  let secret: string;
  let enabled: boolean;
  let found: boolean;
  let failureWindows: Map<string, { events: number[]; blockedUntil: number }>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-07T00:00:00Z'));
    store = new MemoryMfa();
    enabled = true;
    found = true;
    failureWindows = new Map();
    const limits = {
      async assertNotBlocked(scope: string, id: string) {
        const record = failureWindows.get(`${scope}:${id}`);
        if (record && record.blockedUntil > Date.now())
          throw apiError(429, 'TOO_MANY_ATTEMPTS', {
            retryAfterSeconds: Math.ceil(
              (record.blockedUntil - Date.now()) / 1000,
            ),
          });
      },
      async recordFailure(scope: string, id: string) {
        const key = `${scope}:${id}`;
        const events = [
          ...(failureWindows.get(key)?.events ?? []).filter(
            (at) => at > Date.now() - 900000,
          ),
          Date.now(),
        ];
        failureWindows.set(key, {
          events,
          blockedUntil: events.length >= 5 ? Date.now() + 900000 : 0,
        });
      },
      async clearFailures(scope: string, id: string) {
        failureWindows.delete(`${scope}:${id}`);
      },
    };
    const users = {
      findIdentityById: vi.fn(async () =>
        found ? { id: userId, twoFactorEnabled: enabled } : null,
      ),
    };
    service = new TwoFactorService(
      users as unknown as UsersRepository,
      store as unknown as MongoMfaStore,
      new ConfigService({ SIGNATURE_USER_TOKEN: rawKey }),
      limits as unknown as RateLimitService,
    );
    const storage = new AuthenticationStorage();
    storage.registerSource({ mfa: store });
    const key = createHash('sha256')
      .update(`DevSync MFA encryption:${rawKey}`)
      .digest();
    setup = new MfaService(storage, {
      mfa: { encryption: { keys: [key] }, recoveryCodes: 2 },
    });
    secret = (await setup.enroll(userId, 'test@example.com')).secret;
    await store.saveTotp(userId, {
      ...(await store.getTotp(userId))!,
      confirmed: true,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('verifies an authenticator code without storing a plaintext secret', async () => {
    expect((await store.getTotp(userId))?.secret).not.toBe(secret);
    await expect(
      service.verifyForUser(userId, 'login', {
        code: authenticatorCode(secret),
      }),
    ).resolves.toBeUndefined();
  });
  it('rejects reusing an accepted time step, including on another action', async () => {
    const code = authenticatorCode(secret);
    await service.verifyForUser(userId, 'login', { code });
    await expect(
      service.verifyForUser(userId, 'delete-account', { code }),
    ).rejects.toMatchObject({ response: { code: 'MFA_CODE_INVALID' } });
  });
  it('accepts a recovery code only once', async () => {
    const codes = await setup.generateRecoveryCodes(userId);
    await service.verifyForUser(userId, 'login', { recoveryCode: codes[0] });
    await expect(
      service.verifyForUser(userId, 'login', { recoveryCode: codes[0] }),
    ).rejects.toMatchObject({ response: { code: 'MFA_RECOVERY_INVALID' } });
    expect(await store.countRecoveryCodes(userId)).toBe(1);
  });
  it('requires a code and fails closed if enabled without an enrolled authenticator', async () => {
    await expect(
      service.verifyForUser(userId, 'login', {}),
    ).rejects.toMatchObject({ response: { code: 'MFA_CODE_REQUIRED' } });
    await store.saveTotp(userId, null);
    await expect(
      service.verifyForUser(userId, 'login', { code: '123456' }),
    ).rejects.toMatchObject({ response: { code: 'MFA_UNAVAILABLE' } });
  });
  it('does not bypass enabled MFA for a deleted identity', async () => {
    found = false;
    await expect(
      service.verifyForUser(userId, 'login', { code: '123456' }),
    ).rejects.toMatchObject({ response: { code: 'SESSION_INVALID' } });
  });
  it('locks from the fifth wrong code for the full fifteen minutes', async () => {
    const start = Date.now();
    for (const minute of [0, 1, 2, 3]) {
      vi.setSystemTime(start + minute * 60000);
      await expect(
        service.verifyForUser(userId, 'delete-account', { code: 'invalid' }),
      ).rejects.toMatchObject({ response: { code: 'MFA_CODE_INVALID' } });
    }
    vi.setSystemTime(start + 14 * 60000);
    await expect(
      service.verifyForUser(userId, 'delete-account', { code: 'invalid' }),
    ).rejects.toMatchObject({
      response: { code: 'MFA_LOCKED', retryAfterSeconds: 900 },
    });
    vi.setSystemTime(start + 15 * 60000);
    await expect(
      service.verifyForUser(userId, 'delete-account', {
        code: authenticatorCode(secret),
      }),
    ).rejects.toMatchObject({
      response: { code: 'MFA_LOCKED', retryAfterSeconds: 840 },
    });
    // US72 applies a shared account lock across security actions and sign-in.
    await expect(
      service.verifyForUser(userId, 'login', {
        code: authenticatorCode(secret),
      }),
    ).rejects.toMatchObject({
      response: { code: 'MFA_LOCKED', retryAfterSeconds: 840 },
    });
    vi.setSystemTime(start + 29 * 60000);
    await expect(
      service.verifyForUser(userId, 'delete-account', {
        code: authenticatorCode(secret),
      }),
    ).resolves.toBeUndefined();
  });
  it('requires no second factor on an account where it is disabled', async () => {
    enabled = false;
    await expect(
      service.verifyForUser(userId, 'login', {}),
    ).resolves.toBeUndefined();
  });
  it('removes encrypted authenticator state and recovery codes on account cleanup', async () => {
    await setup.generateRecoveryCodes(userId);
    await service.purgeUser(userId);
    expect(await store.getTotp(userId)).toBeUndefined();
    expect(await store.countRecoveryCodes(userId)).toBe(0);
  });
});
