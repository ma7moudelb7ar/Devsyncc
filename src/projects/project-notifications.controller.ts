import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { z } from 'zod';
import {
  PROJECT_NOTIFICATION_MODEL,
  type ProjectNotification,
} from './project.schema.js';
import { USER_MODEL, type User } from '../users/user.schema.js';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { apiError } from '../common/api-messages.js';
export const projectPreferencesSchema = z.object({
  projectUpdateEmails: z.boolean(),
});
@Controller()
@ApiTags('Projects')
@ApiBearerAuth('access-token')
@UseFilters(ProfileErrorsFilter)
@UseGuards(AuthGuard)
export class ProjectNotificationsController {
  constructor(
    @InjectModel(PROJECT_NOTIFICATION_MODEL)
    private notifications: Model<ProjectNotification>,
    @InjectModel(USER_MODEL) private users: Model<User>,
  ) {}
  @Get('notifications/projects')
  @ApiOperation({
    summary: 'US29-US30 My project notifications',
    description:
      'Newest100, only the current recipient. Pending applicants receive material changes/closure in-app; hired parties also receive closure emails unless disabled.',
  })
  async list(@Req() req: { auth: AuthContext }) {
    const rows = await this.notifications
      .find({ userId: req.auth.user.id })
      .sort({ createdAt: -1, _id: 1 })
      .limit(100)
      .lean()
      .exec();
    return {
      items: rows.map((v) => ({
        id: v._id,
        projectId: v.projectId,
        kind: v.kind,
        message: v.message,
        createdAt: v.createdAt,
        readAt: v.readAt,
      })),
    };
  }
  @Put('notifications/projects/:id/read')
  @ApiOperation({ summary: 'Mark my project notification as read' })
  async read(@Req() req: { auth: AuthContext }, @Param('id') id: string) {
    const row = await this.notifications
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
  @Get('me/preferences/projects')
  @ApiOperation({ summary: 'Read project closure email preference' })
  async preferences(@Req() req: { auth: AuthContext }) {
    const user = await this.users
      .findById(req.auth.user.id)
      .select('projectUpdateEmails')
      .lean()
      .exec();
    return { projectUpdateEmails: user?.projectUpdateEmails !== false };
  }
  @Put('me/preferences/projects')
  @ApiOperation({
    summary: 'Set project closure email preference',
    description: 'In-app notifications remain enabled.',
  })
  async setPreferences(
    @Req() req: { auth: AuthContext },
    @Body({ schema: projectPreferencesSchema })
    input: { projectUpdateEmails: boolean },
  ) {
    await this.users
      .updateOne({ _id: req.auth.user.id }, { $set: input })
      .exec();
    return input;
  }
}
