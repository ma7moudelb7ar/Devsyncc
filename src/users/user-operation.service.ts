import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { USER_MODEL, UserRole, UserStatus, type User } from './user.schema.js';
import { apiError } from '../common/api-messages.js';
/** User-document fence shared with the final account-deletion CAS. */
@Injectable()
export class UserOperationService {
  constructor(@InjectModel(USER_MODEL) private users: Model<User>) {}
  async run<T>(
    id: string,
    role: UserRole,
    complete: boolean,
    operation: () => Promise<T>,
  ): Promise<T> {
    const leaseId = randomUUID();
    for (let attempt = 0; attempt < 60; attempt++) {
      const eligible = {
        _id: id,
        status: UserStatus.Active,
        accountType: 'User' as const,
        role,
        ...(complete ? { profileComplete: true } : {}),
      };
      const result = await this.users
        .updateOne(
          {
            ...eligible,
            $or: [
              { 'teamLease.until': { $exists: false } },
              { 'teamLease.until': { $lte: new Date() } },
            ],
          },
          {
            $set: {
              teamLease: { id: leaseId, until: new Date(Date.now() + 120_000) },
            },
            $inc: { profileRevision: 1 },
          },
        )
        .exec();
      if (result.modifiedCount) {
        try {
          return await operation();
        } finally {
          await this.users
            .updateOne(
              { _id: id, 'teamLease.id': leaseId },
              { $unset: { teamLease: '' }, $inc: { profileRevision: 1 } },
            )
            .exec();
        }
      }
      if (!(await this.users.exists(eligible)))
        throw apiError(
          409,
          role === UserRole.Client
            ? 'PROJECT_CLIENT_ONLY'
            : 'TEAM_PROFILE_REQUIRED',
        );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw apiError(409, 'TEAM_BUSY');
  }
  async developers<T>(
    ids: readonly string[],
    operation: () => Promise<T>,
  ): Promise<T> {
    const ordered = [...new Set(ids)].sort();
    const acquire = (i: number): Promise<T> =>
      i === ordered.length
        ? operation()
        : this.run(ordered[i], UserRole.Developer, false, () => acquire(i + 1));
    return acquire(0);
  }
}
