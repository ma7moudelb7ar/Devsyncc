import {
  Controller,
  Get,
  Header,
  Inject,
  Injectable,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { OptionalAuthGuard } from '../auth/session/optional-auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { governanceError } from '../governance/governance.service.js';
import { z } from 'zod';
import { SuggestionsService } from './suggestions.service.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { apiError } from '../common/api-messages.js';
export const suggestionsSchema = z.object({
  keyword: z
    .string()
    .trim()
    .min(2, 'SEARCH_KEYWORD_INVALID')
    .max(100, 'SEARCH_KEYWORD_INVALID'),
});
@Injectable()
export class SuggestionsGuard extends ThrottlerGuard {
  protected async throwThrottlingException() {
    throw apiError(429, 'TOO_MANY_ATTEMPTS');
  }
}
@Controller('search')
@ApiTags('Search')
@UseFilters(ProfileErrorsFilter)
export class SuggestionsController {
  constructor(
    @Inject(SuggestionsService) private service: SuggestionsService,
  ) {}
  @Get('suggestions')
  @Header('Cache-Control', 'no-store')
  @UseGuards(OptionalAuthGuard, SuggestionsGuard)
  @ApiOperation({
    summary: 'US38 Grouped public typeahead suggestions',
    description:
      'keyword2-100. At most3 Developers/3 Teams/3 Open Projects; normalized name/title word-prefix matching only. Frontend debounce300ms, cancel/ignore older responses, keyboard controls, silent failures. Enter without selection runs full search in selected tab. Mongo-backed per-IP limits:120/minute and10/second.',
  })
  suggestions(
    @Query({ schema: suggestionsSchema }) input: { keyword: string },
    @Req() req: { auth?: AuthContext },
  ) {
    if (req.auth?.user.status === 'Suspended')
      throw governanceError(
        403,
        'ACCOUNT_SUSPENDED',
        'Search is unavailable to suspended accounts',
        'البحث غير متاح للحسابات المعلقة',
      );
    return this.service.suggestions(input.keyword);
  }
}
