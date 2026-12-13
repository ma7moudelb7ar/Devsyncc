import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { MailEventsService } from './mail-events.service.js';
import { MailService } from './mail.service.js';

@Module({
  imports: [ConfigModule, EventEmitterModule.forRoot()],
  providers: [MailService, MailEventsService],
  exports: [MailService],
})
export class MailModule {}
