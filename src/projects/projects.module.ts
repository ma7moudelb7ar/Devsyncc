import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { SkillsModule } from '../skills/skills.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { S3Module } from '../storage/s3.module.js';
import { MailModule } from '../mail/mail.module.js';
import { ProjectFilesService } from './project-files.service.js';
import { ClamAvService } from './clamav.service.js';
import { ProjectIntegrationService } from './project-integration.service.js';
import {
  PROJECT_CATALOG_MODEL,
  PROJECT_CLEANUP_MODEL,
  ProjectCatalogSchema,
  ProjectCleanupSchema,
  PROJECT_EVENT_MODEL,
  ProjectEventSchema,
  PROJECT_NOTIFICATION_MODEL,
  ProjectNotificationSchema,
  PROJECT_UPLOAD_MODEL,
  ProjectUploadSchema,
} from './project.schema.js';
import { ProjectsService } from './projects.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectNotificationsController } from './project-notifications.controller.js';
@Module({
  imports: [
    AuthModule,
    UsersModule,
    ProfilesModule,
    SkillsModule,
    TeamsModule,
    S3Module,
    MailModule,
    MongooseModule.forFeature([
      { name: PROJECT_CATALOG_MODEL, schema: ProjectCatalogSchema },
      { name: PROJECT_CLEANUP_MODEL, schema: ProjectCleanupSchema },
      { name: PROJECT_EVENT_MODEL, schema: ProjectEventSchema },
      { name: PROJECT_NOTIFICATION_MODEL, schema: ProjectNotificationSchema },
      { name: PROJECT_UPLOAD_MODEL, schema: ProjectUploadSchema },
    ]),
  ],
  providers: [
    ProjectsService,
    ProjectFilesService,
    ClamAvService,
    ProjectIntegrationService,
  ],
  controllers: [ProjectsController, ProjectNotificationsController],
  exports: [ProjectsService, ProjectIntegrationService, ProjectFilesService, ClamAvService, MongooseModule],
})
export class ProjectsModule {}
