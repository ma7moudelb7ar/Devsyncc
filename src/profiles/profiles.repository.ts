import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  normalizeSearch,
  namePrefixes,
} from '../search/search-normalization.js';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
} from '../users/user.schema.js';
import type {
  DeveloperProfile,
  ProfileAsset,
  PortfolioItem,
  Availability,
} from './profile.schema.js';
import type { SaveProfileInput } from './profile.schemas.js';
export interface ProfileSnapshot {
  complete?: boolean;
  id: string;
  fullName: string;
  profile?: DeveloperProfile;
  revision: number;
  verified?: boolean;
}
@Injectable()
export class ProfilesRepository {
  constructor(@InjectModel(USER_MODEL) private readonly users: Model<User>) {}
  private eligible(id?: string) {
    return {
      ...(id ? { _id: id } : {}),
      role: UserRole.Developer,
      accountType: 'User' as const,
      status: UserStatus.Active,
    };
  }
  private snapshot(
    user: Pick<
      User,
      'fullName' | 'developerProfile' | 'profileRevision' | 'developerVerified'
    > & {
      _id: unknown;
      profileComplete?: boolean;
    },
  ): ProfileSnapshot {
    return {
      id: String(user._id),
      fullName: user.fullName,
      profile: user.developerProfile,
      revision: user.profileRevision ?? 0,
      verified: Boolean(user.developerVerified),
      complete: user.profileComplete,
    };
  }
  async get(id: string): Promise<ProfileSnapshot | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const user = await this.users
      .findOne(this.eligible(id))
      .select(
        'fullName developerProfile profileRevision developerVerified profileComplete',
      )
      .lean<
        | (Pick<
            User,
            | 'fullName'
            | 'developerProfile'
            | 'profileRevision'
            | 'developerVerified'
          > & {
            _id: Types.ObjectId;
          })
        | null
      >()
      .exec();
    return user ? this.snapshot(user) : null;
  }
  async save(
    id: string,
    input: SaveProfileInput,
    previous: ProfileSnapshot,
    photo?: ProfileAsset,
  ) {
    const now = new Date();
    const fields: Record<string, unknown> = {
      fullName: input.fullName,
      searchPrefixes: namePrefixes(input.fullName),
      'normalizedSearch.primary': normalizeSearch(input.fullName),
      'normalizedSearch.secondary': normalizeSearch(
        input.headline + ' ' + (input.about ?? ''),
      ),
      profileComplete: true,
      'developerProfile.headline': input.headline,
      'developerProfile.about': input.about,
      'developerProfile.skills': input.skills,
      'developerProfile.yearsOfExperience': input.yearsOfExperience,
      'developerProfile.country': input.country,
      'developerProfile.links': input.links,
      'developerProfile.appearInRecommendations':
        input.appearInRecommendations ??
        previous.profile?.appearInRecommendations ??
        true,
      'developerProfile.updatedAt': now,
    };
    if (!previous.profile)
      Object.assign(fields, {
        'developerProfile.createdAt': now,
        'developerProfile.availability': 'Available',
        'developerProfile.portfolio': [],
      });
    if (photo) fields['developerProfile.photo'] = photo;
    const user = await this.users
      .findOneAndUpdate(
        { ...this.eligible(id), ...this.revisionFilter(previous.revision) },
        {
          $set: fields,
          $inc: { profileRevision: 1 },
          ...(input.removePhoto
            ? { $unset: { 'developerProfile.photo': '' } }
            : {}),
        },
        { returnDocument: 'after', runValidators: true },
      )
      .select('fullName developerProfile profileRevision developerVerified')
      .lean<
        | (Pick<User, 'fullName' | 'developerProfile' | 'profileRevision'> & {
            _id: Types.ObjectId;
          })
        | null
      >()
      .exec();
    return user ? this.snapshot(user) : null;
  }
  private revisionFilter(revision: number) {
    return revision === 0
      ? {
          $or: [
            { profileRevision: 0 },
            { profileRevision: { $exists: false } },
          ],
        }
      : { profileRevision: revision };
  }
  async availability(id: string, availability: Availability) {
    const user = await this.users
      .findOneAndUpdate(
        {
          ...this.eligible(id),
          developerProfile: { $exists: true },
          profileComplete: true,
        },
        {
          $set: {
            'developerProfile.availability': availability,
            'developerProfile.updatedAt': new Date(),
          },
          $inc: { profileRevision: 1 },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .select('fullName developerProfile profileRevision developerVerified')
      .lean<
        | (Pick<User, 'fullName' | 'developerProfile' | 'profileRevision'> & {
            _id: Types.ObjectId;
          })
        | null
      >()
      .exec();
    return user ? this.snapshot(user) : null;
  }
  async addPortfolio(id: string, item: PortfolioItem) {
    const user = await this.users
      .findOneAndUpdate(
        {
          ...this.eligible(id),
          profileComplete: true,
          developerProfile: { $exists: true },
          $expr: {
            $lt: [
              { $size: { $ifNull: ['$developerProfile.portfolio', []] } },
              20,
            ],
          },
        },
        {
          $push: {
            'developerProfile.portfolio': { $each: [item], $position: 0 },
          },
          $set: { 'developerProfile.updatedAt': new Date() },
          $inc: { profileRevision: 1 },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .select('fullName developerProfile profileRevision developerVerified')
      .lean<
        | (Pick<User, 'fullName' | 'developerProfile' | 'profileRevision'> & {
            _id: Types.ObjectId;
          })
        | null
      >()
      .exec();
    return user ? this.snapshot(user) : null;
  }
  async replacePortfolio(id: string, item: PortfolioItem, revision: number) {
    const result = await this.users
      .updateOne(
        {
          ...this.eligible(id),
          ...this.revisionFilter(revision),
          'developerProfile.portfolio.id': item.id,
        },
        {
          $set: {
            'developerProfile.portfolio.$': item,
            'developerProfile.updatedAt': new Date(),
          },
          $inc: { profileRevision: 1 },
        },
        { runValidators: true },
      )
      .exec();
    return result.modifiedCount === 1;
  }
  async removePortfolio(id: string, itemId: string, revision: number) {
    const result = await this.users
      .updateOne(
        {
          ...this.eligible(id),
          ...this.revisionFilter(revision),
          'developerProfile.portfolio.id': itemId,
        },
        {
          $pull: { 'developerProfile.portfolio': { id: itemId } },
          $set: { 'developerProfile.updatedAt': new Date() },
          $inc: { profileRevision: 1 },
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }
  /** Re-read live settings when opening cached/ranked IDs; no stale opt-outs. */
  async candidates(
    ids: readonly string[],
    options: { recommendations?: boolean; availability?: Availability } = {},
  ) {
    const requested = [...new Set(ids.map((id) => id.toLowerCase()))];
    const safeIds = requested.filter((id) => Types.ObjectId.isValid(id));
    const rows = await this.users
      .find({
        ...this.eligible(),
        _id: { $in: safeIds },
        profileComplete: true,
        ...(options.recommendations
          ? {
              'developerProfile.appearInRecommendations': true,
              'developerProfile.availability': { $ne: 'Not Available' },
            }
          : options.availability
            ? { 'developerProfile.availability': options.availability }
            : {}),
      })
      .select('fullName developerProfile profileRevision developerVerified')
      .lean<
        (Pick<User, 'fullName' | 'developerProfile' | 'profileRevision'> & {
          _id: Types.ObjectId;
        })[]
      >()
      .exec();
    const snapshots = new Map(
      rows.map((row) => [String(row._id), this.snapshot(row)]),
    );
    return requested.flatMap((id) =>
      snapshots.has(id) ? [snapshots.get(id)!] : [],
    );
  }
}
