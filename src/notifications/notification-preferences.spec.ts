import {
  preferencesFromUser,
  preferencePatch,
  quietNow,
} from './notification-preferences.service.js';
import { workingDeadline } from '../governance/moderation.schema.js';
import { settingChange } from '../governance/governance.schemas.js';
describe('notification policy boundaries', () => {
  it('honors overnight quiet hours in the account timezone with an exclusive end', () => {
    const preferences = preferencesFromUser({
      notificationSettings: {
        timeZone: 'UTC',
        quietHours: { enabled: true, start: '22:00', end: '07:00' },
      },
    });
    expect(quietNow(preferences, new Date('2026-11-08T22:00:00Z'))).toBe(true);
    expect(quietNow(preferences, new Date('2026-11-09T06:59:00Z'))).toBe(true);
    expect(quietNow(preferences, new Date('2026-11-09T07:00:00Z'))).toBe(false);
  });
  it('supports daytime quiet periods and disabled quiet hours', () => {
    const preferences = preferencesFromUser({
      notificationSettings: {
        timeZone: 'UTC',
        quietHours: { enabled: true, start: '10:00', end: '11:00' },
      },
    });
    expect(quietNow(preferences, new Date('2026-11-08T10:30:00Z'))).toBe(true);
    expect(quietNow(preferences, new Date('2026-11-08T22:30:00Z'))).toBe(false);
    preferences.quietHours.enabled = false;
    expect(quietNow(preferences, new Date('2026-11-08T10:30:00Z'))).toBe(false);
  });
  it('rejects invalid zones and attempts to disable security notifications', () => {
    expect(preferencePatch.safeParse({ timeZone: 'Not/AZone' }).success).toBe(
      false,
    );
    expect(
      preferencePatch.safeParse({ push: { account: false } }).success,
    ).toBe(false);
    expect(
      preferencePatch.safeParse({ email: { messages: true } }).success,
    ).toBe(false);
  });
  it('does not reset legacy opt-outs when reading new defaults', () => {
    const preferences = preferencesFromUser({
      applicationEmails: false,
      teamInvitationEmails: false,
    });
    expect(preferences.email.applications).toBe(false);
    expect(preferences.email.invitations).toBe(false);
    expect(preferences.email.account).toBe(true);
    expect(preferences.push.account).toBe(true);
  });
  it('calculates review deadlines using Sunday–Thursday working days', () => {
    expect(
      workingDeadline(new Date('2026-11-05T10:00:00Z'), 1).toISOString(),
    ).toBe('2026-11-08T10:00:00.000Z');
  });
  it('accepts Arabic/Persian whole digits and rejects whitespace or decimal settings', () => {
    const common = {
      reason: 'A valid administrative reason',
      expectedVersion: 0,
      confirm: true,
    };
    expect(settingChange.parse({ ...common, value: '۱۲' }).value).toBe(12);
    expect(settingChange.safeParse({ ...common, value: ' 12 ' }).success).toBe(
      false,
    );
    expect(settingChange.safeParse({ ...common, value: '12.5' }).success).toBe(
      false,
    );
  });
});
