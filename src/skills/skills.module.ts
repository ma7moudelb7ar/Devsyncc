import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  SKILL_MODEL,
  SkillSchema,
  SkillsRepository,
} from './skills.repository.js';
import { SkillsController } from './skills.controller.js';
@Module({
  imports: [
    MongooseModule.forFeature([{ name: SKILL_MODEL, schema: SkillSchema }]),
  ],
  providers: [SkillsRepository],
  controllers: [SkillsController],
  exports: [SkillsRepository],
})
export class SkillsModule {}
