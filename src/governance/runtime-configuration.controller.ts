import { Controller, Get, Header, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GovernanceService } from './governance.service.js';
@Controller('configuration')
@ApiTags('Runtime configuration')
export class RuntimeConfigurationController {
  constructor(
    @Inject(GovernanceService) private governance: GovernanceService,
  ) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'US65 Public business limits and version; mobile reads at launch and hourly, backend always enforces current limits',
  })
  async get() {
    const state = await this.governance.state();
    return {
      version: state.version,
      limits: state.values,
      commission: { value: 10, applied: false, editable: false },
    };
  }
}
