import { Module } from '@nestjs/common';
import { createObserveModule } from '@nestjs/observe';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { validateEnvironment } from './config/environment.js';
import { S3Module } from './storage/s3.module.js';
import { ProfilesModule } from './profiles/profiles.module.js';
import { TeamsModule } from './teams/teams.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { SearchModule } from './search/search.module.js';
import { ApplicationsModule } from './applications/applications.module.js';
import { SavedSearchModule } from './search/saved-search.module.js';
import { DirectInvitationsModule } from './invitations/direct-invitations.module.js';
import { MessagingModule } from './messaging/messaging.module.js';
import { NotificationCenterModule } from './notifications/notification-center.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { GovernanceModule } from './governance/governance.module.js';
import { NotificationDeliveryModule } from './notifications/notification-delivery.module.js';
import { ModerationModule } from './governance/moderation.module.js';
import { MatchingModule } from './matching/matching.module.js';
import { TwoFactorManagementModule } from './auth/security/two-factor-management.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>('DB_URI'),
        autoIndex: true,
        serverSelectionTimeoutMS: 5000,
        retryAttempts: 2,
      }),
    }),
    AuthModule,
    GovernanceModule,
    NotificationDeliveryModule,
    ModerationModule,
    MatchingModule,
    TwoFactorManagementModule,
    S3Module,
    ProfilesModule,
    TeamsModule,
    ProjectsModule,
    SearchModule,
    ApplicationsModule,
    SavedSearchModule,
    RealtimeModule,
    DirectInvitationsModule,
    MessagingModule,
    NotificationCenterModule,
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        appKey: config.get<string>('OBSERVE_APP_KEY') ?? 'YOUR_APP_KEY',
        appSecret:
          config.get<string>('OBSERVE_APP_SECRET') ?? 'YOUR_APP_SECRET',
        serviceId: 'dev-sync',
      }),
    }),
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
