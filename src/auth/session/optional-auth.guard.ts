import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { SessionService } from './session.service.js';
import type { AuthContext } from './auth-context.js';
@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(@Inject(SessionService) private sessions: SessionService) {}
  async canActivate(context: ExecutionContext) {
    const request = context
      .switchToHttp()
      .getRequest<{
        headers: { authorization?: string };
        auth?: AuthContext;
      }>();
    if (request.headers.authorization)
      request.auth = await this.sessions.authenticateHeader(
        request.headers.authorization,
      );
    return true;
  }
}
