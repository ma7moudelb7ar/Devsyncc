import { Schema } from 'mongoose';
import { z } from 'zod';

export const SETTING_DEFINITIONS = {
  teamMaxMembers: { group: 'Teams', default: 10, min: 3, max: 50 },
  teamMinActiveMembers: { group: 'Teams', default: 2, min: 2, max: 5 },
  teamsLed: { group: 'Teams', default: 3, min: 1, max: 10 },
  projectDrafts: { group: 'Projects', default: 10, min: 1, max: 50 },
  developerRunningProjects: { group: 'Projects', default: 3, min: 1, max: 10 },
  freePostings: { group: 'Projects', default: 2, min: 0, max: 10 },
  savedSearches: { group: 'Projects', default: 10, min: 1, max: 50 },
  projectFiles: { group: 'Projects', default: 5, min: 1, max: 10 },
  projectFileMiB: { group: 'Projects', default: 10, min: 1, max: 10 },
  individualPendingApplications: {
    group: 'Applications',
    default: 5,
    min: 1,
    max: 20,
  },
  teamPendingApplications: {
    group: 'Applications',
    default: 3,
    min: 1,
    max: 20,
  },
  projectPendingInvitations: {
    group: 'Applications',
    default: 10,
    min: 1,
    max: 50,
  },
  invitationDays: { group: 'Applications', default: 14, min: 1, max: 30 },
  chatMessagesPerMinute: { group: 'Messaging', default: 20, min: 1, max: 120 },
  chatFiles: { group: 'Messaging', default: 5, min: 1, max: 10 },
  chatFileMiB: { group: 'Messaging', default: 10, min: 1, max: 10 },
  notificationEmailsPerDay: {
    group: 'Notifications',
    default: 20,
    min: 1,
    max: 100,
  },
  notificationRetentionDays: {
    group: 'Notifications',
    default: 90,
    min: 30,
    max: 90,
  },
  reportsPerDay: { group: 'Moderation', default: 10, min: 1, max: 50 },
  verificationWorkingDays: { group: 'Moderation', default: 3, min: 1, max: 30 },
  priorityReportHours: { group: 'Moderation', default: 24, min: 1, max: 168 },
  disputeWorkingDays: { group: 'Moderation', default: 5, min: 1, max: 30 },
} as const;
export type SettingKey = keyof typeof SETTING_DEFINITIONS;
export type BusinessLimits = Record<SettingKey, number>;
export function defaultLimits(): BusinessLimits {
  return Object.fromEntries(
    Object.entries(SETTING_DEFINITIONS).map(([key, value]) => [
      key,
      value.default,
    ]),
  ) as BusinessLimits;
}
export const plainReason = z
  .string()
  .trim()
  .min(10)
  .max(500)
  .refine(
    (value) => !/<[^>]*>|https?:\/\/|www\./i.test(value),
    'Plain text without links is required',
  );
export const settingValue = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value.replace(/[٠-٩۰-۹]/g, (digit) =>
          String(
            '٠١٢٣٤٥٦٧٨٩'.includes(digit)
              ? '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)
              : '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit),
          ),
        )
      : value,
  z.union([z.number().int(), z.string().regex(/^\d+$/).transform(Number)]),
);
export const settingChange = z
  .object({
    value: settingValue,
    reason: plainReason,
    expectedVersion: z.number().int().nonnegative(),
    confirm: z.literal(true),
  })
  .strict();
export const settingPreview = z.object({ value: settingValue }).strict();
export const settingRestore = settingChange.omit({ value: true });
export interface SettingsState {
  _id: string;
  version: number;
  values: BusinessLimits;
  changes: Record<
    string,
    { at: Date; adminId: string; adminName?: string; version?: number }
  >;
  fence: number;
}
export const SETTINGS_MODEL = 'BusinessSettings';
export const SettingsSchema = new Schema<SettingsState>(
  {
    _id: String,
    version: Number,
    values: Schema.Types.Mixed,
    changes: Schema.Types.Mixed,
    fence: { type: Number, default: 0 },
  },
  { minimize: false },
);
export interface AuditEntry {
  _id: string;
  actorId: string;
  action: string;
  targetId: string;
  at: Date;
  detail: Record<string, unknown>;
}
export const AUDIT_MODEL = 'AdministrationAudit';
export const AuditSchema = new Schema<AuditEntry>({
  _id: String,
  actorId: String,
  action: String,
  targetId: String,
  at: Date,
  detail: Schema.Types.Mixed,
});
AuditSchema.index({ targetId: 1, at: -1 });
AuditSchema.index({ actorId: 1, at: -1 });
