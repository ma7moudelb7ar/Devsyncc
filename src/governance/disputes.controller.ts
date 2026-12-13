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
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { AdminGuard } from './admin.guard.js';
import { DisputesService } from './disputes.service.js';
import {
  disputeInput,
  disputeReply,
  disputeInformation,
  disputeDecision,
} from './moderation.schema.js';
import type { ReferenceUpload } from '../projects/project-files.service.js';
const upload = FileFieldsInterceptor([{ name: 'files', maxCount: 5 }], {
  limits: { fileSize: 10 * 1024 * 1024, files: 5, fields: 5, fieldSize: 20000 },
});
@Controller()
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Project disputes')
export class DisputesController {
  constructor(@Inject(DisputesService) private service: DisputesService) {}
  @Post('projects/:id/disputes')
  @UseInterceptors(upload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary:
      'US63 supporting flow: open a project dispute with up to five scanned private evidence files',
  })
  open(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: disputeInput }) input: z.output<typeof disputeInput>,
    @UploadedFiles() files?: { files?: ReferenceUpload[] },
  ) {
    return this.service.open(req.auth.user, id, input, files?.files);
  }
  @Get('disputes/:id')
  @ApiOperation({
    summary:
      'US63 Party-only dispute details; internal notes and administrator identity are excluded',
    description:
      'Includes the current informationRoundId and completed informationHistory, filtered to this party’s questions and replies.',
  })
  detail(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.service.detail(req.auth.user, id);
  }
  @Post('disputes/:id/reply')
  @HttpCode(200)
  @UseInterceptors(upload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary:
      'US63 supporting flow: reply once to your pending information request within three days',
    description:
      'Send the optional roundId returned by dispute details to reject stale forms. Uploaded evidence IDs remain attached to the archived reply.',
  })
  reply(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: disputeReply }) input: z.output<typeof disputeReply>,
    @UploadedFiles() files?: { files?: ReferenceUpload[] },
  ) {
    return this.service.reply(req.auth.user, id, input, files?.files);
  }
  @Post('admin/cases/:id/request-information')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'US63 Request information from one or more actual project parties',
    description:
      'Returns a new roundId and revision. Completed rounds remain in history; the review clock pauses once per round until replies or expiry.',
  })
  information(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: disputeInformation })
    input: z.output<typeof disputeInformation>,
  ) {
    return this.service.request(req.auth.user.id, id, input);
  }
  @Post('admin/cases/:id/dispute-decision')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary: 'US63 Final dispute decision; closed projects are never reopened',
  })
  decide(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: disputeDecision }) input: z.output<typeof disputeDecision>,
  ) {
    return this.service.decide(req.auth.user.id, id, input);
  }
  @Get('admin/cases/:id/project-chat')
  @UseGuards(AdminGuard)
  @ApiOperation({
    summary:
      'US63 Audited, assigned-reviewer-only project chat; never private team chat',
  })
  chat(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Query({
      schema: z.object({
        before: z.coerce.number().int().positive().optional(),
      }),
    })
    input: { before?: number },
  ) {
    return this.service.chat(req.auth.user.id, id, input.before);
  }
}
