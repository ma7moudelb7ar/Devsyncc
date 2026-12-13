import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Schema } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { S3Service } from '../storage/s3.service.js';
import { USER_MODEL, type User } from '../users/user.schema.js';
export const ASSET_CLEANUP_MODEL = 'ProfileAssetCleanup';
export interface AssetCleanupJob {
  _id: string;
  keys: string[];
  attempts: number;
  nextAt: Date;
  leaseUntil: Date;
  createdAt: Date;
}
export const AssetCleanupSchema = new Schema<AssetCleanupJob>({
  _id: String,
  keys: [String],
  attempts: { type: Number, default: 0 },
  nextAt: { type: Date, default: () => new Date(0) },
  leaseUntil: { type: Date, default: () => new Date(0) },
  createdAt: { type: Date, default: Date.now },
});
AssetCleanupSchema.index({ nextAt: 1, leaseUntil: 1 });
@Injectable()
export class AssetCleanupService
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(AssetCleanupService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private referenceAdapters: ((
    keys: readonly string[],
  ) => Promise<string[]>)[] = [];
  registerReferences(adapter: (keys: readonly string[]) => Promise<string[]>) {
    this.referenceAdapters.push(adapter);
  }
  constructor(
    @InjectModel(ASSET_CLEANUP_MODEL)
    private readonly jobs: Model<AssetCleanupJob>,
    @Inject(S3Service) private readonly s3: S3Service,
    @InjectModel(USER_MODEL) private readonly users: Model<User>,
  ) {}
  onApplicationBootstrap() {
    this.timer = setInterval(() => this.startDrain(), 30_000);
    this.timer.unref();
    this.startDrain();
  }
  private startDrain() {
    if (!this.running)
      this.running = this.drain()
        .catch(() => {
          this.logger.warn('Could not process pending profile asset cleanup.');
        })
        .finally(() => {
          this.running = undefined;
        });
  }
  async beforeApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }
  async remove(keys: readonly string[], jobId?: string): Promise<boolean> {
    if (!keys.length) return true;
    const unique = [...new Set(keys)];
    try {
      const id = jobId ?? randomUUID();
      await this.jobs
        .updateOne(
          { _id: id },
          { $setOnInsert: { keys: unique } },
          { upsert: true },
        )
        .exec();
      return await this.process(id);
    } catch {
      // Still attempt cleanup if the queue cannot be written.
      try {
        await this.s3.deleteFiles(await this.unreferenced(unique));
        return true;
      } catch {
        this.logger.error(
          'Could not record or complete profile asset cleanup.',
        );
        return false;
      }
    }
  }
  private async unreferenced(keys: readonly string[]) {
    const ownerIds = [
      ...new Set(
        keys.flatMap(
          (key) =>
            /^(?:developers|clients)\/([a-f0-9]{24})\//.exec(key)?.[1] ?? [],
        ),
      ),
    ];
    const rows = await this.users
      .find({ _id: { $in: ownerIds } })
      .select('developerProfile clientProfile')
      .lean<Pick<User, 'developerProfile' | 'clientProfile'>[]>()
      .exec();
    const referenced = new Set(
      rows.flatMap((row) => [
        ...(row.clientProfile?.photo ? [row.clientProfile.photo.key] : []),
        ...(row.developerProfile?.photo
          ? [row.developerProfile.photo.key]
          : []),
        ...(row.developerProfile?.portfolio.flatMap((item) =>
          item.images.map((image) => image.key),
        ) ?? []),
      ]),
    );
    for (const adapter of this.referenceAdapters)
      for (const key of await adapter(keys)) referenced.add(key);
    return keys.filter((key) => !referenced.has(key));
  }
  async drain() {
    const jobs = await this.jobs
      .find({ nextAt: { $lte: new Date() }, leaseUntil: { $lte: new Date() } })
      .limit(10)
      .select('_id')
      .lean()
      .exec();
    for (const job of jobs) await this.process(job._id);
  }
  private async process(id: string): Promise<boolean> {
    const now = new Date();
    const job = await this.jobs
      .findOneAndUpdate(
        { _id: id, nextAt: { $lte: now }, leaseUntil: { $lte: now } },
        { $set: { leaseUntil: new Date(now.getTime() + 120_000) } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!job) return false;
    try {
      // A MongoDB write may have committed even if its response was lost. Do
      // not erase an image that the current authoritative profile references.
      await this.s3.deleteFiles(await this.unreferenced(job.keys));
      await this.jobs.deleteOne({ _id: id }).exec();
      return true;
    } catch {
      await this.jobs
        .updateOne(
          { _id: id },
          {
            $inc: { attempts: 1 },
            $set: {
              leaseUntil: new Date(0),
              nextAt: new Date(
                Date.now() +
                  Math.min(3_600_000, 60_000 * 2 ** Math.min(job.attempts, 6)),
              ),
            },
          },
        )
        .exec();
      this.logger.warn('Profile asset cleanup is pending retry.');
      return false;
    }
  }
}
