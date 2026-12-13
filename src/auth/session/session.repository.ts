import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Schema } from 'mongoose';

export interface AuthSession {
  _id: string;
  userId: string;
  authVersion: number;
  refreshHash: string;
  expiresAt: Date;
  revokedAt?: Date;
  method: string;
  mfa: boolean;
}
export interface AuthChallenge {
  _id: string;
  userId: string;
  authVersion: number;
  method: 'password' | 'google';
  expiresAt: Date;
}
export const SESSION_MODEL = 'AuthSession';
export const CHALLENGE_MODEL = 'AuthChallenge';
export const AuthSessionSchema = new Schema<AuthSession>({
  _id: String,
  userId: { type: String, required: true, index: true },
  authVersion: { type: Number, required: true },
  refreshHash: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  revokedAt: Date,
  method: String,
  mfa: Boolean,
});
AuthSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const AuthChallengeSchema = new Schema<AuthChallenge>({
  _id: String,
  userId: { type: String, required: true, index: true },
  authVersion: Number,
  method: String,
  expiresAt: Date,
});
AuthChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

@Injectable()
export class SessionRepository {
  constructor(
    @InjectModel(SESSION_MODEL) private readonly sessions: Model<AuthSession>,
    @InjectModel(CHALLENGE_MODEL)
    private readonly challenges: Model<AuthChallenge>,
  ) {}
  async create(session: AuthSession) {
    await this.sessions.create(session);
  }
  async find(id: string) {
    return this.sessions
      .findOne({
        _id: id,
        revokedAt: { $exists: false },
        expiresAt: { $gt: new Date() },
      })
      .lean()
      .exec();
  }
  async rotate(id: string, oldHash: string, newHash: string) {
    return (
      (
        await this.sessions
          .updateOne(
            {
              _id: id,
              refreshHash: oldHash,
              revokedAt: { $exists: false },
              expiresAt: { $gt: new Date() },
            },
            { $set: { refreshHash: newHash } },
          )
          .exec()
      ).modifiedCount === 1
    );
  }
  async revoke(id: string) {
    await this.sessions
      .updateOne(
        { _id: id },
        { $set: { revokedAt: new Date() }, $unset: { refreshHash: '' } },
      )
      .exec();
  }
  async revokeAll(userId: string, except?: string, version?: number) {
    await this.sessions
      .updateMany(
        { userId, ...(except ? { _id: { $ne: except } } : {}) },
        { $set: { revokedAt: new Date() }, $unset: { refreshHash: '' } },
      )
      .exec();
    if (except && version !== undefined)
      await this.sessions
        .updateOne(
          { _id: except, userId, revokedAt: { $exists: false } },
          { $set: { authVersion: version } },
        )
        .exec();
    await this.challenges.deleteMany({ userId }).exec();
  }
  async createChallenge(challenge: AuthChallenge) {
    await this.challenges.create(challenge);
  }
  async findChallenge(id: string) {
    return this.challenges
      .findOne({ _id: id, expiresAt: { $gt: new Date() } })
      .lean()
      .exec();
  }
  async consumeChallenge(id: string) {
    return (
      (
        await this.challenges
          .deleteOne({ _id: id, expiresAt: { $gt: new Date() } })
          .exec()
      ).deletedCount === 1
    );
  }
  async purgeUser(userId: string) {
    await this.sessions.deleteMany({ userId }).exec();
    await this.challenges.deleteMany({ userId }).exec();
  }
}
