import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { S3Module } from '../storage/s3.module.js';
import { SkillsModule } from '../skills/skills.module.js';
import { ProfilesRepository } from './profiles.repository.js';
import { ProfilesService } from './profiles.service.js';
import { ProfilesController } from './profiles.controller.js';
import { ProfileMediaService } from './profile-media.service.js';
import { ProfileEventsService } from './profile-events.service.js';
import {
  ASSET_CLEANUP_MODEL,
  AssetCleanupSchema,
  AssetCleanupService,
} from './asset-cleanup.service.js';
import { ProfileDeletionAdapter } from './profile-deletion.adapter.js';
import { ClientsService } from './clients.service.js';
import { ClientsController } from './clients.controller.js';
@Module({
  imports: [
    AuthModule,
    UsersModule,
    S3Module,
    SkillsModule,
    MongooseModule.forFeature([
      { name: ASSET_CLEANUP_MODEL, schema: AssetCleanupSchema },
    ]),
  ],
  controllers: [ProfilesController, ClientsController],
  providers: [
    ProfilesRepository,
    ProfilesService,
    ProfileMediaService,
    ProfileEventsService,
    AssetCleanupService,
    ProfileDeletionAdapter,
    ClientsService,
  ],
  exports: [
    ProfilesService,
    ProfilesRepository,
    ProfileEventsService,
    ProfileMediaService,
    AssetCleanupService,
    ClientsService,
  ],
})
export class ProfilesModule {}
