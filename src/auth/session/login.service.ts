import { Inject, Injectable } from '@nestjs/common';
import { compare, hash } from 'bcrypt';
import { apiError, fieldError } from '../../common/api-messages.js';
import { UsersRepository } from '../../users/users.repository.js';
import { RateLimitService } from '../security/rate-limit.service.js';
import { SessionService } from './session.service.js';

@Injectable()
export class LoginService {
  private readonly dummyHash = hash(
    'DevSync dummy password for unknown accounts 7!',
    10,
  );
  constructor(
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}
  async login(input: { email: string; password: string }) {
    await this.limits.assertNotBlocked('login', input.email);
    const user = await this.users.findIdentityByEmail(input.email);
    const candidateHash = user?.passwordHash ?? (await this.dummyHash);
    const correct =
      Buffer.byteLength(input.password, 'utf8') <= 72 &&
      (await compare(input.password, candidateHash));
    if (!user || !user.passwordHash || !correct) {
      await this.limits.recordFailure('login', input.email);
      throw apiError(401, 'INVALID_CREDENTIALS', {
        errors: [
          fieldError('email', 'INVALID_CREDENTIALS'),
          fieldError('password', 'INVALID_CREDENTIALS'),
        ],
      });
    }
    await this.limits.clearFailures('login', input.email);
    return this.sessions.beginSignIn(user, 'password');
  }
}
