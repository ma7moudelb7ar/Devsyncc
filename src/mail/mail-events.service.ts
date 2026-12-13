import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';

export type MailEventKind =
  | 'verification'
  | 'password-recovery'
  | 'password-changed'
  | 'account-deleted'
  | 'team-invitation'
  | 'team-update'
  | 'project-update';
// Project closure notifications use the same asynchronous dispatcher.
interface MailTask {
  kind: MailEventKind;
  execute: () => Promise<void>;
  finish: () => void;
}

@Injectable()
export class MailEventsService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(MailEventsService.name);
  private readonly pending = new Set<Promise<void>>();
  private stopping = false;

  constructor(@Inject(EventEmitter2) private readonly events: EventEmitter2) {}

  // Awaiting this only acknowledges acceptance. The async listener owns SMTP
  // and the related token/limit updates; HTTP requests never await delivery.
  async enqueue(
    kind: MailEventKind,
    execute: () => Promise<void>,
  ): Promise<void> {
    if (this.stopping || this.pending.size >= 250)
      throw new Error('Mail dispatch unavailable');
    let settle!: () => void;
    const completion = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.pending.add(completion);
    const finish = () => {
      this.pending.delete(completion);
      settle();
    };
    try {
      if (
        !this.events.emit('mail.requested', {
          kind,
          execute,
          finish,
        } satisfies MailTask)
      ) {
        throw new Error('Mail dispatch unavailable');
      }
    } catch {
      finish();
      throw new Error('Mail dispatch unavailable');
    }
  }

  @OnEvent('mail.requested', { async: true })
  async deliver(task: MailTask): Promise<void> {
    try {
      await task.execute();
    } catch {
      // Do not attach the error, event, address, URL, token or SMTP credentials.
      this.logger.warn(`Background ${task.kind} email operation failed.`);
    } finally {
      task.finish();
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.pending);
  }
}
