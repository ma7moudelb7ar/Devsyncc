import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { DirectInvitationsService } from './direct-invitations.service.js';
import {
  directSendSchema,
  directRespondSchema,
  directListSchema,
  directTargetSchema,
  type DirectSend,
  type DirectResponse,
} from './direct-invitation.schema.js';
@Controller()
@UseGuards(AuthGuard)
@UseFilters(ProfileErrorsFilter)
@ApiBearerAuth('access-token')
@ApiTags('Direct project invitations')
export class DirectInvitationsController {
  constructor(
    @Inject(DirectInvitationsService) private service: DirectInvitationsService,
  ) {}
  @Get('project-invitations/options')
  @ApiOperation({ summary: 'US47 My suitable Open projects for a target' })
  options(
    @Req() r: { auth: AuthContext },
    @Query({ schema: directTargetSchema })
    q: { type: 'Individual' | 'Team'; targetId: string },
  ) {
    return this.service.options(r.auth.user, q);
  }
  @Post('projects/:id/invitations')
  @ApiOperation({
    summary: 'US47 Send a direct invitation',
    description:
      'Owner only. Max10 Pending per project, expires14 days. Required20–1000 message without URLs/contact details. Optional budget currency must match project and duration {value,unit:days|weeks}.',
  })
  send(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: directSendSchema }) q: DirectSend,
  ) {
    return this.service.send(r.auth.user, id, q);
  }
  @Get('projects/:id/invitations')
  @ApiOperation({ summary: 'US47 Owner invitation history' })
  project(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Query({ schema: directListSchema }) q: { status: string; page: number },
  ) {
    return this.service.list(r.auth.user, q, id);
  }
  @Get('project-invitations')
  @ApiOperation({ summary: 'US48 My received individual/team invitations' })
  list(
    @Req() r: { auth: AuthContext },
    @Query({ schema: directListSchema }) q: { status: string; page: number },
  ) {
    return this.service.list(r.auth.user, q);
  }
  @Get('project-invitations/:id')
  @ApiOperation({
    summary: 'US48 Invitation details and participant eligibility',
  })
  get(@Req() r: { auth: AuthContext }, @Param('id') id: string) {
    return this.service.detail(r.auth.user, id);
  }
  @Post('project-invitations/:id/respond')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US48 Accept or decline direct invitation',
    description:
      'confirm=true. Team current Lead chooses2–10 members. One transaction starts project, expires competing invitations, rejects other applications, withdraws matching actor application and creates conversation. Optional decline reason<=300.',
  })
  respond(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: directRespondSchema }) q: DirectResponse,
  ) {
    return this.service.respond(r.auth.user, id, q);
  }
}
