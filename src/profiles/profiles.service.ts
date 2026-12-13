import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { ProfileViewsService } from '../notifications/profile-views.service.js';
import { randomUUID, createHash } from 'node:crypto';
import { apiError, fieldError, messages } from '../common/api-messages.js';
import {
  S3Service,
  type ImageFile,
  type UploadedFile,
} from '../storage/s3.service.js';
import { SkillsRepository } from '../skills/skills.repository.js';
import type { IdentityUser } from '../users/user.schema.js';
import { UserRole, UserStatus } from '../users/user.schema.js';
import {
  ProfilesRepository,
  type ProfileSnapshot,
} from './profiles.repository.js';
import { ProfileMediaService } from './profile-media.service.js';
import { AssetCleanupService } from './asset-cleanup.service.js';
import { ProfileEventsService } from './profile-events.service.js';
import type {
  AddPortfolioInput,
  SaveProfileInput,
  EditPortfolioInput,
} from './profile.schemas.js';
import type {
  Availability,
  PortfolioItem,
  ProfileAsset,
} from './profile.schema.js';

@Injectable()
export class ProfilesService {
  constructor(
    @Inject(ProfilesRepository) private readonly profiles: ProfilesRepository,
    @Inject(SkillsRepository) private readonly skills: SkillsRepository,
    @Inject(S3Service) private readonly s3: S3Service,
    @Inject(ProfileMediaService) private readonly media: ProfileMediaService,
    @Inject(AssetCleanupService) private readonly cleanup: AssetCleanupService,
    @Inject(ProfileEventsService) private readonly events: ProfileEventsService,
    @Optional()
    @Inject(ProfileViewsService)
    private readonly profileViews?: ProfileViewsService,
  ) {}
  assertDeveloper(user: IdentityUser) {
    if (
      user.role !== UserRole.Developer ||
      user.status !== UserStatus.Active ||
      user.accountType !== 'User'
    )
      throw apiError(403, 'DEVELOPER_ONLY', {
        nextAction:
          user.accountType === 'Admin' ? 'admin-dashboard' : 'user-dashboard',
      });
  }
  private asset(file: UploadedFile): ProfileAsset {
    return { key: file.key, size: file.size, contentType: file.contentType };
  }
  private assetView(asset: ProfileAsset) {
    return {
      id: this.imageId(asset),
      url: this.s3.getPublicUrl(asset.key),
      size: asset.size,
      contentType: asset.contentType,
    };
  }
  private imageId(asset: ProfileAsset) {
    return createHash('sha256').update(asset.key).digest('hex').slice(0, 32);
  }
  private itemView(item: PortfolioItem) {
    const images = item.images.map((asset) => this.assetView(asset));
    return {
      id: item.id,
      title: item.title,
      technologies: item.technologies,
      ...(item.description ? { description: item.description } : {}),
      ...(item.projectLink ? { projectLink: item.projectLink } : {}),
      ...(item.sourceCodeLink ? { sourceCodeLink: item.sourceCodeLink } : {}),
      images,
      ...(images[0] ? { cover: images[0] } : {}),
      createdAt: item.createdAt,
      ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
    };
  }
  private view(snapshot: ProfileSnapshot, owner = false) {
    const profile = snapshot.profile!;
    return {
      id: snapshot.id,
      verified: Boolean(snapshot.verified),
      fullName: snapshot.fullName,
      headline: profile.headline,
      skills: profile.skills,
      yearsOfExperience: profile.yearsOfExperience,
      ...(profile.about ? { about: profile.about } : {}),
      ...(profile.country ? { country: profile.country } : {}),
      ...(profile.links.length ? { links: profile.links } : {}),
      ...(profile.photo ? { photo: this.assetView(profile.photo) } : {}),
      availability: profile.availability,
      ...(owner
        ? {
            appearInRecommendations: profile.appearInRecommendations,
            isComplete: true,
            revision: snapshot.revision,
          }
        : {}),
      portfolio: profile.portfolio.map((item) => this.itemView(item)),
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
    };
  }
  async mine(user: IdentityUser) {
    this.assertDeveloper(user);
    const saved = await this.profiles.get(user.id);
    if (!saved) throw apiError(401, 'SESSION_INVALID');
    if (!saved.profile)
      return {
        profile: null,
        isComplete: false,
        message: messages.PROFILE_INCOMPLETE,
        missingFields: ['headline', 'skills', 'yearsOfExperience'],
        defaults: {
          fullName: saved.fullName,
          availability: 'Available',
          appearInRecommendations: true,
        },
        nextAction: 'create-profile',
      };
    return { profile: this.view(saved, true), isComplete: true };
  }
  async publicProfile(id: string, viewer?: IdentityUser) {
    const saved = await this.profiles.get(id);
    if (!saved?.profile || saved.complete === false)
      throw apiError(404, 'PROFILE_NOT_FOUND');
    await this.profileViews?.record('Developer', id, viewer);
    return {
      profile: this.view(saved),
      ...(await this.events.publicContext(saved.id, viewer)),
      ...(!saved.profile.portfolio.length
        ? { portfolioMessage: messages.PORTFOLIO_EMPTY }
        : {}),
      defaultAvatar: !saved.profile.photo,
    };
  }
  async save(user: IdentityUser, input: SaveProfileInput, photo?: ImageFile) {
    this.assertDeveloper(user);
    const previous = await this.profiles.get(user.id);
    if (!previous) throw apiError(401, 'SESSION_INVALID');
    if (photo && input.removePhoto)
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('photo', 'PROFILE_PHOTO_INVALID')],
      });
    if (!(await this.skills.validIds(input.skills)))
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('skills', 'SKILL_INVALID')],
      });
    const prepared = await this.media.prepare(
      photo ? [photo] : [],
      'photo',
      'PROFILE_PHOTO_INVALID',
    );
    let uploaded: UploadedFile | undefined;
    let saved: ProfileSnapshot;
    try {
      if (prepared[0])
        uploaded = await this.s3.uploadImage(
          prepared[0],
          `developers/${user.id}/avatar`,
        );
      const updated = await this.profiles.save(
        user.id,
        input,
        previous,
        uploaded ? this.asset(uploaded) : undefined,
      );
      if (!updated) throw apiError(409, 'PROFILE_CHANGED');
      saved = updated;
    } catch (error) {
      if (uploaded) await this.cleanup.remove([uploaded.key]);
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'PROFILE_SAVE_FAILED');
    }
    const previousPhoto = previous.profile?.photo;
    const cleanupComplete =
      previousPhoto && (uploaded || input.removePhoto)
        ? await this.cleanup.remove([previousPhoto.key])
        : true;
    const skillsChanged =
      !previous.profile ||
      previous.profile.skills.slice().sort().join(',') !==
        input.skills.slice().sort().join(',');
    const teamsUpdated = skillsChanged
      ? await this.events.skillsChanged(user.id)
      : true;
    const code = previous.profile ? 'PROFILE_UPDATED' : 'PROFILE_CREATED';
    return {
      code,
      message: messages[code],
      profile: this.view(saved, true),
      ...(!cleanupComplete ? { cleanupPending: true } : {}),
      ...(!teamsUpdated ? { teamSkillsRefreshPending: true } : {}),
    };
  }
  async availability(user: IdentityUser, availability: Availability) {
    this.assertDeveloper(user);
    if (!(await this.profiles.get(user.id))?.profile)
      throw apiError(409, 'AVAILABILITY_PROFILE_REQUIRED');
    try {
      const updated = await this.profiles.availability(user.id, availability);
      if (!updated) throw apiError(409, 'AVAILABILITY_PROFILE_REQUIRED');
      return {
        code: 'AVAILABILITY_UPDATED',
        message: messages.AVAILABILITY_UPDATED,
        availability: updated.profile!.availability,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'AVAILABILITY_SAVE_FAILED');
    }
  }
  async portfolio(user: IdentityUser) {
    this.assertDeveloper(user);
    const saved = await this.profiles.get(user.id);
    if (!saved?.profile) throw apiError(409, 'PORTFOLIO_PROFILE_REQUIRED');
    return {
      items: saved.profile.portfolio.map((item) => this.itemView(item)),
      count: saved.profile.portfolio.length,
      limit: 20,
      canAdd: saved.profile.portfolio.length < 20,
      ...(!saved.profile.portfolio.length
        ? { message: messages.PORTFOLIO_EMPTY }
        : {}),
    };
  }
  async addPortfolio(
    user: IdentityUser,
    input: AddPortfolioInput,
    images: readonly ImageFile[] = [],
  ) {
    this.assertDeveloper(user);
    const previous = await this.profiles.get(user.id);
    if (!previous?.profile) throw apiError(409, 'PORTFOLIO_PROFILE_REQUIRED');
    if (previous.profile.portfolio.length >= 20)
      throw apiError(409, 'PORTFOLIO_LIMIT');
    if (!(await this.skills.validIds(input.technologies)))
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('technologies', 'SKILL_INVALID')],
      });
    if (images.length > 5)
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('images', 'PORTFOLIO_IMAGES_LIMIT')],
      });
    const prepared = await this.media.prepare(
      images,
      'images',
      'PORTFOLIO_IMAGES_INVALID',
    );
    const uploaded: UploadedFile[] = [];
    const id = randomUUID();
    try {
      for (const image of prepared)
        uploaded.push(
          await this.s3.uploadImage(
            image,
            `developers/${user.id}/portfolio/${id}`,
          ),
        );
      const item: PortfolioItem = {
        id,
        ...input,
        images: uploaded.map((file) => this.asset(file)),
        createdAt: new Date(),
      };
      const updated = await this.profiles.addPortfolio(user.id, item);
      if (!updated) {
        const current = await this.profiles.get(user.id);
        throw apiError(
          409,
          current?.profile ? 'PORTFOLIO_LIMIT' : 'PORTFOLIO_PROFILE_REQUIRED',
        );
      }
      return {
        code: 'PORTFOLIO_ADDED',
        message: messages.PORTFOLIO_ADDED,
        item: this.itemView(item),
        count: updated.profile!.portfolio.length,
      };
    } catch (error) {
      await this.cleanup.remove(uploaded.map((file) => file.key));
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'PORTFOLIO_SAVE_FAILED');
    }
  }
  async recommendationCandidates(ids: readonly string[]) {
    return (await this.profiles.candidates(ids, { recommendations: true })).map(
      (row) => this.view(row),
    );
  }
  async portfolioItem(id: string, itemId: string) {
    const saved = await this.profiles.get(id);
    if (!saved?.profile) throw apiError(404, 'PAGE_UNAVAILABLE');
    const item = saved.profile.portfolio.find((v) => v.id === itemId);
    if (!item) throw apiError(404, 'PORTFOLIO_NOT_FOUND');
    return { item: this.itemView(item) };
  }
  async editPortfolio(
    user: IdentityUser,
    itemId: string,
    input: EditPortfolioInput,
    images: readonly ImageFile[] = [],
  ) {
    this.assertDeveloper(user);
    const initial = await this.profiles.get(user.id);
    if (!initial?.profile?.portfolio.some((v) => v.id === itemId))
      throw apiError(404, 'PORTFOLIO_NOT_FOUND');
    if (!(await this.skills.validIds(input.technologies)))
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('technologies', 'SKILL_INVALID')],
      });
    if (input.retainedImageIds.length + images.length > 5)
      throw apiError(400, 'VALIDATION_FAILED', {
        errors: [fieldError('images', 'PORTFOLIO_IMAGES_LIMIT')],
      });
    const prepared = await this.media.prepare(
      images,
      'images',
      'PORTFOLIO_IMAGES_INVALID',
    );
    const uploaded: UploadedFile[] = [];
    try {
      for (const image of prepared)
        uploaded.push(
          await this.s3.uploadImage(
            image,
            `developers/${user.id}/portfolio/${itemId}`,
          ),
        );
      for (let attempt = 0; attempt < 12; attempt++) {
        const saved = await this.profiles.get(user.id);
        const item = saved?.profile?.portfolio.find((v) => v.id === itemId);
        if (!item) throw apiError(404, 'PORTFOLIO_NOT_FOUND');
        const retained = input.retainedImageIds.map((id) =>
          item.images.find((v) => this.imageId(v) === id),
        );
        if (retained.some((v) => !v))
          throw apiError(409, 'PORTFOLIO_IMAGES_CHANGED');
        const all = new Map<string, ProfileAsset>();
        for (const asset of retained) all.set(this.imageId(asset!), asset!);
        uploaded.forEach((v, i) => all.set(`new:${i}`, this.asset(v)));
        const order = input.imageOrder ?? [...all.keys()];
        if (order.length !== all.size || order.some((id) => !all.has(id)))
          throw apiError(400, 'INVALID_REQUEST');
        const {
          retainedImageIds: _retained,
          imageOrder: _order,
          ...fields
        } = input;
        const updated: PortfolioItem = {
          ...item,
          ...fields,
          images: order.map((id) => all.get(id)!),
          updatedAt: new Date(),
        };
        if (
          !(await this.profiles.replacePortfolio(
            user.id,
            updated,
            saved!.revision,
          ))
        )
          continue;
        const kept = new Set(updated.images.map((v) => v.key));
        const clean = await this.cleanup.remove(
          item.images.filter((v) => !kept.has(v.key)).map((v) => v.key),
        );
        return {
          code: 'PORTFOLIO_UPDATED',
          message: messages.PORTFOLIO_UPDATED,
          item: this.itemView(updated),
          ...(!clean ? { cleanupPending: true } : {}),
        };
      }
      throw apiError(409, 'PROFILE_CHANGED');
    } catch (error) {
      await this.cleanup.remove(uploaded.map((v) => v.key));
      if (error instanceof HttpException) throw error;
      throw apiError(503, 'PORTFOLIO_SAVE_FAILED');
    }
  }
  async deletePortfolio(user: IdentityUser, itemId: string) {
    this.assertDeveloper(user);
    for (let attempt = 0; attempt < 12; attempt++) {
      const saved = await this.profiles.get(user.id);
      const item = saved?.profile?.portfolio.find((v) => v.id === itemId);
      if (!item) throw apiError(404, 'PORTFOLIO_NOT_FOUND');
      if (
        !(await this.profiles.removePortfolio(user.id, itemId, saved!.revision))
      )
        continue;
      const clean = await this.cleanup.remove(item.images.map((v) => v.key));
      return {
        code: 'PORTFOLIO_DELETED',
        message: messages.PORTFOLIO_DELETED,
        count: saved!.profile!.portfolio.length - 1,
        canAdd: true,
        ...(!clean ? { cleanupPending: true } : {}),
      };
    }
    throw apiError(409, 'PROFILE_CHANGED');
  }
  async searchCandidates(ids: readonly string[], availability?: Availability) {
    return (await this.profiles.candidates(ids, { availability })).map((row) =>
      this.view(row),
    );
  }
}
