import { Schema } from 'mongoose';
import { namePrefixes } from '../search/search-normalization.js';
import {
  assetSchema,
  portfolioSchema,
  type ProfileAsset,
  type PortfolioItem,
} from '../profiles/profile.schema.js';
export const TEAM_DOMAIN_EVENT_MODEL = 'TeamDomainEvent';
export interface TeamDomainEvent {
  _id: string;
  teamId: string;
  kind:
    | 'member-departed'
    | 'leadership-transferred'
    | 'team-disbanded'
    | 'member-joined'
    | 'team-created';
  memberIds?: string[];
  memberId?: string;
  actorId: string;
  createdAt: Date;
  delivered: string[];
}
export const TeamDomainEventSchema = new Schema<TeamDomainEvent>({
  _id: String,
  teamId: String,
  kind: String,
  memberIds: { type: [String], default: undefined },
  memberId: String,
  actorId: String,
  createdAt: Date,
  delivered: { type: [String], default: [] },
});
export interface PendingTeamDomainEvent extends Omit<
  TeamDomainEvent,
  'delivered'
> {}
const DomainEventSchema = new Schema<PendingTeamDomainEvent>(
  {
    _id: String,
    teamId: String,
    kind: String,
    memberIds: { type: [String], default: undefined },
    memberId: String,
    actorId: String,
    createdAt: Date,
  },
  { _id: false },
);
export type MembershipEventKind =
  | 'member-removed'
  | 'member-left'
  | 'leadership-transferred'
  | 'team-disbanded';
