import type { SchemaObject } from '@nestjs/swagger';
import {
  editProjectSchema,
  closeProjectSchema,
  deleteDraftSchema,
} from './project.schemas.js';
import { projectPreferencesSchema } from './project-notifications.controller.js';
import { projectFields } from './project.openapi-fields.js';

export const projectSearchRequestNames = new Map<unknown, string>([
  [editProjectSchema, 'EditProjectRequest'],
  [closeProjectSchema, 'CloseProjectRequest'],
  [deleteDraftSchema, 'DeleteDraftRequest'],
  [projectPreferencesSchema, 'ProjectEmailPreferences'],
]);

const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });

const str: SchemaObject = { type: 'string' };

const bool: SchemaObject = { type: 'boolean' };

const num: SchemaObject = { type: 'integer', minimum: 0 };

const date: SchemaObject = { type: 'string', format: 'date-time' };

const object = (
  properties: SchemaObject['properties'],
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const array = (items: SchemaObject | { $ref: string }): SchemaObject => ({
  type: 'array',
  items,
});

export const projectSearchApiSchemas: Record<string, SchemaObject> = {
  EditProjectRequest: object(
    {
      ...projectFields,
      expectedRevision: num,
      retainedFileIds: {
        type: 'array',
        maxItems: 5,
        uniqueItems: true,
        items: { type: 'string', format: 'uuid' },
        description:
          'Omit to retain existing files; [] removes all. Server-generated IDs only.',
      },
    },
    ['title', 'expectedRevision'],
  ),
  CloseProjectRequest: object(
    {
      outcome: { type: 'string', enum: ['Completed', 'Cancelled'] },
      reason: { type: 'string', maxLength: 300 },
      confirm: { type: 'boolean', enum: [true] },
    },
    ['outcome', 'confirm'],
  ),
  DeleteDraftRequest: object({ confirm: { type: 'boolean', enum: [true] } }, [
    'confirm',
  ]),
  ProjectEmailPreferences: object({ projectUpdateEmails: bool }, [
    'projectUpdateEmails',
  ]),
  ProjectReference: object(
    {
      id: { type: 'string', format: 'uuid' },
      filename: str,
      contentType: str,
      size: num,
      downloadPath: str,
    },
    ['id', 'filename', 'contentType', 'size', 'downloadPath'],
  ),
  ProjectFileValidation: object(
    {
      stored: { type: 'boolean', enum: [false] },
      rescanOnSave: { type: 'boolean', enum: [true] },
      files: array(
        object({
          filename: str,
          accepted: bool,
          code: str,
          message: ref('BilingualMessage'),
          size: num,
          contentType: str,
        }),
      ),
    },
    ['stored', 'rescanOnSave', 'files'],
  ),
  ProjectDeletedResponse: object(
    {
      code: str,
      message: ref('BilingualMessage'),
      projectId: str,
      nextAction: str,
    },
    ['code', 'message', 'projectId'],
  ),
  ProjectNotification: object(
    {
      id: str,
      projectId: str,
      kind: { type: 'string', enum: ['edited', 'closed'] },
      message: ref('BilingualMessage'),
      createdAt: date,
      readAt: date,
    },
    ['id', 'projectId', 'kind', 'message', 'createdAt'],
  ),
  ProjectNotifications: object({ items: array(ref('ProjectNotification')) }, [
    'items',
  ]),
  ProjectNotificationRead: object({ id: str, readAt: date }, ['id', 'readAt']),
};

export const projectSearchResponses: Record<string, [number, string]> = {
  Projects_edit: [200, 'ProjectSavedResponse'],
  Projects_close: [200, 'ProjectSavedResponse'],
  Projects_deleteDraft: [200, 'ProjectDeletedResponse'],
  Projects_validateFiles: [200, 'ProjectFileValidation'],
  ProjectNotifications_list: [200, 'ProjectNotifications'],
  ProjectNotifications_read: [200, 'ProjectNotificationRead'],
  ProjectNotifications_preferences: [200, 'ProjectEmailPreferences'],
  ProjectNotifications_setPreferences: [200, 'ProjectEmailPreferences'],
};
