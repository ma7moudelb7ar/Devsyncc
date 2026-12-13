import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { USER_MODEL, UserSchema } from './user.schema.js';
import { UsersRepository } from './users.repository.js';
import { UserOperationService } from './user-operation.service.js';
import {
  SECURITY_MODEL,
  SecurityStateSchema,
  SecurityStateRepository,
} from '../auth/security/security-state.repository.js';
import {
  MFA_MODEL,
  MfaSchema,
  MongoMfaStore,
} from '../auth/security/mfa-store.js';
import {
  SESSION_MODEL,
  CHALLENGE_MODEL,
  AuthSessionSchema,
  AuthChallengeSchema,
  SessionRepository,
} from '../auth/session/session.repository.js';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: USER_MODEL, schema: UserSchema },
      { name: SECURITY_MODEL, schema: SecurityStateSchema },
      { name: SESSION_MODEL, schema: AuthSessionSchema },
      { name: CHALLENGE_MODEL, schema: AuthChallengeSchema },
      { name: MFA_MODEL, schema: MfaSchema },
    ]),
  ],
  providers: [
    UserOperationService,
    UsersRepository,
    SecurityStateRepository,
    SessionRepository,
    MongoMfaStore,
  ],
  exports: [
    UserOperationService,
    MongooseModule,
    UsersRepository,
    SecurityStateRepository,
    SessionRepository,
    MongoMfaStore,
  ],
})
export class UsersModule {}
