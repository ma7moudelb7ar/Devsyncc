import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  USER_MODEL,
  UserStatus,
  type PublicUser,
  type User,
  type IdentityUser,
  UserRole,
} from './user.schema.js';

export type PendingUserInput = Pick<
  User,
  | 'fullName'
  | 'email'
  | 'passwordHash'
  | 'role'
  | 'termsAcceptedAt'
  | 'verificationTokenHash'
  | 'verificationExpiresAt'
>;

@Injectable()
export class UsersRepository implements OnModuleInit {
  constructor(@InjectModel(USER_MODEL) private readonly users: Model<User>) {}

  async onModuleInit(): Promise<void> {
    // The unique email index must exist before accepting registrations.
    await this.users.init();
    // Backfill only missing fields from accounts created before US-02..09.
    await this.users
      .updateMany(
        {
          $or: [
            { provider: { $exists: false } },
            { authVersion: { $exists: false } },
            { accountType: { $exists: false } },
            { twoFactorEnabled: { $exists: false } },
          ],
        },
        [
          {
            $set: {
              provider: { $ifNull: ['$provider', 'password'] },
              authVersion: { $ifNull: ['$authVersion', 0] },
              accountType: { $ifNull: ['$accountType', 'User'] },
              twoFactorEnabled: { $ifNull: ['$twoFactorEnabled', false] },
            },
          },
        ],
        { updatePipeline: true },
      )
      .exec();
  }

  async existsByEmail(email: string): Promise<boolean> {
    return Boolean(await this.users.exists({ email }).exec());
  }

  async createPending(input: PendingUserInput): Promise<PublicUser> {
    const user = await this.users.create({
      ...input,
      status: UserStatus.PendingVerification,
    });
    return {
      id: user._id.toString(),
      fullName: user.fullName,
      email: user.email,
      role: user.role!,
      status: user.status,
    };
  }

