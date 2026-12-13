import {
  Inject,
  Injectable,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import { apiError } from '../common/api-messages.js';
import type { IdentityUser } from '../users/user.schema.js';
import {
  AccountDeletionPolicy,
  type AccountDeletionAdapter,
} from '../auth/account/account-deletion.policy.js';
import { ProfilesRepository } from './profiles.repository.js';
import { AssetCleanupService } from './asset-cleanup.service.js';
@Injectable()
export class ProfileDeletionAdapter
  implements AccountDeletionAdapter, OnModuleInit, OnModuleDestroy
{
  private readonly assets = new WeakMap<IdentityUser, string[]>();
  private unregister?: () => void;
  constructor(
    @Inject(AccountDeletionPolicy)
    private readonly policy: AccountDeletionPolicy,
    @Inject(ProfilesRepository) private readonly profiles: ProfilesRepository,
    @Inject(AssetCleanupService) private readonly cleanup: AssetCleanupService,
  ) {}
  onModuleInit() {
    this.unregister = this.policy.register(this);
  }
  onModuleDestroy() {
    this.unregister?.();
  }
  async assertAllowed() {}
  async deleteOrAnonymize(identity: IdentityUser) {
    const saved = await this.profiles.get(identity.id);
    if (saved && saved.revision !== (identity.profileRevision ?? 0))
      throw apiError(409, 'DELETE_ACCOUNT_CHANGED');
    const keys = [
      ...(saved?.profile?.photo ? [saved.profile.photo.key] : []),
      ...(saved?.profile?.portfolio.flatMap((item) =>
        item.images.map((image) => image.key),
      ) ?? []),
    ];
    this.assets.set(identity, keys);
  }
  async afterDeleted(identity: IdentityUser) {
    return this.cleanup.remove(this.assets.get(identity) ?? []);
  }
}
