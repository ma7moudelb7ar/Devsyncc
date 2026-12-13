import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Put,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Model } from 'mongoose';
import { z } from 'zod';
import { ActivityService } from './activity.service.js';
import { USER_MODEL, type User } from '../users/user.schema.js';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { apiError } from '../common/api-messages.js';
export const activityPreferencesSchema = z.object({
  applicationEmails: z.boolean(),
  savedSearchEmails: z.boolean(),
});
@Controller()
@UseGuards(AuthGuard)
@UseFilters(ProfileErrorsFilter)
@ApiBearerAuth('access-token')
@ApiTags('Application and search notifications')
export class ActivityController {
  constructor(
    @Inject(ActivityService) private activity: ActivityService,
    @InjectModel(USER_MODEL) private users: Model<User>,
  ) {}
  @Get('notifications/activity')
  @ApiOperation({
    summary: 'My application and saved-search notifications',
    description: 'Newest100. Recipient only; no other applicant details.',
  })
  async list(@Req() req: { auth: AuthContext }) {
    const rows = await this.activity.notifications
      .find({ userId: req.auth.user.id })
      .sort({ createdAt: -1, _id: 1 })
      .limit(100)
      .lean()
      .exec();
    return {
      items: rows.map((row) => ({
        id: row._id,
        kind: row.kind,
        message: row.message,
        link: row.link,
        createdAt: row.createdAt,
        readAt: row.readAt,
      })),
    };
  }
  @Put('notifications/activity/:id/read')
  @ApiOperation({ summary: 'Mark my activity notification read' })
  async read(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    const row = await this.activity.notifications
      .findOneAndUpdate(
        { _id: id, userId: req.auth.user.id },
        { $set: { readAt: new Date() } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!row) throw apiError(404, 'PAGE_UNAVAILABLE');
    return { id, readAt: row.readAt };
  }
  @Get('me/preferences/discovery-applications')
  @ApiOperation({
    summary: 'Get independent application and saved-search email preferences',
  })
  async preferences(@Req() req: { auth: AuthContext }) {
    const row = await this.users
      .findById(req.auth.user.id)
      .select('applicationEmails savedSearchEmails')
      .lean()
      .exec();
    return {
      applicationEmails: row?.applicationEmails !== false,
      savedSearchEmails: row?.savedSearchEmails !== false,
    };
  }
  @Put('me/preferences/discovery-applications')
  @ApiOperation({
    summary: 'Set application and saved-search email preferences',
    description: 'In-app notifications remain enabled.',
  })
  async setPreferences(
    @Req() req: { auth: AuthContext },
    @Body({ schema: activityPreferencesSchema })
    input: { applicationEmails: boolean; savedSearchEmails: boolean },
  ) {
    await this.users
      .updateOne({ _id: req.auth.user.id }, { $set: input })
      .exec();
    return input;
  }
}
