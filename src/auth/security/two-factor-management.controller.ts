import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../session/auth-context.js';
import { AuthGuard } from '../session/auth.guard.js';
import {
  factorChange,
  factorIdentity,
  setupFinish,
  setupVerify,
  TwoFactorManagementService,
} from './two-factor-management.service.js';
type SecurityRequest = {
  auth: AuthContext;
  ip?: string;
  headers: Record<string, string | undefined>;
};
const device = (req: SecurityRequest) => ({
  address: String(req.ip ?? 'Unavailable').slice(0, 100),
  device: String(req.headers['user-agent'] ?? 'Unavailable').slice(0, 300),
});
@Controller('me/security/two-factor')
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Two-factor security')
export class TwoFactorManagementController {
  constructor(
    @Inject(TwoFactorManagementService)
    private service: TwoFactorManagementService,
  ) {}
  @Get()
  @ApiOperation({
    summary: 'US72 Security status and remaining recovery codes; no secrets',
  })
  status(@Req() req: SecurityRequest) {
    return this.service.status(req.auth);
  }
  @Post('setup')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US72 Confirm identity and start a ten-minute QR setup',
  })
  start(
    @Req() req: SecurityRequest,
    @Body({ schema: factorIdentity }) input: z.output<typeof factorIdentity>,
  ) {
    return this.service.start(req.auth, input);
  }
  @Post('verify-setup')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US72 Verify setup and show ten recovery codes once; MFA remains disabled',
  })
  verify(
    @Req() req: SecurityRequest,
    @Body({ schema: setupVerify }) input: z.output<typeof setupVerify>,
  ) {
    return this.service.verify(req.auth, input, device(req));
  }
  @Post('complete-setup')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US72 Confirm saved codes, activate and end other sessions',
  })
  finish(
    @Req() req: SecurityRequest,
    @Body({ schema: setupFinish }) input: z.output<typeof setupFinish>,
  ) {
    return this.service.finish(req.auth, input, device(req));
  }
  @Post('disable')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US72 Confirm identity and a second factor to disable MFA',
  })
  disable(
    @Req() req: SecurityRequest,
    @Body({ schema: factorChange }) input: z.output<typeof factorChange>,
  ) {
    return this.service.change(req.auth, input, 'disabled', device(req));
  }
  @Post('recovery-codes')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US72 Replace recovery codes once and end other sessions',
  })
  regenerate(
    @Req() req: SecurityRequest,
    @Body({ schema: factorChange }) input: z.output<typeof factorChange>,
  ) {
    return this.service.change(
      req.auth,
      input,
      'recovery-regenerated',
      device(req),
    );
  }
}
