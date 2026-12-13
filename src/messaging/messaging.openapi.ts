import { z } from 'zod';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import {
  chatSendSchema,
  chatAckSchema,
  chatHistorySchema,
  chatListSchema,
  chatSearchSchema,
} from './chat.schema.js';
import { chatPreferenceSchema } from './chat.controller.js';

const entries = [
  ['ChatSendRequest', chatSendSchema],
  ['ChatAcknowledgeRequest', chatAckSchema],
  ['ChatHistoryQuery', chatHistorySchema],
  ['ConversationListQuery', chatListSchema],
  ['ChatSearchQuery', chatSearchSchema],
  ['MessagingPreferences', chatPreferenceSchema],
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
    Chat_list: 'ConversationListQuery',
    Chat_history: 'ChatHistoryQuery',
    Chat_search: 'ChatSearchQuery',
  };
  const responses: Record<string, string> = {
    Chat_send: 'ChatSendResponse',
    Chat_history: 'ChatHistory',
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
      if (!id.startsWith('Chat_')) continue;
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
  const send = document.paths['/conversations/{id}/messages']?.post;
  if (send)
    send.requestBody = {
      required: true,
      content: {
        'application/json': { schema: ref('ChatSendRequest') },
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['requestId'],
            properties: {
              requestId: { type: 'string', format: 'uuid' },
              text: { type: 'string', maxLength: 2000 },
              files: {
                type: 'array',
                maxItems: 5,
                items: { type: 'string', format: 'binary' },
              },
            },
          },
        },
      },
    };
  const download =
    document.paths['/conversations/{id}/messages/{messageId}/files/{fileId}']
      ?.get;
  if (download) {
    download.parameters = [
      ...(download.parameters ?? []),
      {
        name: 'preview',
        in: 'query',
        schema: { type: 'boolean', default: false },
      },
    ];
    download.responses!['200'] = {
      description: 'Private authenticated binary stream; no-store/nosniff',
      content: {
        'application/octet-stream': {
          schema: { type: 'string', format: 'binary' },
        },
        'image/webp': { schema: { type: 'string', format: 'binary' } },
      },
    };
  }
  if (
    document.paths['/conversations'] &&
    document.paths['/conversations/{id}']?.get
  ) {
    document.paths['/conversations/{id}']!.get!.summary =
      'US49-US51 Conversation details and current permissions';
    document.paths['/conversations/{id}']!.get!.description =
      'Project/team room. Current membership, historical cutoff, participants and read-only state. Full messaging is available; see /conversations/{id}/messages and /realtime Socket.IO.';
    document.paths['/conversations/{id}']!.get!.responses!['200'] = {
      description: 'Conversation details',
      content: { 'application/json': { schema: ref('ConversationDetail') } },
    };
  }
}
Object.assign(messagingApiSchemas, {
  ChatFile: {
    type: 'object',
    properties: {
      id: str,
      filename: str,
      contentType: str,
      size: { type: 'integer' },
      canDownload: { type: 'boolean' },
      downloadPath: str,
      previewPath: str,
    },
  },
  ChatMessage: {
    type: 'object',
    properties: {
      id: str,
      conversationId: str,
      sender: { type: 'object', properties: { id: str, fullName: str } },
      text: str,
      sequence: { type: 'integer' },
      createdAt: date,
      kind: { type: 'string', enum: ['Text', 'Files', 'System'] },
      status: { type: 'string', enum: ['Sent', 'Delivered', 'Read'] },
      requestId: str,
      files: { type: 'array', items: ref('ChatFile') },
    },
  },
  ChatHistory: {
    type: 'object',
    properties: {
      items: { type: 'array', items: ref('ChatMessage') },
      before: { type: 'integer' },
      after: { type: 'integer' },
      hasOlder: { type: 'boolean' },
      hasNewer: { type: 'boolean' },
      firstUnreadId: str,
      readOnly: { type: 'boolean' },
    },
  },
  ChatSendResponse: {
    type: 'object',
    properties: { message: ref('ChatMessage'), duplicate: { type: 'boolean' } },
  },
  ConversationDetail: {
    type: 'object',
    properties: {
      messagingAvailable: { type: 'boolean' },
      conversation: {
        type: 'object',
        properties: {
          id: str,
          kind: { type: 'string', enum: ['Project', 'Team'] },
          title: str,
          projectId: str,
          teamId: str,
          createdAt: date,
          readOnly: { type: 'boolean' },
          status: str,
          unread: { type: 'integer' },
          lastSequence: { type: 'integer' },
          storedBytes: { type: 'integer' },
          fileQuotaBytes: { type: 'integer' },
          participants: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: str,
                fullName: str,
                left: { type: 'boolean' },
                role: str,
                path: str,
              },
            },
          },
        },
      },
    },
  },
});
