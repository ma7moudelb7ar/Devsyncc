import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  TEAM_DOMAIN_EVENT_MODEL,
  TEAM_MODEL,
  type TeamDomainEvent,
  type Team,
} from './team.schema.js';
/** Later Applications/Chat adapters must be idempotent by event._id and
 * authorize access from live membership, never from a delayed event alone. */
export interface TeamDomainAdapter {
  name: string;
  handle(event: TeamDomainEvent): Promise<void>;
  assertCanDisband?(teamId: string): Promise<void>;
}
@Injectable()
export class TeamIntegrationService {
  private adapters = new Map<string, TeamDomainAdapter>();
  constructor(
    @InjectModel(TEAM_DOMAIN_EVENT_MODEL)
    private events: Model<TeamDomainEvent>,
    @InjectModel(TEAM_MODEL) private teams: Model<Team>,
  ) {}
  register(adapter: TeamDomainAdapter) {
    if (this.adapters.has(adapter.name))
      throw new Error('Duplicate team adapter');
    this.adapters.set(adapter.name, adapter);
    return () => this.adapters.delete(adapter.name);
  }
  async assertCanDisband(id: string) {
    for (const adapter of this.adapters.values())
      await adapter.assertCanDisband?.(id);
  }
  async drain() {
    const pending = this.teams
      .find({ 'domainEvents.0': { $exists: true } })
      .select('domainEvents')
      .lean()
      .cursor();
    for await (const team of pending)
      for (const event of team.domainEvents) {
        await this.events
          .updateOne(
            { _id: event._id },
            { $setOnInsert: { ...event, delivered: [] } },
            { upsert: true },
          )
          .exec();
        await this.teams
          .updateOne(
            { _id: team._id },
            { $pull: { domainEvents: { _id: event._id } } },
          )
          .exec();
      }
    for (const adapter of this.adapters.values()) {
      const events = this.events
        .find({ delivered: { $ne: adapter.name } })
        .sort({ createdAt: 1, _id: 1 })
        .limit(100)
        .lean()
        .cursor();
      for await (const event of events) {
        await adapter.handle(event);
        await this.events
          .updateOne(
            { _id: event._id },
            { $addToSet: { delivered: adapter.name } },
          )
          .exec();
      }
    }
  }
}
