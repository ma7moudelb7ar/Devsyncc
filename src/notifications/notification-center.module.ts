import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import { ApplicationsModule } from '../applications/applications.module.js';
import { DirectInvitationsModule } from '../invitations/direct-invitations.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { UsersModule } from '../users/users.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { SavedSearchModule } from '../search/saved-search.module.js';
import {
  ACTIVITY_NOTIFICATION_MODEL,
  ActivityNotificationSchema,
} from '../activity/activity.schema.js';
import {
  NOTIFICATION_MODEL,
  TeamNotificationSchema,
} from '../teams/team.schema.js';
import {
  PROJECT_NOTIFICATION_MODEL,
  ProjectNotificationSchema,
} from '../projects/project.schema.js';
import { NotificationCenterService } from './notification-center.service.js';
import { NotificationCenterController } from './notification-center.controller.js';
import { MessagingModule } from '../messaging/messaging.module.js';
@Module({
  imports: [
    AuthModule,
    MessagingModule,
    ApplicationsModule,
    DirectInvitationsModule,
    RealtimeModule,
    UsersModule,
    ProjectsModule,
    TeamsModule,
    SavedSearchModule,
    MongooseModule.forFeature([
      { name: ACTIVITY_NOTIFICATION_MODEL, schema: ActivityNotificationSchema },
      { name: NOTIFICATION_MODEL, schema: TeamNotificationSchema },
      { name: PROJECT_NOTIFICATION_MODEL, schema: ProjectNotificationSchema },
    ]),
  ],
  providers: [NotificationCenterService],
  controllers: [NotificationCenterController],
})
export class NotificationCenterModule {}
