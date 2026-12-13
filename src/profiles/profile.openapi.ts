import type { SchemaObject } from '@nestjs/swagger';
import {
  addPortfolioSchema,
  availabilitySchema,
  saveProfileSchema,
} from './profile.schemas.js';
export const profileRequestNames = new Map<unknown, string>([
  [saveProfileSchema, 'SaveDeveloperProfileRequest'],
  [availabilitySchema, 'AvailabilityRequest'],
  [addPortfolioSchema, 'AddPortfolioRequest'],
]);
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const text = (maxLength: number): SchemaObject => ({
  type: 'string',
  maxLength,
});
const skillArray = (max: number): SchemaObject => ({
  type: 'array',
  minItems: 1,
  maxItems: max,
  uniqueItems: true,
  items: { type: 'string', example: 'nestjs' },
});
const asset: SchemaObject = {
  type: 'object',
  required: ['url', 'size', 'contentType'],
  properties: {
    id: {
      type: 'string',
      description:
        'Opaque image ID; used for retention/order during portfolio editing.',
    },
    url: { type: 'string', format: 'uri' },
    size: { type: 'integer' },
    contentType: { type: 'string', example: 'image/webp' },
  },
};
const portfolioItem: SchemaObject = {
  type: 'object',
  required: ['id', 'title', 'technologies', 'images', 'createdAt'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    title: text(100),
    description: text(1000),
    technologies: skillArray(10),
    projectLink: { type: 'string', format: 'uri' },
    sourceCodeLink: { type: 'string', format: 'uri' },
    images: { type: 'array', maxItems: 5, items: ref('ProfileImage') },
    cover: ref('ProfileImage'),
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
};
const profile: SchemaObject = {
  type: 'object',
  required: [
    'id',
    'fullName',
    'headline',
    'skills',
    'yearsOfExperience',
    'availability',
    'portfolio',
  ],
  properties: {
    id: { type: 'string' },
    fullName: text(100),
    verified: {
      type: 'boolean',
      description:
        'Admin verification of the developer. Independent of email verification; false by default.',
    },
    headline: text(80),
    about: text(1000),
    skills: skillArray(20),
    yearsOfExperience: { type: 'integer', minimum: 0, maximum: 50 },
    country: { type: 'string', example: 'EG' },
    links: {
      type: 'array',
      maxItems: 3,
      items: { type: 'string', format: 'uri' },
    },
    photo: ref('ProfileImage'),
    availability: {
      type: 'string',
      enum: ['Available', 'Busy', 'Not Available'],
    },
    portfolio: { type: 'array', maxItems: 20, items: ref('PortfolioItem') },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
};
export const profileApiSchemas: Record<string, SchemaObject> = {
  SaveDeveloperProfileRequest: {
    type: 'object',
    required: ['fullName', 'headline', 'skills', 'yearsOfExperience'],
    properties: {
      fullName: { ...text(100), minLength: 1 },
      headline: { ...text(80), minLength: 1 },
      about: text(1000),
      skills: skillArray(20),
      yearsOfExperience: { type: 'integer', minimum: 0, maximum: 50 },
      country: {
        type: 'string',
        example: 'EG',
        description:
          'Optional ISO country code from GET /countries; empty string clears it.',
      },
      links: {
        type: 'array',
        maxItems: 3,
        items: { type: 'string', format: 'uri' },
      },
      appearInRecommendations: { type: 'boolean', default: true },
      removePhoto: { type: 'boolean', default: false },
      photo: {
        type: 'string',
        format: 'binary',
        description:
          'Multipart only. JPEG/PNG/WebP up to 2 MiB. Omit to retain current photo.',
      },
    },
    example: {
      fullName: 'Sara Hassan',
      headline: 'NestJS Developer',
      skills: ['nestjs', 'mongodb'],
      yearsOfExperience: 0,
      country: 'EG',
      links: ['https://github.com/example'],
      appearInRecommendations: true,
    },
  },
  AvailabilityRequest: {
    type: 'object',
    required: ['availability'],
    properties: {
      availability: {
        type: 'string',
        enum: ['Available', 'Busy', 'Not Available'],
      },
    },
    example: { availability: 'Busy' },
  },
  AddPortfolioRequest: {
    type: 'object',
    required: ['title', 'technologies'],
    properties: {
      title: { ...text(100), minLength: 1 },
      description: text(1000),
      technologies: skillArray(10),
      projectLink: { type: 'string', format: 'uri' },
      sourceCodeLink: { type: 'string', format: 'uri' },
      images: {
        type: 'array',
        maxItems: 5,
        items: { type: 'string', format: 'binary' },
      },
    },
    example: {
      title: 'DevSync demo',
      technologies: ['nestjs', 'mongodb'],
      description: 'An example project',
      projectLink: 'https://example.com',
      sourceCodeLink: 'https://github.com/example/project',
    },
  },
  ProfileImage: asset,
  PortfolioItem: portfolioItem,
  PublicDeveloperProfile: profile,
  OwnerDeveloperProfile: {
    ...profile,
    properties: {
      ...profile.properties,
      appearInRecommendations: { type: 'boolean' },
      isComplete: { type: 'boolean', enum: [true] },
      revision: { type: 'integer' },
    },
  },
  PublicDeveloperProfileResponse: {
    type: 'object',
    required: ['profile'],
    properties: {
      profile: ref('PublicDeveloperProfile'),
      teams: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            path: { type: 'string' },
          },
        },
      },
      actions: {
        type: 'object',
        properties: Object.fromEntries(
          [
            'editProfile',
            'inviteToProject',
            'inviteToTeam',
            'report',
            'loginHint',
          ].map((name) => [name, { type: 'boolean' }]),
        ),
      },
      invitableTeams: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'string' }, name: { type: 'string' } },
        },
      },
      robots: { type: 'string', example: 'noindex, nofollow' },
      defaultAvatar: { type: 'boolean' },
      hideTeamsSection: { type: 'boolean' },
      portfolioMessage: ref('BilingualMessage'),
    },
  },
  MyDeveloperProfileResponse: {
    type: 'object',
    required: ['profile', 'isComplete'],
    properties: {
      profile: { ...ref('OwnerDeveloperProfile'), nullable: true },
      isComplete: { type: 'boolean' },
      defaults: {
        type: 'object',
        properties: {
          fullName: text(100),
          availability: { type: 'string', example: 'Available' },
          appearInRecommendations: { type: 'boolean' },
        },
      },
      message: ref('BilingualMessage'),
      missingFields: { type: 'array', items: { type: 'string' } },
      nextAction: { type: 'string', example: 'create-profile' },
    },
  },
  SaveDeveloperProfileResponse: {
    type: 'object',
    required: ['code', 'message', 'profile'],
    properties: {
      code: { type: 'string', enum: ['PROFILE_CREATED', 'PROFILE_UPDATED'] },
      message: ref('BilingualMessage'),
      profile: ref('OwnerDeveloperProfile'),
      cleanupPending: {
        type: 'boolean',
        description:
          'Old asset cleanup did not complete; retried from MongoDB when recording the job succeeded.',
      },
      teamSkillsRefreshPending: { type: 'boolean' },
    },
  },
  AvailabilityResponse: {
    type: 'object',
    required: ['code', 'message', 'availability'],
    properties: {
      code: { type: 'string', enum: ['AVAILABILITY_UPDATED'] },
      message: ref('BilingualMessage'),
      availability: {
        type: 'string',
        enum: ['Available', 'Busy', 'Not Available'],
      },
    },
  },
  PortfolioListResponse: {
    type: 'object',
    required: ['items', 'count', 'limit', 'canAdd'],
    properties: {
      items: { type: 'array', maxItems: 20, items: ref('PortfolioItem') },
      count: { type: 'integer' },
      limit: { type: 'integer', enum: [20] },
      canAdd: { type: 'boolean' },
    },
  },
  PortfolioAddedResponse: {
    type: 'object',
    required: ['code', 'message', 'item', 'count'],
    properties: {
      code: { type: 'string', enum: ['PORTFOLIO_ADDED'] },
      message: ref('BilingualMessage'),
      item: ref('PortfolioItem'),
      count: { type: 'integer', maximum: 20 },
    },
  },
};
