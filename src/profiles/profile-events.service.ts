import { Injectable, Logger } from '@nestjs/common';
import type { IdentityUser } from '../users/user.schema.js';
export interface PublicProfileContext {
  publicContext(
    userId: string,
    viewer?: IdentityUser,
  ): Promise<Record<string, unknown>>;
}
export interface TeamSkillsAdapter {
  refreshMemberTeams(userId: string): Promise<void>;
}
@Injectable()
export class ProfileEventsService {
  private readonly adapters = new Set<TeamSkillsAdapter>();
  private readonly logger = new Logger(ProfileEventsService.name);
  private context?: PublicProfileContext;
  registerPublicContext(adapter: PublicProfileContext) {
    this.context = adapter;
  }
  async publicContext(userId: string, viewer?: IdentityUser) {
    return (
      this.context?.publicContext(userId, viewer) ?? {
        teams: [],
        actions: {
          editProfile: viewer?.id === userId,
          inviteToProject:
            viewer?.id !== userId &&
            viewer?.role === 'Client' &&
            viewer.status === 'Active',
          inviteToTeam: false,
          report: Boolean(viewer && viewer.id !== userId),
          loginHint: !viewer,
        },
        robots: 'noindex, nofollow',
      }
    );
  }
  registerTeamSkills(adapter: TeamSkillsAdapter) {
    this.adapters.add(adapter);
    return () => this.adapters.delete(adapter);
  }
  async skillsChanged(userId: string) {
    const results = await Promise.allSettled(
      [...this.adapters].map((adapter) =>
        Promise.resolve().then(() => adapter.refreshMemberTeams(userId)),
      ),
    );
    if (results.some((result) => result.status === 'rejected'))
      this.logger.warn('Team skill aggregation needs to be refreshed.');
    return results.every((result) => result.status === 'fulfilled');
  }
}
