import { Inject, Injectable, Optional } from '@nestjs/common';
import { apiError } from '../../common/api-messages.js';
import { UserStatus, type IdentityUser } from '../../users/user.schema.js';

export const ACCOUNT_DELETION_ADAPTERS = Symbol('ACCOUNT_DELETION_ADAPTERS');

/**
 * Future domain modules register adapters to check their live blockers and
 * remove/anonymize their data. They must make cleanup idempotent and coordinate
 * writes with deletion so a team/project cannot be added after its final check.
 */
export interface AccountDeletionAdapter {
  assertAllowed(identity: IdentityUser): Promise<void>;
  deleteOrAnonymize(identity: IdentityUser): Promise<void>;
  afterDeleted?(identity: IdentityUser): Promise<boolean>;
}

@Injectable()
export class AccountDeletionPolicy {
  private readonly adapters: Set<AccountDeletionAdapter>;

  constructor(
    @Optional()
    @Inject(ACCOUNT_DELETION_ADAPTERS)
    adapters?: readonly AccountDeletionAdapter[],
  ) {
    this.adapters = new Set(adapters ?? []);
  }

  register(adapter: AccountDeletionAdapter) {
    this.adapters.add(adapter);
    return () => this.adapters.delete(adapter);
  }
  async afterDeleted(identity: IdentityUser) {
    const results = await Promise.allSettled(
      [...this.adapters].map(async (adapter) =>
        adapter.afterDeleted ? await adapter.afterDeleted(identity) : true,
      ),
    );
    return results.every(
      (result) => result.status === 'fulfilled' && result.value,
    );
  }

  async assertAllowed(identity: IdentityUser): Promise<void> {
    if (identity.accountType === 'Admin') {
      throw apiError(403, 'DELETE_ACCOUNT_UNSUPPORTED');
    }
    if (String(identity.status) === 'Suspended') {
      throw apiError(403, 'DELETE_BLOCKED_SUSPENDED');
    }
    if (identity.status !== UserStatus.Active) {
      throw apiError(403, 'DELETE_ACCOUNT_INACTIVE');
    }
    for (const adapter of this.adapters) await adapter.assertAllowed(identity);
  }

  async deleteOrAnonymize(identity: IdentityUser): Promise<void> {
    for (const adapter of this.adapters)
      await adapter.deleteOrAnonymize(identity);
  }
}
