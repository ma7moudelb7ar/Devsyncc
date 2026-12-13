import { HttpException, Inject, Injectable } from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import { TeamAccessService } from './team-access.service.js';
import { SkillsRepository } from '../skills/skills.repository.js';
import { ProfileMediaService } from '../profiles/profile-media.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import {
  S3Service,
  type ImageFile,
  type UploadedFile,
} from '../storage/s3.service.js';
import type {
  PortfolioItem,
  ProfileAsset,
} from '../profiles/profile.schema.js';
import type {
  AddPortfolioInput,
  EditPortfolioInput,
} from '../profiles/profile.schemas.js';
import type { IdentityUser } from '../users/user.schema.js';
import { apiError, fieldError, messages } from '../common/api-messages.js';
@Injectable()
export class TeamPortfolioService {
  constructor(
    @Inject(TeamAccessService) private access: TeamAccessService,
    @Inject(SkillsRepository) private skills: SkillsRepository,
    @Inject(ProfileMediaService) private media: ProfileMediaService,
    @Inject(S3Service) private s3: S3Service,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
  ) {}
  private imageId(image: ProfileAsset) {
    return createHash('sha256').update(image.key).digest('hex').slice(0, 32);
  }
  view(item: PortfolioItem) {
    const images = item.images.map((image) => ({
      id: this.imageId(image),
      url: this.s3.getPublicUrl(image.key),
      size: image.size,
      contentType: image.contentType,
    }));
    return {
      id: item.id,
      title: item.title,
      description: item.description ?? '',
      technologies: item.technologies,
      ...(item.projectLink ? { projectLink: item.projectLink } : {}),
      ...(item.sourceCodeLink ? { sourceCodeLink: item.sourceCodeLink } : {}),
      images,
      ...(images[0] ? { cover: images[0] } : {}),
      createdAt: item.createdAt,
      ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
    };
  }
  async list(user: IdentityUser, id: string) {
    const team = await this.access.lead(user, id),
      items = team.portfolio ?? [];
    return {
      items: items.map((item) => this.view(item)),
      count: items.length,
      limit: 20,
      canAdd: items.length < 20,
      ...(!items.length ? { message: messages.PORTFOLIO_EMPTY } : {}),
    };
  }
  async item(id: string, itemId: string, user?: IdentityUser) {
    const team = user
      ? await this.access.lead(user, id)
      : await this.access.row(id);
    if (!team) throw apiError(404, 'PAGE_UNAVAILABLE');
    const item = team.portfolio?.find((v) => v.id === itemId);
    if (!item) throw apiError(404, 'PORTFOLIO_NOT_FOUND');
    return { item: this.view(item) };
  }
  async save(
    user: IdentityUser,
    id: string,
    input: AddPortfolioInput | EditPortfolioInput,
    files: readonly ImageFile[] = [],
    itemId?: string,
  ) {
    const initial = await this.access.lead(user, id);
    if (itemId && !initial.portfolio?.some((v) => v.id === itemId))
      throw apiError(404, 'PORTFOLIO_NOT_FOUND');
    if (!itemId && (initial.portfolio?.length ?? 0) >= 20)
      throw apiError(409, 'TEAM_PORTFOLIO_LIMIT');
    if (!(await this.skills.validIds(input.technologies)))
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('technologies', 'SKILL_INVALID')],
      });
    const edit = input as EditPortfolioInput,
      retainedIds = itemId ? edit.retainedImageIds : [];
    if (files.length + retainedIds.length > 5)
      throw apiError(400, 'PORTFOLIO_IMAGES_LIMIT');
    const prepared = await this.media.prepare(
        files,
        'images',
        'PORTFOLIO_IMAGES_INVALID',
      ),
      uploaded: UploadedFile[] = [];
    const newId = itemId ?? randomUUID();
    try {
      for (const image of prepared)
        uploaded.push(
          await this.s3.uploadImage(image, `teams/${id}/portfolio/${newId}`),
        );
      return await this.access.operations.developers([user.id], async () => {
        for (let retry = 0; retry < 20; retry++) {
          const team = await this.access.lead(user, id),
            portfolio = team.portfolio ?? [],
            old = portfolio.find((v) => v.id === itemId);
          if (itemId && !old) throw apiError(404, 'PORTFOLIO_NOT_FOUND');
          if (!itemId && portfolio.length >= 20)
            throw apiError(409, 'TEAM_PORTFOLIO_LIMIT');
          const retained = retainedIds.map((key) =>
            old?.images.find((v) => this.imageId(v) === key),
          );
          if (retained.some((v) => !v))
            throw apiError(409, 'PORTFOLIO_IMAGES_CHANGED');
          const all = new Map<string, ProfileAsset>();
          for (const image of retained) all.set(this.imageId(image!), image!);
          uploaded.forEach((file, i) =>
            all.set(`new:${i}`, {
              key: file.key,
              size: file.size,
              contentType: file.contentType,
            }),
          );
          const order = itemId
            ? (edit.imageOrder ?? [...all.keys()])
            : [...all.keys()];
          if (order.length !== all.size || order.some((key) => !all.has(key)))
            throw apiError(400, 'INVALID_REQUEST');
          const {
            title,
            description,
            technologies,
            projectLink,
            sourceCodeLink,
          } = input;
          const item: PortfolioItem = {
            id: newId,
            title,
            description,
            technologies,
            projectLink,
            sourceCodeLink,
            images: order.map((key) => all.get(key)!),
            createdAt: old?.createdAt ?? new Date(),
            ...(old ? { updatedAt: new Date() } : {}),
          };
          const next = itemId
            ? portfolio.map((v) => (v.id === itemId ? item : v))
            : [item, ...portfolio];
          const keys = (old?.images ?? [])
            .filter((v) => !item.images.some((image) => image.key === v.key))
            .map((v) => v.key);
          const result = await this.access.teams
            .updateOne(
              {
                _id: id,
                live: true,
                leaderId: user.id,
                revision: team.revision,
              },
              {
                $set: { portfolio: next },
                ...(keys.length
                  ? { $push: { cleanupTasks: { id: randomUUID(), keys } } }
                  : {}),
                $inc: { revision: 1 },
              },
              { runValidators: true },
            )
            .exec();
          if (!result.modifiedCount) continue;
          const clean = await this.cleanup.remove(keys);
          const code = itemId ? 'PORTFOLIO_UPDATED' : 'PORTFOLIO_ADDED';
          return {
            code,
            message: messages[code],
            item: this.view(item),
            count: next.length,
            ...(!clean ? { cleanupPending: true } : {}),
          };
        }
        throw apiError(409, 'TEAM_BUSY');
      });
    } catch (error) {
      await this.cleanup.remove(uploaded.map((v) => v.key));
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'PORTFOLIO_SAVE_FAILED');
    }
  }
  async remove(user: IdentityUser, id: string, itemId: string) {
    this.access.assertDeveloper(user);
    return this.access.operations.developers([user.id], async () => {
      for (let retry = 0; retry < 20; retry++) {
        const team = await this.access.lead(user, id),
          item = team.portfolio?.find((v) => v.id === itemId);
        if (!item) throw apiError(404, 'PORTFOLIO_NOT_FOUND');
        const keys = item.images.map((v) => v.key);
        const result = await this.access.teams
          .updateOne(
            { _id: id, live: true, leaderId: user.id, revision: team.revision },
            {
              $pull: { portfolio: { id: itemId } },
              ...(keys.length
                ? { $push: { cleanupTasks: { id: randomUUID(), keys } } }
                : {}),
              $inc: { revision: 1 },
            },
          )
          .exec();
        if (!result.modifiedCount) continue;
        const clean = await this.cleanup.remove(keys);
        return {
          code: 'PORTFOLIO_DELETED',
          message: messages.PORTFOLIO_DELETED,
          count: team.portfolio.length - 1,
          canAdd: true,
          ...(!clean ? { cleanupPending: true } : {}),
        };
      }
      throw apiError(409, 'TEAM_BUSY');
    });
  }
}
