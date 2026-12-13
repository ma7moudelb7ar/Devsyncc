import {
  CanActivate,
  ExecutionContext,
  Injectable,
  HttpException,
} from '@nestjs/common';
import type { AuthContext } from '../auth/session/auth-context.js';
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const auth = context
      .switchToHttp()
      .getRequest<{ auth?: AuthContext }>().auth;
    if (auth?.user.accountType !== 'Admin' || auth.user.status !== 'Active')
      throw new HttpException(
        {
          statusCode: 403,
          code: 'ADMIN_REQUIRED',
          message: {
            en: 'An active administrator account is required',
            ar: 'يلزم حساب مسؤول نشط',
          },
        },
        403,
      );
    return true;
  }
}
