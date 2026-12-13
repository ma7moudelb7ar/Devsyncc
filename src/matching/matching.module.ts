import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { GovernanceModule } from '../governance/governance.module.js';
import { SkillsModule } from '../skills/skills.module.js';
import { S3Module } from '../storage/s3.module.js';
import { MatchingController } from './matching.controller.js';
import { MatchingService } from './matching.service.js';
@Module({
  imports: [AuthModule, GovernanceModule, SkillsModule, S3Module],
  controllers: [MatchingController],
  providers: [MatchingService],
  exports: [MatchingService],
})
export class MatchingModule {}
