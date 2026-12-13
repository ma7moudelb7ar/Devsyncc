import {
  Controller,
  Get,
  Header,
  Inject,
  Query,
  UseFilters,
  UseGuards,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { SearchService } from './search.service.js';
import { searchSchema, type SearchInput } from './search.schemas.js';
import { OptionalAuthGuard } from '../auth/session/optional-auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { governanceError } from '../governance/governance.service.js';
@Controller('search')
@ApiTags('Search')
@UseFilters(ProfileErrorsFilter)
export class SearchController {
  constructor(@Inject(SearchService) private searchService: SearchService) {}
  @Get('options')
  @ApiOperation({
    summary: 'US36-US37 Search filter and sort options',
    description:
      'Active skill IDs, countries, disjoint experience buckets, team sizes, currencies, durations, type-specific sorts. Admin verification is separate from email verification.',
  })
  options() {
    return this.searchService.options();
  }
  @Get()
  @UseGuards(OptionalAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US35-US37 Search, filter and sort Developers, Teams or Projects',
    description:
      'Public. type defaults Developers. Empty keyword browses; otherwise 2-100 characters. Every word must match; literal English/Arabic normalization, no fuzzy matching. Comma-separated skills, availability, durations. AND across categories, skillsMode any/all. Project budget must lie wholly inside the selected same-currency interval. Inapplicable nondefault filters return400. Unknown sort falls back best-match. Stable ID ties, limit10. On type change frontend clears filters/sort and keeps keyword; on sort/filter change frontend resets page1. stateUrl preserves shareable state.',
  })
  search(
    @Query({ schema: searchSchema }) input: SearchInput,
    @Req() req: { auth?: AuthContext },
  ) {
    if (req.auth?.user.status === 'Suspended')
      throw governanceError(
        403,
        'ACCOUNT_SUSPENDED',
        'Search is unavailable to suspended accounts',
        'البحث غير متاح للحسابات المعلقة',
      );
    return this.searchService.search(input);
  }
}
