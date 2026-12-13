import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import { rejectApplicationSchema } from './application.schemas.js';

const entries = [
  ['RejectApplicationRequest', rejectApplicationSchema],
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

export function augmentMessagingDocs(document: OpenAPIObject) {
  const queries: Record<string, string> = {};
  const responses: Record<string, string> = {};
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
      if (!id.startsWith('Applications_reject')) continue;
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
Object.assign(messagingApiSchemas, {});
