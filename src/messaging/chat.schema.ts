import { Schema } from 'mongoose';
import { z } from 'zod';
export const CHAT_ROOM = 'ChatRoom',
  CHAT_MEMBER = 'ChatMembership',
  CHAT_MESSAGE = 'ChatMessage',
  CHAT_RECEIPT = 'ChatReceipt',
  CHAT_RATE = 'ChatRate',
  CHAT_PREF = 'ChatPreferences',
  CHAT_UPLOAD = 'ChatUploadJournal';
export interface ChatRoom {
  _id: string;
  kind: 'Project' | 'Team';
  projectId?: string;
  teamId?: string;
  clientId?: string;
  title: string;
  createdAt: Date;
  lastAt: Date;
  lastSeq: number;
  bytes: number;
  revision: number;
}
export interface ChatMembership {
  _id: string;
  roomId: string;
  userId: string;
  joinedAt: Date;
  leftAt?: Date;
  active: boolean;
  frozen?: boolean;
}
export interface ChatFile {
  id: string;
  key: string;
  filename: string;
  contentType: string;
  size: number;
  storedBytes?: number;
  previewKey?: string;
}
export interface ChatMessage {
  removedAt?: Date;
  _id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  text: string;
  seq: number;
  createdAt: Date;
  requestId: string;
  fingerprint: string;
  kind: 'Text' | 'Files' | 'System';
  files: ChatFile[];
  recipientIds: string[];
  pending: boolean;
  normalizedTokens: string[];
  fileTokens?: string[];
  eventKey?: string;
}
export interface ChatReceipt {
  _id: string;
  messageId: string;
  roomId: string;
  userId: string;
  deliveredAt?: Date;
  seenAt?: Date;
  readAt?: Date;
}
export interface ChatRate {
  _id: string;
  times: Date[];
  expiresAt: Date;
}
export interface ChatPreferences {
  _id: string;
  readReceipts: boolean;
}
export interface ChatUploadJournal {
  _id: string;
  keys: string[];
  expiresAt: Date;
}
export const ChatRoomSchema = new Schema<ChatRoom>({
  _id: String,
  kind: String,
  projectId: String,
  teamId: String,
  clientId: String,
  title: String,
  createdAt: Date,
  lastAt: Date,
  lastSeq: { type: Number, default: 0 },
  bytes: { type: Number, default: 0 },
  revision: { type: Number, default: 0 },
});
ChatRoomSchema.index(
  { kind: 1, teamId: 1 },
  { unique: true, partialFilterExpression: { kind: 'Team' } },
);
export const ChatMembershipSchema = new Schema<ChatMembership>({
  _id: String,
  roomId: String,
  userId: String,
  joinedAt: Date,
  leftAt: Date,
  active: Boolean,
  frozen: Boolean,
});
ChatMembershipSchema.index(
  { roomId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
ChatMembershipSchema.index({ userId: 1, roomId: 1 });
export const ChatMessageSchema = new Schema<ChatMessage>({
  removedAt: Date,
  _id: String,
  roomId: String,
  senderId: String,
  senderName: String,
  text: String,
  seq: Number,
  createdAt: Date,
  requestId: String,
  fingerprint: String,
  kind: String,
  files: {
    type: [
      new Schema(
        {
          id: String,
          key: String,
          filename: String,
          contentType: String,
          size: Number,
          storedBytes: Number,
          previewKey: String,
        },
        { _id: false },
      ),
    ],
    default: [],
  },
  recipientIds: [String],
  pending: { type: Boolean, default: true },
  normalizedTokens: [String],
  fileTokens: [String],
  eventKey: String,
});
ChatMessageSchema.index({ roomId: 1, seq: 1 }, { unique: true });
ChatMessageSchema.index(
  { roomId: 1, senderId: 1, requestId: 1 },
  { unique: true },
);
ChatMessageSchema.index({ roomId: 1, normalizedTokens: 1, createdAt: -1 });
ChatMessageSchema.index({ roomId: 1, fileTokens: 1, createdAt: -1 });
ChatMessageSchema.index({ pending: 1, createdAt: 1 });
ChatMessageSchema.index({ 'files.key': 1 });
export const ChatReceiptSchema = new Schema<ChatReceipt>({
  _id: String,
  messageId: String,
  roomId: String,
  userId: String,
  deliveredAt: Date,
  seenAt: Date,
  readAt: Date,
});
ChatReceiptSchema.index({ userId: 1, roomId: 1, messageId: 1 });
export const ChatRateSchema = new Schema<ChatRate>({
  _id: String,
  times: [Date],
  expiresAt: Date,
});
ChatRateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const ChatPreferencesSchema = new Schema<ChatPreferences>({
  _id: String,
  readReceipts: { type: Boolean, default: true },
});
export const ChatUploadJournalSchema = new Schema<ChatUploadJournal>({
  _id: String,
  keys: [String],
  expiresAt: Date,
});
ChatUploadJournalSchema.index({ expiresAt: 1 });
export const chatSendSchema = z.object({
  requestId: z.uuid(),
  text: z.string().trim().max(2000, 'CHAT_TEXT_INVALID').default(''),
});
export const chatHistorySchema = z
  .object({
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().nonnegative().optional(),
    around: z.uuid().optional(),
  })
  .refine(
    (v) =>
      [v.before !== undefined, v.after !== undefined, !!v.around].filter(
        Boolean,
      ).length <= 1,
  );
export const chatListSchema = z.object({
  tab: z.enum(['Active', 'Closed']).default('Active'),
  unread: z.preprocess(
    (v) => (v === 'true' ? true : v === 'false' ? false : v),
    z.boolean().default(false),
  ),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
export const chatAckSchema = z.object({
  messageIds: z.array(z.uuid()).min(1).max(100),
});
export const chatSearchSchema = z
  .object({
    keyword: z.string().trim().min(2).max(100),
    conversationId: z.string().min(1).max(80).optional(),
    filesOnly: z.preprocess(
      (v) => (v === 'true' ? true : v === 'false' ? false : v),
      z.boolean().default(false),
    ),
    senderId: z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
  })
  .refine((v) => !(v.from && v.to) || v.from! <= v.to!, {
    path: ['from'],
    message: 'CHAT_INVALID',
  })
  .refine((v) => !v.senderId || !!v.conversationId, {
    path: ['senderId'],
    message: 'CHAT_INVALID',
  });
export type ChatSearch = z.output<typeof chatSearchSchema>;
