import { Schema } from 'mongoose';
export const PROJECT_CATALOG_MODEL = 'ProjectCatalog';
export const PROJECT_CLEANUP_MODEL = 'ProjectDeletedAccountCleanup';
export const PROJECT_EVENT_MODEL = 'ProjectDomainEvent';
export const PROJECT_NOTIFICATION_MODEL = 'ProjectNotification';
export const PROJECT_UPLOAD_MODEL = 'ProjectReferenceUpload';
export interface ProjectUpload {
  _id: string;
  keys: string[];
  expiresAt: Date;
}
export const ProjectUploadSchema = new Schema<ProjectUpload>({
  _id: String,
  keys: [String],
  expiresAt: Date,
});
ProjectUploadSchema.index({ expiresAt: 1 });
export interface ProjectFile {
  id: string;
  key: string;
  filename: string;
  contentType: string;
  size: number;
}
export const ProjectFileSchema = new Schema<ProjectFile>(
  {
    id: String,
    key: String,
    filename: String,
    contentType: String,
    size: Number,
  },
  { _id: false },
);
export interface ProjectEvent {
  _id: string;
  projectId: string;
  ownerId: string;
  kind: 'edited' | 'closed';
  revision: number;
  title: string;
  outcome?: 'Completed' | 'Cancelled';
  reason?: string;
  teamId?: string;
  pendingRecipientIds: string[];
  hiredRecipientIds: string[];
  createdAt: Date;
  delivered: string[];
  leases?: Record<string, Date>;
}
export const ProjectEventSchema = new Schema<ProjectEvent>({
  _id: String,
  projectId: String,
  ownerId: String,
  kind: String,
  revision: Number,
  title: String,
  outcome: String,
  reason: String,
  teamId: String,
  pendingRecipientIds: [String],
  hiredRecipientIds: [String],
  createdAt: Date,
  delivered: { type: [String], default: [] },
  leases: { type: Schema.Types.Mixed, default: {} },
});
export interface ProjectNotification {
  expiresAt?: Date;
  _id: string;
  userId: string;
  projectId: string;
  kind: string;
  message: { en: string; ar: string };
  createdAt: Date;
  readAt?: Date;
}
export const ProjectNotificationSchema = new Schema<ProjectNotification>({
  expiresAt: Date,
  _id: String,
  userId: String,
  projectId: String,
  kind: String,
  message: { en: String, ar: String },
  createdAt: Date,
  readAt: Date,
});
ProjectNotificationSchema.index({ userId: 1, createdAt: -1 });
ProjectNotificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
ProjectNotificationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 90 * 86400 },
);
export const PROJECT_LIMITS = { drafts: 10, freePostings: 2 } as const;
export const ENGAGEMENT_TYPES = ['Individual', 'Team', 'Either'] as const;
export const PROJECT_DURATIONS = [
  'Less than 1 month',
  '1 to 3 months',
  '3 to 6 months',
  'More than 6 months',
] as const;
export interface Project {
  inDispute?: boolean;
  requestId?: string;
  normalizedSearch?: { primary: string; secondary: string };
  searchPrefixes?: string[];
  id: string;
  title: string;
  description: string;
  requiredSkills: string[];
  preferredSkills?: string[];
  minimumYearsOfExperience?: number;
  engagementType?: (typeof ENGAGEMENT_TYPES)[number];
  budget?: { min: number; max: number; currency: 'USD' | 'EGP' };
  estimatedDuration?: (typeof PROJECT_DURATIONS)[number];
  status: 'Draft' | 'Open' | 'In Progress' | 'Closed' | 'Removed';
  revision: number;
  createdAt: Date;
  updatedAt: Date;
  publishedAt?: Date;
  closedReason?: string;
  closedOutcome?: 'Completed' | 'Cancelled';
  closedAt?: Date;
  firstApplicationAt?: Date;
  assignedDeveloperId?: string;
  files?: ProjectFile[];
  // Written by later assignment/application stories, never by these request DTOs.
  assignedTeamId?: string;
  activeParticipantIds: string[];
  historicalParticipantIds: string[];
}
const ProjectSchema = new Schema<Project>(
  {
    inDispute: Boolean,
    requestId: String,
    normalizedSearch: { primary: String, secondary: String },
    searchPrefixes: { type: [String], default: undefined },
    id: { type: String, required: true },
    title: { type: String, required: true, minlength: 5, maxlength: 100 },
    description: { type: String, maxlength: 3000, default: '' },
    requiredSkills: {
      type: [String],
      default: [],
      validate: (v: string[]) => v.length <= 10,
    },
    engagementType: { type: String, enum: ENGAGEMENT_TYPES },
    preferredSkills: { type: [String], default: [] },
    minimumYearsOfExperience: { type: Number, min: 0, max: 50 },
    budget: {
      type: new Schema(
        {
          min: { type: Number, min: 0 },
          max: { type: Number, min: 0 },
          currency: { type: String, enum: ['USD', 'EGP'] },
        },
        { _id: false },
      ),
    },
    estimatedDuration: { type: String, enum: PROJECT_DURATIONS },
    status: {
      type: String,
      enum: ['Draft', 'Open', 'In Progress', 'Closed', 'Removed'],
      required: true,
    },
    revision: { type: Number, default: 0 },
    createdAt: Date,
    updatedAt: Date,
    publishedAt: Date,
    closedReason: String,
    closedOutcome: { type: String, enum: ['Completed', 'Cancelled'] },
    closedAt: Date,
    firstApplicationAt: Date,
    assignedDeveloperId: String,
    files: {
      type: [ProjectFileSchema],
      default: [],
      validate: (v: unknown[]) => v.length <= 5,
    },
    assignedTeamId: String,
    activeParticipantIds: { type: [String], default: [] },
    historicalParticipantIds: { type: [String], default: [] },
  },
  { _id: false },
);
/** Bounded owner aggregate: <=10 drafts and <=2 lifetime published projects.
 * Publication, quota and draft removal commit in one standalone-MongoDB write. */
export interface ProjectCatalog {
  _id: string;
  revision: number;
  publishedCount: number;
  ownerDeleted: boolean;
  projects: Project[];
  events: ProjectEvent[];
  cleanupTasks: { id: string; keys: string[] }[];
}
export const ProjectCatalogSchema = new Schema<ProjectCatalog>({
  _id: String,
  revision: { type: Number, default: 0 },
  publishedCount: {
    type: Number,
    default: 0,
    min: 0,
    max: 10,
  },
  ownerDeleted: { type: Boolean, default: false },
  events: { type: [ProjectEventSchema], default: [] },
  cleanupTasks: {
    type: [new Schema({ id: String, keys: [String] }, { _id: false })],
    default: [],
  },
  projects: {
    type: [ProjectSchema],
    default: [],
    validate: (v: Project[]) => v.length <= 60,
  },
});
ProjectCatalogSchema.index({ 'projects.id': 1 });
ProjectCatalogSchema.index({
  'projects.searchPrefixes': 1,
  'projects.status': 1,
});
ProjectCatalogSchema.index({
  'projects.status': 1,
  'projects.publishedAt': -1,
});
ProjectCatalogSchema.index({
  'projects.assignedTeamId': 1,
  'projects.status': 1,
});
ProjectCatalogSchema.index({
  'projects.historicalParticipantIds': 1,
  'projects.status': 1,
});
export interface ProjectCleanupJob {
  _id: string;
  createdAt: Date;
}
export const ProjectCleanupSchema = new Schema<ProjectCleanupJob>({
  _id: String,
  createdAt: { type: Date, default: Date.now },
});
