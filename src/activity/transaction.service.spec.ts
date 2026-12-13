import type { Connection } from 'mongoose';
import { TransactionService } from './transaction.service.js';
describe('Transaction capability guard', () => {
  it('fails closed on Standalone before executing any business mutation', async () => {
    const transaction = vi.fn(),
      operation = vi.fn();
    const service = new TransactionService({
      db: {
        admin: () => ({ command: async () => ({ isWritablePrimary: true }) }),
      },
      transaction,
    } as unknown as Connection);
    await expect(service.run(operation)).rejects.toMatchObject({
      response: { code: 'APPLICATION_TRANSACTIONS_REQUIRED' },
    });
    expect(operation).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
  it('uses the supported replica-set transaction with snapshot reads and majority writes', async () => {
    const transaction = vi.fn(async (fn) => fn({ example: true }));
    const service = new TransactionService({
      db: { admin: () => ({ command: async () => ({ setName: 'test-rs' }) }) },
      transaction,
    } as unknown as Connection);
    expect(await service.run(async () => 42)).toBe(42);
    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      }),
    );
  });
});
