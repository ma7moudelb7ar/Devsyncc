import { Module } from '@nestjs/common';
import { AuthModule } from '../auth.module.js';
import { UsersModule } from '../../users/users.module.js';
import { GovernanceModule } from '../../governance/governance.module.js';
import { TwoFactorManagementService } from './two-factor-management.service.js';
import { TwoFactorManagementController } from './two-factor-management.controller.js';
@Module({
  imports: [AuthModule, UsersModule, GovernanceModule],
  providers: [TwoFactorManagementService],
  controllers: [TwoFactorManagementController],
})
export class TwoFactorManagementModule {}
