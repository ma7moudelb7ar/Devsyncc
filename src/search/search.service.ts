import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type ClientSession } from 'mongoose';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
} from '../users/user.schema.js';
import {
  PROJECT_CATALOG_MODEL,
  PROJECT_DURATIONS,
  type ProjectCatalog,
} from '../projects/project.schema.js';
import { SkillsRepository } from '../skills/skills.repository.js';
import { TeamAccessService } from '../teams/team-access.service.js';
import { ClientsService } from '../profiles/clients.service.js';
import { S3Service } from '../storage/s3.service.js';
import { countries } from '../skills/countries.js';
import { AVAILABILITY_VALUES } from '../profiles/profile.schema.js';
import { apiError, fieldError, messages } from '../common/api-messages.js';
import { normalizeSearch, searchScore } from './search-normalization.js';
import { SORTS, type SearchInput } from './search.schemas.js';
interface Ranked {
  id: string;
  score: number;
  updated: number;
  primary: number;
  card: Record<string, unknown>;
}
@Injectable()
export class SearchService {
  constructor(
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @Inject(TeamAccessService) private teams: TeamAccessService,
    @Inject(SkillsRepository) private skills: SkillsRepository,
    @Inject(ClientsService) private clients: ClientsService,
    @Inject(S3Service) private s3: S3Service,
  ) {}
  async options() {
    return {
      types: ['Developers', 'Teams', 'Projects'],
      skills: await this.skills.list(),
      skillsModes: ['any', 'all'],
      countries: countries(),
      experience: [
        { value: 'Any', label: { en: 'Any', ar: 'الكل' } },
        { value: '0', label: { en: 'Less than 1 year', ar: 'أقل من سنة' } },
        ...['1-2', '3-4', '5-10', '>10'].map((value) => ({
          value,
          label: { en: value + ' years', ar: value + ' سنوات' },
        })),
      ],
      availability: AVAILABILITY_VALUES,
      teamSizes: ['Any', '2-3', '4-6', '7-10'],
      engagementTypes: ['Individual', 'Team'],
      currencies: ['USD', 'EGP'],
      durations: PROJECT_DURATIONS,
      publishedWithin: ['Any', '24h', '7d', '30d'],
      sorts: SORTS,
      pageSize: 10,
    };
  }
  async search(input: SearchInput, internal = false, session?: ClientSession) {
    if (input.skills.length && !(await this.skills.validIds(input.skills)))
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('skills', 'SKILL_INVALID')],
      });
    const sort = (SORTS[input.type] as readonly string[]).includes(input.sort)
      ? input.sort
      : 'best-match';
    const words = [
      ...new Set(normalizeSearch(input.keyword).split(' ').filter(Boolean)),
    ];
    if (input.keyword && !words.length)
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('keyword', 'SEARCH_KEYWORD_INVALID')],
      });
    const labels = new Map(
      (await this.skills.list()).map((v) => [v.id, normalizeSearch(v.name)]),
    );
    const skillText = (ids: string[]) =>
      normalizeSearch(
        ids.map((id) => id + ' ' + (labels.get(id) ?? '')).join(' '),
      );
    const matchesSkills = (ids: string[]) =>
      !input.skills.length ||
      (input.skillsMode === 'all'
        ? input.skills.every((id) => ids.includes(id))
        : input.skills.some((id) => ids.includes(id)));
    const rows: Ranked[] = [];
    const add = (
      id: string,
      updated: Date,
      primary: number,
      card: Record<string, unknown>,
      title: string,
      ids: string[],
      secondary: string,
      normalized?: { primary?: string; secondary?: string },
    ) => {
      const score = searchScore(words, {
        primary: normalized?.primary ?? normalizeSearch(title),
        skills: skillText(ids),
        secondary: normalized?.secondary ?? normalizeSearch(secondary),
      });
      if (score !== null)
        rows.push({ id, updated: +new Date(updated), primary, card, score });
    };
    if (input.type === 'Developers') {
      const cursor = this.users
        .find({
          role: UserRole.Developer,
          accountType: 'User',
          status: UserStatus.Active,
          profileComplete: true,
        })
        .select(
          'fullName developerProfile developerVerified createdAt normalizedSearch.primary normalizedSearch.secondary',
        )
        .session(session ?? null)
        .lean()
        .cursor();
      for await (const user of cursor) {
        const p = user.developerProfile;
        if (
          !p ||
          !matchesSkills(p.skills) ||
          (input.country && p.country !== input.country) ||
          (input.verifiedOnly && !user.developerVerified) ||
          (input.availability.length &&
            !input.availability.includes(p.availability))
        )
          continue;
        const years = p.yearsOfExperience;
        if (
          (input.experience === '0' && years >= 1) ||
          (input.experience === '>10' && years <= 10)
        )
          continue;
        if (input.experience.includes('-')) {
          const [min, max] = input.experience.split('-').map(Number);
          if (years < min || years > max) continue;
        }
        const primary =
          sort === 'most-experienced'
            ? -years
            : sort === 'newest-members'
              ? -+new Date(user.createdAt)
              : sort === 'available-first'
                ? AVAILABILITY_VALUES.indexOf(p.availability)
                : 0;
        add(
          String(user._id),
          p.updatedAt,
          primary,
          {
            id: String(user._id),
            path: `/developers/${String(user._id)}/profile`,
            fullName: user.fullName,
            headline: p.headline,
            skills: p.skills,
            yearsOfExperience: years,
            availability: p.availability,
            country: p.country,
            verified: Boolean(user.developerVerified),
            photoUrl: p.photo ? this.s3.getPublicUrl(p.photo.key) : null,
          },
          user.fullName,
          p.skills,
          p.headline + ' ' + (p.about ?? ''),
          user.normalizedSearch,
        );
      }
    } else if (input.type === 'Teams') {
      const cursor = this.teams.teams
        .find({ live: true, status: 'Active' })
        .select(
          '_id name description leaderId members logo createdAt updatedAt contentUpdatedAt normalizedSearch',
        )
        .session(session ?? null)
        .lean()
        .cursor();
      for await (const team of cursor) {
        if (
          !(await this.users
            .exists({ _id: team.leaderId, status: UserStatus.Active })
            .session(session ?? null))
        )
          continue;
        const members = await this.users
          .find({
            _id: { $in: team.members },
            status: UserStatus.Active,
            role: UserRole.Developer,
            accountType: 'User',
            profileComplete: true,
          })
          .select('developerProfile.skills')
          .session(session ?? null)
          .lean()
          .exec();
        const ids = [
            ...new Set(
              members.flatMap((v) => v.developerProfile?.skills ?? []),
            ),
          ],
          size = team.members.length;
        if (!matchesSkills(ids)) continue;
        if (input.teamSize !== 'Any') {
          const [min, max] = input.teamSize.split('-').map(Number);
          if (size < min || size > max) continue;
        }
        const primary =
          sort === 'largest-teams'
            ? -size
            : sort === 'newest-teams'
              ? -+new Date(team.createdAt)
              : 0;
        add(
          team._id,
          team.contentUpdatedAt ?? team.updatedAt,
          primary,
          {
            id: team._id,
            path: `/teams/${team._id}/profile`,
            name: team.name,
            skills: ids,
            memberCount: size,
            status: 'Active',
            logoUrl: team.logo ? this.s3.getPublicUrl(team.logo.key) : null,
          },
          team.name,
          ids,
          team.description,
          team.normalizedSearch,
        );
      }
    } else {
      const age = {
        Any: Infinity,
        '24h': 86400000,
        '7d': 7 * 86400000,
        '30d': 30 * 86400000,
      }[input.publishedWithin];
      const cursor = this.catalogs
        .find({ 'projects.status': 'Open', ownerDeleted: false })
        .select('_id projects')
        .session(session ?? null)
        .lean()
        .cursor();
      const clientNames = new Map<string, unknown>();
      for await (const catalog of cursor)
        for (const p of catalog.projects) {
          if (
            !(await this.users
              .exists({ _id: catalog._id, status: UserStatus.Active })
              .session(session ?? null))
          )
            continue;
          if (
            p.status !== 'Open' ||
            !matchesSkills(p.requiredSkills) ||
            (input.engagementType &&
              p.engagementType !== 'Either' &&
              p.engagementType !== input.engagementType) ||
            (input.durations.length &&
              !input.durations.includes(p.estimatedDuration ?? '')) ||
            Date.now() - +new Date(p.publishedAt ?? 0) > age
          )
            continue;
          if (
            input.currency &&
            (!p.budget ||
              p.budget.currency !== input.currency ||
              (input.budgetMin !== undefined &&
                p.budget.min < input.budgetMin) ||
              (input.budgetMax !== undefined && p.budget.max > input.budgetMax))
          )
            continue;
          if (!clientNames.has(catalog._id))
            clientNames.set(
              catalog._id,
              (await this.clients.displayName(catalog._id)) ?? {
                displayName: 'Deleted Client',
                unavailable: true,
              },
            );
          const primary =
            sort === 'newest'
              ? -+new Date(p.publishedAt!)
              : sort === 'oldest'
                ? +new Date(p.publishedAt!)
                : 0;
          add(
            p.id,
            p.updatedAt,
            primary,
            {
              id: p.id,
              path: `/projects/${p.id}`,
              title: p.title,
              client: clientNames.get(catalog._id),
              requiredSkills: p.requiredSkills,
              engagementType: p.engagementType,
              budget: p.budget,
              estimatedDuration: p.estimatedDuration,
              publishedAt: p.publishedAt,
            },
            p.title,
            p.requiredSkills,
            p.description,
            p.normalizedSearch,
          );
        }
    }
    // Explicit deterministic ranking applies to the entire matching set before pagination.
    rows.sort(
      (a, b) =>
        a.primary - b.primary ||
        b.score - a.score ||
        b.updated - a.updated ||
        a.id.localeCompare(b.id),
    );
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...input, sort }))
      if (value !== undefined && (!Array.isArray(value) || value.length))
        query.set(key, Array.isArray(value) ? value.join(',') : String(value));
    return {
      type: input.type,
      keyword: input.keyword,
      sort,
      page: input.page,
      limit: 10,
      total: rows.length,
      totalPages: Math.ceil(rows.length / 10),
      ...(internal ? { matchingIds: rows.map((v) => v.id) } : {}),
      items: rows
        .slice((input.page - 1) * 10, input.page * 10)
        .map((v) => v.card),
      stateUrl: '/search?' + query.toString(),
      ...(rows.length ? {} : { message: messages.SEARCH_EMPTY }),
    };
  }
}
