import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module.js';
import {
  AUDIT_MODEL,
  AuditSchema,
  SETTINGS_MODEL,
  SettingsSchema,
} from './governance.schemas.js';
import { AdminGuard } from './admin.guard.js';
import { GovernanceService } from './governance.service.js';
import { GovernanceController } from './governance.controller.js';
import { UsersModule } from '../users/users.module.js';
import { AdminUsersService } from './admin-users.service.js';
import { AdminUsersController } from './admin-users.controller.js';
import { RuntimeConfigurationController } from './runtime-configuration.controller.js';
@Global()
@Module({
  imports: [
    AuthModule,
    UsersModule,
    MongooseModule.forFeature([
      { name: AUDIT_MODEL, schema: AuditSchema },
      { name: SETTINGS_MODEL, schema: SettingsSchema },
    ]),
  ],
  providers: [AdminGuard, GovernanceService, AdminUsersService],
  controllers: [
    GovernanceController,
    AdminUsersController,
    RuntimeConfigurationController,
  ],
  exports: [AdminGuard, GovernanceService, AdminUsersService],
})
export class GovernanceModule {}
