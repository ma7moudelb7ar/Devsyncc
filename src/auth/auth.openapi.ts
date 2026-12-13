import { schemaRef } from '../common/api.openapi.js';
import type { ReferenceObject, SchemaObject } from '@nestjs/swagger';
import { z } from 'zod';
import {
  deleteAccountSchema,
  resendVerificationSchema,
} from './account/account.schema.js';
import {
  completeGoogleRegistrationSchema,
  googleLoginSchema,
} from './google/google.schemas.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from './password/password.schemas.js';
import { registerSchema } from './register.schema.js';
import {
  completeMfaSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
} from './session/login.schema.js';
import { messages } from '../common/api-messages.js';
import { UserRole, UserStatus } from '../users/user.schema.js';

export const requestSchemaNames = new Map<unknown, string>([
  [registerSchema, 'RegisterRequest'],
  [loginSchema, 'LoginRequest'],
  [refreshSchema, 'RefreshRequest'],
  [logoutSchema, 'LogoutRequest'],
  [completeMfaSchema, 'TwoFactorRequest'],
  [googleLoginSchema, 'GoogleLoginRequest'],
  [completeGoogleRegistrationSchema, 'GoogleRegistrationRequest'],
  [forgotPasswordSchema, 'ForgotPasswordRequest'],
  [resetPasswordSchema, 'ResetPasswordRequest'],
  [changePasswordSchema, 'ChangePasswordRequest'],
  [resendVerificationSchema, 'ResendVerificationRequest'],
  [deleteAccountSchema, 'DeleteAccountRequest'],
]);

const email = 'developer@example.com';

const password = 'ExamplePass123!';

const newPassword = 'NewExamplePass456!';

const linkToken = 'a'.repeat(64);

const challengeToken = 'b'.repeat(64);

const accessToken = 'example.access.token';

const refreshToken = 'example.refresh.token';

const googleIdToken = 'example.google.id-token';

const publicUser = {
  id: '507f1f77bcf86cd799439011',
  fullName: 'DevSync Example User',
  email,
  role: UserRole.Developer,
  status: UserStatus.PendingVerification,
};

const sessionUser = {
  ...publicUser,
  status: UserStatus.Active,
  accountType: 'User',
  hasPassword: true,
  permissions: 'full',
};

const tokens = {
  accessToken,
  refreshToken,
  expiresIn: 900,
  refreshExpiresIn: 604800,
  tokenType: 'Bearer',
};

