import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { SessionService } from './session.service.js';
import type { AuthContext } from './auth-context.js';
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}
  async canActivate(context: ExecutionContext) {
    const request = context
      .switchToHttp()
      .getRequest<Request & { auth: AuthContext }>();
    request.auth = await this.sessions.authenticateHeader(
      request.headers.authorization,
    );
    return true;
  }
}
