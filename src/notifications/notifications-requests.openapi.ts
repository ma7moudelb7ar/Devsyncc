import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import { preferencePatch } from './notification-preferences.service.js';
import { registration } from './push.controller.js';

const routes: [string, 'post' | 'put' | 'patch', z.ZodType, boolean?][] = [
  ['/me/preferences/notifications', 'patch', preferencePatch],
  [
    '/me/preferences/notifications/restore',
    'post',
    z.object({ confirm: z.literal(true) }),
  ],
  ['/me/push-devices', 'post', registration],
  [
    '/me/push-devices/{id}/presence',
    'post',
    z.object({ conversationId: z.string().optional() }),
  ],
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
    '/notifications/email/unsubscribe': [
      {
        name: 'token',
        description: 'Opaque scoped email link token; no login required',
      },
    ],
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
