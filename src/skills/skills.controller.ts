import { Controller, Get, Query, Inject } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { countries } from './countries.js';
import { SkillsRepository } from './skills.repository.js';
@ApiTags('Profile reference data')
@Controller()
export class SkillsController {
  constructor(
    @Inject(SkillsRepository) private readonly skills: SkillsRepository,
  ) {}
  @Get('skills')
  @ApiOperation({
    summary: 'List active skills shared by profiles and portfolio technologies',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    schema: { type: 'string', maxLength: 80 },
  })
  @ApiResponse({
    status: 200,
    description: 'Active catalog entries with stable id, name and category.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'category'],
        properties: {
          id: { type: 'string', example: 'nestjs' },
          name: { type: 'string', example: 'NestJS' },
          category: { type: 'string', example: 'backend' },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid search parameter; maximum 80 characters.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  list(
    @Query('search', { schema: z.string().trim().max(80).optional() })
    search?: string,
  ) {
    return this.skills.list(search);
  }
  @Get('countries')
  @ApiOperation({
    summary: 'List ISO country codes with English and Arabic names',
  })
  @ApiResponse({
    status: 200,
    description:
      'Country dropdown values; use the two-letter code when saving a profile.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        required: ['code', 'name'],
        properties: {
          code: { type: 'string', example: 'EG' },
          name: { $ref: '#/components/schemas/BilingualMessage' },
        },
      },
    },
  })
  countries() {
    return countries();
  }
}
