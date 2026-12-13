import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { SkillsModule } from '../skills/skills.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { S3Module } from '../storage/s3.module.js';
import { SearchService } from './search.service.js';
import { SearchController } from './search.controller.js';
import {
  SuggestionsController,
  SuggestionsGuard,
} from './suggestions.controller.js';
import { SuggestionsService } from './suggestions.service.js';
import { SuggestionsRateModule } from './suggestions-rate.module.js';
import { MongooseModule } from '@nestjs/mongoose';
import { TEAM_MODEL, TeamSchema } from '../teams/team.schema.js';
@Module({
  imports: [
    AuthModule,
    UsersModule,
    ProjectsModule,
    TeamsModule,
    SkillsModule,
    ProfilesModule,
    S3Module,
    SuggestionsRateModule,
    MongooseModule.forFeature([{ name: TEAM_MODEL, schema: TeamSchema }]),
  ],
  providers: [SearchService, SuggestionsService, SuggestionsGuard],
  controllers: [SearchController, SuggestionsController],
  exports: [SearchService],
})
export class SearchModule {}
