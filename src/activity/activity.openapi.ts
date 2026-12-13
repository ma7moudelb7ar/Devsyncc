import type { SchemaObject } from '@nestjs/swagger';
import { activityPreferencesSchema } from './activity.controller.js';

export const applicationRequestNames = new Map<unknown, string>([
  [activityPreferencesSchema, 'DiscoveryApplicationPreferences'],
]);

const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });

const str: SchemaObject = { type: 'string' };

const date: SchemaObject = { type: 'string', format: 'date-time' };

const object = (
  properties: NonNullable<SchemaObject['properties']>,
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const array = (items: SchemaObject | { $ref: string }): SchemaObject => ({
  type: 'array',
  items,
});

export const applicationApiSchemas: Record<string, SchemaObject> = {
  DiscoveryApplicationPreferences: object(
    {
      applicationEmails: { type: 'boolean', default: true },
      savedSearchEmails: { type: 'boolean', default: true },
    },
    ['applicationEmails', 'savedSearchEmails'],
  ),
  ActivityNotification: object(
    {
      id: str,
      kind: str,
      message: ref('BilingualMessage'),
      link: str,
      createdAt: date,
      readAt: date,
    },
    ['id', 'kind', 'message', 'link', 'createdAt'],
  ),
  ActivityNotifications: object({ items: array(ref('ActivityNotification')) }, [
    'items',
  ]),
};

export const applicationResponses: Record<string, [number, string]> = {
  Activity_list: [200, 'ActivityNotifications'],
  Activity_read: [200, 'ProjectNotificationRead'],
  Activity_preferences: [200, 'DiscoveryApplicationPreferences'],
  Activity_setPreferences: [200, 'DiscoveryApplicationPreferences'],
};
