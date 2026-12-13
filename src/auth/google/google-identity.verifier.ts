import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client, type TokenPayload } from 'google-auth-library';
import { z } from 'zod';
import { apiError } from '../../common/api-messages.js';

export interface VerifiedGoogleIdentity {
  subject: string;
  email: string;
  fullName: string;
  issuedAt: number;
}

@Injectable()
export class GoogleIdentityVerifier {
  private readonly audience: string;
  private readonly client: OAuth2Client;

  constructor(@Inject(ConfigService) config: ConfigService) {
    this.audience = config.get<string>('WEB_CLIENT_ID') ?? '';
    this.client = new OAuth2Client(this.audience || undefined);
  }

  async verify(idToken: string): Promise<VerifiedGoogleIdentity> {
    if (!this.audience) {
      throw apiError(503, 'GOOGLE_SIGN_IN_FAILED');
    }
    let payload: TokenPayload | undefined;
    try {
      // Google's client verifies the signature, audience, issuer and expiry.
      const ticket = await this.client.verifyIdToken({
        idToken,
        audience: this.audience,
      });
      payload = ticket.getPayload();
    } catch {
      // SDK errors may contain the original credential; do not expose or retain them.
      throw apiError(401, 'GOOGLE_SIGN_IN_FAILED');
    }

    if (
      !payload ||
      typeof payload.sub !== 'string' ||
      !payload.sub.length ||
      payload.sub.length > 255 ||
      typeof payload.iat !== 'number' ||
      !Number.isFinite(payload.iat) ||
      payload.iat < 0 ||
      payload.iat > Math.floor(Date.now() / 1000) + 30
    ) {
      throw apiError(401, 'GOOGLE_SIGN_IN_FAILED');
    }

    const email =
      typeof payload.email === 'string'
        ? payload.email.trim().toLowerCase()
        : '';
    if (
      payload.email_verified !== true ||
      !z.email().safeParse(email).success
    ) {
      throw apiError(401, 'GOOGLE_EMAIL_UNVERIFIED');
    }

    const profileName =
      typeof payload.name === 'string' ? payload.name.trim() : '';
    return {
      subject: payload.sub,
      email,
      fullName:
        profileName.length >= 2 ? profileName.slice(0, 100) : 'Google User',
      issuedAt: payload.iat,
    };
  }
}
