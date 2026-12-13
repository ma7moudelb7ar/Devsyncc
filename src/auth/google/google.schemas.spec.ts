import {
  completeGoogleRegistrationSchema,
  googleLoginSchema,
} from './google.schemas.js';

describe('Google request schemas', () => {
  it.each(['Developer', 'Client'])(
    'accepts a completed signup as %s',
    (role) => {
      const result = completeGoogleRegistrationSchema.safeParse({
        idToken: 'google-proof',
        role,
        acceptTerms: true,
      });
      expect(result.success).toBe(true);
    },
  );

  it.each([
    { idToken: 'proof', acceptTerms: true },
    { idToken: 'proof', role: 'Admin', acceptTerms: true },
    { idToken: 'proof', role: 'Developer', acceptTerms: false },
    { idToken: 'proof', role: 'Developer', acceptTerms: 'true' },
  ])(
    'requires one allowed role and explicit boolean terms acceptance',
    (input) => {
      expect(completeGoogleRegistrationSchema.safeParse(input).success).toBe(
        false,
      );
    },
  );

  it.each([
    {},
    { idToken: '' },
    { idToken: 123 },
    { idToken: 'a'.repeat(16_385) },
  ])('requires a bounded Google credential', (input) => {
    expect(googleLoginSchema.safeParse(input).success).toBe(false);
  });

  it('strips attempted privilege and status fields from first-factor requests', () => {
    expect(
      googleLoginSchema.parse({
        idToken: 'proof',
        accountType: 'Admin',
        role: 'Admin',
        status: 'Active',
      }),
    ).toEqual({ idToken: 'proof' });
  });
});
