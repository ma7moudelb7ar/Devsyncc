import {
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from './password.schemas.js';

describe('Password schemas', () => {
  const validReset = {
    token: 'a'.repeat(64),
    newPassword: 'StrongPass9',
    confirmNewPassword: 'StrongPass9',
  };
  const validChange = {
    currentPassword: 'CurrentPass9',
    newPassword: 'StrongPass9',
    confirmNewPassword: 'StrongPass9',
  };

  it('normalizes forgot-password email and strips unrelated client fields', () => {
    expect(
      forgotPasswordSchema.parse({
        email: ' VISITOR@Example.com ',
        role: 'Admin',
      }),
    ).toEqual({ email: 'visitor@example.com' });
  });

  it.each([
    [{}, 'EMAIL_REQUIRED'],
    [{ email: '' }, 'EMAIL_REQUIRED'],
    [{ email: ' ' }, 'EMAIL_REQUIRED'],
    [{ email: 'broken' }, 'EMAIL_INVALID'],
  ])('rejects missing or invalid email (%j)', (input, expected) => {
    const result = forgotPasswordSchema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success)
      expect(
        result.error.issues.some((issue) => issue.message === expected),
      ).toBe(true);
  });

  it.each([
    ['abc', 'abc'],
    ['lowercase9', 'lowercase9'],
    ['UPPERCASE9', 'UPPERCASE9'],
    ['NoNumberHere', 'NoNumberHere'],
  ])(
    'enforces the registration password strength rules (%s)',
    (password, confirmation) => {
      const result = resetPasswordSchema.safeParse({
        ...validReset,
        newPassword: password,
        confirmNewPassword: confirmation,
      });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(
          result.error.issues.some(
            (issue) =>
              issue.path[0] === 'newPassword' &&
              issue.message === 'PASSWORD_WEAK',
          ),
        ).toBe(true);
    },
  );

  it('keeps exact password values, including leading and trailing spaces', () => {
    const password = ' StrongPass9 ';
    expect(
      resetPasswordSchema.parse({
        ...validReset,
        newPassword: password,
        confirmNewPassword: password,
      }).newPassword,
    ).toBe(password);
  });

  it('accepts exactly 72 UTF-8 bytes but rejects a longer Unicode password', () => {
    const atLimit = 'Aa1' + 'ا'.repeat(34) + 'x';
    expect(Buffer.byteLength(atLimit, 'utf8')).toBe(72);
    expect(
      resetPasswordSchema.safeParse({
        ...validReset,
        newPassword: atLimit,
        confirmNewPassword: atLimit,
      }).success,
    ).toBe(true);
    const tooLong = atLimit + 'x';
    const result = resetPasswordSchema.safeParse({
      ...validReset,
      newPassword: tooLong,
      confirmNewPassword: tooLong,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.message === 'PASSWORD_TOO_LONG',
        ),
      ).toBe(true);
  });

  it.each([
    [
      { newPassword: '', confirmNewPassword: 'StrongPass9' },
      'NEW_PASSWORD_REQUIRED',
      'newPassword',
    ],
    [
      { newPassword: 'StrongPass9', confirmNewPassword: '' },
      'CONFIRM_NEW_PASSWORD_REQUIRED',
      'confirmNewPassword',
    ],
    [
      { newPassword: 'StrongPass9', confirmNewPassword: 'OtherPass9' },
      'PASSWORDS_DO_NOT_MATCH',
      'confirmNewPassword',
    ],
    [{ token: 'broken' }, 'PASSWORD_RESET_LINK_INVALID', 'token'],
  ])('returns the right field code (%j)', (overrides, code, field) => {
    const result = resetPasswordSchema.safeParse({
      ...validReset,
      ...overrides,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.message === code && issue.path[0] === field,
        ),
      ).toBe(true);
  });

  it('requires the current password for a change', () => {
    const result = changePasswordSchema.safeParse({
      ...validChange,
      currentPassword: '',
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.message === 'CURRENT_PASSWORD_REQUIRED',
        ),
      ).toBe(true);
  });

  it('does not let bcrypt silently truncate a current password used for identity confirmation', () => {
    const result = changePasswordSchema.safeParse({
      ...validChange,
      currentPassword: 'x'.repeat(73),
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) =>
            issue.path[0] === 'currentPassword' &&
            issue.message === 'PASSWORD_TOO_LONG',
        ),
      ).toBe(true);
  });

  it('strips status, reset digests, session IDs, and role from change requests', () => {
    expect(
      changePasswordSchema.parse({
        ...validChange,
        status: 'Active',
        role: 'Admin',
        verificationTokenHash: 'untrusted',
        sessionId: 'another-device',
      }),
    ).toEqual(validChange);
  });
});
