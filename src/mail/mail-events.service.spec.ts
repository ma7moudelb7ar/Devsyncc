import { EventEmitter2 } from '@nestjs/event-emitter';
import { MailEventsService } from './mail-events.service.js';

describe('MailEventsService boundaries', () => {
  it('rejects an unregistered listener and releases its pending slot', async () => {
    const service = new MailEventsService(new EventEmitter2());
    await expect(
      service.enqueue('verification', async () => {}),
    ).rejects.toThrow('Mail dispatch unavailable');
    await service.beforeApplicationShutdown();
  });

  it('bounds accepted work and drains every accepted task', async () => {
    const events = new EventEmitter2();
    const service = new MailEventsService(events);
    const tasks: Parameters<MailEventsService['deliver']>[0][] = [];
    events.on('mail.requested', (task) => {
      tasks.push(task);
    });
    const operation = vi.fn().mockResolvedValue(undefined);
    for (let count = 0; count < 250; count++)
      await service.enqueue('verification', operation);
    await expect(service.enqueue('verification', operation)).rejects.toThrow(
      'Mail dispatch unavailable',
    );
    await Promise.all(tasks.map((task) => service.deliver(task)));
    await service.beforeApplicationShutdown();
    expect(operation).toHaveBeenCalledTimes(250);
  });

  it('refuses new operations after shutdown begins', async () => {
    const service = new MailEventsService(new EventEmitter2());
    await service.beforeApplicationShutdown();
    await expect(
      service.enqueue('password-changed', async () => {}),
    ).rejects.toThrow('Mail dispatch unavailable');
  });
});
