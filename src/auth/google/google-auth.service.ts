import { Inject, Injectable } from '@nestjs/common';
import { apiError } from '../../common/api-messages.js';
import { UserStatus, type IdentityUser } from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import { SessionService } from '../session/session.service.js';
import {
  GoogleIdentityVerifier,
  type VerifiedGoogleIdentity,
} from './google-identity.verifier.js';
import { googleMessages } from './google.messages.js';
import type { CompleteGoogleRegistrationInput } from './google.schemas.js';

@Injectable()
export class GoogleAuthService {
  constructor(
    @Inject(GoogleIdentityVerifier)
    private readonly verifier: GoogleIdentityVerifier,
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  async login(idToken: string) {
    const identity = await this.verifier.verify(idToken);
    const user = await this.resolve(identity);
    if (!user.role || !user.termsAcceptedAt) {
      return {
        code: 'GOOGLE_REGISTRATION_REQUIRED',
        message: googleMessages.GOOGLE_REGISTRATION_REQUIRED,
        nextAction: 'complete-registration',
        user: {
          id: user.id,
          fullName: user.fullName,
          email: user.email,
          status: user.status,
        },
      };
    }
    return this.sessions.beginSignIn(user, 'google');
  }

  async complete(input: CompleteGoogleRegistrationInput) {
    const identity = await this.verifier.verify(input.idToken);
    // Registration completion requires verified proof of the linked Google subject.
    const user = await this.users.findIdentityByGoogleSubject(identity.subject);
    if (!user || user.provider !== 'google') {
      throw apiError(401, 'GOOGLE_SIGN_IN_FAILED');
    }
    if (user.role || user.termsAcceptedAt) {
      throw apiError(409, 'GOOGLE_REGISTRATION_ALREADY_COMPLETED');
    }
    const completed = await this.users.completeGoogleRegistration(
      user.id,
      input.role,
    );
    if (!completed) {
      throw apiError(409, 'GOOGLE_REGISTRATION_ALREADY_COMPLETED');
    }
    return this.sessions.beginSignIn(completed, 'google');
  }

  private async resolve(
    identity: VerifiedGoogleIdentity,
  ): Promise<IdentityUser> {
    const linked = await this.users.findIdentityByGoogleSubject(
      identity.subject,
    );
    if (linked) {
      return linked;
    }
    const existing = await this.users.findIdentityByEmail(identity.email);
    if (existing) {
      return this.resolveExisting(existing, identity);
    }

    try {
      return await this.users.createGoogleIdentity({
        subject: identity.subject,
        email: identity.email,
        fullName: identity.fullName,
      });
    } catch (error: unknown) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 11000
      ) {
        throw error;
      }
      // A concurrent signup may win either unique index; resolve its current state.
      const concurrentLink = await this.users.findIdentityByGoogleSubject(
        identity.subject,
      );
      if (concurrentLink) {
        return concurrentLink;
      }
      const concurrentEmail = await this.users.findIdentityByEmail(
        identity.email,
      );
      if (concurrentEmail) {
        return this.resolveExisting(concurrentEmail, identity);
      }
      throw apiError(409, 'GOOGLE_SIGN_IN_FAILED');
    }
  }

  private async resolveExisting(
    user: IdentityUser,
    identity: VerifiedGoogleIdentity,
  ): Promise<IdentityUser> {
    if (user.provider === 'google') {
      if (user.googleSubject === identity.subject) {
        return user;
      }
      // Email alone is not a Google identity and must not link a different subject.
      throw apiError(401, 'GOOGLE_SIGN_IN_FAILED');
    }
    if (user.status !== UserStatus.PendingVerification) {
      throw apiError(409, 'GOOGLE_PASSWORD_ACCOUNT_EXISTS');
    }

    const converted = await this.users.linkPendingGoogleIdentity(
      user.id,
      identity.subject,
      identity.email,
    );
    if (converted) {
      return converted;
    }
    const current = await this.users.findIdentityById(user.id);
    if (
      current?.provider === 'google' &&
      current.googleSubject === identity.subject
    ) {
      return current;
    }
    if (current?.provider === 'password') {
      // In particular, manual email verification may have won the activation race.
      throw apiError(409, 'GOOGLE_PASSWORD_ACCOUNT_EXISTS');
    }
    throw apiError(409, 'GOOGLE_SIGN_IN_FAILED');
  }
}