export const TEAM_MODEL = 'Team';
export const INVITATION_ARCHIVE_MODEL = 'TeamInvitationArchive';
export const NOTIFICATION_MODEL = 'TeamNotification';
export const TEAM_DELETION_MODEL = 'TeamDeletedAccountCleanup';
export interface TeamDeletionJob {
  _id: string;
  createdAt: Date;
}
export const TeamDeletionSchema = new Schema<TeamDeletionJob>({
  _id: String,
  createdAt: { type: Date, default: Date.now },
});
export type InvitationStatus = 'Pending' | 'Accepted' | 'Declined' | 'Expired';
export interface Invitation {
  matchingExposureId?: string;
  matchingSignalRecorded?: boolean;
  id: string;
  teamId: string;
  recipientId: string;
  senderId: string;
  message: string;
  status: InvitationStatus;
  createdAt: Date;
  expiresAt: Date;
  respondedAt?: Date;
}
export interface TeamEvent {
  actorId?: string;
  id: string;
  recipientId: string;
  invitationId?: string;
  kind:
    'invited' | 'accepted' | 'declined' | 'team-inactive' | MembershipEventKind;
  message?: { en: string; ar: string };
  mailKind?: 'removed' | 'leadership' | 'disbanded';
  actorName?: string;
  teamName?: string;
  createdAt: Date;
  leaseUntil: Date;
  attempts: number;
}
export interface Team {
  live: boolean;
  disbandedAt?: Date;
  portfolio: PortfolioItem[];
  runningProjectIds: string[];
  domainEvents: PendingTeamDomainEvent[];
  cleanupTasks: { id: string; keys: string[] }[];
  _id: string;
  name: string;
  normalizedName: string;
  normalizedSearch?: { primary: string; secondary: string };
  searchPrefixes?: string[];
  description: string;
  logo?: ProfileAsset;
  leaderId: string;
  leadSlot: number;
  members: string[];
  skills: string[];
  status: 'Active' | 'Inactive' | 'Disbanded';
  appearInRecommendations: boolean;
  revision: number;
  invitations: Invitation[];
  events: TeamEvent[];
  createdAt: Date;
  updatedAt: Date;
  contentUpdatedAt?: Date;
}
const invitationFields = {
  matchingExposureId: String,
  matchingSignalRecorded: Boolean,
  id: { type: String, required: true },
  teamId: { type: String, required: true },
  recipientId: { type: String, required: true },
  senderId: { type: String, required: true },
  message: { type: String, maxlength: 300, default: '' },
  status: {
    type: String,
    enum: ['Pending', 'Accepted', 'Declined', 'Expired'],
    required: true,
  },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  respondedAt: Date,
};
const InvitationSchema = new Schema<Invitation>(invitationFields, {
  _id: false,
});
export const InvitationArchiveSchema = new Schema<Invitation & { _id: string }>(
  { _id: String, ...invitationFields },
);
InvitationArchiveSchema.index({
  teamId: 1,
  recipientId: 1,
  status: 1,
  respondedAt: -1,
});
InvitationArchiveSchema.index({ recipientId: 1, createdAt: -1 });
const EventSchema = new Schema<TeamEvent>(
  {
    actorId: String,
    id: String,
    recipientId: String,
    invitationId: String,
    kind: {
      type: String,
      enum: [
        'invited',
        'accepted',
        'declined',
        'member-removed',
        'member-left',
        'leadership-transferred',
        'team-disbanded',
      ],
    },
    message: { en: String, ar: String },
    mailKind: { type: String, enum: ['removed', 'leadership', 'disbanded'] },
    actorName: String,
    teamName: String,
    createdAt: Date,
    leaseUntil: Date,
    attempts: { type: Number, default: 0 },
  },
  { _id: false },
);
export const TeamSchema = new Schema<Team>(
  {
    live: { type: Boolean, default: true, index: true },
    contentUpdatedAt: Date,
    disbandedAt: Date,
    portfolio: {
      type: [portfolioSchema],
      default: [],
      validate: (v: unknown[]) => v.length <= 20,
    },
    runningProjectIds: { type: [String], default: [] },
    domainEvents: { type: [DomainEventSchema], default: [] },
    cleanupTasks: {
      type: [new Schema({ id: String, keys: [String] }, { _id: false })],
      default: [],
    },
    _id: String,
    name: { type: String, required: true, minlength: 3, maxlength: 60 },
    normalizedName: { type: String, required: true },
    normalizedSearch: { primary: String, secondary: String },
    searchPrefixes: { type: [String], default: undefined },
    description: { type: String, maxlength: 1000, default: '' },
    logo: { type: assetSchema },
    leaderId: { type: String, required: true },
    leadSlot: { type: Number, required: true, min: 0, max: 9 },
    members: {
      type: [String],
      validate: (v: string[]) => v.length <= 50,
    },
    skills: [String],
    status: {
      type: String,
      enum: ['Active', 'Inactive', 'Disbanded'],
      required: true,
    },
    appearInRecommendations: { type: Boolean, default: true },
    revision: { type: Number, default: 0 },
    invitations: { type: [InvitationSchema], default: [] },
    events: { type: [EventSchema], default: [] },
  },
  { timestamps: true },
);
TeamSchema.index(
  { normalizedName: 1 },
  {
    unique: true,
    partialFilterExpression: { live: true },
    name: 'team_live_name_unique',
  },
);
TeamSchema.index(
  { leaderId: 1, leadSlot: 1 },
  {
    unique: true,
    partialFilterExpression: { live: true },
    name: 'team_live_lead_slot_unique',
  },
);
TeamSchema.index({ members: 1 });
TeamSchema.index({ 'invitations.id': 1 });
TeamSchema.index({ 'invitations.recipientId': 1 });
TeamSchema.index({ 'events.leaseUntil': 1 });
TeamSchema.index({ live: 1, status: 1, searchPrefixes: 1 });
// Public recency must not change when the private outbox merely acknowledges delivery.
TeamSchema.pre(['updateOne', 'findOneAndUpdate'], function () {
  const update = this.getUpdate();
  if (!update || Array.isArray(update)) return;
  if (typeof update.$set?.name === 'string')
    update.$set.searchPrefixes = namePrefixes(update.$set.name);
  const publicFields = new Set([
    'name',
    'description',
    'logo',
    'members',
    'skills',
    'status',
    'leaderId',
    'portfolio',
  ]);
  const changed = ['$set', '$unset', '$push', '$pull', '$addToSet'].some(
    (operator) =>
      Object.keys(update[operator] ?? {}).some((key) =>
        publicFields.has(key.split('.')[0]),
      ),
  );
  if (changed) update.$set = { ...update.$set, contentUpdatedAt: new Date() };
});
TeamSchema.pre('save', function () {
  this.searchPrefixes = namePrefixes(this.name);
});
export interface TeamNotification {
  expiresAt?: Date;
  _id: string;
  userId: string;
  teamId: string;
  invitationId?: string;
  message?: { en: string; ar: string };
  kind: TeamEvent['kind'];
  createdAt: Date;
  readAt?: Date;
}
export const TeamNotificationSchema = new Schema<TeamNotification>({
  expiresAt: Date,
  _id: String,
  userId: String,
  teamId: String,
  invitationId: String,
  message: { en: String, ar: String },
  kind: String,
  createdAt: Date,
  readAt: Date,
});
TeamNotificationSchema.index({ userId: 1, createdAt: -1 });
TeamNotificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
TeamNotificationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 90 * 86400 },
);
