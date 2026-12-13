import { Module } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';
import { Model, Schema } from 'mongoose';
const RATE_MODEL = 'SuggestionsRateCounter';
interface Counter {
  _id: string;
  hits: number;
  expiresAt: Date;
}
const CounterSchema = new Schema<Counter>({
  _id: String,
  hits: Number,
  expiresAt: Date,
});
CounterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const models = MongooseModule.forFeature([
  { name: RATE_MODEL, schema: CounterSchema },
]);
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [models],
      inject: [getModelToken(RATE_MODEL)],
      useFactory: (counters: Model<Counter>) => ({
        throttlers: [
          { name: 'minute', ttl: 60000, limit: 120 },
          { name: 'burst', ttl: 1000, limit: 10 },
        ],
        storage: {
          increment: async (key: string, ttl: number, limit: number) => {
            const now = Date.now(),
              window = Math.floor(now / ttl),
              expiry = (window + 1) * ttl;
            const row = await counters
              .findByIdAndUpdate(
                `${key}:${window}`,
                {
                  $inc: { hits: 1 },
                  $setOnInsert: { expiresAt: new Date(expiry) },
                },
                { upsert: true, returnDocument: 'after' },
              )
              .lean()
              .exec();
            const seconds = Math.max(1, Math.ceil((expiry - now) / 1000));
            return {
              totalHits: row!.hits,
              timeToExpire: seconds,
              isBlocked: row!.hits > limit,
              timeToBlockExpire: row!.hits > limit ? seconds : 0,
            };
          },
        },
      }),
    }),
  ],
  exports: [ThrottlerModule],
})
export class SuggestionsRateModule {}
