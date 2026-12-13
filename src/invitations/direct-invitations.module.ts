import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ApplicationsModule } from '../applications/applications.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { ActivityModule } from '../activity/activity.module.js';
import {
  DIRECT_MODEL,
  DirectInvitationSchema,
} from './direct-invitation.schema.js';
import { DirectInvitationsService } from './direct-invitations.service.js';
import { DirectInvitationsController } from './direct-invitations.controller.js';
import { TEAM_MODEL, TeamSchema } from '../teams/team.schema.js';
@Module({
  imports: [
    ApplicationsModule,
    AuthModule,
    UsersModule,
    TeamsModule,
    ProjectsModule,
    ActivityModule,
    MongooseModule.forFeature([
      { name: TEAM_MODEL, schema: TeamSchema },
      { name: DIRECT_MODEL, schema: DirectInvitationSchema },
    ]),
  ],
  providers: [DirectInvitationsService],
  controllers: [DirectInvitationsController],
  exports: [DirectInvitationsService],
})
export class DirectInvitationsModule {}
