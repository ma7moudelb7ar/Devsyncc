import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
/** Domain contributions, assembled after Nest discovers controller routes. */
export interface ModuleDocumentation {
  schemas?: Record<string, SchemaObject>;
  requestNames?: Map<unknown, string>;
  responses?: Record<string, [number, string]>;
  augment?: (document: OpenAPIObject) => void;
  tags: { name: string; description: string; order: number }[];
}
