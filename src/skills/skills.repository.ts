import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Schema } from 'mongoose';
import { INITIAL_SKILLS } from './initial-skills.js';
export const SKILL_MODEL = 'Skill';
export interface Skill {
  _id: string;
  name: string;
  category: string;
  active: boolean;
}
export const SkillSchema = new Schema<Skill>({
  _id: String,
  name: { type: String, required: true },
  category: { type: String, required: true },
  active: { type: Boolean, default: true },
});
@Injectable()
export class SkillsRepository implements OnModuleInit {
  constructor(
    @InjectModel(SKILL_MODEL) private readonly skills: Model<Skill>,
  ) {}
  async onModuleInit() {
    await this.skills.init();
    await this.skills.bulkWrite(
      INITIAL_SKILLS.map(({ id, ...skill }) => ({
        updateOne: {
          filter: { _id: id },
          update: { $setOnInsert: { ...skill, active: true } },
          upsert: true,
        },
      })),
    );
  }
  async list(search = '') {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rows = await this.skills
      .find({
        active: true,
        ...(search
          ? {
              $or: [
                { name: { $regex: escaped, $options: 'i' } },
                { _id: { $regex: escaped, $options: 'i' } },
              ],
            }
          : {}),
      })
      .sort({ category: 1, name: 1 })
      .lean()
      .exec();
    return rows.map(({ _id, name, category }) => ({ id: _id, name, category }));
  }
  async validIds(ids: readonly string[]) {
    return (
      (await this.skills
        .countDocuments({ _id: { $in: ids }, active: true })
        .exec()) === ids.length
    );
  }
}
