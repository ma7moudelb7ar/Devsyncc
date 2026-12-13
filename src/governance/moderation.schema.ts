import { Schema } from 'mongoose';
import { z } from 'zod';
export const CASE_MODEL = 'ModerationCase',
  REPORT_MODEL = 'ContentReport';
export type CaseKind = 'Report' | 'Verification' | 'Dispute';
export interface DisputeInformationRequest {
  userId: string;
  question: string;
  requestedAt: Date;
  dueAt: Date;
  reply?: string;
  repliedAt?: Date;
  evidenceIds?: string[];
}
export interface DisputeInformationRound {
  id: string;
  adminId?: string;
  requestedAt: Date;
  dueAt: Date;
  closedAt: Date;
  outcome: 'Answered' | 'Expired';
  requests: DisputeInformationRequest[];
}
export interface ModerationCase {
  _id: string;
  kind: CaseKind;
  targetType: 'Developer' | 'Client' | 'Team' | 'Project' | 'Message';
  targetId: string;
  subjectUserId: string;
  projectId?: string;
  status:
    | 'Open'
    | 'Under Review'
    | 'Waiting For Information'
    | 'Resolved'
    | 'Cancelled';
  priority: 'Normal' | 'High';
  createdAt: Date;
  dueAt: Date;
  revision: number;
  adminId?: string;
  leaseUntil?: Date;
  snapshot: Record<string, unknown>;
  contentHash: string;
  reportCount: number;
  participantIds: string[];
  evidence: {
    id: string;
    key: string;
    filename: string;
    contentType: string;
  }[];
  decision?: {
    action: string;
    publicMessage?: string;
    internalNote: string;
    reason?: string;
    at: Date;
    adminId: string;
  };
  information?: DisputeInformationRequest[];
  informationRoundId?: string;
  informationRequestedBy?: string;
  informationHistory?: DisputeInformationRound[];
  evidenceExpiresAt?: Date;
  evidencePurgedAt?: Date;
}
const InformationRequestSchema = new Schema<DisputeInformationRequest>(
  {
    userId: String,
    question: String,
    requestedAt: Date,
    dueAt: Date,
    reply: String,
    repliedAt: Date,
    evidenceIds: { type: [String], default: [] },
  },
  { _id: false },
);
const InformationRoundSchema = new Schema<DisputeInformationRound>(
  {
    id: String,
    adminId: String,
    requestedAt: Date,
    dueAt: Date,
    closedAt: Date,
    outcome: { type: String, enum: ['Answered', 'Expired'] },
    requests: [InformationRequestSchema],
  },
  { _id: false },
);
export const ModerationCaseSchema = new Schema<ModerationCase>({
  _id: String,
  kind: String,
  targetType: String,
  targetId: String,
  subjectUserId: String,
  projectId: String,
  status: String,
  priority: String,
  createdAt: Date,
  dueAt: Date,
  revision: Number,
  adminId: String,
  leaseUntil: Date,
  snapshot: { type: Schema.Types.Mixed, select: false },
  contentHash: String,
  reportCount: Number,
  participantIds: [String],
  evidence: [
    {
      id: String,
      key: String,
      filename: String,
      contentType: String,
      _id: false,
    },
  ],
  decision: {
    action: String,
    publicMessage: String,
    internalNote: String,
    reason: String,
    at: Date,
    adminId: String,
  },
  information: [InformationRequestSchema],
  informationRoundId: String,
  informationRequestedBy: String,
  informationHistory: { type: [InformationRoundSchema], default: [] },
  evidenceExpiresAt: Date,
  evidencePurgedAt: Date,
});
ModerationCaseSchema.index({ kind: 1, status: 1, priority: 1, createdAt: 1 });
ModerationCaseSchema.index({ subjectUserId: 1, createdAt: -1 });
export interface ContentReport {
  _id: string;
  caseId: string;
  userId: string;
  targetType: string;
  targetId: string;
  reason: string;
  details?: string;
  contentHash: string;
  createdAt: Date;
}
export const ContentReportSchema = new Schema<ContentReport>({
  _id: String,
  caseId: String,
  userId: String,
  targetType: String,
  targetId: String,
  reason: String,
  details: String,
  contentHash: String,
  createdAt: Date,
});
ContentReportSchema.index(
  { userId: 1, targetType: 1, targetId: 1, contentHash: 1 },
  { unique: true },
);
ContentReportSchema.index({ caseId: 1, createdAt: 1 });
const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine(
      (value) => !/<[^>]*>|https?:\/\/|www\./i.test(value),
      'Plain text without links is required',
    );
export const reportInput = z
  .object({
    targetType: z.enum(['Developer', 'Client', 'Team', 'Project', 'Message']),
    targetId: z.string().min(1).max(100),
    reason: z.enum([
      'Spam',
      'Fake',
      'Scam',
      'Harassment',
      'Inappropriate',
      'Copyright',
      'Other',
    ]),
    details: z.string().trim().max(500).default(''),
  })
  .strict()
  .refine((value) => value.reason !== 'Other' || value.details.length >= 10, {
    path: ['details'],
    message: 'Other requires at least 10 characters',
  });
export const reportDecision = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    action: z.enum(['Dismiss', 'Warn', 'Remove', 'WarnAndRemove']),
    internalNote: text(10, 1000),
    publicMessage: text(10, 1000).optional(),
    rule: text(2, 100).optional(),
    fields: z
      .array(
        z.enum([
          'fullName',
          'headline',
          'about',
          'photo',
          'portfolio',
          'description',
          'files',
        ]),
      )
      .max(8)
      .optional(),
    portfolioItemId: z.uuid().optional(),
    confirm: z.literal(true),
  })
  .strict()
  .refine(
    (value) =>
      value.action === 'Dismiss' || Boolean(value.publicMessage && value.rule),
    'A public message and violated rule are required',
  );
export const verificationDecision = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    action: z.enum(['Approve', 'Reject']),
    reason: z
      .enum([
        'Document unclear',
        'Name mismatch',
        'Not accepted',
        'Incomplete',
        'Other',
      ])
      .optional(),
    note: text(0, 500).default(''),
    confirm: z.literal(true),
  })
  .strict()
  .refine(
    (value) =>
      value.action !== 'Reject' ||
      Boolean(
        value.reason && (value.reason !== 'Other' || value.note.length >= 10),
      ),
    'Rejection requires a reason; Other requires a note',
  );
export const disputeInput = z
  .object({
    reason: z.enum([
      'Missing delivery',
      'Does not match agreement',
      'No response',
      'Out-of-scope changes',
      'Other',
    ]),
    statement: z.string().trim().min(20).max(2000),
  })
  .strict();
export const disputeInformation = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    userIds: z.array(z.string()).min(1).max(11),
    question: text(10, 1000),
  })
  .strict();
export const disputeReply = z
  .object({
    reply: z.string().trim().min(1).max(2000),
    roundId: z.uuid().optional(),
  })
  .strict();
export const disputeDecision = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    action: z.enum(['Completed', 'Cancelled', 'Continue', 'Dismiss']),
    internalNote: text(20, 1000),
    publicMessage: text(20, 1000),
    confirm: z.literal(true),
  })
  .strict();
export function workingDeadline(start: Date, days: number) {
  const date = new Date(start);
  let remaining = days;
  while (remaining) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      weekday: 'short',
    }).format(date);
    if (!['Fri', 'Sat'].includes(weekday)) remaining--;
  }
  return date;
}
