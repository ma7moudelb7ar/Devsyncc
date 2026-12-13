import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import type { Response } from 'express';
import { AuthGuard } from '../auth/session/auth.guard.js';
import type { AuthContext } from '../auth/session/auth-context.js';
import { ProfileErrorsFilter } from '../profiles/profile-errors.filter.js';
import { ProjectFilesUpload } from '../projects/project-upload.interceptor.js';
import type { ReferenceUpload } from '../projects/project-files.service.js';
import { ChatService } from './chat.service.js';
import {
  chatListSchema,
  chatHistorySchema,
  chatSendSchema,
  chatAckSchema,
  chatSearchSchema,
  type ChatSearch,
} from './chat.schema.js';
export const chatPreferenceSchema = z.object({ readReceipts: z.boolean() });
@Controller()
@UseGuards(AuthGuard)
@UseFilters(ProfileErrorsFilter)
@ApiBearerAuth('access-token')
@ApiTags('Messaging')
export class ChatController {
  constructor(@Inject(ChatService) private chat: ChatService) {}
  @Get('conversations')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'US50 My project/team conversations',
    description:
      'Active/Closed, unread=true, page;20/page. History visible according to membership intervals. Chat unread is independent from notification bell.',
  })
  list(
    @Req() r: { auth: AuthContext },
    @Query({ schema: chatListSchema }) q: z.output<typeof chatListSchema>,
  ) {
    return this.chat.list(r.auth.user, q);
  }
  @Get('conversations/:id/messages')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'US49-US50 Conversation history and reconnect',
    description:
      '30 messages. Exclusive before/after sequence or around message ID. GET does not mark read. Explicit visible IDs must be acknowledged.',
  })
  history(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Query({ schema: chatHistorySchema }) q: z.output<typeof chatHistorySchema>,
  ) {
    return this.chat.history(r.auth.user, id, q);
  }
  @Post('conversations/:id/messages')
  @UseInterceptors(ProjectFilesUpload)
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary: 'US49-US52 Send text/files once',
    description:
      'requestId UUID required for idempotent retries. text<=2000; files<=5, each10MiB.20/min/user/conversation. Private S3 + ClamAV required for files. No edit/delete. All files pass before delivery.',
  })
  send(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: chatSendSchema }) q: z.output<typeof chatSendSchema>,
    @UploadedFiles() uploads?: { files?: ReferenceUpload[] },
  ) {
    return this.chat.send(r.auth.user, id, q, uploads?.files ?? []);
  }
  @Post('conversations/:id/delivered')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US53 Acknowledge delivery on this device',
    description:
      'messageIds max100. Server saving/emitting alone does not count as Delivered.',
  })
  delivered(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: chatAckSchema }) q: { messageIds: string[] },
  ) {
    return this.chat.acknowledge(r.auth.user, id, q.messageIds, false);
  }
  @Post('conversations/:id/read')
  @HttpCode(200)
  @ApiOperation({
    summary: 'US53 Mark displayed messages seen',
    description:
      'Send IDs actually displayed while foreground. Clears own unread regardless of reciprocal read-receipt setting. Does not mark newer messages.',
  })
  read(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Body({ schema: chatAckSchema }) q: { messageIds: string[] },
  ) {
    return this.chat.acknowledge(r.auth.user, id, q.messageIds, true);
  }
  @Get('conversations/:id/messages/:messageId/info')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'US53 Sender-only per-participant delivery/read times',
  })
  info(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Param('messageId') mid: string,
  ) {
    return this.chat.info(r.auth.user, id, mid);
  }
  @Get('conversations/:id/messages/:messageId/files/:fileId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'US52 Authenticated file or image preview',
    description:
      'preview=true returns reduced WebP. Rechecks current membership; departed/suspended users cannot download. No public S3 URL.',
  })
  async download(
    @Req() r: { auth: AuthContext },
    @Param('id') id: string,
    @Param('messageId') mid: string,
    @Param('fileId') fid: string,
    @Query('preview') preview: string | undefined,
    @Res() response: Response,
  ) {
    const file = await this.chat.download(
      r.auth.user,
      id,
      mid,
      fid,
      preview === 'true',
    );
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader(
      'Content-Disposition',
      `${file.preview ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    file.stream.body.on('error', () => response.destroy());
    file.stream.body.pipe(response);
  }
  @Get('messages/search')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'US54 Search authorized chat text/file names',
    description:
      'keyword2â€“100; optional conversationId/filesOnly/senderId/from/to/page.20/page,30 searches/min. All normalized word prefixes must match; excludes system events. No read side effects.',
  })
  search(
    @Req() r: { auth: AuthContext },
    @Query({ schema: chatSearchSchema }) q: ChatSearch,
  ) {
    return this.chat.search(r.auth.user, q);
  }
  @Get('me/preferences/messaging')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'US53 Read reciprocal read-receipt setting' })
  preference(@Req() r: { auth: AuthContext }) {
    return this.chat.preference(r.auth.user.id);
  }
  @Put('me/preferences/messaging')
  @ApiOperation({ summary: 'US53 Update read-receipt setting immediately' })
  setPreference(
    @Req() r: { auth: AuthContext },
    @Body({ schema: chatPreferenceSchema }) q: { readReceipts: boolean },
  ) {
    return this.chat.setPreference(r.auth.user, q);
  }
}
