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
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { NotificationCenterService } from './notification-center.service.js';
export const centerQuery = z.object({
  filter: z.enum(['All', 'Unread']).default('All'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  language: z.enum(['both', 'ar', 'en']).default('both'),
});
export const centerMark = z.object({ read: z.boolean() });
@Controller('notifications')
@UseGuards(AuthGuard)
@UseFilters(ProfileErrorsFilter)
@ApiTags('Notification center')
@ApiBearerAuth('access-token')
export class NotificationCenterController {
  constructor(
    @Inject(NotificationCenterService)
    private center: NotificationCenterService,
  ) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'US55 Unified platform notifications',
    description:
      '20/page;filter All/Unread, language both/ar/en.90-day retention, account-wide read state, independent from chat unread. Suspended users may read. Opening the list never marks read.',
  })
  list(
    @Req() r: { auth: AuthContext },
    @Query({ schema: centerQuery }) q: z.output<typeof centerQuery>,
  ) {
    return this.center.list(r.auth.user, q, q.language);
  }
  @Put('read-all')
  @ApiOperation({
    summary:
      'US55 Mark all current notifications read, including unloaded ones',
  })
  all(@Req() r: { auth: AuthContext }) {
    return this.center.markAll(r.auth.user);
  }
  @Put(':id/read-state')
  @ApiOperation({ summary: 'US55 Mark one notification read or unread' })
  mark(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: centerMark }) q: { read: boolean },
  ) {
    return this.center.mark(r.auth.user, id, q.read);
  }
  @Post(':id/open')
  @HttpCode(200)
  @ApiOperation({ summary: 'US55 Open notification and mark read' })
  open(@Req() r: { auth: AuthContext }, @Param('id') id: string) {
    return this.center.open(r.auth.user, id);
  }
}
