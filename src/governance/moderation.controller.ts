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
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { AdminGuard } from './admin.guard.js';
import { ModerationService } from './moderation.service.js';
import { governanceError } from './governance.service.js';
import {
  reportInput,
  reportDecision,
  verificationDecision,
} from './moderation.schema.js';
const page = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
const queue = page.extend({
  search: z.string().trim().max(100).optional(),
  kind: z.enum(['Report', 'Verification', 'Dispute']).optional(),
  status: z
    .enum(['Open', 'Under Review', 'Waiting For Information', 'Resolved'])
    .optional(),
  priority: z.enum(['Normal', 'High']).optional(),
});
@Controller('reports')
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Content reports')
export class ReportsController {
  constructor(@Inject(ModerationService) private service: ModerationService) {}
  @Post()
  @ApiOperation({
    summary:
      'US61 Report accessible content; the server snapshots the evidence',
  })
  report(
    @Req() req: { auth: AuthContext },
    @Body({ schema: reportInput }) input: z.output<typeof reportInput>,
  ) {
    return this.service.report(req.auth.user, input);
  }
  @Get('me')
  @ApiOperation({
    summary:
      'US61 My reports and general outcomes, never internal decisions or administrator identity',
  })
  mine(
    @Req() req: { auth: AuthContext },
    @Query({ schema: page }) input: z.output<typeof page>,
  ) {
    return this.service.mine(req.auth.user.id, input.page);
  }
}
@Controller('me')
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('My administrative decisions')
export class MyModerationController {
  constructor(@Inject(ModerationService) private service: ModerationService) {}
  @Get('verification')
  @ApiOperation({
    summary:
      'US60 My latest verification request/decision and seven-day rejection cooldown; submission is US71',
  })
  async verification(@Req() req: { auth: AuthContext }) {
    const row = await this.service.cases
      .findOne({ kind: 'Verification', subjectUserId: req.auth.user.id })
      .sort({ createdAt: -1 })
      .lean();
    return {
      request: row
        ? {
            id: row._id,
            status:
              row.status === 'Cancelled'
                ? 'Cancelled'
                : row.status === 'Resolved'
                  ? row.decision?.action === 'Approve'
                    ? 'Approved'
                    : 'Rejected'
                  : row.status === 'Open'
                    ? 'Pending'
                    : 'In Review',
            caseStatus: row.status,
            revision: row.revision,
            expectedAt: row.dueAt,
            filename: row.evidence[0]?.filename,
            createdAt: row.createdAt,
            decision: row.decision
              ? {
                  action: row.decision.action,
                  reason: row.decision.reason,
                  note: row.decision.publicMessage,
                  at: row.decision.at,
                }
              : undefined,
          }
        : null,
      reapplyAfter:
        row?.decision?.action === 'Reject'
          ? new Date(+row.decision.at + 7 * 86400000)
          : undefined,
    };
  }
  @Get('moderation-decisions')
  @ApiOperation({
    summary:
      'US62 My content decisions with public messages; no reporter identities or internal notes',
  })
  async decisions(
    @Req() req: { auth: AuthContext },
    @Query({ schema: page }) input: z.output<typeof page>,
  ) {
    const rows = await this.service.cases
      .find({
        kind: 'Report',
        subjectUserId: req.auth.user.id,
        status: 'Resolved',
        'decision.action': { $ne: 'Dismiss' },
      })
      .sort({ 'decision.at': -1 })
      .skip((input.page - 1) * 20)
      .limit(20)
      .lean();
    return {
      items: rows.map((row) => ({
        id: row._id,
        targetType: row.targetType,
        targetId: row.targetId,
        action: row.decision?.action,
        message: row.decision?.publicMessage,
        rule: row.decision?.reason,
        at: row.decision?.at,
      })),
      page: input.page,
    };
  }
}
@Controller('admin/cases')
@UseGuards(AuthGuard, AdminGuard)
@ApiBearerAuth('access-token')
@ApiTags('Administration review')
export class ModerationController {
  constructor(@Inject(ModerationService) private service: ModerationService) {}
  @Get()
  @ApiOperation({
    summary: 'US60/62/63 Review queue, high priority then oldest; 20 per page',
  })
  queue(@Query({ schema: queue }) input: z.output<typeof queue>) {
    return this.service.queue(input);
  }
  @Post(':id/claim')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US60/62/63 Claim or renew a 30-minute exclusive review lease; opening is audited',
  })
  async claim(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    const row = await this.service.claim(req.auth.user.id, id);
    if (!row) return row;
    return {
      ...row,
      currentContent:
        row.kind === 'Report'
          ? await this.service.currentContent(row)
          : undefined,
      snapshot:
        row.adminId === req.auth.user.id
          ? this.service.evidence.safe(row.snapshot)
          : undefined,
      evidence:
        row.adminId === req.auth.user.id
          ? row.evidence.map((file) => ({
              id: file.id,
              filename: file.filename,
              contentType: file.contentType,
              path: `/admin/cases/${id}/evidence/${file.id}`,
            }))
          : [],
    };
  }
  @Get(':id/evidence/:fileId')
  @ApiOperation({
    summary:
      'US60/62/63 Assigned-administrator-only audited evidence download; never a public or transferable URL',
  })
  async evidence(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Res() response: Response,
  ) {
    const result = await this.service.evidence.download(
      req.auth.user.id,
      id,
      fileId,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Type', result.file.contentType);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(result.file.filename)}`,
    );
    result.stream.body.on('error', () => response.destroy());
    result.stream.body.pipe(response);
  }
  @Get(':id/reports')
  @ApiOperation({
    summary: 'US62 Reporter details for the assigned reviewer only',
  })
  async reports(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    const row = await this.service.claim(req.auth.user.id, id);
    if (row?.adminId !== req.auth.user.id)
      throw governanceError(
        403,
        'REVIEW_LEASE_REQUIRED',
        'Only the assigned reviewer can read reporter details',
        'المراجع المعين فقط يمكنه قراءة بيانات المبلغين',
      );
    return {
      revision: row!.revision,
      reports: await this.service.reports
        .find({ caseId: row!._id })
        .sort({ createdAt: 1 })
        .lean(),
    };
  }
  @Post(':id/report-decision')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US62 Final report decision and selected content redaction',
  })
  decide(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: reportDecision }) input: z.output<typeof reportDecision>,
  ) {
    return this.service.decideReport(req.auth.user.id, id, input);
  }
  @Post(':id/verification-decision')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US60 Final verification decision; request submission remains US71',
  })
  verification(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: verificationDecision })
    input: z.output<typeof verificationDecision>,
  ) {
    return this.service.decideVerification(req.auth.user.id, id, input);
  }
}
