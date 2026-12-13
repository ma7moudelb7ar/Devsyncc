import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ScheduleModule } from '@nestjs/schedule';
import { UsersModule } from '../users/users.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { MailModule } from '../mail/mail.module.js';
import {
  ACTIVITY_TASK_MODEL,
  ACTIVITY_NOTIFICATION_MODEL,
  ActivityTaskSchema,
  ActivityNotificationSchema,
} from './activity.schema.js';
import { ActivityService } from './activity.service.js';
import { TransactionService } from './transaction.service.js';
import { ActivityController } from './activity.controller.js';
@Module({
  imports: [
    ScheduleModule.forRoot(),
    UsersModule,
    AuthModule,
    MailModule,
    MongooseModule.forFeature([
      { name: ACTIVITY_TASK_MODEL, schema: ActivityTaskSchema },
      { name: ACTIVITY_NOTIFICATION_MODEL, schema: ActivityNotificationSchema },
    ]),
  ],
  providers: [ActivityService, TransactionService],
  controllers: [ActivityController],
  exports: [ActivityService, TransactionService],
})
export class ActivityModule {}
