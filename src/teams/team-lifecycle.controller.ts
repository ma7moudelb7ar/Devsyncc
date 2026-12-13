import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
  UseFilters,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import { OptionalAuthGuard } from '../auth/session/optional-auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { PortfolioImagesUpload } from '../profiles/profile-upload.interceptor.js';
import {
  addPortfolioSchema,
  editPortfolioSchema,
  deletePortfolioSchema,
  type AddPortfolioInput,
  type EditPortfolioInput,
} from '../profiles/profile.schemas.js';
import type { ImageFile } from '../storage/s3.service.js';
import {
  confirmTeamActionSchema,
  transferLeadershipSchema,
  disbandTeamSchema,
  membershipPreferencesSchema,
} from './team.schemas.js';
import { TeamMembershipService } from './team-membership.service.js';
import { TeamPortfolioService } from './team-portfolio.service.js';
import { TeamPublicService } from './team-public.service.js';
type Request = { auth: AuthContext };
@ApiTags('Team membership and portfolio')
@ApiBearerAuth('access-token')
@UseGuards(AuthGuard)
@UseFilters(ProfileErrorsFilter)
@Controller()
export class TeamLifecycleController {
  constructor(
    @Inject(TeamMembershipService) private members: TeamMembershipService,
    @Inject(TeamPortfolioService) private portfolio: TeamPortfolioService,
  ) {}
  @Get('teams/:id/management/eligibility')
  @ApiOperation({
    summary: 'Check team actions, transfer candidates and disband blockers',
  })
  eligibility(@Req() req: Request, @Param('id') id: string) {
    return this.members.eligibility(req.auth.user, id);
  }
  @Delete('teams/:id/members/:memberId')
  @ApiOperation({
    summary: 'US21 Remove a member',
    description:
      'Current active Lead only. confirm=true. Cannot remove Lead. Updates skills/status; removed member receives notification/email, remaining members in-app. Reinvitation has no removal cooldown.',
  })
  remove(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('memberId') memberId: string,
    @Body({ schema: confirmTeamActionSchema }) _input: { confirm: true },
  ) {
    return this.members.depart(req.auth.user, id, memberId);
  }
  @Post('teams/:id/leave')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US22 Leave my team',
    description:
      'confirm=true. Non-Lead active member only. Immediate departure, no approval or reason. Inactive below 2 members. Remaining members receive in-app notifications.',
  })
  leave(
    @Req() req: Request,
    @Param('id') id: string,
    @Body({ schema: confirmTeamActionSchema }) _input: { confirm: true },
  ) {
    return this.members.depart(req.auth.user, id);
  }
  @Post('teams/:id/leadership')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US25 Transfer leadership immediately',
    description:
      'confirm=true and memberId. Target must be another active member leading fewer than 3 teams. Previous Lead stays Member. Pending invitations remain valid and new Lead manages them.',
  })
  transfer(
    @Req() req: Request,
    @Param('id') id: string,
    @Body({ schema: transferLeadershipSchema })
    input: { confirm: true; memberId: string },
  ) {
    return this.members.transfer(req.auth.user, id, input.memberId);
  }
  @Delete('teams/:id')
  @ApiOperation({
    summary: 'US26 Permanently disband team',
    description:
      'Current active Lead only; confirm=true and exact teamName ignoring case. Blocked by running projects. Hides team immediately, releases name/lead slot, clears memberships and portfolio, expires pending invitations, queues durable notifications and S3 cleanup. No undo. Later Chat/Applications consume durable domain events.',
  })
  disband(
    @Req() req: Request,
    @Param('id') id: string,
    @Body({ schema: disbandTeamSchema })
    input: { confirm: true; teamName: string },
  ) {
    return this.members.disband(req.auth.user, id, input.teamName);
  }
  @Get('teams/:id/portfolio')
  @ApiOperation({
    summary: 'Get team portfolio for management; current Lead only',
  })
  list(@Req() req: Request, @Param('id') id: string) {
    return this.portfolio.list(req.auth.user, id);
  }
  @Post('teams/:id/portfolio')
  @UseInterceptors(PortfolioImagesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'US24 Add a team portfolio item',
    description:
      'Lead only, Active or Inactive team. Title <=100, description <=1000, 1–10 active catalog technologies, <=5 images <=2 MiB each; first image cover. Maximum20 enforced atomically. Independent from personal portfolio.',
  })
  add(
    @Req() req: Request,
    @Param('id') id: string,
    @Body({ schema: addPortfolioSchema }) input: AddPortfolioInput,
    @UploadedFiles() files?: { images?: ImageFile[] },
  ) {
    return this.portfolio.save(req.auth.user, id, input, files?.images);
  }
  @Get('teams/:id/portfolio/:itemId')
  @ApiOperation({ summary: 'Get current team item for editing; Lead only' })
  item(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
  ) {
    return this.portfolio.item(id, itemId, req.auth.user);
  }
  @Put('teams/:id/portfolio/:itemId')
  @UseInterceptors(PortfolioImagesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'Edit team portfolio item; last save wins',
    description:
      'Approved extension of US13. Same retainedImageIds/imageOrder/new:0 rules as personal items. Removed images/deleted items cannot be resurrected by stale edits. Keeps creation date/position. Lead rechecked on save.',
  })
  edit(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body({ schema: editPortfolioSchema }) input: EditPortfolioInput,
    @UploadedFiles() files?: { images?: ImageFile[] },
  ) {
    return this.portfolio.save(req.auth.user, id, input, files?.images, itemId);
  }
  @Delete('teams/:id/portfolio/:itemId')
  @ApiOperation({
    summary: 'Permanently delete team item',
    description:
      'Approved extension of US14. Lead only; confirmDeletion=true. Frees a slot; durable image cleanup after commit.',
  })
  deleteItem(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body({ schema: deletePortfolioSchema }) _input: { confirmDeletion: true },
  ) {
    return this.portfolio.remove(req.auth.user, id, itemId);
  }
  @Get('me/preferences/team-membership')
  @ApiOperation({
    summary: 'Read team membership email preference',
    description:
      'Independent of invitation emails; defaults true. In-app notifications always enabled.',
  })
  preferences(@Req() req: Request) {
    return this.members.preferences(req.auth.user);
  }
  @Put('me/preferences/team-membership')
  @ApiOperation({ summary: 'Set team membership email preference' })
  setPreferences(
    @Req() req: Request,
    @Body({ schema: membershipPreferencesSchema })
    input: { teamMembershipEmails: boolean },
  ) {
    return this.members.preferences(req.auth.user, input.teamMembershipEmails);
  }
}
@ApiTags('Team public profile')
@UseFilters(ProfileErrorsFilter)
@Controller('teams')
export class TeamPublicController {
  constructor(
    @Inject(TeamPublicService) private publicTeam: TeamPublicService,
    @Inject(TeamPortfolioService) private portfolio: TeamPortfolioService,
  ) {}
  @Get(':id/profile')
  @UseGuards(OptionalAuthGuard)
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US23 View public team profile',
    description:
      'Visitor access; optional valid bearer supplies viewer actions. Includes Inactive teams, filtered active member profiles, Lead marker, live skills, portfolio and default-logo hint. No member emails, invitations, recommendation settings or storage keys. Inactive teams cannot be invited to projects.',
  })
  profile(@Param('id') id: string, @Req() req: { auth?: AuthContext }) {
    return this.publicTeam.profile(id, req.auth?.user);
  }
  @Get(':id/profile/portfolio/:itemId')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @ApiOperation({ summary: 'Read public team portfolio item details' })
  item(@Param('id') id: string, @Param('itemId') itemId: string) {
    return this.portfolio.item(id, itemId);
  }
}
