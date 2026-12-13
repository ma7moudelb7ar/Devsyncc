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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { UserStatus } from '../users/user.schema.js';
import { AdminGuard } from './admin.guard.js';
import {
  AdminUsersService,
  suspensionInput,
  reactivationInput,
} from './admin-users.service.js';
const query = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  search: z.string().trim().max(100).optional(),
  status: z.enum(UserStatus).optional(),
  role: z.enum(['Developer', 'Client']).optional(),
});
@Controller('admin/users')
@UseGuards(AuthGuard, AdminGuard)
@ApiBearerAuth('access-token')
@ApiTags('Administration users')
export class AdminUsersController {
  constructor(@Inject(AdminUsersService) private service: AdminUsersService) {}
  @Get()
  @ApiOperation({
    summary: 'US64 Regular users, newest first; filter/search, 20 per page',
  })
  list(@Query({ schema: query }) input: z.output<typeof query>) {
    return this.service.list(input);
  }
  @Get(':id')
  @ApiOperation({
    summary: 'US64 Account, impact and suspension history; opening is audited',
  })
  detail(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.service.detail(req.auth.user.id, id);
  }
  @Get(':id/suspension-impact')
  @ApiOperation({
    summary: 'US64 Preview suspension impact and current revision',
  })
  impact(@Param('id') id: string) {
    return this.service.impact(id);
  }
  @Post(':id/suspend')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US64 Confirm temporary/indefinite suspension without revoking sessions',
  })
  suspend(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: suspensionInput }) input: z.output<typeof suspensionInput>,
  ) {
    return this.service.suspend(req.auth.user.id, id, input);
  }
  @Post(':id/reactivate')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'US64 End suspension; unverified accounts remain pending verification',
  })
  reactivate(
    @Req() req: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: reactivationInput })
    input: z.output<typeof reactivationInput>,
  ) {
    return this.service.reactivate(req.auth.user.id, id, input);
  }
}
