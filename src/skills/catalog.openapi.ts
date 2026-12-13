import type { SchemaObject } from '@nestjs/swagger';

export const projectSearchRequestNames = new Map<unknown, string>([]);

const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });

const str: SchemaObject = { type: 'string' };

const object = (
  properties: SchemaObject['properties'],
  required: string[] = [],
): SchemaObject => ({ type: 'object', properties, required });

export const projectSearchApiSchemas: Record<string, SchemaObject> = {
  Skill: object({ id: str, name: str, category: str }, [
    'id',
    'name',
    'category',
  ]),
  Country: object({ code: str, name: ref('BilingualMessage') }, [
    'code',
    'name',
  ]),
};

export const projectSearchResponses: Record<string, [number, string]> = {};
