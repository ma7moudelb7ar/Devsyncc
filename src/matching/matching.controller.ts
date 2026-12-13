import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { AdminGuard } from '../governance/admin.guard.js';
import { MatchingService } from './matching.service.js';
import {
  feedbackInput,
  feedbackRemove,
  matchingDefaults,
  missingInput,
  rankQuery,
  resetWeights,
  weightChange,
} from './matching.schemas.js';
const hiddenQuery = z
  .object({
    scope: z.string().max(200),
    page: z.coerce.number().int().min(1).default(1),
  })
  .strict();
const signalInput = z
  .object({
    exposureId: z.uuid(),
    action: z.enum(['Opened', 'ApplicationStarted']),
  })
  .strict();
@Controller()
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Matching and recommendations')
export class MatchingController {
  constructor(@Inject(MatchingService) private service: MatchingService) {}
  @Get('projects/:id/matches')
  @ApiOperation({
    summary: 'US66 Owner-only ranked matches; poll while Preparing',
  })
  candidates(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Query({ schema: rankQuery }) query: z.output<typeof rankQuery>,
  ) {
    return this.service.list(
      req.auth.user,
      { kind: 'project', projectId: id },
      query.page,
      query.type,
    );
  }
  @Post('projects/:id/matches/refresh')
  @HttpCode(202)
  @ApiOperation({
    summary: 'US66 Refresh project matches once per ten minutes',
  })
  refresh(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.service.refresh(req.auth.user, id);
  }
  @Get('projects/:id/matching-weights')
  @ApiOperation({
    summary: 'US67 Current/default weights, presets and project revision',
  })
  weights(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.service.weights(req.auth.user, id);
  }
  @Put('projects/:id/matching-weights')
  @ApiOperation({
    summary: 'US67 Apply versioned project weights; ten changes/hour',
  })
  saveWeights(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: weightChange }) input: z.output<typeof weightChange>,
  ) {
    return this.service.setWeights(
      req.auth.user,
      id,
      input.expectedRevision,
      input.weights,
    );
  }
  @Post('projects/:id/matching-weights/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'US67 Follow current and future platform defaults' })
  reset(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: resetWeights }) input: z.output<typeof resetWeights>,
  ) {
    return this.service.setWeights(
      req.auth.user,
      id,
      input.expectedRevision,
      null,
    );
  }
  @Get('me/recommended-projects')
  @ApiOperation({
    summary: 'US68 Individual or current-led team project recommendations',
  })
  projects(
    @Req() req: { auth: AuthContext },
    @Query({ schema: rankQuery }) query: z.output<typeof rankQuery>,
  ) {
    return this.service.list(
      req.auth.user,
      { kind: 'projects', teamId: query.teamId },
      query.page,
    );
  }
  @Get('teams/:id/missing-skills/projects')
  @ApiOperation({
    summary: 'US69 Eligible target projects for current Team Lead',
  })
  targets(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.service.missingProjects(req.auth.user, id);
  }
  @Post('teams/:id/missing-skills/analyze')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US69 Analyze live team coverage and recommend up to twenty developers',
  })
  analyze(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: missingInput }) input: z.output<typeof missingInput>,
  ) {
    return this.service.missing(req.auth.user, id, input);
  }
  @Post('matching/feedback')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US70 Private revisioned feedback for a previously displayed match',
  })
  feedback(
    @Req() req: { auth: AuthContext },
    @Body({ schema: feedbackInput }) input: z.output<typeof feedbackInput>,
  ) {
    return this.service.feedback(req.auth.user, input);
  }
  @Get('matching/hidden')
  @ApiOperation({
    summary: 'US70 Context-scoped hidden matches without private comments',
  })
  hidden(
    @Req() req: { auth: AuthContext },
    @Query({ schema: hiddenQuery }) query: z.output<typeof hiddenQuery>,
  ) {
    return this.service.hidden(req.auth.user, query.scope, query.page);
  }
  @Post('matching/feedback/:id/remove')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US70 Undo within ten seconds or show again later; uses feedback revision',
  })
  remove(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: feedbackRemove }) input: z.output<typeof feedbackRemove>,
  ) {
    return this.service.removeFeedback(
      req.auth.user,
      id,
      input.expectedRevision,
      input.undo,
    );
  }
  @Post('matching/signals')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US70 Record a displayed match opening/application-form start, deduplicated',
  })
  signal(
    @Req() req: { auth: AuthContext },
    @Body({ schema: signalInput }) input: z.output<typeof signalInput>,
  ) {
    return this.service.signal(req.auth.user, input.exposureId, input.action);
  }
  @Get('admin/matching/defaults')
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: 'US67 Platform matching defaults and presets' })
  defaults() {
    return this.service.defaults();
  }
  @Put('admin/matching/defaults')
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary:
      'US67 Versioned audited default weights; custom projects keep their weights',
  })
  changeDefaults(
    @Req() req: { auth: AuthContext },
    @Body({ schema: matchingDefaults })
    input: z.output<typeof matchingDefaults>,
  ) {
    return this.service.changeDefaults(req.auth.user.id, input);
  }
  @Get('admin/matching/statistics')
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary:
      'US70 Aggregated feedback and signals only; no individual comments',
  })
  stats() {
    return this.service.totals();
  }
}