export const apiExamples = {
  email,
  password,
  newPassword,
  verificationToken: linkToken,
  resetToken: linkToken,
  challengeToken,
  accessToken,
  refreshToken,
  googleIdToken,
  publicUser,
  sessionUser,
  register: {
    fullName: publicUser.fullName,
    email,
    password,
    confirmPassword: password,
    role: UserRole.Developer,
    acceptTerms: true,
  },
  login: { email, password },
  refresh: { refreshToken },
  logout: { refreshToken },
  twoFactor: { challengeToken, code: '123456' },
  googleLogin: { idToken: googleIdToken },
  googleRegistration: {
    idToken: googleIdToken,
    role: UserRole.Developer,
    acceptTerms: true,
  },
  forgotPassword: { email },
  resetPassword: {
    token: linkToken,
    newPassword,
    confirmNewPassword: newPassword,
  },
  changePassword: {
    currentPassword: password,
    newPassword,
    confirmNewPassword: newPassword,
  },
  resendVerification: { email },
  deleteAccount: { currentPassword: password, confirmDeletion: true },
  registrationResponse: {
    code: 'REGISTRATION_SUCCESS',
    message: messages.REGISTRATION_SUCCESS,
    user: publicUser,
    nextAction: 'verify-email',
  },
  tokenPairResponse: {
    code: 'LOGIN_SUCCESS',
    message: messages.LOGIN_SUCCESS,
    user: sessionUser,
    ...tokens,
    nextAction: 'user-dashboard',
  },
  refreshResponse: { code: 'TOKEN_REFRESHED', ...tokens },
  mfaChallengeResponse: {
    code: 'MFA_REQUIRED',
    message: messages.MFA_REQUIRED,
    challengeToken,
    expiresIn: 300,
    nextAction: 'two-factor',
  },
  googleRegistrationRequiredResponse: {
    code: 'GOOGLE_REGISTRATION_REQUIRED',
    message: messages.GOOGLE_REGISTRATION_REQUIRED,
    nextAction: 'complete-registration',
    user: {
      id: publicUser.id,
      fullName: publicUser.fullName,
      email,
      status: UserStatus.Active,
    },
  },
  meResponse: { user: sessionUser, nextAction: 'user-dashboard' },
  logoutResponse: {
    code: 'LOGOUT_SUCCESS',
    message: messages.LOGOUT_SUCCESS,
    clearDeviceData: true,
    nextAction: 'login',
  },
  verifyEmailResponse: {
    code: 'EMAIL_VERIFIED',
    message: messages.EMAIL_VERIFIED,
    nextAction: 'login',
  },
  resendVerificationResponse: {
    code: 'VERIFICATION_RESEND_ACCEPTED',
    message: messages.VERIFICATION_RESEND_ACCEPTED,
  },
  forgotPasswordResponse: {
    code: 'PASSWORD_RESET_REQUESTED',
    message: messages.PASSWORD_RESET_REQUESTED,
  },
  resetLinkResponse: {
    code: 'PASSWORD_RESET_LINK_VALID',
    message: messages.PASSWORD_RESET_LINK_VALID,
    nextAction: 'reset-password',
  },
  passwordResetResponse: {
    code: 'PASSWORD_RESET_SUCCESS',
    message: messages.PASSWORD_RESET_SUCCESS,
    nextAction: 'login',
    notificationQueued: true,
  },
  passwordChangedResponse: {
    code: 'PASSWORD_CHANGED',
    message: messages.PASSWORD_CHANGED,
    notificationQueued: true,
  },
  deletionEligibilityResponse: {
    code: 'ACCOUNT_DELETION_ALLOWED',
    message: messages.ACCOUNT_DELETION_ALLOWED,
    warning: messages.ACCOUNT_DELETION_WARNING,
    canDelete: true,
    requires: { password: true, google: false, twoFactor: false },
  },
  accountDeletedResponse: {
    code: 'ACCOUNT_DELETED',
    message: messages.ACCOUNT_DELETED,
    nextAction: 'home',
    confirmationEmailQueued: true,
  },
};

function requestSchema(
  source: z.ZodType,
  description: string,
  properties: Record<string, SchemaObject>,
  example: unknown,
  extra: SchemaObject = {},
): SchemaObject {
  const schema = z.toJSONSchema(source, {
    io: 'input',
    target: 'openapi-3.0',
    unrepresentable: 'any',
  }) as SchemaObject;
  const documentedProperties = { ...schema.properties };
  for (const [name, annotations] of Object.entries(properties)) {
    documentedProperties[name] = {
      ...documentedProperties[name],
      ...annotations,
    };
  }
  return {
    ...schema,
    description,
    properties: documentedProperties,
    example,
    ...extra,
  };
}

const emailProperty: SchemaObject = {
  type: 'string',
  format: 'email',
  minLength: 1,
  description:
    'A valid email address. Leading/trailing whitespace is removed and the value is lowercased.',
  example: email,
};

const newPasswordProperty: SchemaObject = {
  type: 'string',
  format: 'password',
  writeOnly: true,
  minLength: 8,
  maxLength: 72,
  pattern: '^(?=[\\s\\S]*[A-Z])(?=[\\s\\S]*[a-z])(?=[\\s\\S]*[0-9])[\\s\\S]*$',
  description:
    'At least 8 characters, including an uppercase letter, a lowercase letter and a digit. Maximum 72 UTF-8 bytes (multi-byte characters count as more than one byte).',
  example: password,
};

const currentPasswordProperty: SchemaObject = {
  type: 'string',
  format: 'password',
  writeOnly: true,
  description: 'The current password of this account. Maximum 72 UTF-8 bytes.',
  example: password,
};

