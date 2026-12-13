import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  USER_MODEL,
  UserRole,
  UserStatus,
  type User,
} from '../users/user.schema.js';
import { TEAM_MODEL, type Team } from '../teams/team.schema.js';
import {
  PROJECT_CATALOG_MODEL,
  type ProjectCatalog,
} from '../projects/project.schema.js';
import { S3Service } from '../storage/s3.service.js';
import { namePrefixes, normalizeSearch } from './search-normalization.js';
import { messages } from '../common/api-messages.js';
@Injectable()
export class SuggestionsService {
  constructor(
    @InjectModel(USER_MODEL) private users: Model<User>,
    @InjectModel(TEAM_MODEL) private teams: Model<Team>,
    @InjectModel(PROJECT_CATALOG_MODEL) private catalogs: Model<ProjectCatalog>,
    @Inject(S3Service) private s3: S3Service,
  ) {}
  async onModuleInit() {
    // Backfill only missing materialized prefixes; preserve public timestamps and concurrent edits.
    const users = this.users
      .find({ profileComplete: true, searchPrefixes: { $exists: false } })
      .select('fullName profileRevision')
      .lean()
      .cursor();
    for await (const user of users)
      await this.users
        .updateOne(
          {
            _id: user._id,
            fullName: user.fullName,
            profileRevision: user.profileRevision,
          },
          { $set: { searchPrefixes: namePrefixes(user.fullName) } },
          { timestamps: false },
        )
        .exec();
    const teams = this.teams
      .find({ searchPrefixes: { $exists: false } })
      .select('name revision')
      .lean()
      .cursor();
    for await (const team of teams)
      await this.teams
        .updateOne(
          { _id: team._id, revision: team.revision },
          { $set: { searchPrefixes: namePrefixes(team.name) } },
          { timestamps: false },
        )
        .exec();
    const catalogs = this.catalogs
      .find({ 'projects.searchPrefixes': { $exists: false } })
      .lean()
      .cursor();
    for await (const catalog of catalogs)
      for (const project of catalog.projects)
        if (!project.searchPrefixes)
          await this.catalogs
            .updateOne(
              {
                _id: catalog._id,
                revision: catalog.revision,
                'projects.id': project.id,
              },
              {
                $set: {
                  'projects.$.searchPrefixes': namePrefixes(project.title),
                },
              },
            )
            .exec();
    await this.users.collection.createIndex({
      status: 1,
      role: 1,
      profileComplete: 1,
      searchPrefixes: 1,
    });
  }
  async suggestions(keyword: string) {
    const prefix = normalizeSearch(keyword);
    const [users, teams, projects] = await Promise.all([
      this.users
        .find({
          status: UserStatus.Active,
          accountType: 'User',
          role: UserRole.Developer,
          profileComplete: true,
          searchPrefixes: prefix,
        })
        .select('fullName developerProfile.headline developerProfile.photo')
        .sort({ fullName: 1, _id: 1 })
        .limit(3)
        .lean()
        .exec(),
      this.teams
        .find({ live: true, status: 'Active', searchPrefixes: prefix })
        .select('name logo leaderId')
        .sort({ name: 1, _id: 1 })
        .lean()
        .exec(),
      this.catalogs
        .aggregate<{ id: string; title: string }>([
          {
            $match: {
              ownerDeleted: false,
              projects: {
                $elemMatch: { status: 'Open', searchPrefixes: prefix },
              },
            },
          },
          { $unwind: '$projects' },
          {
            $lookup: {
              from: 'users',
              let: { ownerId: '$_id' },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: [{ $toString: '$_id' }, '$$ownerId'] },
                        { $eq: ['$status', 'Active'] },
                      ],
                    },
                  },
                },
              ],
              as: 'eligibleOwner',
            },
          },
          { $match: { 'eligibleOwner.0': { $exists: true } } },
          {
            $match: {
              'projects.status': 'Open',
              'projects.searchPrefixes': prefix,
            },
          },
          { $sort: { 'projects.title': 1, 'projects.id': 1 } },
          { $limit: 3 },
          {
            $project: { _id: 0, id: '$projects.id', title: '$projects.title' },
          },
        ])
        .exec(),
    ]);
    const visibleTeams = [];
    for (const team of teams)
      if (
        await this.users.exists({
          _id: team.leaderId,
          status: UserStatus.Active,
        })
      ) {
        visibleTeams.push(team);
        if (visibleTeams.length === 3) break;
      }
    return {
      keyword,
      groups: {
        Developers: users.map((u) => ({
          id: String(u._id),
          name: u.fullName,
          headline: u.developerProfile?.headline ?? '',
          photoUrl: u.developerProfile?.photo
            ? this.s3.getPublicUrl(u.developerProfile.photo.key)
            : null,
          path: `/developers/${String(u._id)}/profile`,
        })),
        Teams: visibleTeams.map((t) => ({
          id: t._id,
          name: t.name,
          logoUrl: t.logo ? this.s3.getPublicUrl(t.logo.key) : null,
          path: `/teams/${t._id}/profile`,
        })),
        Projects: projects.map((p) => ({ ...p, path: `/projects/${p.id}` })),
      },
      seeAll: {
        Developers: `/search?type=Developers&keyword=${encodeURIComponent(keyword)}`,
        Teams: `/search?type=Teams&keyword=${encodeURIComponent(keyword)}`,
        Projects: `/search?type=Projects&keyword=${encodeURIComponent(keyword)}`,
      },
      ...(!users.length && !visibleTeams.length && !projects.length
        ? { message: messages.SUGGESTIONS_EMPTY }
        : {}),
    };
  }
}
