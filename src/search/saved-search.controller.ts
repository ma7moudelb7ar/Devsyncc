import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { SavedSearchService } from './saved-search.service.js';
import {
  saveSearchSchema,
  toggleSearchAlertsSchema,
  deleteSearchSchema,
  type SaveSearchInput,
} from './saved-search.schemas.js';
@Controller('saved-searches')
@ApiTags('Saved searches')
@ApiBearerAuth('access-token')
@UseGuards(AuthGuard)
@UseFilters(ProfileErrorsFilter)
export class SavedSearchController {
  constructor(
    @Inject(SavedSearchService) private searches: SavedSearchService,
  ) {}
  @Post()
  @ApiOperation({
    summary: 'US39 Save a search with optional daily alerts',
    description:
      'Active registered User; <=10 saved searches. name2-60; query follows /search. Exact canonical type/normalized keyword/filters/resolved sort cannot be saved twice. page resets1. Existing matches become the baseline, not new alerts.',
  })
  save(
    @Req() req: { auth: AuthContext },
    @Body({ schema: saveSearchSchema }) input: SaveSearchInput,
  ) {
    return this.searches.save(req.auth.user, input);
  }
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'US39 List my saved searches' })
  list(@Req() req: { auth: AuthContext }) {
    return this.searches.list(req.auth.user);
  }
  @Get(':id/open')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US39 Open my saved search with current results',
    description:
      'Preserves type/keyword/filters/sort; evaluates current eligibility/results. Owner only.',
  })
  open(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.searches.open(req.auth.user, id);
  }
  @Patch(':id/alerts')
  @ApiOperation({
    summary: 'US39 Turn saved-search alerts on/off',
    description:
      'Immediate. Re-enabling starts a fresh baseline; previously alerted items never count again. Queued old-generation alerts are cancelled. Daily9AM Africa/Cairo by default; in-app+email unless opted out.',
  })
  toggle(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: toggleSearchAlertsSchema }) input: { alerts: boolean },
  ) {
    return this.searches.toggle(req.auth.user, id, input.alerts);
  }
  @Delete(':id')
  @ApiOperation({
    summary: 'US39 Delete my saved search',
    description:
      'confirm=true. Removes the search/observations and cancels pending deliveries. Does not delete directory entities.',
  })
  delete(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: deleteSearchSchema }) _input: { confirm: true },
  ) {
    return this.searches.delete(req.auth.user, id);
  }
}
