import { searchQueryProperties } from '../search/search.openapi-fields.js';
import type { SchemaObject } from '@nestjs/swagger';
import { searchSchema } from './search.schemas.js';
import { projectFields } from '../projects/project.openapi-fields.js';

export const projectSearchRequestNames = new Map<unknown, string>([
  [searchSchema, 'SearchQuery'],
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
  SearchQuery: object(searchQueryProperties),
  DeveloperSearchCard: object(
    {
      id: str,
      path: str,
      fullName: str,
      headline: str,
      skills: array(str),
      yearsOfExperience: num,
      availability: str,
      country: str,
      verified: bool,
      photoUrl: { type: 'string', nullable: true },
    },
    [
      'id',
      'path',
      'fullName',
      'headline',
      'skills',
      'yearsOfExperience',
      'availability',
      'verified',
      'photoUrl',
    ],
  ),
  TeamSearchCard: object(
    {
      id: str,
      path: str,
      name: str,
      skills: array(str),
      memberCount: num,
      status: { type: 'string', enum: ['Active'] },
      logoUrl: { type: 'string', nullable: true },
    },
    ['id', 'path', 'name', 'skills', 'memberCount', 'status', 'logoUrl'],
  ),
  ProjectSearchCard: object(
    {
      id: str,
      path: str,
      title: str,
      client: ref('ProjectClient'),
      requiredSkills: array(str),
      engagementType: projectFields.engagementType,
      budget: projectFields.budget,
      estimatedDuration: projectFields.estimatedDuration,
      publishedAt: date,
    },
    [
      'id',
      'path',
      'title',
      'client',
      'requiredSkills',
      'engagementType',
      'publishedAt',
    ],
  ),
  SearchResponse: object(
    {
      type: str,
      keyword: str,
      sort: str,
      page: num,
      limit: { type: 'integer', enum: [10] },
      total: num,
      totalPages: num,
      stateUrl: str,
      message: ref('BilingualMessage'),
      items: {
        type: 'array',
        items: {
          oneOf: [
            ref('DeveloperSearchCard'),
            ref('TeamSearchCard'),
            ref('ProjectSearchCard'),
          ],
        },
      },
    },
    [
      'type',
      'keyword',
      'sort',
      'page',
      'limit',
      'total',
      'totalPages',
      'stateUrl',
      'items',
    ],
  ),
  SearchOptions: object({
    types: array(str),
    skills: array(ref('Skill')),
    skillsModes: array(str),
    countries: array(ref('Country')),
    experience: array(object({ value: str, label: ref('BilingualMessage') })),
    availability: array(str),
    teamSizes: array(str),
    engagementTypes: array(str),
    currencies: array(str),
    durations: array(str),
    publishedWithin: array(str),
    sorts: object({
      Developers: array(str),
      Teams: array(str),
      Projects: array(str),
    }),
    pageSize: { type: 'integer', enum: [10] },
  }),
};

export const projectSearchResponses: Record<string, [number, string]> = {
  Search_search: [200, 'SearchResponse'],
  Search_options: [200, 'SearchOptions'],
};
