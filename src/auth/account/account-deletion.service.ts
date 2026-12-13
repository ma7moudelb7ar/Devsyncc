import { Inject, Injectable, Logger } from '@nestjs/common';
import { compare } from 'bcrypt';
import { apiError, fieldError } from '../../common/api-messages.js';
import { MailService } from '../../mail/mail.service.js';
import type { IdentityUser } from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import { GoogleIdentityVerifier } from '../google/google-identity.verifier.js';
import { RateLimitService } from '../security/rate-limit.service.js';
import { TwoFactorService } from '../security/two-factor.service.js';
import { SessionService } from '../session/session.service.js';
import { AccountDeletionPolicy } from './account-deletion.policy.js';
import { accountMessages } from './account.messages.js';
import type { DeleteAccountInput } from './account.schema.js';

@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(TwoFactorService) private readonly twoFactor: TwoFactorService,
    @Inject(GoogleIdentityVerifier)
    private readonly google: GoogleIdentityVerifier,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AccountDeletionPolicy)
    private readonly policy: AccountDeletionPolicy,
  ) {}

  async eligibility(identity: IdentityUser) {
    await this.policy.assertAllowed(identity);
    return {
      code: 'ACCOUNT_DELETION_ALLOWED',
      message: accountMessages.ACCOUNT_DELETION_ALLOWED,
      warning: accountMessages.ACCOUNT_DELETION_WARNING,
      canDelete: true,
      requires: {
        password: Boolean(identity.passwordHash),
        google: !identity.passwordHash && identity.provider === 'google',
        twoFactor: identity.twoFactorEnabled,
      },
    };
  }

  async deleteAccount(identity: IdentityUser, input: DeleteAccountInput) {
    await this.policy.assertAllowed(identity);
    await this.limits.assertNotBlocked('delete-account', identity.id);
    if (input.confirmDeletion !== true) {
      throw apiError(400, 'DELETE_CONFIRMATION_REQUIRED', {
        errors: [fieldError('confirmDeletion', 'DELETE_CONFIRMATION_REQUIRED')],
      });
    }

    if (identity.passwordHash) {
      if (!input.currentPassword) {
        throw apiError(400, 'DELETE_CURRENT_PASSWORD_REQUIRED', {
          errors: [
            fieldError('currentPassword', 'DELETE_CURRENT_PASSWORD_REQUIRED'),
          ],
        });
      }
      const correctPassword =
        Buffer.byteLength(input.currentPassword, 'utf8') <= 72 &&
        (await compare(input.currentPassword, identity.passwordHash));
      if (!correctPassword) {
        await this.limits.recordFailure('delete-account', identity.id);
        throw apiError(400, 'DELETE_CURRENT_PASSWORD_INCORRECT', {
          errors: [
            fieldError('currentPassword', 'DELETE_CURRENT_PASSWORD_INCORRECT'),
          ],
        });
      }
    } else {
      await this.confirmGoogleIdentity(identity, input.googleIdToken);
    }

    await this.twoFactor.verifyForUser(identity.id, 'delete-account', input);

    // Re-read the account and all domain blockers after reauthentication. The
    // final CAS also refuses a concurrent password/security-version change.
    const current = await this.users.findIdentityById(identity.id);
    if (!current || current.authVersion !== identity.authVersion) {
      throw apiError(409, 'DELETE_ACCOUNT_CHANGED');
    }
    await this.policy.assertAllowed(current);
    await this.policy.deleteOrAnonymize(current);
    const deleted =
      current.profileRevision === undefined
        ? await this.users.deleteIdentityIfUnchanged(
            current.id,
            current.authVersion,
          )
        : await this.users.deleteIdentityIfUnchanged(
            current.id,
            current.authVersion,
            current.profileRevision,
          );
    if (!deleted) {
      throw apiError(409, 'DELETE_ACCOUNT_CHANGED');
    }

    const cleanupComplete = await this.policy.afterDeleted(current);

    // A missing user record already invalidates every session at the auth
    // boundary. Cleanup cannot restore a permanently deleted account.
    await this.sessions.revokeAllForUser(current.id).catch(() => {
      this.logger.error('Could not finish deleted account session cleanup.');
    });
    await this.limits.clearFailures('delete-account', current.id).catch(() => {
      this.logger.error('Could not clear deleted account attempt records.');
    });

    let confirmationEmailQueued = true;
    try {
      await this.mail.enqueue('account-deleted', () =>
        this.mail.sendAccountDeletedEmail(current.email),
      );
    } catch {
      confirmationEmailQueued = false;
      this.logger.warn('Account deleted; confirmation email dispatch failed.');
    }
    return {
      code: 'ACCOUNT_DELETED',
      message: accountMessages.ACCOUNT_DELETED,
      nextAction: 'home',
      confirmationEmailQueued,
      ...(!cleanupComplete ? { cleanupPending: true } : {}),
    };
  }

  private async confirmGoogleIdentity(
    identity: IdentityUser,
    idToken?: string,
  ) {
    if (!idToken || identity.provider !== 'google' || !identity.googleSubject) {
      throw apiError(400, 'DELETE_GOOGLE_CONFIRMATION_REQUIRED');
    }
    let googleIdentity;
    try {
      googleIdentity = await this.google.verify(idToken);
    } catch {
      throw apiError(400, 'DELETE_GOOGLE_REAUTH_REQUIRED');
    }
    if (googleIdentity.subject !== identity.googleSubject) {
      throw apiError(400, 'DELETE_GOOGLE_ACCOUNT_MISMATCH');
    }
    const now = Math.floor(Date.now() / 1000);
    if (
      googleIdentity.issuedAt < now - 300 ||
      googleIdentity.issuedAt > now + 30
    ) {
      throw apiError(400, 'DELETE_GOOGLE_REAUTH_REQUIRED');
    }
  }
}
