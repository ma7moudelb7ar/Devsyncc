import type { SchemaObject } from '@nestjs/swagger';

const object = (
  properties: SchemaObject['properties'],
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

const str = (maxLength?: number): SchemaObject => ({
  type: 'string',
  ...(maxLength ? { maxLength } : {}),
});

export const projectFields: NonNullable<SchemaObject['properties']> = {
  title: {
    ...str(100),
    minLength: 5,
    example: 'Build a developer collaboration platform',
  },
  description: {
    ...str(3000),
    example:
      'We need a platform where developers can collaborate on projects and clients can hire individuals or teams.',
  },
  requiredSkills: {
    type: 'array',
    maxItems: 10,
    uniqueItems: true,
    items: str(),
    example: ['nestjs', 'mongodb'],
  },
  engagementType: {
    type: 'string',
    enum: ['Individual', 'Team', 'Either'],
    example: 'Team',
  },
  budget: object(
    {
      min: { type: 'number', minimum: 0, exclusiveMinimum: true },
      max: { type: 'number', minimum: 0, exclusiveMinimum: true },
      currency: { type: 'string', enum: ['USD', 'EGP'] },
    },
    ['min', 'max', 'currency'],
  ),
  estimatedDuration: {
    type: 'string',
    enum: [
      'Less than 1 month',
      '1 to 3 months',
      '3 to 6 months',
      'More than 6 months',
    ],
  },
};
