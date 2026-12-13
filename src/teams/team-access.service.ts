import { GovernanceService } from '../governance/governance.service.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional as OptionalLimit } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TEAM_MODEL, type Team } from './team.schema.js';
import { apiError } from '../common/api-messages.js';
import { ProfilesRepository } from '../profiles/profiles.repository.js';
import { UserOperationService } from '../users/user-operation.service.js';
import { UserRole, type IdentityUser } from '../users/user.schema.js';
@Injectable()
export class TeamAccessService {
  private initializing?: Promise<void>;
  constructor(
    @InjectModel(TEAM_MODEL) readonly teams: Model<Team>,
    @Inject(ProfilesRepository) private profiles: ProfilesRepository,
    @Inject(UserOperationService) readonly operations: UserOperationService,
    @OptionalLimit()
    @Inject(GovernanceService)
    private governance?: GovernanceService,
  ) {}
  private currentLimits = defaultLimits();
  private async limits() {
    return (this.currentLimits = this.governance
      ? await this.governance.limits()
      : defaultLimits());
  }

  initialize() {
    return (this.initializing ??= this.migrate());
  }
  private async migrate() {
    await this.teams.init();
    await this.teams.collection.updateMany(
      { live: { $exists: false } },
      { $set: { live: true } },
    );
    // Replace only the two legacy unconditional unique indexes. New partial
    // indexes are built first and protect live rows before the old ones go away.
    const indexes = await this.teams.collection.indexes();
    for (const index of indexes)
      if (
        ['normalizedName_1', 'leaderId_1_leadSlot_1'].includes(
          index.name ?? '',
        ) &&
        index.unique &&
        !index.partialFilterExpression
      )
        await this.teams.collection
          .dropIndex(index.name!)
          .catch((error: unknown) => {
            if (!(
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              error.code === 27
            ))
              throw error;
          });
  }
  assertDeveloper(user: IdentityUser) {
    if (user.status === 'Suspended') throw apiError(403, 'TEAM_SUSPENDED');
    if (
      user.role !== UserRole.Developer ||
      user.accountType !== 'User' ||
      user.status !== 'Active'
    )
      throw apiError(403, 'DEVELOPER_ONLY');
  }
  async row(id: string) {
    return this.teams
      .findOne({ _id: id, live: true })
      .lean<Team | null>()
      .exec();
  }
  async lead(user: IdentityUser, id: string) {
    this.assertDeveloper(user);
    const team = await this.row(id);
    if (!team) throw apiError(404, 'TEAM_GONE');
    if (team.leaderId !== user.id) throw apiError(403, 'TEAM_LEAD_CHANGED');
    return team;
  }
  async union(ids: readonly string[]) {
    return [
      ...new Set(
        (await this.profiles.candidates(ids)).flatMap(
          (v) => v.profile?.skills ?? [],
        ),
      ),
    ].sort();
  }
  async leadSlot(id: string) {
    const rows = await this.teams
      .find({ live: true, leaderId: id })
      .select('leadSlot')
      .lean()
      .exec();
    return Array.from(
      { length: (await this.limits()).teamsLed },
      (_, i) => i,
    ).find((slot) => !rows.some((v) => v.leadSlot === slot));
  }
}
