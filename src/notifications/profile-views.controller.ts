import { Controller, Get, Inject, Param, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileViewsService } from './profile-views.service.js';
@Controller('profile-views')
@UseGuards(AuthGuard)
@ApiBearerAuth('access-token')
@ApiTags('Profile view notifications')
export class ProfileViewsController {
  constructor(
    @Inject(ProfileViewsService) private views: ProfileViewsService,
  ) {}
  @Get(':id')
  @ApiOperation({
    summary:
      'US58 Owner-only daily view summary, up to 20 Clients; no exact view times',
  })
  detail(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    return this.views.detail(req.auth.user.id, id);
  }
}