  async activateByVerificationToken(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    // Matching and consuming the token in one write prevents concurrent reuse.
    const result = await this.users
      .updateOne(
        {
          verificationTokenHash: tokenHash,
          verificationExpiresAt: { $gt: now },
          status: UserStatus.PendingVerification,
        },
        {
          $set: { status: UserStatus.Active, emailVerifiedAt: now },
          $unset: { verificationTokenHash: '', verificationExpiresAt: '' },
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async isVerificationExpired(tokenHash: string, now: Date): Promise<boolean> {
    return Boolean(
      await this.users
        .exists({
          verificationTokenHash: tokenHash,
          verificationExpiresAt: { $lte: now },
          status: UserStatus.PendingVerification,
        })
        .exec(),
    );
  }

  private identity(
    user: import('mongoose').HydratedDocument<User> | null,
  ): IdentityUser | null {
    if (!user) return null;
    return {
      id: user._id.toString(),
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      status: user.status,
      provider: user.provider ?? 'password',
      accountType: user.accountType ?? 'User',
      passwordHash: user.passwordHash,
      googleSubject: user.googleSubject,
      authVersion: user.authVersion ?? 0,
      profileComplete: user.profileComplete ?? false,
      profileRevision: user.profileRevision ?? 0,
      twoFactorEnabled: user.twoFactorEnabled ?? false,
      termsAcceptedAt: user.termsAcceptedAt,
      suspension: user.suspension,
    };
  }

  async findIdentityByEmail(email: string): Promise<IdentityUser | null> {
    return this.identity(
      await this.users
        .findOne({ email })
        .select('+passwordHash +googleSubject +authVersion')
        .exec(),
    );
  }

  async findIdentityById(id: string): Promise<IdentityUser | null> {
    if (!/^[a-f0-9]{24}$/i.test(id)) return null;
    return this.identity(
      await this.users
        .findById(id)
        .select('+passwordHash +googleSubject +authVersion')
        .exec(),
    );
  }

  async findIdentityByGoogleSubject(
    googleSubject: string,
  ): Promise<IdentityUser | null> {
    return this.identity(
      await this.users
        .findOne({ googleSubject })
        .select('+passwordHash +googleSubject +authVersion')
        .exec(),
    );
  }

  async createGoogleIdentity(input: {
    subject: string;
    email: string;
    fullName: string;
  }): Promise<IdentityUser> {
    const user = await this.users.create({
      fullName: input.fullName,
      email: input.email,
      googleSubject: input.subject,
      provider: 'google',
      status: UserStatus.Active,
      emailVerifiedAt: new Date(),
    });
    return this.identity(user)!;
  }

  async linkPendingGoogleIdentity(
    id: string,
    subject: string,
    email: string,
  ): Promise<IdentityUser | null> {
    return this.identity(
      await this.users
        .findOneAndUpdate(
          {
            _id: id,
            email,
            status: UserStatus.PendingVerification,
            provider: 'password',
          },
          {
            $set: {
              googleSubject: subject,
              provider: 'google',
              status: UserStatus.Active,
              emailVerifiedAt: new Date(),
            },
            $inc: { authVersion: 1 },
            $unset: {
              passwordHash: '',
              verificationTokenHash: '',
              verificationExpiresAt: '',
              resetTokenHash: '',
              resetExpiresAt: '',
            },
          },
          { returnDocument: 'after' },
        )
        .select('+googleSubject +authVersion')
        .exec(),
    );
  }

  async completeGoogleRegistration(
    id: string,
    role: UserRole,
  ): Promise<IdentityUser | null> {
    // These immutable fields are only populated once, through this server-side write.
    return this.identity(
      await this.users
        .findOneAndUpdate(
          {
            _id: id,
            provider: 'google',
            status: UserStatus.Active,
            role: { $exists: false },
            termsAcceptedAt: { $exists: false },
          },
          { $set: { role, termsAcceptedAt: new Date() } },
          {
            returnDocument: 'after',
            overwriteImmutable: true,
            runValidators: true,
          },
        )
        .select('+googleSubject +authVersion')
        .exec(),
    );
  }

  async replaceVerificationToken(
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<boolean> {
    const result = await this.users
      .updateOne(
        {
          _id: id,
          status: UserStatus.PendingVerification,
          provider: 'password',
        },
        {
          $set: {
            verificationTokenHash: tokenHash,
            verificationExpiresAt: expiresAt,
          },
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async findPendingByVerificationTokenHash(
    tokenHash: string,
  ): Promise<IdentityUser | null> {
    // The current expired link still proves which email to resend to, without
    // asking the expired-link page to know or expose that address.
    return this.identity(
      await this.users
        .findOne({
          verificationTokenHash: tokenHash,
          status: UserStatus.PendingVerification,
          provider: 'password',
        })
        .select('+authVersion')
        .exec(),
    );
  }

  async replaceResetToken(
    id: string,
    expectedPasswordHash: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<boolean> {
    const result = await this.users
      .updateOne(
        {
          _id: id,
          passwordHash: expectedPasswordHash,
          status: { $in: [UserStatus.Active, UserStatus.PendingVerification] },
        },
        { $set: { resetTokenHash: tokenHash, resetExpiresAt: expiresAt } },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async findByResetToken(
    tokenHash: string,
    now: Date,
  ): Promise<IdentityUser | null> {
    return this.identity(
      await this.users
        .findOne({
          resetTokenHash: tokenHash,
          resetExpiresAt: { $gt: now },
          status: { $in: [UserStatus.Active, UserStatus.PendingVerification] },
          provider: 'password',
        })
        .select('+passwordHash +authVersion')
        .exec(),
    );
  }

  async consumeResetToken(
    tokenHash: string,
    now: Date,
    passwordHash: string,
  ): Promise<IdentityUser | null> {
    return this.identity(
      await this.users
        .findOneAndUpdate(
          {
            resetTokenHash: tokenHash,
            resetExpiresAt: { $gt: now },
            provider: 'password',
            status: {
              $in: [UserStatus.Active, UserStatus.PendingVerification],
            },
          },
          {
            $set: {
              passwordHash,
              status: UserStatus.Active,
              emailVerifiedAt: now,
            },
            $inc: { authVersion: 1 },
            $unset: {
              resetTokenHash: '',
              resetExpiresAt: '',
              verificationTokenHash: '',
              verificationExpiresAt: '',
            },
          },
          { returnDocument: 'after' },
        )
        .select('+passwordHash +authVersion')
        .exec(),
    );
  }

  async changePasswordIfCurrent(
    id: string,
    oldHash: string,
    passwordHash: string,
  ): Promise<boolean> {
    const result = await this.users
      .updateOne(
        {
          _id: id,
          passwordHash: oldHash,
          provider: 'password',
          status: { $in: [UserStatus.Active, UserStatus.Suspended] },
        },
        {
          $set: { passwordHash },
          $inc: { authVersion: 1 },
          $unset: { resetTokenHash: '', resetExpiresAt: '' },
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async deleteIdentityIfUnchanged(
    id: string,
    authVersion: number,
    profileRevision?: number,
  ): Promise<boolean> {
    const result = await this.users
      .deleteOne({
        _id: id,
        authVersion,
        $and: [
          {
            $or: [
              { 'teamLease.until': { $exists: false } },
              { 'teamLease.until': { $lte: new Date() } },
            ],
          },
        ],
        status: UserStatus.Active,
        accountType: 'User',
        ...(profileRevision === undefined
          ? {}
          : profileRevision === 0
            ? {
                $or: [
                  { profileRevision: 0 },
                  { profileRevision: { $exists: false } },
                ],
              }
            : { profileRevision }),
      })
      .exec();
    return result.deletedCount === 1;
  }
}
