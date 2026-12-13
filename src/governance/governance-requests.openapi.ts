import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import {
  settingChange,
  settingPreview,
  settingRestore,
} from './governance.schemas.js';
import { suspensionInput, reactivationInput } from './admin-users.service.js';
import {
  reportInput,
  reportDecision,
  verificationDecision,
  disputeInput,
  disputeReply,
  disputeInformation,
  disputeDecision,
} from './moderation.schema.js';

const routes: [string, 'post' | 'put' | 'patch', z.ZodType, boolean?][] = [
  ['/admin/settings/{key}/preview', 'post', settingPreview],
  ['/admin/settings/{key}', 'put', settingChange],
  ['/admin/settings/{key}/restore', 'post', settingRestore],
  ['/admin/users/{id}/suspend', 'post', suspensionInput],
  ['/admin/users/{id}/reactivate', 'post', reactivationInput],
  ['/reports', 'post', reportInput],
  ['/admin/cases/{id}/report-decision', 'post', reportDecision],
  ['/admin/cases/{id}/verification-decision', 'post', verificationDecision],
  ['/projects/{id}/disputes', 'post', disputeInput, true],
  ['/disputes/{id}/reply', 'post', disputeReply, true],
  ['/admin/cases/{id}/request-information', 'post', disputeInformation],
  ['/admin/cases/{id}/dispute-decision', 'post', disputeDecision],
];

export function augmentGovernanceDocs(document: OpenAPIObject) {
  for (const [path, method, validator, multipart] of routes) {
    const operation = document.paths[path]?.[method];
    if (!operation) continue;
    const raw = z.toJSONSchema(validator, {
      io: 'input',
      unrepresentable: 'any',
    });
    delete raw.$schema;
    const schema = raw as unknown as SchemaObject;
    if (path.startsWith('/admin/settings/') && schema.properties?.value)
      schema.properties.value = {
        oneOf: [
          { type: 'integer' },
          {
            type: 'string',
            description: 'Whole number; Arabic-Indic digits are accepted',
          },
        ],
      };
    operation.requestBody = {
      required: true,
      content: {
        'application/json': { schema },
        ...(multipart
          ? {
              'multipart/form-data': {
                schema: {
                  ...schema,
                  properties: {
                    ...schema.properties,
                    files: {
                      type: 'array',
                      maxItems: 5,
                      items: { type: 'string', format: 'binary' },
                    },
                  },
                },
              },
            }
          : {}),
      },
    };
    for (const status of [400, 401, 403, 404, 409, 429, 503])
      operation.responses[status] = {
        description:
          'Bilingual error. 409 means a revision, lease or business state changed.',
      };
  }
  const parameters: Record<
    string,
    {
      name: string;
      values?: string[];
      type?: 'integer' | 'string';
      description?: string;
    }[]
  > = {
    '/admin/settings': [
      { name: 'search' },
      {
        name: 'group',
        values: [
          'Teams',
          'Projects',
          'Applications',
          'Messaging',
          'Notifications',
          'Moderation',
        ],
      },
    ],
    '/admin/users': [
      { name: 'page', type: 'integer' },
      { name: 'search' },
      {
        name: 'status',
        values: ['Active', 'Pending Verification', 'Suspended'],
      },
      { name: 'role', values: ['Developer', 'Client'] },
    ],
    '/admin/cases': [
      { name: 'page', type: 'integer' },
      { name: 'search' },
      { name: 'kind', values: ['Report', 'Verification', 'Dispute'] },
      {
        name: 'status',
        values: ['Open', 'Under Review', 'Waiting For Information', 'Resolved'],
      },
      { name: 'priority', values: ['Normal', 'High'] },
    ],
    '/reports/me': [{ name: 'page', type: 'integer' }],
    '/me/moderation-decisions': [{ name: 'page', type: 'integer' }],
    '/admin/cases/{id}/project-chat': [{ name: 'before', type: 'integer' }],
  };
  for (const [path, items] of Object.entries(parameters)) {
    const operation = document.paths[path]?.get;
    if (operation)
      operation.parameters = [
        ...(operation.parameters ?? []).filter(
          (parameter) => !('in' in parameter) || parameter.in !== 'query',
        ),
        ...items.map((item) => ({
          in: 'query' as const,
          name: item.name,
          required: false,
          description: item.description,
          schema: {
            type: item.type ?? 'string',
            ...(item.values ? { enum: item.values } : {}),
          },
        })),
      ];
  }
}
