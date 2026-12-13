import { Schema } from 'mongoose';
import { namePrefixes } from '../search/search-normalization.js';
import {
  DeveloperProfileSchema,
  type DeveloperProfile,
  assetSchema,
  type ProfileAsset,
} from '../profiles/profile.schema.js';

export enum UserRole {
  Developer = 'Developer',
  Client = 'Client',
}

export enum UserStatus {
  PendingVerification = 'Pending Verification',
  Active = 'Active',
  Suspended = 'Suspended',
}

export interface ClientProfile {
  companyName: string;
  about: string;
  country: string;
  website: string;
  photo?: ProfileAsset;
  updatedAt: Date;
}
const ClientProfileSchema = new Schema<ClientProfile>(
  {
    companyName: { type: String, maxlength: 100 },
    about: { type: String, maxlength: 1000 },
    country: String,
    website: String,
    photo: { type: assetSchema },
    updatedAt: Date,
  },
  { _id: false },
);
export interface User {
  clientProfile?: ClientProfile;
  developerVerified?: boolean;
  profileVerified?: boolean;
  teamInvitationEmails?: boolean;
  teamMembershipEmails?: boolean;
  projectUpdateEmails?: boolean;
  applicationEmails?: boolean;
  savedSearchEmails?: boolean;
  directInvitationEmails?: boolean;
  notificationSettings?: {
    language?: 'ar' | 'en';
    timeZone?: string;
    push?: Partial<
      Record<
        | 'messages'
        | 'applications'
        | 'invitations'
        | 'teams'
        | 'projects'
        | 'savedSearches',
        boolean
      >
    >;
    profileViews?: boolean;
    showMessagePreview?: boolean;
    quietHours?: { enabled: boolean; start: string; end: string };
  };
  teamLease?: { id: string; until: Date };
  developerProfile?: DeveloperProfile;
  profileComplete?: boolean;
  profileRevision?: number;
  normalizedSearch?: { primary: string; secondary: string };
  searchPrefixes?: string[];
  fullName: string;
  email: string;
  passwordHash?: string;
  role?: UserRole;
  provider: 'password' | 'google';
  accountType: 'User' | 'Admin';
  googleSubject?: string;
  authVersion: number;
  twoFactorEnabled: boolean;
  status: UserStatus;
  termsAcceptedAt?: Date;
  verificationTokenHash?: string;
  verificationExpiresAt?: Date;
  emailVerifiedAt?: Date;
  resetTokenHash?: string;
  resetExpiresAt?: Date;
  suspension?: {
    id?: string;
    reason?: string;
    message?: string;
    endsAt?: Date;
    startedAt?: Date;
    previousStatus?: UserStatus;
    adminId?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

export interface IdentityUser {
  profileComplete?: boolean;
  profileRevision?: number;
  id: string;
  fullName: string;
  email: string;
  role?: UserRole;
  status: UserStatus;
  provider: 'password' | 'google';
  accountType: 'User' | 'Admin';
  passwordHash?: string;
  googleSubject?: string;
  authVersion: number;
  twoFactorEnabled: boolean;
  termsAcceptedAt?: Date;
  suspension?: User['suspension'];
}

export interface PublicUser {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  status: UserStatus;
}

export const USER_MODEL = 'User';

export const UserSchema = new Schema<User>(
  {
    clientProfile: { type: ClientProfileSchema, select: false },
    developerVerified: { type: Boolean, default: false },
    profileVerified: { type: Boolean, default: false },
    teamInvitationEmails: { type: Boolean, default: true, select: false },
    teamMembershipEmails: { type: Boolean, default: true, select: false },
    projectUpdateEmails: { type: Boolean, default: true, select: false },
    applicationEmails: { type: Boolean, default: true, select: false },
    savedSearchEmails: { type: Boolean, default: true, select: false },
    directInvitationEmails: { type: Boolean, select: false },
    notificationSettings: { type: Schema.Types.Mixed, select: false },
    teamLease: { id: String, until: Date },
    developerProfile: {
      type: DeveloperProfileSchema,
      default: undefined,
      select: false,
    },
    profileComplete: { type: Boolean, default: false },
    profileRevision: { type: Number, default: 0 },
    normalizedSearch: {
      primary: { type: String, select: false },
      secondary: { type: String, select: false },
    },
    searchPrefixes: { type: [String], select: false, default: undefined },
    fullName: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      unique: true,
    },
    passwordHash: {
      type: String,
      required(this: User) {
        return this.provider !== 'google';
      },
      select: false,
    },
    provider: {
      type: String,
      enum: ['password', 'google'],
      default: 'password',
      required: true,
    },
    accountType: {
      type: String,
      enum: ['User', 'Admin'],
      default: 'User',
      immutable: true,
    },
    googleSubject: { type: String, select: false },
    authVersion: { type: Number, default: 0, select: false },
    twoFactorEnabled: { type: Boolean, default: false },
    role: {
      type: String,
      enum: Object.values(UserRole),
      required(this: User) {
        return this.provider !== 'google' || Boolean(this.termsAcceptedAt);
      },
      immutable: true,
    },
    status: {
      type: String,
      enum: Object.values(UserStatus),
      default: UserStatus.PendingVerification,
      required: true,
    },
    termsAcceptedAt: {
      type: Date,
      required(this: User) {
        return this.provider !== 'google';
      },
      immutable: true,
    },
    verificationTokenHash: { type: String, select: false, index: true },
    verificationExpiresAt: { type: Date, select: false },
    emailVerifiedAt: { type: Date },
    resetTokenHash: { type: String, select: false, index: true },
    resetExpiresAt: { type: Date, select: false },
    suspension: {
      id: String,
      reason: String,
      message: String,
      endsAt: Date,
      startedAt: Date,
      previousStatus: String,
      adminId: String,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_document, result) {
        const publicResult: Partial<typeof result> = { ...result };
        delete publicResult.passwordHash;
        delete publicResult.normalizedSearch;
        delete publicResult.searchPrefixes;
        delete publicResult.projectUpdateEmails;
        delete publicResult.applicationEmails;
        delete publicResult.savedSearchEmails;
        delete publicResult.directInvitationEmails;
        delete publicResult.notificationSettings;
        delete publicResult.verificationTokenHash;
        delete publicResult.verificationExpiresAt;
        delete publicResult.resetTokenHash;
        delete publicResult.resetExpiresAt;
        delete publicResult.googleSubject;
        delete publicResult.authVersion;
        delete publicResult.developerProfile;
        delete publicResult.clientProfile;
        delete publicResult.teamLease;
        delete publicResult.teamInvitationEmails;
        delete publicResult.teamMembershipEmails;
        delete publicResult.profileRevision;
        return publicResult;
      },
    },
  },
);

UserSchema.index({ googleSubject: 1 }, { unique: true, sparse: true });
UserSchema.pre('save', function () {
  this.searchPrefixes = namePrefixes(this.fullName);
});
UserSchema.pre(['updateOne', 'findOneAndUpdate'], function () {
  const update = this.getUpdate();
  if (
    update &&
    !Array.isArray(update) &&
    typeof update.$set?.fullName === 'string'
  )
    update.$set.searchPrefixes = namePrefixes(update.$set.fullName);
});
