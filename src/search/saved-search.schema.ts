import { Schema } from 'mongoose';
import type { SearchInput } from './search.schemas.js';
export const SAVED_SEARCH_MODEL = 'SavedSearch';
export const SEARCH_OBSERVATION_MODEL = 'SavedSearchObservation';
export interface SavedSearch {
  _id: string;
  userId: string;
  name: string;
  query: SearchInput;
  fingerprint: string;
  alerts: boolean;
  generation: number;
  createdAt: Date;
  baselineAt: Date;
  lastCheckedDay?: string;
  revision: number;
}
export const SavedSearchSchema = new Schema<SavedSearch>({
  _id: String,
  userId: String,
  name: String,
  query: Schema.Types.Mixed,
  fingerprint: String,
  alerts: { type: Boolean, default: true },
  generation: { type: Number, default: 0 },
  createdAt: Date,
  baselineAt: Date,
  lastCheckedDay: String,
  revision: { type: Number, default: 0 },
});
SavedSearchSchema.index({ userId: 1, fingerprint: 1 }, { unique: true });
SavedSearchSchema.index({ alerts: 1, lastCheckedDay: 1 });
export interface SearchObservation {
  _id: string;
  searchId: string;
  itemId: string;
  generation: number;
  alerted: boolean;
  pendingTaskId?: string;
}
export const SearchObservationSchema = new Schema<SearchObservation>({
  _id: String,
  searchId: String,
  itemId: String,
  generation: Number,
  alerted: { type: Boolean, default: false },
  pendingTaskId: String,
});
SearchObservationSchema.index({ searchId: 1 });
