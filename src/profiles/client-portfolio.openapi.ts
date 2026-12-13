import type { SchemaObject } from '@nestjs/swagger';
import {
  editPortfolioSchema,
  deletePortfolioSchema,
  saveClientSchema,
} from './profile.schemas.js';

export const collaborationRequestNames = new Map<unknown, string>([
  [editPortfolioSchema, 'EditPortfolioRequest'],
  [deletePortfolioSchema, 'DeletePortfolioRequest'],
  [saveClientSchema, 'SaveClientProfileRequest'],
]);

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const str = (maxLength?: number): SchemaObject => ({
  type: 'string',
  ...(maxLength ? { maxLength } : {}),
});

const array = (
  items: SchemaObject | { $ref: string },
  maxItems?: number,
): SchemaObject => ({
  type: 'array',
  items,
  ...(maxItems ? { maxItems } : {}),
});

const object = (
  properties: SchemaObject['properties'],
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const bool: SchemaObject = { type: 'boolean' };

const file: SchemaObject = {
  type: 'string',
  format: 'binary',
  description: 'JPEG/PNG/WebP, maximum 2 MiB; decoded and re-encoded as WebP.',
};

export const collaborationApiSchemas: Record<string, SchemaObject> = {
  EditPortfolioRequest: object(
    {
      title: { ...str(100), minLength: 1 },
      description: str(1000),
      technologies: {
        ...array(str(), 10),
        minItems: 1,
        uniqueItems: true,
        example: ['nestjs'],
      },
      projectLink: { ...str(2048), example: 'https://example.com' },
      sourceCodeLink: str(2048),
      retainedImageIds: {
        ...array(str(), 5),
        uniqueItems: true,
        default: [],
        description:
          'IDs from current item.images. Omitted IDs are removed. Never send storage keys or URLs.',
      },
      imageOrder: {
        ...array(str(), 5),
        uniqueItems: true,
        description:
          'All retained IDs and new:0, new:1 etc, each once. First is cover. Default: retained IDs then new images.',
      },
      images: array(file, 5),
    },
    ['title', 'technologies'],
  ),
  DeletePortfolioRequest: object(
    { confirmDeletion: { type: 'boolean', enum: [true], example: true } },
    ['confirmDeletion'],
  ),
  SaveClientProfileRequest: object(
    {
      fullName: { ...str(100), minLength: 1 },
      companyName: str(100),
      about: str(1000),
      country: { ...str(), example: 'EG' },
      website: { ...str(2048), example: 'https://example.com' },
      photo: file,
      removePhoto: { ...bool, default: false },
    },
    ['fullName'],
  ),
  ClientProfile: object(
    {
      id: str(),
      fullName: str(100),
      displayName: str(100),
      companyName: str(100),
      about: str(1000),
      country: str(),
      website: str(2048),
      photo: ref('ProfileImage'),
    },
    [
      'id',
      'fullName',
      'displayName',
      'companyName',
      'about',
      'country',
      'website',
    ],
  ),
  ClientProfileResponse: object({ profile: ref('ClientProfile') }, ['profile']),
  ClientProfileSavedResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      profile: ref('ClientProfile'),
      cleanupPending: bool,
    },
    ['code', 'message', 'profile'],
  ),
  PortfolioItemResponse: object({ item: ref('PortfolioItem') }, ['item']),
  PortfolioEditedResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      item: ref('PortfolioItem'),
      cleanupPending: bool,
    },
    ['code', 'message', 'item'],
  ),
  PortfolioDeletedResponse: object(
    {
      code: str(),
      message: ref('BilingualMessage'),
      count: { type: 'integer' },
      canAdd: bool,
      cleanupPending: bool,
    },
    ['code', 'message', 'count', 'canAdd'],
  ),
};

export const collaborationResponses: Record<string, [number, string]> = {
  Clients_mine: [200, 'ClientProfileResponse'],
  Clients_get: [200, 'ClientProfileResponse'],
  Clients_save: [200, 'ClientProfileSavedResponse'],
  Profiles_ownItem: [200, 'PortfolioItemResponse'],
  Profiles_item: [200, 'PortfolioItemResponse'],
  Profiles_editItem: [200, 'PortfolioEditedResponse'],
  Profiles_deleteItem: [200, 'PortfolioDeletedResponse'],
};