const linkTokenProperty: SchemaObject = {
  type: 'string',
  pattern: '^[a-f0-9]{64}$',
  minLength: 64,
  maxLength: 64,
  writeOnly: true,
  example: linkToken,
};

const googleIdTokenProperty: SchemaObject = {
  type: 'string',
  writeOnly: true,
  description:
    'A genuine Google ID token issued for the backend WEB_CLIENT_ID. Obtain it through Google sign-in; a Google OAuth access token is not accepted. The example is a nonfunctional placeholder.',
  example: googleIdToken,
};

const roleProperty: SchemaObject = {
  type: 'string',
  enum: Object.values(UserRole),
  description: 'Exactly one account role, selected once during registration.',
  example: UserRole.Developer,
};

const termsProperty: SchemaObject = {
  type: 'boolean',
  enum: [true],
  description: 'Must be true to accept the Terms and Privacy Policy.',
};

const tokenProperties: Record<string, SchemaObject> = {
  accessToken: {
    type: 'string',
    readOnly: true,
    description:
      'JWT access token. Use Authorization: Bearer <accessToken> on protected operations. The example is not a valid token.',
    example: accessToken,
  },
  refreshToken: {
    type: 'string',
    readOnly: true,
    description:
      'JWT refresh token. Store the latest returned value; refresh rotates it and replay of an old value revokes the session.',
    example: refreshToken,
  },
  expiresIn: {
    type: 'integer',
    enum: [900],
    description: 'Access token lifetime in seconds (15 minutes).',
    example: 900,
  },
  refreshExpiresIn: {
    type: 'integer',
    minimum: 1,
    maximum: 604800,
    description:
      'Remaining refresh session lifetime in seconds. Sessions expire after 7 days; rotation does not extend that deadline.',
    example: 604800,
  },
  tokenType: { type: 'string', enum: ['Bearer'] },
};

const messageProperties: Record<string, SchemaObject | ReferenceObject> = {
  code: { type: 'string', description: 'Stable application result code.' },
  message: schemaRef('BilingualMessage'),
};

function responseSchema(
  code: string,
  properties: Record<string, SchemaObject | ReferenceObject>,
  example: unknown,
): SchemaObject {
  const combined = {
    ...messageProperties,
    code: { type: 'string', enum: [code] },
    ...properties,
  };
  return {
    type: 'object',
    required: Object.keys(combined),
    properties: combined,
    example,
  };
}

