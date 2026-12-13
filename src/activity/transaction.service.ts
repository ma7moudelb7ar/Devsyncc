import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection, ClientSession } from 'mongoose';
import { apiError, type MessageCode } from '../common/api-messages.js';
@Injectable()
export class TransactionService {
  private ready?: Promise<boolean>;
  constructor(@InjectConnection() readonly connection: Connection) {}
  async supported() {
    return (this.ready ??= this.connection
      .db!.admin()
      .command({ hello: 1 })
      .then((h) => Boolean(h.setName || h.msg === 'isdbgrid'))
      .catch(() => {
        this.ready = undefined;
        return false;
      }));
  }
  async run<T>(
    operation: (session: ClientSession) => Promise<T>,
    duplicateCode: MessageCode = 'APPLICATION_ALREADY_SUBMITTED',
  ): Promise<T> {
    if (!(await this.supported()))
      throw apiError(503, 'APPLICATION_TRANSACTIONS_REQUIRED');
    try {
      return await this.connection.transaction(operation, {
        readPreference: 'primary',
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        maxCommitTimeMS: 10000,
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error &&
        'code' in error &&
        error.code === 11000
      )
        throw apiError(409, duplicateCode);
      throw error;
    }
  }
}
