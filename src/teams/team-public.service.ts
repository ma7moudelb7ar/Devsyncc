import { Inject, Injectable, Optional } from '@nestjs/common';
import { ProfileViewsService } from '../notifications/profile-views.service.js';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  USER_MODEL,
  UserStatus,
  type User,
  type IdentityUser,
} from '../users/user.schema.js';
import { TeamAccessService } from './team-access.service.js';
import { TeamPortfolioService } from './team-portfolio.service.js';
import { S3Service } from '../storage/s3.service.js';
import { apiError, messages } from '../common/api-messages.js';
@Injectable()
export class TeamPublicService {
  constructor(
    @Inject(TeamAccessService) private access: TeamAccessService,
    @Inject(TeamPortfolioService) private portfolio: TeamPortfolioService,
    @Inject(S3Service) private s3: S3Service,
    @InjectModel(USER_MODEL) private users: Model<User>,
    @Optional()
    @Inject(ProfileViewsService)
    private views?: ProfileViewsService,
  ) {}
  async profile(id: string, viewer?: IdentityUser) {
    const team = await this.access.row(id);
    if (!team) throw apiError(404, 'PAGE_UNAVAILABLE');
    if (
      !(await this.users.exists({
        _id: team.leaderId,
        status: UserStatus.Active,
      })) ||
      (viewer?.role === 'Client' && team.status !== 'Active')
    )
      throw apiError(404, 'PAGE_UNAVAILABLE');
    await this.views?.record('Team', id, viewer);
    const rows = await this.users
      .find({
        _id: { $in: team.members },
        status: UserStatus.Active,
        accountType: 'User',
      })
      .select('fullName developerProfile')
      .lean()
      .exec();
    const members = rows.map((row) => ({
      id: String(row._id),
      fullName: row.fullName,
      headline: row.developerProfile?.headline ?? '',
      ...(row.developerProfile?.photo
        ? {
            photo: {
              url: this.s3.getPublicUrl(row.developerProfile.photo.key),
            },
          }
        : {}),
      isLead: String(row._id) === team.leaderId,
      path: `/developers/${String(row._id)}/profile`,
    }));
    const active = viewer?.status === 'Active' && viewer.accountType === 'User',
      member = Boolean(viewer && team.members.includes(viewer.id)),
      lead = member && viewer?.id === team.leaderId;
    const items = (team.portfolio ?? []).map((item) =>
      this.portfolio.view(item),
    );
    return {
      team: {
        id: team._id,
        name: team.name,
        status: team.status,
        memberCount: team.members.length,
        ...(team.description ? { about: team.description } : {}),
        skills: await this.access.union(team.members),
        members,
        portfolio: items,
        ...(!items.length
          ? { portfolioMessage: messages.PORTFOLIO_EMPTY }
          : {}),
        ...(team.logo
          ? { logo: { url: this.s3.getPublicUrl(team.logo.key) } }
          : { defaultLogo: true }),
        createdAt: team.createdAt,
      },
      actions: {
        inviteToProject: Boolean(
          active && viewer?.role === 'Client' && team.status === 'Active',
        ),
        editTeam: Boolean(active && lead),
        inviteDeveloper: Boolean(active && lead),
        addPortfolioItem: Boolean(
          active && lead && (team.portfolio?.length ?? 0) < 20,
        ),
        leaveTeam: Boolean(active && member && !lead),
        report: Boolean(active && !member),
        loginHint: !viewer,
      },
      robots: 'noindex, nofollow',
    };
  }
}