export const apiSchemas: Record<string, SchemaObject> = {
  RegisterRequest: requestSchema(
    registerSchema,
    'Create a pending password account and send its 24-hour, single-use verification link. confirmPassword must match password. Unknown fields are ignored.',
    {
      fullName: {
        minLength: 2,
        maxLength: 100,
        description: 'Full name, trimmed before validating its length.',
      },
      email: emailProperty,
      password: newPasswordProperty,
      confirmPassword: {
        type: 'string',
        format: 'password',
        writeOnly: true,
        description: 'Must exactly match password.',
        example: password,
      },
      role: roleProperty,
      acceptTerms: termsProperty,
    },
    apiExamples.register,
  ),
  LoginRequest: requestSchema(
    loginSchema,
    'Sign in using a verified password account. MFA-enabled accounts return a challenge instead of session tokens.',
    {
      email: emailProperty,
      password: {
        type: 'string',
        format: 'password',
        writeOnly: true,
        description: 'Existing account password.',
        example: password,
      },
    },
    apiExamples.login,
  ),
  RefreshRequest: requestSchema(
    refreshSchema,
    'Exchange the latest refresh token for a new access/refresh pair.',
    {
      refreshToken: {
        writeOnly: true,
        description:
          'The latest refreshToken returned by login, Google sign-in, MFA completion or refresh.',
        example: refreshToken,
      },
    },
    apiExamples.refresh,
  ),
  LogoutRequest: requestSchema(
    logoutSchema,
    'Ends the current device session. Provide its refreshToken, or its access token in Authorization. The body is optional and logout succeeds for absent/expired tokens.',
    {
      refreshToken: {
        writeOnly: true,
        description:
          'Optional refresh token identifying the device session to end.',
        example: refreshToken,
      },
    },
    apiExamples.logout,
  ),
  TwoFactorRequest: requestSchema(
    completeMfaSchema,
    'Complete sign-in using the five-minute challengeToken plus an authenticator code or an unused recoveryCode. If both proofs are supplied, recoveryCode takes precedence.',
    {
      challengeToken: {
        ...linkTokenProperty,
        example: challengeToken,
        description:
          'The challengeToken returned by password or Google sign-in.',
      },
      code: {
        writeOnly: true,
        description:
          'Current authenticator TOTP. Required when recoveryCode is not supplied.',
        example: '123456',
      },
      recoveryCode: {
        writeOnly: true,
        description: 'An unused recovery code. May replace code.',
        example: 'example-recovery-code',
      },
    },
    apiExamples.twoFactor,
    { anyOf: [{ required: ['code'] }, { required: ['recoveryCode'] }] },
  ),
  GoogleLoginRequest: requestSchema(
    googleLoginSchema,
    'Verify a Google identity. New identities must complete role and terms before session tokens can be issued.',
    { idToken: googleIdTokenProperty },
    apiExamples.googleLogin,
  ),
  GoogleRegistrationRequest: requestSchema(
    completeGoogleRegistrationSchema,
    'Complete an identity previously returned as GOOGLE_REGISTRATION_REQUIRED. The Google token must prove the same identity.',
    {
      idToken: googleIdTokenProperty,
      role: roleProperty,
      acceptTerms: termsProperty,
    },
    apiExamples.googleRegistration,
  ),
  ForgotPasswordRequest: requestSchema(
    forgotPasswordSchema,
    'Request a one-hour, single-use password reset link. The response is neutral for unknown/ineligible accounts. Eligible Google-only accounts receive a Google sign-in reminder.',
    { email: emailProperty },
    apiExamples.forgotPassword,
  ),
  ResetPasswordRequest: requestSchema(
    resetPasswordSchema,
    'Consume a reset token and end all sessions. Pending password accounts become verified. confirmNewPassword must exactly match newPassword.',
    {
      token: {
        ...linkTokenProperty,
        description:
          'The token copied from the password reset email. Single use, expires in one hour.',
      },
      newPassword: { ...newPasswordProperty, example: newPassword },
      confirmNewPassword: {
        type: 'string',
        format: 'password',
        writeOnly: true,
        description: 'Must exactly match newPassword.',
        example: newPassword,
      },
    },
    apiExamples.resetPassword,
  ),
  ChangePasswordRequest: requestSchema(
    changePasswordSchema,
    'Change a password account password. newPassword must differ from currentPassword and match confirmNewPassword. Keeps the authenticated device session and ends other sessions.',
    {
      currentPassword: { ...currentPasswordProperty, maxLength: 72 },
      newPassword: { ...newPasswordProperty, example: newPassword },
      confirmNewPassword: {
        type: 'string',
        format: 'password',
        writeOnly: true,
        description: 'Must exactly match newPassword.',
        example: newPassword,
      },
    },
    apiExamples.changePassword,
  ),
  ResendVerificationRequest: requestSchema(
    resendVerificationSchema,
    'Supply email or the current verificationToken (including an expired link). Used/superseded tokens are rejected. If both fields are provided, email takes precedence. Unknown and active emails receive the same neutral response.',
    {
      email: emailProperty,
      verificationToken: {
        ...linkTokenProperty,
        description:
          'The current verification link token of a pending account; the backend resolves the email.',
      },
    },
    apiExamples.resendVerification,
    { anyOf: [{ required: ['email'] }, { required: ['verificationToken'] }] },
  ),
  DeleteAccountRequest: requestSchema(
    deleteAccountSchema,
    'Permanently delete the authenticated active regular account. Check eligibility first. Password accounts require currentPassword; Google-only accounts require googleIdToken issued within the last five minutes for the same Google identity. MFA-enabled accounts additionally require code or recoveryCode. confirmDeletion must be true.',
    {
      currentPassword: { ...currentPasswordProperty, maxLength: 72 },
      googleIdToken: {
        ...googleIdTokenProperty,
        description:
          'Google-only accounts: matching Google ID token issued within the last five minutes.',
      },
      code: {
        writeOnly: true,
        description:
          'Current authenticator TOTP, required for MFA-enabled accounts unless recoveryCode is supplied.',
        example: '123456',
      },
      recoveryCode: {
        writeOnly: true,
        description:
          'Unused recovery code for an MFA-enabled account. Takes precedence over code.',
        example: 'example-recovery-code',
      },
      confirmDeletion: {
        type: 'boolean',
        enum: [true],
        description:
          'Explicit confirmation that account deletion is permanent.',
      },
    },
    apiExamples.deleteAccount,
    {
      anyOf: [
        { required: ['currentPassword'] },
        { required: ['googleIdToken'] },
      ],
    },
  ),
  PublicUser: {
    type: 'object',
    required: ['id', 'fullName', 'email', 'role', 'status'],
    properties: {
      id: { type: 'string', readOnly: true, example: publicUser.id },
      fullName: { type: 'string', example: publicUser.fullName },
      email: { type: 'string', format: 'email', example: email },
      role: roleProperty,
      status: { type: 'string', enum: Object.values(UserStatus) },
    },
    example: publicUser,
  },
  SessionUser: {
    type: 'object',
    required: [
      'id',
      'fullName',
      'email',
      'role',
      'accountType',
      'status',
      'hasPassword',
      'permissions',
    ],
    properties: {
      id: { type: 'string', readOnly: true, example: publicUser.id },
      fullName: { type: 'string' },
      email: { type: 'string', format: 'email' },
      role: roleProperty,
      accountType: { type: 'string', enum: ['User', 'Admin'] },
      status: { type: 'string', enum: Object.values(UserStatus) },
      hasPassword: {
        type: 'boolean',
        description: 'False for Google-only identities.',
      },
      profileComplete: {
        type: 'boolean',
        description:
          'Present for regular Developers. True after a valid full profile save.',
      },
      requiresProfileCompletion: {
        type: 'boolean',
        description:
          'Show the incomplete-profile banner while true; not an automatic redirect.',
      },
      profilePrompt: {
        ...schemaRef('BilingualMessage'),
        description:
          'Localized incomplete-profile banner; omitted when complete.',
      },
      profilePath: { type: 'string', example: '/developers/me/profile' },
      permissions: {
        type: 'string',
        enum: ['full', 'limited'],
        description: 'Suspended accounts have limited permissions.',
      },
      suspension: {
        type: 'object',
        description:
          'Present for suspended accounts; individual suspension fields may be absent.',
        properties: {
          reason: { type: 'string' },
          message: { type: 'string' },
          endsAt: { type: 'string', format: 'date-time' },
        },
      },
    },
    example: sessionUser,
  },
  RegistrationResponse: responseSchema(
    'REGISTRATION_SUCCESS',
    {
      user: schemaRef('PublicUser'),
      nextAction: { type: 'string', enum: ['verify-email'] },
    },
    apiExamples.registrationResponse,
  ),
  TokenPairResponse: responseSchema(
    'LOGIN_SUCCESS',
    {
      user: schemaRef('SessionUser'),
      ...tokenProperties,
      nextAction: {
        type: 'string',
        enum: ['user-dashboard', 'admin-dashboard'],
      },
    },
    apiExamples.tokenPairResponse,
  ),
  RefreshResponse: {
    type: 'object',
    required: ['code', ...Object.keys(tokenProperties)],
    properties: {
      code: { type: 'string', enum: ['TOKEN_REFRESHED'] },
      ...tokenProperties,
    },
    example: apiExamples.refreshResponse,
  },
  MfaChallengeResponse: responseSchema(
    'MFA_REQUIRED',
    {
      challengeToken: {
        type: 'string',
        pattern: '^[a-f0-9]{64}$',
        readOnly: true,
        description: 'Single-use sign-in challenge. It is not an access token.',
        example: challengeToken,
      },
      expiresIn: {
        type: 'integer',
        enum: [300],
        description: 'Challenge lifetime in seconds.',
      },
      nextAction: { type: 'string', enum: ['two-factor'] },
    },
    apiExamples.mfaChallengeResponse,
  ),
  GoogleRegistrationRequiredResponse: responseSchema(
    'GOOGLE_REGISTRATION_REQUIRED',
    {
      nextAction: { type: 'string', enum: ['complete-registration'] },
      user: {
        type: 'object',
        required: ['id', 'fullName', 'email', 'status'],
        properties: {
          id: { type: 'string', readOnly: true },
          fullName: { type: 'string' },
          email: { type: 'string', format: 'email' },
          status: { type: 'string', enum: Object.values(UserStatus) },
        },
      },
    },
    apiExamples.googleRegistrationRequiredResponse,
  ),
  MeResponse: {
    type: 'object',
    required: ['user', 'nextAction'],
    properties: {
      user: schemaRef('SessionUser'),
      nextAction: {
        type: 'string',
        enum: ['user-dashboard', 'admin-dashboard'],
      },
    },
    example: apiExamples.meResponse,
  },
  LogoutResponse: responseSchema(
    'LOGOUT_SUCCESS',
    {
      clearDeviceData: {
        type: 'boolean',
        enum: [true],
        description: 'Clients should clear local session data.',
      },
      nextAction: { type: 'string', enum: ['login'] },
    },
    apiExamples.logoutResponse,
  ),
  MessageResponse: {
    type: 'object',
    required: ['code', 'message'],
    properties: {
      ...messageProperties,
      nextAction: {
        type: 'string',
        description: 'Present for successful email verification; value: login.',
      },
    },
    example: apiExamples.resendVerificationResponse,
  },
  PasswordResetResponse: responseSchema(
    'PASSWORD_RESET_SUCCESS',
    {
      nextAction: { type: 'string', enum: ['login'] },
      notificationQueued: {
        type: 'boolean',
        description:
          'Whether the follow-up email was accepted for background delivery. False does not undo the password reset.',
      },
    },
    apiExamples.passwordResetResponse,
  ),
  PasswordChangedResponse: responseSchema(
    'PASSWORD_CHANGED',
    {
      notificationQueued: {
        type: 'boolean',
        description:
          'Whether the follow-up email was accepted for background delivery. False does not undo the password change.',
      },
    },
    apiExamples.passwordChangedResponse,
  ),
  ResetLinkResponse: responseSchema(
    'PASSWORD_RESET_LINK_VALID',
    { nextAction: { type: 'string', enum: ['reset-password'] } },
    apiExamples.resetLinkResponse,
  ),
  DeletionEligibilityResponse: responseSchema(
    'ACCOUNT_DELETION_ALLOWED',
    {
      warning: schemaRef('BilingualMessage'),
      canDelete: { type: 'boolean', enum: [true] },
      requires: {
        type: 'object',
        required: ['password', 'google', 'twoFactor'],
        properties: {
          password: { type: 'boolean' },
          google: { type: 'boolean' },
          twoFactor: { type: 'boolean' },
        },
      },
    },
    apiExamples.deletionEligibilityResponse,
  ),
  AccountDeletedResponse: responseSchema(
    'ACCOUNT_DELETED',
    {
      nextAction: { type: 'string', enum: ['home'] },
      confirmationEmailQueued: {
        type: 'boolean',
        description:
          'Whether the confirmation email was accepted for background delivery. False does not restore the deleted account.',
      },
    },
    apiExamples.accountDeletedResponse,
  ),
};
apiSchemas.AccountDeletedResponse!.properties!.cleanupPending = {
  type: 'boolean',
  description:
    'Account deletion completed; profile asset cleanup is pending. MongoDB cleanup jobs retry S3 deletion when recorded.',
};
