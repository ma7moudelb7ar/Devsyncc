import { Schema } from 'mongoose';
import { z } from 'zod';
export const DIRECT_MODEL = 'ProjectDirectInvitation';
export const directStatuses = [
  'Pending',
  'Accepted',
  'Declined',
  'Expired',
] as const;
export interface DirectInvitation {
  matchingExposureId?: string;
  _id: string;
  projectId: string;
  ownerId: string;
  type: 'Individual' | 'Team';
  targetId: string;
  actorKey: string;
  message: string;
  proposedBudget?: { amount: number; currency: 'USD' | 'EGP' };
  estimatedDuration?: { value: number; unit: 'days' | 'weeks' };
  status: (typeof directStatuses)[number];
  createdAt: Date;
  expiresAt: Date;
  respondedAt?: Date;
  reason?: string;
  conversationId?: string;
  revision: number;
}
export const DirectInvitationSchema = new Schema<DirectInvitation>({
  matchingExposureId: String,
  _id: String,
  projectId: String,
  ownerId: String,
  type: String,
  targetId: String,
  actorKey: String,
  message: String,
  proposedBudget: {
    type: new Schema({ amount: Number, currency: String }, { _id: false }),
  },
  estimatedDuration: {
    type: new Schema({ value: Number, unit: String }, { _id: false }),
  },
  status: { type: String, enum: directStatuses },
  createdAt: Date,
  expiresAt: Date,
  respondedAt: Date,
  reason: String,
  conversationId: String,
  revision: { type: Number, default: 0 },
});
DirectInvitationSchema.index(
  { projectId: 1, actorKey: 1 },
  { unique: true, partialFilterExpression: { status: 'Pending' } },
);
DirectInvitationSchema.index({ targetId: 1, status: 1, createdAt: -1 });
DirectInvitationSchema.index({ ownerId: 1, projectId: 1, createdAt: -1 });
DirectInvitationSchema.index({ status: 1, expiresAt: 1 });
const blocked =
  /(?:<[^>]*>|\b[a-z][a-z0-9+.-]*:\/\/|www\.|\b[\p{L}\p{N}](?:[\p{L}\p{N}-]*\.)+[\p{L}]{2,}\b|[\w.+-]+@|\+?[\d\u0660-\u0669\u06f0-\u06f9][\d\u0660-\u0669\u06f0-\u06f9 ()-]{6,}[\d\u0660-\u0669\u06f0-\u06f9])/iu;
export const directTargetSchema = z.object({
  type: z.enum(['Individual', 'Team']),
  targetId: z.string().min(1).max(64),
});
export const directSendSchema = directTargetSchema.extend({
  matchingExposureId: z.uuid().optional(),
  message: z
    .string()
    .trim()
    .min(20, 'DIRECT_INVALID')
    .max(1000, 'DIRECT_INVALID')
    .refine((v) => !blocked.test(v), 'DIRECT_INVALID'),
  proposedBudget: z
    .object({
      amount: z
        .number()
        .positive()
        .max(1e12)
        .refine(
          (v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6,
          'DIRECT_INVALID',
        ),
      currency: z.enum(['USD', 'EGP']),
    })
    .optional(),
  estimatedDuration: z
    .object({
      value: z.number().int().positive().max(36500),
      unit: z.enum(['days', 'weeks']),
    })
    .optional(),
});
export const directRespondSchema = z.object({
  response: z.enum(['Accept', 'Decline']),
  confirm: z.literal(true),
  participantIds: z
    .array(
      z
        .string()
        .regex(/^[a-f\d]{24}$/i)
        .transform((v) => v.toLowerCase()),
    )
    .min(2)
    .max(10)
    .refine((v) => new Set(v).size === v.length)
    .optional(),
  reason: z
    .string()
    .trim()
    .max(300)
    .refine(
      (v) =>
        !/(?:<[^>]*>|\w+:\/\/|www\.|\b[\p{L}\p{N}](?:[\p{L}\p{N}-]*\.)+[\p{L}]{2,}\b)/iu.test(
          v,
        ),
      'DIRECT_INVALID',
    )
    .default(''),
});
export const directListSchema = z.object({
  status: z.enum(['All', ...directStatuses]).default('Pending'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
export type DirectSend = z.output<typeof directSendSchema>;
export type DirectResponse = z.output<typeof directRespondSchema>;
