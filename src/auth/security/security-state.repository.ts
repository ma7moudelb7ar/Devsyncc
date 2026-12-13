import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Schema } from 'mongoose';

export interface SecurityState {
  _id: string;
  events: number[];
  blockedUntil: number;
  nextAllowedAt: number;
  leaseId?: string;
  leaseUntil: number;
  expiresAt: Date;
}
export const SECURITY_MODEL = 'AuthSecurityState';
export const SecurityStateSchema = new Schema<SecurityState>({
  _id: String,
  events: { type: [Number], default: [] },
  blockedUntil: { type: Number, default: 0 },
  nextAllowedAt: { type: Number, default: 0 },
  leaseId: String,
  leaseUntil: { type: Number, default: 0 },
  expiresAt: Date,
});
SecurityStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

@Injectable()
export class SecurityStateRepository {
  constructor(
    @InjectModel(SECURITY_MODEL) private readonly records: Model<SecurityState>,
  ) {}

  async read(key: string) {
    return this.records.findById(key).lean().exec();
  }

  async seedEmailCooldown(key: string, now: number) {
    await this.records
      .updateOne(
        { _id: key },
        {
          $max: { nextAllowedAt: now + 60000 },
          $set: { expiresAt: new Date(now + 86400000) },
          $setOnInsert: { events: [], blockedUntil: 0, leaseUntil: 0 },
        },
        { upsert: true },
      )
      .exec();
  }

  async acquire(key: string, leaseId: string, now: number) {
    try {
      await this.records
        .updateOne(
          { _id: key },
          {
            $setOnInsert: {
              events: [],
              blockedUntil: 0,
              nextAllowedAt: 0,
              leaseUntil: 0,
              expiresAt: new Date(now + 86400000),
            },
          },
          { upsert: true },
        )
        .exec();
    } catch (error) {
      if (!(
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 11000
      ))
        throw error;
    }
    return this.records
      .findOneAndUpdate(
        { _id: key, leaseUntil: { $lte: now } },
        {
          $set: {
            leaseId,
            leaseUntil: now + 120000,
            expiresAt: new Date(now + 86400000),
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
  }

  async commitEmail(key: string, leaseId: string, now: number) {
    const result = await this.records
      .updateOne(
        { _id: key, leaseId },
        [
          {
            $set: {
              events: {
                $concatArrays: [
                  {
                    $filter: {
                      input: { $ifNull: ['$events', []] },
                      as: 'at',
                      cond: { $gt: ['$$at', now - 3600000] },
                    },
                  },
                  [now],
                ],
              },
              nextAllowedAt: now + 60000,
              leaseUntil: 0,
              expiresAt: new Date(now + 86400000),
            },
          },
          { $unset: 'leaseId' },
        ],
        { updatePipeline: true },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  async release(key: string, leaseId: string) {
    await this.records
      .updateOne(
        { _id: key, leaseId },
        { $set: { leaseUntil: 0 }, $unset: { leaseId: '' } },
      )
      .exec();
  }

  async failure(key: string, now: number) {
    return this.records
      .findOneAndUpdate(
        { _id: key },
        [
          {
            $set: {
              events: {
                $concatArrays: [
                  {
                    $filter: {
                      input: { $ifNull: ['$events', []] },
                      as: 'at',
                      cond: { $gt: ['$$at', now - 900000] },
                    },
                  },
                  [now],
                ],
              },
              expiresAt: new Date(now + 86400000),
            },
          },
          {
            $set: {
              blockedUntil: {
                $cond: [
                  { $gte: [{ $size: '$events' }, 5] },
                  { $max: [{ $ifNull: ['$blockedUntil', 0] }, now + 900000] },
                  { $ifNull: ['$blockedUntil', 0] },
                ],
              },
            },
          },
        ],
        { upsert: true, returnDocument: 'after', updatePipeline: true },
      )
      .lean()
      .exec();
  }

  async clear(key: string) {
    await this.records.deleteOne({ _id: key }).exec();
  }
}
