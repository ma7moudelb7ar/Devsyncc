import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersModule } from '../users/users.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { S3Module } from '../storage/s3.module.js';
import { ActivityModule } from '../activity/activity.module.js';
import { TEAM_MODEL, TeamSchema } from '../teams/team.schema.js';
import {
  APPLICATION_MODEL,
  CONVERSATION_MODEL,
  ApplicationSchema,
  ProjectConversationSchema,
  APPLICATION_CLEANUP_MODEL,
  ApplicationCleanupSchema,
} from './application.schema.js';
import { ApplicationsService } from './applications.service.js';
import { ApplicationsController } from './applications.controller.js';
@Module({
  imports: [
    UsersModule,
    AuthModule,
    ProjectsModule,
    TeamsModule,
    ProfilesModule,
    S3Module,
    ActivityModule,
    MongooseModule.forFeature([
      { name: TEAM_MODEL, schema: TeamSchema },
      { name: APPLICATION_MODEL, schema: ApplicationSchema },
      { name: CONVERSATION_MODEL, schema: ProjectConversationSchema },
      { name: APPLICATION_CLEANUP_MODEL, schema: ApplicationCleanupSchema },
    ]),
  ],
  providers: [ApplicationsService],
  controllers: [ApplicationsController],
  exports: [ApplicationsService],
})
export class ApplicationsModule {}
