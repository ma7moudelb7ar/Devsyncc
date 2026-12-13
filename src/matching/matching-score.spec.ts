import { matchScore } from './matching-score.js';
import { DEFAULT_WEIGHTS, weightsSchema } from './matching.schemas.js';
const profile = {
  skills: ['nestjs', 'mongodb'],
  experience: 3,
  availability: 1,
  quality: 0.3,
  atLimit: false,
};
describe('explainable matching', () => {
  it('redistributes absent factors and produces integer shares that sum exactly to the score', () => {
    const result = matchScore(
      { requiredSkills: ['nestjs', 'mongodb'] },
      profile,
    );
    expect(result.inactiveFactors).toEqual(['preferredSkills', 'experience']);
    expect(result.factors.reduce((n, f) => n + f.points, 0)).toBe(result.score);
    expect(result.score).toBe(91);
  });
  it('rewards coverage and keeps both sides identical under default weights', () => {
    const project = {
      requiredSkills: ['nestjs', 'mongodb'],
      preferredSkills: ['react'],
      minimumYearsOfExperience: 5,
    };
    const full = matchScore(project, profile),
      partial = matchScore(project, { ...profile, skills: ['nestjs'] });
    expect(full.score).toBeGreaterThan(partial.score);
    expect(matchScore(project, profile, DEFAULT_WEIGHTS)).toEqual(full);
    expect(full.missing).toEqual([]);
  });
  it('reduces availability at project capacity without removing a candidate', () => {
    expect(
      matchScore({ requiredSkills: ['nestjs'] }, { ...profile, atLimit: true })
        .score,
    ).toBeLessThan(matchScore({ requiredSkills: ['nestjs'] }, profile).score);
  });
  it('rejects protected factors, invalid totals, required-skill minimums and non-five steps', () => {
    for (const weights of [
      { ...DEFAULT_WEIGHTS, name: 5 },
      { ...DEFAULT_WEIGHTS, requiredSkills: 25, quality: 35 },
      { ...DEFAULT_WEIGHTS, quality: 11 },
      { ...DEFAULT_WEIGHTS, availability: 10 },
    ])
      expect(weightsSchema.safeParse(weights).success).toBe(false);
  });
});
