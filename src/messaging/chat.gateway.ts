import { Inject, type OnModuleDestroy } from '@nestjs/common';
import {
  WebSocketGateway,
  SubscribeMessage,
  ConnectedSocket,
  MessageBody,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { z } from 'zod';
import { SessionService } from '../auth/session/session.service.js';
import { SessionEventsService } from '../auth/session/session-events.service.js';
import { RealtimeBus } from '../realtime/realtime.module.js';
import { ChatService } from './chat.service.js';
import { chatSendSchema, chatAckSchema } from './chat.schema.js';
import { browserOrigins } from '../config/cors.js';
import { apiError } from '../common/api-messages.js';
const roomInput = z.object({ conversationId: z.string().min(1).max(80) });
@WebSocketGateway({
  namespace: '/realtime',
  cors: {
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => callback(null, !origin || browserOrigins().includes(origin)),
  },
  maxHttpBufferSize: 32768,
})
export class ChatGateway implements OnModuleDestroy {
  @WebSocketServer() server!: Namespace;
  private timer?: ReturnType<typeof setInterval>;
  private unregisterSessionEvents?: () => boolean;
  constructor(
    @Inject(SessionService) private sessions: SessionService,
    @Inject(ChatService) private chat: ChatService,
    @Inject(RealtimeBus) private bus: RealtimeBus,
    @Inject(SessionEventsService) private sessionEvents: SessionEventsService,
  ) {}
  private listener = (event: {
    userId: string;
    event: string;
    data: Record<string, unknown>;
  }) => {
    void this.deliver(event);
  };
  afterInit() {
    this.unregisterSessionEvents = this.sessionEvents.register({
      endSession: async (id) => {
        for (const socket of this.server.sockets.values())
          if (socket.data.sessionId === id) {
            socket.emit('session:expired', {});
            socket.disconnect(true);
          }
      },
      endUserSessions: async (id, except) => {
        for (const socket of this.server.sockets.values())
          if (socket.data.userId === id && socket.data.sessionId !== except) {
            socket.emit('session:expired', {});
            socket.disconnect(true);
          }
      },
    });
    this.bus.on('delivery', this.listener);
    this.timer = setInterval(() => {
      void this.checkSessions();
    }, 15000);
    this.timer.unref();
  }
  async handleConnection(socket: Socket) {
    try {
      const auth = await this.authenticate(socket);
      let count = 0;
      for (const client of this.server.sockets.values())
        if (client.data.userId === auth.user.id) count++;
      if (count >= 5) throw apiError(429, 'CHAT_RATE');
      socket.data.userId = auth.user.id;
      socket.data.sessionId = auth.sessionId;
      this.bus.connected(auth.user.id);
      socket.use((_packet, next) => {
        void this.authenticate(socket)
          .then(() => next())
          .catch(() => {
            next(new Error('SESSION_INVALID'));
            socket.disconnect(true);
          });
      });
      socket.emit('session:ready', { userId: auth.user.id });
    } catch {
      socket.emit('session:expired', {});
      socket.disconnect(true);
    }
  }
  private async authenticate(socket: Socket) {
    const token = socket.handshake.auth?.accessToken;
    if (typeof token !== 'string' || token.length > 8192)
      throw apiError(401, 'SESSION_INVALID');
    return this.sessions.authenticateHeader(`Bearer ${token}`);
  }
  handleDisconnect(socket: Socket) {
    if (socket.data.userId) this.bus.disconnected(socket.data.userId);
  }
  private async run(
    socket: Socket,
    operation: (
      user: Awaited<ReturnType<SessionService['authenticateHeader']>>['user'],
    ) => Promise<unknown>,
  ) {
    try {
      const auth = await this.authenticate(socket);
      return { ok: true, data: await operation(auth.user) };
    } catch (error) {
      if (error && typeof error === 'object' && 'getResponse' in error)
        return {
          ok: false,
          error: (error as { getResponse(): unknown }).getResponse(),
        };
      return {
        ok: false,
        error: {
          statusCode: 400,
          code: 'CHAT_INVALID',
          message: {
            en: 'Invalid messaging request',
            ar: 'طلب محادثة غير صالح',
          },
        },
      };
    }
  }
  @SubscribeMessage('conversation:open') open(
    @ConnectedSocket() socket: Socket,
    @MessageBody() input: unknown,
  ) {
    return this.run(socket, async (user) => {
      const q = roomInput.parse(input),
        result = await this.chat.detail(user, q.conversationId);
      socket.data.conversationId = q.conversationId;
      return result;
    });
  }
  @SubscribeMessage('conversation:close') close(
    @ConnectedSocket() socket: Socket,
  ) {
    return this.run(socket, async () => {
      delete socket.data.conversationId;
      return { closed: true };
    });
  }
  @SubscribeMessage('message:send') send(
    @ConnectedSocket() socket: Socket,
    @MessageBody() input: unknown,
  ) {
    return this.run(socket, async (user) => {
      const q = roomInput.extend(chatSendSchema.shape).parse(input);
      return this.chat.send(user, q.conversationId, q);
    });
  }
  @SubscribeMessage('message:delivered') delivered(
    @ConnectedSocket() socket: Socket,
    @MessageBody() input: unknown,
  ) {
    return this.ack(socket, input, false);
  }
  @SubscribeMessage('message:read') read(
    @ConnectedSocket() socket: Socket,
    @MessageBody() input: unknown,
  ) {
    return this.ack(socket, input, true);
  }
  private ack(socket: Socket, input: unknown, read: boolean) {
    return this.run(socket, async (user) => {
      const q = roomInput.extend(chatAckSchema.shape).parse(input);
      return this.chat.acknowledge(user, q.conversationId, q.messageIds, read);
    });
  }
  private async deliver(event: {
    userId: string;
    event: string;
    data: Record<string, unknown>;
  }) {
    for (const socket of this.server.sockets.values()) {
      if (socket.data.userId !== event.userId) continue;
      try {
        const auth = await this.authenticate(socket);
        if (typeof event.data.conversationId === 'string')
          await this.chat.access(auth.user, event.data.conversationId);
        socket.emit(event.event, event.data);
      } catch {
        /* Revoked access never receives message content or subsequent activity. */
      }
    }
  }
  private async checkSessions() {
    for (const socket of this.server.sockets.values())
      try {
        await this.authenticate(socket);
      } catch {
        socket.emit('session:expired', {});
        socket.disconnect(true);
      }
  }
  onModuleDestroy() {
    this.unregisterSessionEvents?.();
    clearInterval(this.timer);
    this.bus.off('delivery', this.listener);
  }
}
