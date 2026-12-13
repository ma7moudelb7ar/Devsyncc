import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import {
  NotificationPreferencesService,
  preferencePatch,
  type PreferencePatch,
} from './notification-preferences.service.js';
import { NotificationEmailService } from './notification-email.service.js';
@Controller('me/preferences/notifications')
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Notification preferences')
export class NotificationPreferencesController {
  constructor(
    @Inject(NotificationPreferencesService)
    private service: NotificationPreferencesService,
    @Inject(NotificationEmailService)
    private delivery: NotificationEmailService,
  ) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'US59 Unified preferences; suspended users may read and change them',
  })
  get(@Req() req: { auth: AuthContext }) {
    return this.service.get(req.auth.user.id);
  }
  @Patch()
  @ApiOperation({
    summary:
      'US59 Save only changed preferences; account notifications cannot be disabled',
  })
  patch(
    @Req() req: { auth: AuthContext },
    @Body({ schema: preferencePatch }) input: PreferencePatch,
  ) {
    return this.service.patch(req.auth.user.id, input);
  }
  @Post('restore')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US59 Restore notification defaults with explicit confirmation; retains language/timezone',
  })
  restore(
    @Req() req: { auth: AuthContext },
    @Body({ schema: z.object({ confirm: z.literal(true) }).strict() })
    _body: { confirm: true },
  ) {
    return this.service.restore(req.auth.user.id);
  }
  @Get('email-status')
  @ApiOperation({
    summary: 'US56/59 Email delivery warning and suppression state',
  })
  emailStatus(@Req() req: { auth: AuthContext }) {
    return this.delivery.status(req.auth.user.id);
  }
  @Post('test-email')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US56/59 Send one test per hour; success clears immediate-SMTP failure suppression',
  })
  test(@Req() req: { auth: AuthContext }) {
    return this.delivery.test(req.auth.user.id);
  }
}
