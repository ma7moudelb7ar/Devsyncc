import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { S3Module } from '../storage/s3.module.js';
import { MailModule } from '../mail/mail.module.js';
import {
  TEAM_MODEL,
  TeamSchema,
  INVITATION_ARCHIVE_MODEL,
  InvitationArchiveSchema,
  NOTIFICATION_MODEL,
  TeamNotificationSchema,
} from './team.schema.js';
import { TeamsService } from './teams.service.js';
import { TeamsController } from './teams.controller.js';
import { TEAM_DELETION_MODEL, TeamDeletionSchema } from './team.schema.js';
import {
  TEAM_DOMAIN_EVENT_MODEL,
  TeamDomainEventSchema,
} from './team.schema.js';
import { TeamAccessService } from './team-access.service.js';
import { TeamMembershipService } from './team-membership.service.js';
import { TeamIntegrationService } from './team-integration.service.js';
import { TeamNotificationsService } from './team-notifications.service.js';
import { TeamPortfolioService } from './team-portfolio.service.js';
import { TeamPublicService } from './team-public.service.js';
import {
  TeamLifecycleController,
  TeamPublicController,
} from './team-lifecycle.controller.js';
import { SkillsModule } from '../skills/skills.module.js';
@Module({
  imports: [
    SkillsModule,
    AuthModule,
    UsersModule,
    ProfilesModule,
    S3Module,
    MailModule,
    MongooseModule.forFeature([
      { name: TEAM_MODEL, schema: TeamSchema },
      { name: INVITATION_ARCHIVE_MODEL, schema: InvitationArchiveSchema },
      { name: NOTIFICATION_MODEL, schema: TeamNotificationSchema },
      { name: TEAM_DELETION_MODEL, schema: TeamDeletionSchema },
      { name: TEAM_DOMAIN_EVENT_MODEL, schema: TeamDomainEventSchema },
    ]),
  ],
  controllers: [TeamsController, TeamLifecycleController, TeamPublicController],
  providers: [
    TeamsService,
    TeamAccessService,
    TeamMembershipService,
    TeamIntegrationService,
    TeamNotificationsService,
    TeamPortfolioService,
    TeamPublicService,
  ],
  exports: [TeamsService, TeamAccessService, TeamIntegrationService],
})
export class TeamsModule {}
