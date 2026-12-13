import { Global, Injectable, Module } from '@nestjs/common';
import { EventEmitter } from 'node:events';
@Injectable()
export class RealtimeBus extends EventEmitter {
  private online = new Map<string, number>();
  connected(id: string) {
    this.online.set(id, (this.online.get(id) ?? 0) + 1);
  }
  disconnected(id: string) {
    const count = (this.online.get(id) ?? 0) - 1;
    if (count > 0) this.online.set(id, count);
    else this.online.delete(id);
  }
  onlineUserIds() {
    return [...this.online.keys()];
  }
  publish(userId: string, event: string, data: Record<string, unknown>) {
    this.emit('delivery', { userId, event, data });
  }
}
@Global()
@Module({ providers: [RealtimeBus], exports: [RealtimeBus] })
export class RealtimeModule {}
