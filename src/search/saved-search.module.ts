import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { ActivityModule } from '../activity/activity.module.js';
import { SearchModule } from './search.module.js';
import {
  SAVED_SEARCH_MODEL,
  SEARCH_OBSERVATION_MODEL,
  SavedSearchSchema,
  SearchObservationSchema,
} from './saved-search.schema.js';
import { SavedSearchService } from './saved-search.service.js';
import { SavedSearchController } from './saved-search.controller.js';
@Module({
  imports: [
    AuthModule,
    UsersModule,
    ActivityModule,
    SearchModule,
    MongooseModule.forFeature([
      { name: SAVED_SEARCH_MODEL, schema: SavedSearchSchema },
      { name: SEARCH_OBSERVATION_MODEL, schema: SearchObservationSchema },
    ]),
  ],
  providers: [SavedSearchService],
  controllers: [SavedSearchController],
  exports: [SavedSearchService],
})
export class SavedSearchModule {}
