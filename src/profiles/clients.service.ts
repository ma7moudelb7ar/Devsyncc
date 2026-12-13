import {
  HttpException,
  Inject,
  Injectable,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import { apiError, messages } from '../common/api-messages.js';
import {
  S3Service,
  type ImageFile,
  type UploadedFile,
} from '../storage/s3.service.js';
import { ProfileMediaService } from './profile-media.service.js';
import { AssetCleanupService } from './asset-cleanup.service.js';
import { AccountDeletionPolicy } from '../auth/account/account-deletion.policy.js';
import type { SaveClientInput } from './profile.schemas.js';

/** Canonical display names are resolved from User, never copied to domain rows. */
@Injectable()
export class ClientsService implements OnModuleInit {
  private assets = new WeakMap<IdentityUser, string[]>();
  constructor(
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Inject(S3Service) private s3: S3Service,
    @Inject(ProfileMediaService) private media: ProfileMediaService,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
    @Inject(AccountDeletionPolicy) private deletion: AccountDeletionPolicy,
  ) {}
  onModuleInit() {
    this.deletion.register({
      assertAllowed: async () => {},
      deleteOrAnonymize: async (user) => {
        if (user.role !== 'Client') return;
        const row = await this.row(user.id);
        if (row && (row.profileRevision ?? 0) !== (user.profileRevision ?? 0))
          throw apiError(409, 'DELETE_ACCOUNT_CHANGED');
        this.assets.set(
          user,
          row?.clientProfile?.photo ? [row.clientProfile.photo.key] : [],
        );
      },
      afterDeleted: async (user) =>
        this.cleanup.remove(this.assets.get(user) ?? []),
    });
  }
  private row(id: string) {
    if (!Types.ObjectId.isValid(id)) return Promise.resolve(null);
    return this.users
      .findOne({
        _id: id,
        role: UserRole.Client,
        accountType: 'User',
        status: UserStatus.Active,
      })
      .select('fullName clientProfile profileRevision profileVerified')
      .lean<(User & { _id: Types.ObjectId }) | null>()
      .exec();
  }
  private assertOwner(user: IdentityUser) {
    if (
      user.role !== 'Client' ||
      user.accountType !== 'User' ||
      user.status !== 'Active'
    )
      throw apiError(403, 'CLIENT_ONLY');
  }
  async displayName(id: string) {
    if (!Types.ObjectId.isValid(id)) return null;
    // Public attribution survives suspension; private details use the stricter query.
    const row = await this.users
      .findOne({ _id: id, role: UserRole.Client, accountType: 'User' })
      .select('fullName clientProfile profileVerified')
      .lean<(User & { _id: Types.ObjectId }) | null>()
      .exec();
    return row
      ? {
          id: String(row._id),
          displayName: row.clientProfile?.companyName || row.fullName,
          verified: Boolean(row.profileVerified),
        }
      : null;
  }
  async get(id: string) {
    const row = await this.row(id);
    if (!row) throw apiError(404, 'PAGE_UNAVAILABLE');
    const profile = row.clientProfile;
    return {
      profile: {
        id: String(row._id),
        verified: Boolean(row.profileVerified),
        fullName: row.fullName,
        displayName: profile?.companyName || row.fullName,
        companyName: profile?.companyName ?? '',
        about: profile?.about ?? '',
        country: profile?.country ?? '',
        website: profile?.website ?? '',
        ...(profile?.photo
          ? {
              photo: {
                url: await this.s3.getSignedDownloadUrl(profile.photo.key),
                size: profile.photo.size,
                contentType: profile.photo.contentType,
              },
            }
          : {}),
      },
    };
  }
  async mine(user: IdentityUser) {
    this.assertOwner(user);
    return this.get(user.id);
  }
  async save(user: IdentityUser, input: SaveClientInput, photo?: ImageFile) {
    this.assertOwner(user);
    const old = await this.row(user.id);
    if (!old) throw apiError(401, 'SESSION_INVALID');
    if (photo && input.removePhoto) throw apiError(400, 'INVALID_REQUEST');
    const prepared = await this.media.prepare(
      photo ? [photo] : [],
      'photo',
      'PROFILE_PHOTO_INVALID',
    );
    let uploaded: UploadedFile | undefined;
    try {
      if (prepared[0])
        uploaded = await this.s3.uploadImage(
          prepared[0],
          `clients/${user.id}/avatar`,
        );
      const result = await this.users
        .updateOne(
          {
            _id: user.id,
            role: UserRole.Client,
            accountType: 'User',
            status: UserStatus.Active,
            ...((old.profileRevision ?? 0) === 0
              ? {
                  $or: [
                    { profileRevision: 0 },
                    { profileRevision: { $exists: false } },
                  ],
                }
              : { profileRevision: old.profileRevision }),
          },
          {
            $set: {
              fullName: input.fullName,
              clientProfile: {
                companyName: input.companyName,
                about: input.about,
                country: input.country,
                website: input.website,
                updatedAt: new Date(),
                ...(!input.removePhoto && (uploaded || old.clientProfile?.photo)
                  ? {
                      photo: uploaded
                        ? {
                            key: uploaded.key,
                            size: uploaded.size,
                            contentType: uploaded.contentType,
                          }
                        : old.clientProfile!.photo,
                    }
                  : {}),
              },
            },
            $inc: { profileRevision: 1 },
          },
          { runValidators: true },
        )
        .exec();
      if (!result.modifiedCount) throw apiError(409, 'PROFILE_CHANGED');
    } catch (error) {
      if (uploaded) await this.cleanup.remove([uploaded.key]);
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'PROFILE_SAVE_FAILED');
    }
    const clean =
      old.clientProfile?.photo && (uploaded || input.removePhoto)
        ? await this.cleanup.remove([old.clientProfile.photo.key])
        : true;
    return {
      code: 'CLIENT_PROFILE_UPDATED',
      message: messages.CLIENT_PROFILE_UPDATED,
      ...(await this.get(user.id)),
      ...(!clean ? { cleanupPending: true } : {}),
    };
  }
}
