import type { SchemaObject } from '@nestjs/swagger';
import {
  saveSearchSchema,
  toggleSearchAlertsSchema,
  deleteSearchSchema,
} from './saved-search.schemas.js';
import { searchQueryProperties } from './search.openapi-fields.js';

export const applicationRequestNames = new Map<unknown, string>([
  [saveSearchSchema, 'SaveSearchRequest'],
  [toggleSearchAlertsSchema, 'ToggleSearchAlertsRequest'],
  [deleteSearchSchema, 'ConfirmSavedSearchDelete'],
]);

const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });

const str: SchemaObject = { type: 'string' };

const bool: SchemaObject = { type: 'boolean' };

const num: SchemaObject = { type: 'integer', minimum: 0 };

const date: SchemaObject = { type: 'string', format: 'date-time' };

const object = (
  properties: NonNullable<SchemaObject['properties']>,
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const array = (items: SchemaObject | { $ref: string }): SchemaObject => ({
  type: 'array',
  items,
});

const confirm: SchemaObject = { type: 'boolean', enum: [true] };

export const applicationApiSchemas: Record<string, SchemaObject> = {
  SavedSearchQuery: object({
    ...searchQueryProperties,
    skills: array(str),
    availability: array(str),
    durations: array(str),
  }),
  SaveSearchRequest: object(
    {
      name: { type: 'string', minLength: 2, maxLength: 60 },
      query: ref('SavedSearchQuery'),
      alerts: { type: 'boolean', default: true },
    },
    ['name', 'query'],
  ),
  ToggleSearchAlertsRequest: object({ alerts: bool }, ['alerts']),
  ConfirmSavedSearchDelete: object({ confirm }, ['confirm']),
  SavedSearch: object(
    {
      id: str,
      name: str,
      query: ref('SavedSearchQuery'),
      alerts: bool,
      createdAt: date,
      stateUrl: str,
      openPath: str,
    },
    ['id', 'name', 'query', 'alerts', 'createdAt', 'stateUrl', 'openPath'],
  ),
  SavedSearchResult: object(
    { code: str, message: ref('BilingualMessage'), search: ref('SavedSearch') },
    ['search'],
  ),
  SavedSearchList: object(
    {
      items: array(ref('SavedSearch')),
      count: num,
      limit: { type: 'integer', enum: [10] },
      canSave: bool,
      message: ref('BilingualMessage'),
    },
    ['items', 'count', 'limit', 'canSave'],
  ),
  SavedSearchOpen: object(
    { search: ref('SavedSearch'), results: ref('SearchResponse') },
    ['search', 'results'],
  ),
  SavedSearchDeleted: object({ code: str, message: ref('BilingualMessage') }, [
    'code',
    'message',
  ]),
  Suggestions: object(
    {
      keyword: str,
      groups: object({
        Developers: {
          type: 'array',
          maxItems: 3,
          items: object({
            id: str,
            name: str,
            headline: str,
            photoUrl: { type: 'string', nullable: true },
            path: str,
          }),
        },
        Teams: {
          type: 'array',
          maxItems: 3,
          items: object({
            id: str,
            name: str,
            logoUrl: { type: 'string', nullable: true },
            path: str,
          }),
        },
        Projects: {
          type: 'array',
          maxItems: 3,
          items: object({ id: str, title: str, path: str }),
        },
      }),
      seeAll: object({ Developers: str, Teams: str, Projects: str }),
      message: ref('BilingualMessage'),
    },
    ['keyword', 'groups', 'seeAll'],
  ),
};

export const applicationResponses: Record<string, [number, string]> = {
  SavedSearch_save: [201, 'SavedSearchResult'],
  SavedSearch_list: [200, 'SavedSearchList'],
  SavedSearch_open: [200, 'SavedSearchOpen'],
  SavedSearch_toggle: [200, 'SavedSearchResult'],
  SavedSearch_delete: [200, 'SavedSearchDeleted'],
  Suggestions_suggestions: [200, 'Suggestions'],
};
