import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { MessagingModule } from '../messaging/messaging.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import {
  CASE_MODEL,
  REPORT_MODEL,
  ModerationCaseSchema,
  ContentReportSchema,
} from './moderation.schema.js';
import { ModerationService } from './moderation.service.js';
import {
  ModerationController,
  ReportsController,
  MyModerationController,
} from './moderation.controller.js';
import { ModerationEvidenceService } from './moderation-evidence.service.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { S3Module } from '../storage/s3.module.js';
import { DisputesService } from './disputes.service.js';
import { DisputesController } from './disputes.controller.js';
import { VerificationRequestsService } from './verification-requests.service.js';
import { VerificationRequestsController } from './verification-requests.controller.js';
@Module({
  imports: [
    AuthModule,
    UsersModule,
    MessagingModule,
    ProjectsModule,
    ProfilesModule,
    S3Module,
    MongooseModule.forFeature([
      { name: CASE_MODEL, schema: ModerationCaseSchema },
      { name: REPORT_MODEL, schema: ContentReportSchema },
    ]),
  ],
  providers: [
    ModerationService,
    ModerationEvidenceService,
    DisputesService,
    VerificationRequestsService,
  ],
  controllers: [
    ModerationController,
    ReportsController,
    DisputesController,
    MyModerationController,
    VerificationRequestsController,
  ],
  exports: [ModerationService],
})
export class ModerationModule {}
