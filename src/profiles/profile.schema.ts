import { Schema } from 'mongoose';
export const AVAILABILITY_VALUES = [
  'Available',
  'Busy',
  'Not Available',
] as const;
export type Availability = (typeof AVAILABILITY_VALUES)[number];
export interface ProfileAsset {
  key: string;
  size: number;
  contentType: string;
}
export interface PortfolioItem {
  id: string;
  title: string;
  description?: string;
  technologies: string[];
  projectLink?: string;
  sourceCodeLink?: string;
  images: ProfileAsset[];
  createdAt: Date;
  updatedAt?: Date;
}
export interface DeveloperProfile {
  headline: string;
  about?: string;
  skills: string[];
  yearsOfExperience: number;
  country?: string;
  links: string[];
  photo?: ProfileAsset;
  availability: Availability;
  appearInRecommendations: boolean;
  portfolio: PortfolioItem[];
  createdAt: Date;
  updatedAt: Date;
}
export const assetSchema = new Schema<ProfileAsset>(
  {
    key: { type: String, required: true },
    size: { type: Number, required: true },
    contentType: { type: String, required: true },
  },
  { _id: false },
);
export const portfolioSchema = new Schema<PortfolioItem>(
  {
    id: { type: String, required: true },
    title: { type: String, required: true, maxlength: 100 },
    description: { type: String, maxlength: 1000 },
    technologies: {
      type: [String],
      required: true,
      validate: (values: string[]) => values.length >= 1 && values.length <= 10,
    },
    projectLink: String,
    sourceCodeLink: String,
    images: {
      type: [assetSchema],
      default: [],
      validate: (values: unknown[]) => values.length <= 5,
    },
    createdAt: { type: Date, required: true },
    updatedAt: Date,
  },
  { _id: false },
);
export const DeveloperProfileSchema = new Schema<DeveloperProfile>(
  {
    headline: { type: String, required: true, maxlength: 80 },
    about: { type: String, maxlength: 1000 },
    skills: {
      type: [String],
      required: true,
      validate: (values: string[]) => values.length >= 1 && values.length <= 20,
    },
    yearsOfExperience: {
      type: Number,
      required: true,
      min: 0,
      max: 50,
      validate: Number.isInteger,
    },
    country: String,
    links: {
      type: [String],
      default: [],
      validate: (values: string[]) => values.length <= 3,
    },
    photo: { type: assetSchema },
    availability: {
      type: String,
      enum: AVAILABILITY_VALUES,
      default: 'Available',
      required: true,
    },
    appearInRecommendations: { type: Boolean, default: true },
    portfolio: {
      type: [portfolioSchema],
      default: [],
      validate: (values: unknown[]) => values.length <= 20,
    },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { _id: false },
);
