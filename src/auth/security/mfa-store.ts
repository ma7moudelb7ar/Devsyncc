import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { MfaStore, TotpRecord } from '@nestjs/authentication';
import { Model, Schema, type ClientSession } from 'mongoose';

export interface MfaDocument {
  _id: string;
  totp?: TotpRecord;
  recoveryCodes: string[];
  failures: number[];
  expiresAt?: Date;
}
export const MFA_MODEL = 'AuthMfa';
export const MfaSchema = new Schema<MfaDocument>({
  _id: String,
  totp: {
    secret: String,
    confirmed: Boolean,
    pendingSecret: String,
    lastUsedStep: Number,
  },
  recoveryCodes: { type: [String], default: [] },
  failures: { type: [Number], default: [] },
  expiresAt: Date,
});
MfaSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

@Injectable()
export class MongoMfaStore implements MfaStore {
  private session?: ClientSession;
  withSession(session: ClientSession) {
    const store = new MongoMfaStore(this.records);
    store.session = session;
    return store;
  }
  constructor(
    @InjectModel(MFA_MODEL) private readonly records: Model<MfaDocument>,
  ) {}
  async getTotp(userId: string) {
    const record = await this.records
      .findById(userId)
      .lean()
      .session(this.session ?? null)
      .exec();
    return record?.totp?.secret ? record.totp : undefined;
  }
  async saveTotp(userId: string, record: TotpRecord | null) {
    if (!record) {
      await this.records
        .updateOne({ _id: userId }, { $unset: { totp: '' } })
        .session(this.session ?? null)
        .exec();
      return;
    }
    await this.records
      .updateOne(
        { _id: userId },
        [
          {
            $set: {
              totp: {
                ...record,
                lastUsedStep: {
                  $max: [
                    { $ifNull: ['$totp.lastUsedStep', -1] },
                    record.lastUsedStep ?? -1,
                  ],
                },
              },
            },
          },
        ],
        { upsert: true, updatePipeline: true },
      )
      .session(this.session ?? null)
      .exec();
  }
  async claimTotpStep(userId: string, step: number) {
    return (
      (
        await this.records
          .updateOne(
            {
              _id: userId,
              'totp.secret': { $exists: true },
              $or: [
                { 'totp.lastUsedStep': { $exists: false } },
                { 'totp.lastUsedStep': { $lt: step } },
              ],
            },
            { $set: { 'totp.lastUsedStep': step } },
          )
          .session(this.session ?? null)
          .exec()
      ).modifiedCount === 1
    );
  }
  async saveRecoveryCodes(userId: string, hashes: string[]) {
    await this.records
      .updateOne(
        { _id: userId },
        { $set: { recoveryCodes: hashes } },
        { upsert: true },
      )
      .session(this.session ?? null)
      .exec();
  }
  async consumeRecoveryCode(userId: string, hash: string) {
    return (
      (
        await this.records
          .updateOne(
            { _id: userId, recoveryCodes: hash },
            { $pull: { recoveryCodes: hash } },
          )
          .session(this.session ?? null)
          .exec()
      ).modifiedCount === 1
    );
  }
  async countRecoveryCodes(userId: string) {
    return (
      (
        await this.records
          .findById(userId)
          .lean()
          .session(this.session ?? null)
          .exec()
      )?.recoveryCodes?.length ?? 0
    );
  }
  async recordMfaFailure(userId: string, windowMs: number, now: number) {
    const record = await this.records
      .findOneAndUpdate(
        { _id: userId },
        [
          {
            $set: {
              failures: {
                $concatArrays: [
                  {
                    $filter: {
                      input: { $ifNull: ['$failures', []] },
                      as: 'at',
                      cond: { $gt: ['$$at', now - windowMs] },
                    },
                  },
                  [now],
                ],
              },
            },
          },
        ],
        { upsert: true, returnDocument: 'after', updatePipeline: true },
      )
      .lean()
      .session(this.session ?? null)
      .exec();
    return record?.failures.length ?? 0;
  }
  async countMfaFailures(userId: string, windowMs: number, now: number) {
    return (
      (
        await this.records
          .findById(userId)
          .lean()
          .session(this.session ?? null)
          .exec()
      )?.failures?.filter((at) => at > now - windowMs).length ?? 0
    );
  }
  async clearMfaFailures(userId: string) {
    await this.records
      .updateOne({ _id: userId }, { $set: { failures: [] } })
      .session(this.session ?? null)
      .exec();
  }
  async deleteUser(userId: string) {
    await this.records
      .deleteMany({
        _id: {
          $in: [
            userId,
            `${userId}:login`,
            `${userId}:delete-account`,
            `${userId}:setup`,
            `${userId}:setup:failures`,
          ],
        },
      })
      .session(this.session ?? null)
      .exec();
  }
}
