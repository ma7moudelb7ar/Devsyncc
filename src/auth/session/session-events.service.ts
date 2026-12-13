import { Injectable } from '@nestjs/common';

export interface SessionEndHandler {
  endSession(sessionId: string): Promise<void>;
  endUserSessions(userId: string, exceptSessionId?: string): Promise<void>;
}
@Injectable()
export class SessionEventsService {
  private readonly handlers = new Set<SessionEndHandler>();
  // Messaging, notifications and push modules register their teardown adapters here.
  register(handler: SessionEndHandler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
  async endSession(id: string) {
    await Promise.all(
      [...this.handlers].map((handler) => handler.endSession(id)),
    );
  }
  async endUserSessions(id: string, except?: string) {
    await Promise.all(
      [...this.handlers].map((handler) => handler.endUserSessions(id, except)),
    );
  }
}
