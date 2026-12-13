import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtSigner, JwtVerifier, type JwtClaims } from '@nestjs/authentication';
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { apiError, messages } from '../../common/api-messages.js';
import { UsersRepository } from '../../users/users.repository.js';
import { UserStatus, type IdentityUser } from '../../users/user.schema.js';
import { TwoFactorService } from '../security/two-factor.service.js';
import { SessionRepository } from './session.repository.js';
import { SessionEventsService } from './session-events.service.js';
import type { AuthContext } from './auth-context.js';

const ACCESS_SECONDS = 900;
const REFRESH_SECONDS = 7 * 86400;

@Injectable()
export class SessionService {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(SessionRepository) private readonly records: SessionRepository,
    @Inject(TwoFactorService) private readonly factors: TwoFactorService,
    @Inject(SessionEventsService) private readonly events: SessionEventsService,
  ) {}

  private tokenOptions(kind: 'User' | 'Admin', refresh = false) {
    const name = refresh
      ? kind === 'Admin'
        ? 'REFRESH_SIGNATURE_ADMIN_TOKEN'
        : 'REFRESH_SIGNATURE_USER_TOKEN'
      : kind === 'Admin'
        ? 'SIGNATURE_ADMIN_TOKEN'
        : 'SIGNATURE_USER_TOKEN';
    const rawKey = this.config.getOrThrow<string>(name);
    // Domain-separated fixed-length keys retain the existing environment names.
    const key = createHash('sha256')
      .update(`DevSync:${name}:${rawKey}`)
      .digest();
    return {
      key,
      issuer: 'dev-sync',
      audience: refresh ? 'dev-sync-refresh' : 'dev-sync-api',
      type: refresh ? 'rt+jwt' : 'at+jwt',
    };
  }
  private sign(
    user: IdentityUser,
    sessionId: string,
    refresh = false,
    ttlSeconds = refresh ? REFRESH_SECONDS : ACCESS_SECONDS,
  ) {
    return new JwtSigner({
      ...this.tokenOptions(user.accountType, refresh),
      alg: 'HS256',
      ttl: ttlSeconds * 1000,
    }).sign({
      sub: user.id,
      sid: sessionId,
      kind: user.accountType,
      use: refresh ? 'refresh' : 'access',
      av: user.authVersion,
    });
  }
  private async claims(token: string, refresh = false): Promise<JwtClaims> {
    for (const kind of ['User', 'Admin'] as const) {
      try {
        const claims = await new JwtVerifier({
          ...this.tokenOptions(kind, refresh),
          algorithms: ['HS256'],
        }).verify(token);
        if (
          claims.kind === kind &&
          claims.use === (refresh ? 'refresh' : 'access') &&
          typeof claims.sid === 'string' &&
          typeof claims.sub === 'string'
        )
          return claims;
      } catch {
        /* Try the other account key, without exposing verification details. */
      }
    }
    throw apiError(401, 'SESSION_INVALID');
  }
  private digest(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }
  private ensureReady(user: IdentityUser) {
    if (user.status === UserStatus.PendingVerification)
      throw apiError(403, 'EMAIL_NOT_VERIFIED', {
        email: user.email,
        nextAction: 'resend-verification',
      });
    if (!user.role || !user.termsAcceptedAt)
      throw apiError(403, 'GOOGLE_REGISTRATION_REQUIRED', {
        nextAction: 'complete-registration',
      });
  }
  private view(user: IdentityUser) {
    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      accountType: user.accountType,
      status: user.status,
      hasPassword: Boolean(user.passwordHash),
      ...(user.role === 'Developer' && user.accountType === 'User'
        ? {
            profileComplete: Boolean(user.profileComplete),
            requiresProfileCompletion: !user.profileComplete,
            ...(!user.profileComplete
              ? {
                  profilePrompt: messages.PROFILE_INCOMPLETE,
                  profilePath: '/developers/me/profile',
                }
              : {}),
          }
        : {}),
      ...(user.status === UserStatus.Suspended
        ? {
            permissions: 'limited',
            suspension: {
              reason: user.suspension?.reason,
              message: user.suspension?.message,
              endsAt: user.suspension?.endsAt,
            },
          }
        : { permissions: 'full' }),
    };
  }
  async beginSignIn(user: IdentityUser, method: 'password' | 'google') {
    this.ensureReady(user);
    await this.factors.assertAccountNotLocked(user.id);
    if (user.twoFactorEnabled) {
      const challengeToken = randomBytes(32).toString('hex');
      await this.records.createChallenge({
        _id: this.digest(challengeToken),
        userId: user.id,
        authVersion: user.authVersion,
        method,
        expiresAt: new Date(Date.now() + 300000),
      });
      return {
        code: 'MFA_REQUIRED',
        message: messages.MFA_REQUIRED,
        challengeToken,
        expiresIn: 300,
        nextAction: 'two-factor',
      };
    }
    return this.issue(user, method, false);
  }
  private async issue(user: IdentityUser, method: string, mfa: boolean) {
    const fresh = await this.users.findIdentityById(user.id);
    if (!fresh || fresh.authVersion !== user.authVersion)
      throw apiError(401, 'SESSION_INVALID');
    this.ensureReady(fresh);
    if (fresh.twoFactorEnabled && !mfa) throw apiError(401, 'MFA_REQUIRED');
    const sessionId = randomUUID();
    const refreshToken = this.sign(fresh, sessionId, true);
    await this.records.create({
      _id: sessionId,
      userId: fresh.id,
      authVersion: fresh.authVersion,
      refreshHash: this.digest(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_SECONDS * 1000),
      method,
      mfa,
    });
    return {
      code: 'LOGIN_SUCCESS',
      message: messages.LOGIN_SUCCESS,
      user: this.view(fresh),
      accessToken: this.sign(fresh, sessionId),
      refreshToken,
      expiresIn: ACCESS_SECONDS,
      refreshExpiresIn: REFRESH_SECONDS,
      tokenType: 'Bearer',
      nextAction:
        fresh.accountType === 'Admin' && fresh.status !== UserStatus.Suspended
          ? 'admin-dashboard'
          : 'user-dashboard',
    };
  }
  async completeMfa(
    challengeToken: string,
    input: { code?: string; recoveryCode?: string },
    device?: { address: string; device: string },
  ) {
    const challenge = await this.records.findChallenge(
      this.digest(challengeToken),
    );
    if (!challenge)
      throw apiError(401, 'MFA_CHALLENGE_EXPIRED', { nextAction: 'login' });
    const user = await this.users.findIdentityById(challenge.userId);
    if (
      !user ||
      user.authVersion !== challenge.authVersion ||
      !user.twoFactorEnabled
    )
      throw apiError(401, 'MFA_CHALLENGE_EXPIRED');
    if (device)
      await this.factors.verifyForUser(user.id, 'login', input, device);
    else await this.factors.verifyForUser(user.id, 'login', input);
    if (!(await this.records.consumeChallenge(challenge._id)))
      throw apiError(401, 'MFA_CHALLENGE_EXPIRED');
    const pair = await this.issue(user, challenge.method, true);
    return {
      ...pair,
      remainingRecoveryCodes: await this.factors.remainingRecoveryCodes(
        user.id,
      ),
    };
  }
  async authenticateHeader(header?: string): Promise<AuthContext> {
    const parts = header?.split(' ');
    if (!parts || parts.length !== 2 || !parts[1])
      throw apiError(401, 'SESSION_INVALID', { nextAction: 'login' });
    const claims = await this.claims(parts[1]);
    const scheme = this.config.get<string>(
      claims.kind === 'Admin' ? 'BEARER_ADMIN' : 'BEARER_USER',
    );
    if (parts[0]!.toLowerCase() !== 'bearer' && parts[0] !== scheme)
      throw apiError(401, 'SESSION_INVALID');
    const session = await this.records.find(claims.sid as string);
    const user = await this.users.findIdentityById(claims.sub!);
    if (
      !session ||
      !user ||
      session.userId !== user.id ||
      session.authVersion !== user.authVersion ||
      (user.twoFactorEnabled && !session.mfa)
    )
      throw apiError(401, 'SESSION_INVALID', { nextAction: 'login' });
    this.ensureReady(user);
    return { user, sessionId: session._id };
  }
  async refresh(refreshToken: string) {
    const claims = await this.claims(refreshToken, true);
    const session = await this.records.find(claims.sid as string);
    const user = await this.users.findIdentityById(claims.sub!);
    const digest = this.digest(refreshToken);
    if (
      !session ||
      !user ||
      session.userId !== user.id ||
      session.authVersion !== user.authVersion ||
      (user.twoFactorEnabled && !session.mfa)
    )
      throw apiError(401, 'SESSION_INVALID');
    if (
      !session.refreshHash ||
      session.refreshHash.length !== digest.length ||
      !timingSafeEqual(Buffer.from(session.refreshHash), Buffer.from(digest))
    ) {
      await this.records.revoke(session._id);
      await this.events.endSession(session._id);
      throw apiError(401, 'SESSION_INVALID');
    }
    this.ensureReady(user);
    const refreshExpiresIn = Math.max(
      1,
      Math.floor((session.expiresAt.getTime() - Date.now()) / 1000),
    );
    const next = this.sign(user, session._id, true, refreshExpiresIn);
    if (!(await this.records.rotate(session._id, digest, this.digest(next)))) {
      await this.records.revoke(session._id);
      await this.events.endSession(session._id);
      throw apiError(401, 'SESSION_INVALID');
    }
    return {
      code: 'TOKEN_REFRESHED',
      accessToken: this.sign(user, session._id),
      refreshToken: next,
      expiresIn: ACCESS_SECONDS,
      refreshExpiresIn,
      tokenType: 'Bearer',
    };
  }
  async logout(header?: string, refreshToken?: string) {
    let id: string | undefined;
    if (refreshToken) {
      try {
        id = (await this.claims(refreshToken, true)).sid as string;
      } catch {
        /* Idempotent logout. */
      }
    }
    if (!id && header) {
      try {
        id = (await this.authenticateHeader(header)).sessionId;
      } catch {
        /* Expired sessions can still log out successfully. */
      }
    }
    if (id) {
      await this.records.revoke(id);
      await this.events.endSession(id);
    }
    return {
      code: 'LOGOUT_SUCCESS',
      message: messages.LOGOUT_SUCCESS,
      clearDeviceData: true,
      nextAction: 'login',
    };
  }
  async revokeAllForUser(userId: string, exceptSessionId?: string) {
    const user = await this.users.findIdentityById(userId);
    await this.records.revokeAll(userId, exceptSessionId, user?.authVersion);
    await this.events.endUserSessions(userId, exceptSessionId);
    if (!user) {
      await this.records.purgeUser(userId);
      await this.factors.purgeUser(userId);
    }
  }
  me(context: AuthContext) {
    return {
      user: this.view(context.user),
      nextAction:
        context.user.accountType === 'Admin' &&
        context.user.status !== UserStatus.Suspended
          ? 'admin-dashboard'
          : 'user-dashboard',
    };
  }
}
