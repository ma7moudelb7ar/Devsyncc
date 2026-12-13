import {
  Body,
  Controller,
  Get,
  Header,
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
import { ApplicationsService } from './applications.service.js';
import {
  individualApplicationSchema,
  teamApplicationSchema,
  withdrawApplicationSchema,
  acceptApplicationSchema,
  rejectApplicationSchema,
  applicationListSchema,
  projectApplicationsSchema,
  type ApplicationInput,
  type TeamApplicationInput,
  type ApplicationListInput,
} from './application.schemas.js';
@Controller()
@UseGuards(AuthGuard)
@UseFilters(ProfileErrorsFilter)
@ApiBearerAuth('access-token')
@ApiTags('Applications')
export class ApplicationsController {
  constructor(
    @Inject(ApplicationsService) private applications: ApplicationsService,
  ) {}
  @Get('projects/:id/application-eligibility')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'US40-US41 Application form eligibility and participant availability',
    description:
      'Active Developer. Individual pending5/running3, led eligible Active teams pending3, chosen participant capacities. No seat is reserved until acceptance. Revalidated on submit/accept.',
  })
  eligibility(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.applications.eligibility(req.auth.user, id);
  }
  @Post('projects/:id/applications/individual')
  @ApiOperation({
    summary: 'US40 Submit individual application',
    description:
      'Complete Active Developer only. Open Individual/Either project; cover20-1500, optional positive budget with USD/EGP and duration. Pending<=5, running<3. Withdrawal permits a new application; rejection does not. Transactional duplicate prevention and notifications.',
  })
  individual(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: individualApplicationSchema }) input: ApplicationInput,
  ) {
    return this.applications.submit(req.auth.user, id, input);
  }
  @Post('projects/:id/applications/team')
  @ApiOperation({
    summary: 'US41 Submit selected team participants',
    description:
      'Current Lead of Active team; at least2 distinct current eligible participants, each running<3. Team pending<=3. Lead need not participate. Individual+team applications may coexist; one acceptance rejects all others.',
  })
  team(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: teamApplicationSchema }) input: TeamApplicationInput,
  ) {
    return this.applications.submit(req.auth.user, id, input);
  }
  @Get('applications/me')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US43 Track my individual/team applications',
    description:
      '10/page; type All/Individual/Team, five statuses, newest/oldest/status-changed. Team Lead sees team applications; current selected members read-only; former members retain Accepted history. No other applicants exposed.',
  })
  mine(
    @Req() req: { auth: AuthContext },
    @Query({ schema: applicationListSchema }) input: ApplicationListInput,
  ) {
    return this.applications.list(req.auth.user, input);
  }
  @Get('projects/:id/applications')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US44 Review my project applications',
    description:
      'Project owner only; default Pending, ten/page, status/type counts, New marker. Budget sorts group USD then EGP, no conversion, no-budget last.',
  })
  projectList(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Query({ schema: projectApplicationsSchema }) input: ApplicationListInput,
  ) {
    return this.applications.list(req.auth.user, input, id);
  }
  @Get('applications/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US43-US44 Application details and status history',
    description:
      'Owner, individual applicant, current Team Lead or selected member only. Owner opening marks seen. No email/phone; only chosen team participants. No application editing endpoint.',
  })
  get(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.applications.get(req.auth.user, id);
  }
  @Post('applications/:id/withdraw')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US42 Withdraw my Pending application',
    description:
      'confirm=true, optional reason<=300 without links/tags. Individual applicant/current Team Lead only. Keeps history, frees pending capacity. First commit wins against acceptance; no email notification.',
  })
  withdraw(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: withdrawApplicationSchema })
    input: { confirm: true; reason: string },
  ) {
    return this.applications.withdraw(req.auth.user, id, input.reason);
  }
  @Post('applications/:id/accept')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US45 Accept one application and start project',
    description:
      'Owner only, confirm=true, optional first message<=500. Transaction rechecks each participant running<3, creates actual conversation, accepts chosen and rejects all other Pending applications. No undo/payment. Notifications run after commit.',
  })
  accept(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: acceptApplicationSchema })
    input: { confirm: true; message: string },
  ) {
    return this.applications.accept(req.auth.user, id, input.message);
  }
  @Post('applications/:id/reject')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US46 Finally reject a Pending application',
    description:
      'Owner only. confirm=true; optional reason max500 without links/tags. In-app only; reason is private to authorized application details.',
  })
  reject(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: rejectApplicationSchema })
    input: { confirm: true; reason: string },
  ) {
    return this.applications.reject(req.auth.user, id, input.reason);
  }
  @Get('conversations/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'US45 Read accepted-project conversation foundation',
    description:
      'Client and original selected participants only. Returns first message, readOnly and messagingAvailable=false. Sending/WebSockets belong to later Messaging stories. Former participants can read the accepted history but cannot write.',
  })
  conversation(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.applications.conversation(req.auth.user, id);
  }
}
