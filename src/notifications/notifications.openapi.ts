import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import { centerQuery, centerMark } from './notification-center.controller.js';

const entries = [
  ['NotificationCenterQuery', centerQuery],
  ['NotificationReadState', centerMark],
] as const;

export const messagingRequestNames = new Map<unknown, string>(
  entries.map(([name, schema]) => [schema, name]),
);

export const messagingApiSchemas: Record<string, SchemaObject> =
  Object.fromEntries(
    entries.map(([name, schema]) => {
      const json = z.toJSONSchema(schema, {
        io: 'input',
        unrepresentable: 'any',
      });
      delete json.$schema;
      return [name, json as SchemaObject];
    }),
  );

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const str = { type: 'string' } as const;

const date = { type: 'string', format: 'date-time' } as const;

export function augmentMessagingDocs(document: OpenAPIObject) {
  const queries: Record<string, string> = {
    NotificationCenter_list: 'NotificationCenterQuery',
  };
  const responses: Record<string, string> = {
    NotificationCenter_list: 'NotificationPage',
  };
  for (const path of Object.values(document.paths))
    for (const verb of ['get', 'post', 'put'] as const) {
      const operation = path[verb];
      if (!operation) continue;
      const id = operation.operationId ?? '';
      if (queries[id]) {
        const schema = messagingApiSchemas[queries[id]!]!;
        operation.parameters = [
          ...(operation.parameters ?? []).filter(
            (p) => 'in' in p && p.in === 'path',
          ),
          ...Object.entries(schema.properties ?? {}).map(([name, value]) => ({
            in: 'query' as const,
            name,
            required: schema.required?.includes(name) ?? false,
            schema: value,
          })),
        ];
      }
      if (!id.startsWith('NotificationCenter_')) continue;
      const status =
        verb === 'post' &&
        !id.endsWith('respond') &&
        !id.endsWith('open') &&
        !id.endsWith('read') &&
        !id.endsWith('delivered') &&
        id !== 'Applications_reject'
          ? 201
          : 200;
      operation.responses ??= {};
      operation.responses[status] = {
        description: 'Successful response',
        ...(responses[id]
          ? { content: { 'application/json': { schema: ref(responses[id]!) } } }
          : {}),
      };
      for (const code of [400, 401, 403, 404, 409, 429, 503])
        operation.responses[code] = {
          description: 'Bilingual code/message; optional field errors',
          content: { 'application/json': { schema: ref('ApiError') } },
        };
    }
}
Object.assign(messagingApiSchemas, {
  Notification: {
    type: 'object',
    properties: {
      id: str,
      source: str,
      kind: str,
      message: ref('BilingualMessage'),
      text: str,
      link: str,
      createdAt: date,
      readAt: date,
    },
  },
  NotificationPage: {
    type: 'object',
    properties: {
      items: { type: 'array', items: ref('Notification') },
      total: { type: 'integer' },
      unread: { type: 'integer' },
      unreadLabel: str,
      page: { type: 'integer' },
      pageSize: { type: 'integer', enum: [20] },
    },
  },
});
