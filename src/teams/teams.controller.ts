import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
  UseFilters,
} from '@nestjs/common';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import type { ImageFile } from '../storage/s3.service.js';
import { TeamLogoUpload } from '../profiles/profile-upload.interceptor.js';
import { TeamsService } from './teams.service.js';
import {
  inviteSchema,
  respondSchema,
  saveTeamSchema,
  invitationPreferencesSchema,
  type SaveTeamInput,
} from './team.schemas.js';
type Request = { auth: AuthContext };
@ApiTags('Teams')
@UseFilters(ProfileErrorsFilter)
@ApiBearerAuth('access-token')
@UseGuards(AuthGuard)
@Controller()
export class TeamsController {
  constructor(@Inject(TeamsService) private teams: TeamsService) {}
  @Get('teams/me')
  @ApiOperation({ summary: 'List my teams, team roles and leadership limit' })
  mine(@Req() req: Request) {
    return this.teams.mine(req.auth.user);
  }
  @Post('teams')
  @UseInterceptors(TeamLogoUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'Create a team',
    description:
      'Active Developer with completed profile. Lead at most 3 teams; unique case-insensitive name 3–60; description <=1000; optional logo <=2 MiB. Creator is Lead and first member. Inactive until 2 members. Team roles do not change account role.',
  })
  create(
    @Req() req: Request,
    @Body({ schema: saveTeamSchema }) input: SaveTeamInput,
    @UploadedFiles() files?: { logo?: ImageFile[] },
  ) {
    return this.teams.create(req.auth.user, input, files?.logo?.[0]);
  }
  @Get('teams/:id')
  @ApiOperation({
    summary: 'Read my team details',
    description:
      'Current members only. Public team profile is GET /teams/:id/profile.',
  })
  team(@Req() req: Request, @Param('id') id: string) {
    return this.teams.get(req.auth.user, id);
  }
  @Put('teams/:id')
  @UseInterceptors(TeamLogoUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'Edit team details as current Lead',
    description:
      'Last save wins. Same bounds as creation. Omitted logo retained, removeLogo=true deletes it. Recommendation switch applies immediately. Membership/status/skills are server-managed. Stable team ID survives renaming.',
  })
  edit(
    @Req() req: Request,
    @Param('id') id: string,
    @Body({ schema: saveTeamSchema }) input: SaveTeamInput,
    @UploadedFiles() files?: { logo?: ImageFile[] },
  ) {
    return this.teams.edit(req.auth.user, id, input, files?.logo?.[0]);
  }
  @Get('teams/:id/invite-candidates')
  @ApiOperation({
    summary: 'Search Developers to invite by name',
    description:
      'Lead only; ?search=Sara. Active complete profiles only; availability and recommendation opt-out do not restrict direct invitations. Maximum 20 results.',
  })
  search(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('search') search = '',
  ) {
    return this.teams.search(req.auth.user, id, search);
  }
  @Post('teams/:id/invitations')
  @ApiOperation({
    summary: 'Invite a Developer',
    description:
      'Lead only. developerId and optional message <=300. Team <10 members; <=10 pending invitations. Duplicate pending blocked; declined pair cooldown 7 days; expires after 14 days. Pending does not reserve a seat. Durable in-app notification and background email unless opted out.',
  })
  invite(
    @Req() req: Request,
    @Param('id') id: string,
    @Body({ schema: inviteSchema })
    input: {
      developerId: string;
      message: string;
      matchingExposureId?: string;
    },
  ) {
    return this.teams.invite(
      req.auth.user,
      id,
      input.developerId,
      input.message,
      input.matchingExposureId,
    );
  }
  @Get('teams/:id/invitations')
  @ApiOperation({
    summary: 'List team invitation history as Lead',
    description:
      'Pending, Accepted, Declined, Expired; expiry evaluated from current time.',
  })
  history(@Req() req: Request, @Param('id') id: string) {
    return this.teams.leadInvitations(req.auth.user, id);
  }
  @Get('team-invitations')
  @ApiOperation({ summary: 'List my pending invitations newest first' })
  pending(@Req() req: Request) {
    return this.teams.pending(req.auth.user);
  }
  @Get('team-invitations/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Read my invitation and current team details',
    description:
      'Recipient only; canRespond is false after expiry or response. Email opens Angular /team-invitations/:id; Angular calls this API with accessToken.',
  })
  detail(@Req() req: Request, @Param('id') id: string) {
    return this.teams.detail(req.auth.user, id);
  }
  @Post('team-invitations/:id/respond')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept or decline my invitation',
    description:
      'response=Accept or Decline. Acceptance immediately joins and activates a team with >=2 members. Maximum10 includes Lead. Final seat checked atomically. Full team expires this invitation. Answered/expired invitations cannot be replayed. Joining teams has no numerical limit.',
  })
  respond(
    @Req() req: Request,
    @Param('id') id: string,
    @Body({ schema: respondSchema }) input: { response: 'Accept' | 'Decline' },
  ) {
    return this.teams.respond(req.auth.user, id, input.response);
  }
  @Get('notifications/team-invitations')
  @ApiOperation({
    summary: 'List my team notifications',
    description:
      'Newest 100. Legacy route includes durable invitation, response, removal, departure, leadership and disband notifications. Membership events include bilingual message. Email preferences are separate.',
  })
  notifications(@Req() req: Request) {
    return this.teams.notificationList(req.auth.user);
  }
  @Put('notifications/team-invitations/:id/read')
  @ApiOperation({ summary: 'Mark my team notification read' })
  read(@Req() req: Request, @Param('id') id: string) {
    return this.teams.readNotification(req.auth.user, id);
  }
  @Get('me/preferences/team-invitations')
  @ApiOperation({
    summary: 'Read my team invitation email preference',
    description:
      'Defaults to true; in-app notifications always remain enabled.',
  })
  preferences(@Req() req: Request) {
    return this.teams.preferences(req.auth.user);
  }
  @Put('me/preferences/team-invitations')
  @ApiOperation({ summary: 'Enable or disable team invitation emails' })
  savePreferences(
    @Req() req: Request,
    @Body({ schema: invitationPreferencesSchema })
    input: { teamInvitationEmails: boolean },
  ) {
    return this.teams.preferences(req.auth.user, input.teamInvitationEmails);
  }
}
