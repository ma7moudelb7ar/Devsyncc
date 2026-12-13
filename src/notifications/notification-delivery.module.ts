import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { CHAT_PREF, ChatPreferencesSchema } from '../messaging/chat.schema.js';
import { NotificationPreferencesService } from './notification-preferences.service.js';
import { NotificationPreferencesController } from './notification-preferences.controller.js';
import {
  PUSH_DEVICE,
  PUSH_JOB,
  PushDeviceSchema,
  PushJobSchema,
  PushService,
} from './push.service.js';
import { PushController } from './push.controller.js';
import { ProfileViewsService } from './profile-views.service.js';
import { ProfileViewsController } from './profile-views.controller.js';
import { NotificationEmailService } from './notification-email.service.js';
import { NotificationEmailController } from './notification-email.controller.js';
import { MailModule } from '../mail/mail.module.js';
import { FirebasePushTransport } from './firebase-push.transport.js';
import { NotificationRemindersService } from './notification-reminders.service.js';
import { S3Module } from '../storage/s3.module.js';
@Global()
@Module({
  imports: [
    AuthModule,
    UsersModule,
    RealtimeModule,
    MailModule,
    S3Module,
    MongooseModule.forFeature([
      { name: CHAT_PREF, schema: ChatPreferencesSchema },
      { name: PUSH_DEVICE, schema: PushDeviceSchema },
      { name: PUSH_JOB, schema: PushJobSchema },
    ]),
  ],
  providers: [
    FirebasePushTransport,
    NotificationRemindersService,
    NotificationPreferencesService,
    PushService,
    ProfileViewsService,
    NotificationEmailService,
  ],
  controllers: [
    NotificationPreferencesController,
    PushController,
    ProfileViewsController,
    NotificationEmailController,
  ],
  exports: [
    NotificationPreferencesService,
    PushService,
    ProfileViewsService,
    NotificationEmailService,
  ],
})
export class NotificationDeliveryModule {}
