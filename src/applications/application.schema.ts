import { Schema } from 'mongoose';
export const APPLICATION_MODEL = 'Application';
export const CONVERSATION_MODEL = 'ProjectConversation';
export const APPLICATION_CLEANUP_MODEL = 'ApplicationDeletedAccountCleanup';
export interface ApplicationCleanup {
  _id: string;
  createdAt: Date;
}
export const ApplicationCleanupSchema = new Schema<ApplicationCleanup>({
  _id: String,
  createdAt: Date,
});
export const APPLICATION_STATUSES = [
  'Pending',
  'Accepted',
  'Rejected',
  'Withdrawn',
  'Project Closed',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export interface Application {
  matchingExposureId?: string;
  _id: string;
  projectId: string;
  projectRevisionAtSubmission: number;
  ownerId: string;
  type: 'Individual' | 'Team';
  actorKey: string;
  developerId?: string;
  teamId?: string;
  submittedBy: string;
  participantIds: string[];
  originalParticipantIds: string[];
  coverMessage: string;
  proposedBudget?: { amount: number; currency: 'USD' | 'EGP' };
  estimatedDuration?: string;
  status: ApplicationStatus;
  history: { status: ApplicationStatus; at: Date; reason?: string }[];
  reason?: string;
  acceptedMessage?: string;
  conversationId?: string;
  createdAt: Date;
  statusChangedAt: Date;
  seenAt?: Date;
  revision: number;
}
export const ApplicationSchema = new Schema<Application>({
  matchingExposureId: String,
  _id: String,
  projectId: { type: String, required: true },
  projectRevisionAtSubmission: Number,
  ownerId: String,
  type: { type: String, enum: ['Individual', 'Team'] },
  actorKey: String,
  developerId: String,
  teamId: String,
  submittedBy: String,
  participantIds: [String],
  originalParticipantIds: [String],
  coverMessage: String,
  proposedBudget: {
    type: new Schema({ amount: Number, currency: String }, { _id: false }),
  },
  estimatedDuration: String,
  status: { type: String, enum: APPLICATION_STATUSES },
  history: {
    type: [
      new Schema({ status: String, at: Date, reason: String }, { _id: false }),
    ],
    default: [],
  },
  reason: String,
  acceptedMessage: String,
  conversationId: String,
  createdAt: Date,
  statusChangedAt: Date,
  seenAt: Date,
  revision: { type: Number, default: 0 },
});
ApplicationSchema.index(
  { projectId: 1, actorKey: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['Pending', 'Accepted'] } },
    name: 'application_active_actor_unique',
  },
);
ApplicationSchema.index({ developerId: 1, status: 1 });
ApplicationSchema.index({ teamId: 1, status: 1 });
ApplicationSchema.index({ projectId: 1, createdAt: -1 });
ApplicationSchema.index({ participantIds: 1, status: 1 });
export interface ProjectConversation {
  _id: string;
  projectId: string;
  applicationId?: string;
  invitationId?: string;
  teamId?: string;
  clientId: string;
  participantIds: string[];
  originalParticipantIds: string[];
  readOnly: boolean;
  createdAt: Date;
  firstMessage?: { senderId: string; text: string; createdAt: Date };
}
export const ProjectConversationSchema = new Schema<ProjectConversation>(
  {
    _id: String,
    projectId: { type: String, unique: true },
    applicationId: { type: String, unique: true, sparse: true },
    invitationId: { type: String, unique: true, sparse: true },
    teamId: String,
    clientId: String,
    participantIds: [String],
    originalParticipantIds: [String],
    readOnly: { type: Boolean, default: false },
    createdAt: Date,
    firstMessage: {
      type: new Schema(
        { senderId: String, text: String, createdAt: Date },
        { _id: false },
      ),
    },
  },
  { autoIndex: false },
);
