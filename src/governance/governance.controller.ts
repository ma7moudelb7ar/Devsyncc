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
import { AdminGuard } from './admin.guard.js';
import { GovernanceService } from './governance.service.js';
import {
  SETTING_DEFINITIONS,
  settingChange,
  settingPreview,
  settingRestore,
} from './governance.schemas.js';
@Controller('admin/settings')
@UseGuards(AuthGuard, AdminGuard)
@ApiTags('Administration settings')
@ApiBearerAuth('access-token')
export class GovernanceController {
  constructor(@Inject(GovernanceService) private service: GovernanceService) {}
  @Get()
  @ApiOperation({ summary: 'US65 Business settings, ranges and version' })
  list(@Query('search') search?: string, @Query('group') group?: string) {
    return this.service.list(search, group);
  }
  @Post(':key/preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US65 Preview a proposed setting change without saving',
  })
  preview(
    @Param('key') key: string,
    @Body({ schema: settingPreview }) body: z.output<typeof settingPreview>,
  ) {
    return this.service.impact(this.service.key(key), body.value);
  }
  @Put(':key')
  @ApiOperation({
    summary: 'US65 Confirm a versioned setting change with an audit reason',
  })
  change(
    @Req() req: { auth: AuthContext },
    @Param('key') key: string,
    @Body({ schema: settingChange }) body: z.output<typeof settingChange>,
  ) {
    return this.service.change(req.auth.user.id, this.service.key(key), body);
  }
  @Post(':key/restore')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US65 Restore the default through the same version and dependency checks',
  })
  restore(
    @Req() req: { auth: AuthContext },
    @Param('key') key: string,
    @Body({ schema: settingRestore }) body: z.output<typeof settingRestore>,
  ) {
    const valid = this.service.key(key);
    return this.service.change(req.auth.user.id, valid, {
      ...body,
      value: SETTING_DEFINITIONS[valid].default,
    });
  }
  @Get(':key/history')
  @ApiOperation({ summary: 'US65 Immutable setting history, newest first' })
  history(@Param('key') key: string) {
    return this.service.history(this.service.key(key));
  }
}
