import {
  ArgumentsHost,
  Catch,
  HttpException,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response, Request } from 'express';
import { messages } from '../common/api-messages.js';
/** Domain storage failures have a retryable, sanitized HTTP contract. */
@Catch()
export class ProfileErrorsFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      return response
        .status(error.getStatus())
        .json(
          typeof body === 'string'
            ? { statusCode: error.getStatus(), message: body }
            : body,
        );
    }
    const path = http.getRequest<Request>().path;
    const code = path.startsWith('/saved-searches')
      ? 'SAVED_SEARCH_FAILED'
      : path.includes('applications') || path.includes('conversations')
        ? 'APPLICATION_SAVE_FAILED'
        : path.startsWith('/search')
          ? 'SEARCH_FAILED'
          : path.includes('projects')
            ? 'PROJECT_SAVE_FAILED'
            : path.includes('portfolio')
              ? 'PORTFOLIO_SAVE_FAILED'
              : path.includes('team')
                ? 'TEAM_SAVE_FAILED'
                : 'PROFILE_SAVE_FAILED';
    return response
      .status(503)
      .json({ statusCode: 503, code, message: messages[code] });
  }
}
