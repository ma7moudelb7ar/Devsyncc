import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Model, type Connection } from 'mongoose';
import { z } from 'zod';
import { USER_MODEL, type User } from '../users/user.schema.js';
import { CHAT_PREF, type ChatPreferences } from '../messaging/chat.schema.js';
import { RealtimeBus } from '../realtime/realtime.module.js';
import { governanceError } from '../governance/governance.service.js';
export const categories = [
  'messages',
  'applications',
  'invitations',
  'teams',
  'projects',
  'savedSearches',
  'account',
] as const;
export type NotificationCategory = (typeof categories)[number];
export const preferencePatch = z
  .object({
    language: z.enum(['ar', 'en']).optional(),
    timeZone: z
      .string()
      .max(100)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return true;
        } catch {
          return false;
        }
      }, 'Invalid IANA time zone')
      .optional(),
    email: z
      .object({
        applications: z.boolean().optional(),
        invitations: z.boolean().optional(),
        teams: z.boolean().optional(),
        projects: z.boolean().optional(),
        savedSearches: z.boolean().optional(),
      })
      .strict()
      .optional(),
    push: z
      .object({
        messages: z.boolean().optional(),
        applications: z.boolean().optional(),
        invitations: z.boolean().optional(),
        teams: z.boolean().optional(),
        projects: z.boolean().optional(),
        savedSearches: z.boolean().optional(),
      })
      .strict()
      .optional(),
    profileViews: z.boolean().optional(),
    showMessagePreview: z.boolean().optional(),
    readReceipts: z.boolean().optional(),
    quietHours: z
      .object({
        enabled: z.boolean(),
        start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      })
      .strict()
      .refine(
        (value) => value.start !== value.end,
        'Quiet-hour start and end must differ',
      )
      .optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    'At least one preference is required',
  );
export type PreferencePatch = z.output<typeof preferencePatch>;
export const preferenceSelect =
  '+applicationEmails +savedSearchEmails +teamInvitationEmails +teamMembershipEmails +projectUpdateEmails +directInvitationEmails +notificationSettings emailVerifiedAt status';
export function preferencesFromUser(
  row: Partial<User> | null | undefined,
  readReceipts = true,
) {
  const settings = row?.notificationSettings;
  return {
    language: settings?.language ?? 'ar',
    timeZone: settings?.timeZone ?? 'Africa/Cairo',
    email: {
      applications: row?.applicationEmails !== false,
      invitations:
        (row?.directInvitationEmails ?? row?.applicationEmails) !== false &&
        row?.teamInvitationEmails !== false,
      teams: row?.teamMembershipEmails !== false,
      projects: row?.projectUpdateEmails !== false,
      savedSearches: row?.savedSearchEmails !== false,
      account: true,
    },
    push: {
      messages: true,
      applications: true,
      invitations: true,
      teams: true,
      projects: true,
      savedSearches: true,
      ...settings?.push,
      account: true,
    },
    profileViews: settings?.profileViews !== false,
    showMessagePreview: settings?.showMessagePreview !== false,
    readReceipts,
    quietHours: settings?.quietHours ?? {
      enabled: false,
      start: '22:00',
      end: '07:00',
    },
    locked: { account: true, inApp: true },
  };
}
export function quietNow(
  settings: ReturnType<typeof preferencesFromUser>,
  now = new Date(),
) {
  if (!settings.quietHours.enabled) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = `${parts.find((p) => p.type === 'hour')!.value}:${parts.find((p) => p.type === 'minute')!.value}`;
  const { start, end } = settings.quietHours;
  return start < end
    ? value >= start && value < end
    : value >= start || value < end;
}
@Injectable()
export class NotificationPreferencesService {
  constructor(
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectModel(CHAT_PREF) private chat: Model<ChatPreferences>,
    @InjectConnection() private connection: Connection,
    @Inject(RealtimeBus) private bus: RealtimeBus,
  ) {}
  async get(userId: string) {
    const [row, chat] = await Promise.all([
      this.users.findById(userId).select(preferenceSelect).lean(),
      this.chat.findById(userId).lean(),
    ]);
    if (!row)
      throw governanceError(
        404,
        'USER_UNAVAILABLE',
        'User not found',
        'الحساب غير موجود',
      );
    return preferencesFromUser(row, chat?.readReceipts !== false);
  }
  async patch(userId: string, input: PreferencePatch) {
    const set: Record<string, unknown> = {};
    for (const key of [
      'language',
      'timeZone',
      'profileViews',
      'showMessagePreview',
      'quietHours',
    ] as const)
      if (input[key] !== undefined)
        set[`notificationSettings.${key}`] = input[key];
    for (const [key, value] of Object.entries(input.push ?? {}))
      set[`notificationSettings.push.${key}`] = value;
    const fields = {
      applications: ['applicationEmails'],
      invitations: ['directInvitationEmails', 'teamInvitationEmails'],
      teams: ['teamMembershipEmails'],
      projects: ['projectUpdateEmails'],
      savedSearches: ['savedSearchEmails'],
    } as const;
    for (const key of Object.keys(fields) as (keyof typeof fields)[])
      if (input.email?.[key] !== undefined)
        for (const field of fields[key]) set[field] = input.email[key];
    await this.connection.transaction(async (session) => {
      const result = await this.users.updateOne(
        { _id: userId },
        { $set: set, $inc: { profileRevision: 1 } },
        { session },
      );
      if (!result.matchedCount)
        throw governanceError(
          404,
          'USER_UNAVAILABLE',
          'User not found',
          'الحساب غير موجود',
        );
      if (input.readReceipts !== undefined)
        await this.chat.updateOne(
          { _id: userId },
          { $set: { readReceipts: input.readReceipts } },
          { upsert: true, session },
        );
    });
    this.bus.publish(userId, 'preferences:changed', {});
    return this.get(userId);
  }
  restore(userId: string) {
    return this.patch(userId, {
      email: {
        applications: true,
        invitations: true,
        teams: true,
        projects: true,
        savedSearches: true,
      },
      push: {
        messages: true,
        applications: true,
        invitations: true,
        teams: true,
        projects: true,
        savedSearches: true,
      },
      profileViews: true,
      showMessagePreview: true,
      readReceipts: true,
      quietHours: { enabled: false, start: '22:00', end: '07:00' },
    });
  }
}
