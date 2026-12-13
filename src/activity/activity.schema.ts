import { Schema } from 'mongoose';
export const ACTIVITY_TASK_MODEL = 'ActivityTask';
export const ACTIVITY_NOTIFICATION_MODEL = 'ActivityNotification';
export interface ActivityTask {
  validUntil?: Date;
  inAppOnly?: boolean;
  _id: string;
  userId: string;
  kind: string;
  projectId?: string;
  applicationId?: string;
  searchId?: string;
  generation?: number;
  message: { en: string; ar: string };
  link: string;
  email: boolean;
  preference: 'applicationEmails' | 'savedSearchEmails';
  createdAt: Date;
  leaseUntil: Date;
  leaseId?: string;
  attempts: number;
  done: boolean;
}
export const ActivityTaskSchema = new Schema<ActivityTask>({
  validUntil: Date,
  inAppOnly: Boolean,
  _id: String,
  userId: String,
  kind: String,
  projectId: String,
  applicationId: String,
  searchId: String,
  generation: Number,
  message: { en: String, ar: String },
  link: String,
  email: Boolean,
  preference: String,
  createdAt: { type: Date, default: Date.now },
  leaseUntil: { type: Date, default: () => new Date(0) },
  leaseId: String,
  attempts: { type: Number, default: 0 },
  done: { type: Boolean, default: false },
});
ActivityTaskSchema.index({ done: 1, leaseUntil: 1 });
export interface ActivityNotification {
  expiresAt?: Date;
  profileViewDayId?: string;
  _id: string;
  userId: string;
  kind: string;
  message: { en: string; ar: string };
  link: string;
  createdAt: Date;
  readAt?: Date;
}
export const ActivityNotificationSchema = new Schema<ActivityNotification>({
  expiresAt: Date,
  profileViewDayId: String,
  _id: String,
  userId: String,
  kind: String,
  message: { en: String, ar: String },
  link: String,
  createdAt: Date,
  readAt: Date,
});
ActivityNotificationSchema.index({ userId: 1, createdAt: -1, _id: 1 });
ActivityNotificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
ActivityNotificationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 90 * 86400 },
);
