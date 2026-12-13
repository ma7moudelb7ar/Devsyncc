import { DEFAULT_WEIGHTS, FACTORS, type Weights } from './matching.schemas.js';
export const MATCH_ALGORITHM_VERSION = 'rules-v1';
export interface MatchProfile {
  skills: string[];
  experience: number;
  availability: number;
  quality: number;
  atLimit: boolean;
}
export interface MatchProject {
  requiredSkills: string[];
  preferredSkills?: string[];
  minimumYearsOfExperience?: number;
}
export function matchScore(
  project: MatchProject,
  profile: MatchProfile,
  weights: Weights = DEFAULT_WEIGHTS,
) {
  const covered = project.requiredSkills.filter((s) =>
    profile.skills.includes(s),
  );
  const missing = project.requiredSkills.filter(
    (s) => !profile.skills.includes(s),
  );
  const values = {
    requiredSkills: project.requiredSkills.length
      ? covered.length / project.requiredSkills.length
      : 0,
    preferredSkills: project.preferredSkills?.length
      ? project.preferredSkills.filter((s) => profile.skills.includes(s))
          .length / project.preferredSkills.length
      : null,
    experience:
      project.minimumYearsOfExperience === undefined
        ? null
        : project.minimumYearsOfExperience === 0
          ? 1
          : Math.min(1, profile.experience / project.minimumYearsOfExperience),
    availability: profile.atLimit ? 0 : profile.availability,
    quality: profile.quality,
  };
  const active = FACTORS.filter((f) => values[f] !== null);
  const total = active.reduce((n, f) => n + weights[f], 0);
  const raw = active.map((f) => ({
    factor: f,
    value: values[f]!,
    weight: total ? (weights[f] * 100) / total : 0,
    raw: total ? (values[f]! * weights[f] * 100) / total : 0,
  }));
  const score = Math.round(raw.reduce((n, f) => n + f.raw, 0));
  const shares = raw.map((f) => ({
    factor: f.factor,
    value: f.value,
    weight: f.weight,
    points: Math.floor(f.raw),
    message:
      f.factor === 'requiredSkills'
        ? {
            en: `Covers ${covered.length} of ${project.requiredSkills.length} required skills`,
            ar: `يغطي ${covered.length} من ${project.requiredSkills.length} مهارة مطلوبة`,
          }
        : f.factor === 'preferredSkills'
          ? {
              en: `Covers ${project.preferredSkills!.filter((s) => profile.skills.includes(s)).length} of ${project.preferredSkills!.length} preferred skills`,
              ar: `يغطي ${project.preferredSkills!.filter((s) => profile.skills.includes(s)).length} من ${project.preferredSkills!.length} مهارة مفضلة`,
            }
          : f.factor === 'experience'
            ? {
                en: `${profile.experience} years of experience; ${project.minimumYearsOfExperience} requested`,
                ar: `الخبرة ${profile.experience} سنة؛ المطلوب ${project.minimumYearsOfExperience} سنة`,
              }
            : f.factor === 'availability'
              ? profile.atLimit
                ? {
                    en: 'At the running-project limit',
                    ar: 'بلغ حد المشاريع الجارية',
                  }
                : profile.availability >= 1
                  ? { en: 'Available now', ar: 'متاح الآن' }
                  : profile.availability > 0
                    ? { en: 'Partially available', ar: 'متاح جزئيًا' }
                    : { en: 'Not available now', ar: 'غير متاح حاليًا' }
              : {
                  en: 'Profile completeness, professional verification and portfolio',
                  ar: 'اكتمال الملف والتوثيق المهني والبورتفوليو',
                },
  }));
  let remaining = score - shares.reduce((n, f) => n + f.points, 0);
  for (const f of [...raw].sort(
    (a, b) =>
      (b.raw % 1) - (a.raw % 1) ||
      FACTORS.indexOf(a.factor) - FACTORS.indexOf(b.factor),
  )) {
    if (remaining-- <= 0) break;
    shares.find((s) => s.factor === f.factor)!.points++;
  }
  return {
    algorithmVersion: MATCH_ALGORITHM_VERSION,
    score,
    covered,
    missing,
    factors: shares,
    inactiveFactors: FACTORS.filter((f) => values[f] === null),
    note: {
      en: 'This is a suggestion and not a guarantee of quality',
      ar: 'هذا اقتراح وليس ضمانًا للجودة',
    },
  };
}
