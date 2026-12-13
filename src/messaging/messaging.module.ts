import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ApplicationsModule } from '../applications/applications.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { UsersModule } from '../users/users.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { S3Module } from '../storage/s3.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import {
  CONVERSATION_MODEL,
  ProjectConversationSchema,
} from '../applications/application.schema.js';
import {
  TEAM_MODEL,
  TeamSchema,
  TEAM_DOMAIN_EVENT_MODEL,
  TeamDomainEventSchema,
} from '../teams/team.schema.js';
import * as s from './chat.schema.js';
import { ChatService } from './chat.service.js';
import { ChatFilesService } from './chat-files.service.js';
import { ChatController } from './chat.controller.js';
import { ChatGateway } from './chat.gateway.js';
@Module({
  imports: [
    ApplicationsModule,
    AuthModule,
    UsersModule,
    TeamsModule,
    ProjectsModule,
    ProfilesModule,
    S3Module,
    RealtimeModule,
    MongooseModule.forFeature([
      { name: TEAM_MODEL, schema: TeamSchema },
      { name: CONVERSATION_MODEL, schema: ProjectConversationSchema },
      { name: TEAM_DOMAIN_EVENT_MODEL, schema: TeamDomainEventSchema },
      { name: s.CHAT_ROOM, schema: s.ChatRoomSchema },
      { name: s.CHAT_MEMBER, schema: s.ChatMembershipSchema },
      { name: s.CHAT_MESSAGE, schema: s.ChatMessageSchema },
      { name: s.CHAT_RECEIPT, schema: s.ChatReceiptSchema },
      { name: s.CHAT_RATE, schema: s.ChatRateSchema },
      { name: s.CHAT_PREF, schema: s.ChatPreferencesSchema },
      { name: s.CHAT_UPLOAD, schema: s.ChatUploadJournalSchema },
    ]),
  ],
  providers: [ChatService, ChatFilesService, ChatGateway],
  controllers: [ChatController],
  exports: [ChatService],
})
export class MessagingModule {}
