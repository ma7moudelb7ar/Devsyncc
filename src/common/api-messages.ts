import { HttpException } from '@nestjs/common';
import { messagingMessages } from '../messaging/messaging.messages.js';
import { accountMessages } from '../auth/account/account.messages.js';
import { googleMessages } from '../auth/google/google.messages.js';
import { passwordMessages } from '../auth/password/password.messages.js';
import { profileMessages } from '../profiles/profile.messages.js';
import { teamLifecycleMessages } from '../teams/team-lifecycle.messages.js';
import { projectMessages } from '../projects/project.messages.js';
import { applicationMessages } from '../applications/application.messages.js';
import { matchingMessages } from '../matching/matching.messages.js';

export const messages = {
  ...matchingMessages,
  ...messagingMessages,
  ...applicationMessages,
  ...projectMessages,
  ...teamLifecycleMessages,
  ...profileMessages,
  ...accountMessages,
  ...googleMessages,
  ...passwordMessages,
  TOO_MANY_ATTEMPTS: {
    en: 'Too many attempts. Please try again later',
    ar: 'محاولات كثيرة. يرجى المحاولة لاحقًا',
  },
  EMAIL_COOLDOWN: {
    en: 'Please wait before requesting another email',
    ar: 'يرجى الانتظار قبل طلب رسالة أخرى',
  },
  SECURITY_OPERATION_FAILED: {
    en: 'We could not complete this request. Please try again later',
    ar: 'تعذر إكمال الطلب. يرجى المحاولة لاحقًا',
  },
  LOGIN_SUCCESS: { en: 'You are now logged in', ar: 'تم تسجيل دخولك' },
  INVALID_CREDENTIALS: {
    en: 'Incorrect email or password',
    ar: 'البريد الإلكتروني أو كلمة المرور غير صحيحة',
  },
  EMAIL_NOT_VERIFIED: {
    en: 'Please verify your email before logging in',
    ar: 'يرجى التحقق من بريدك الإلكتروني قبل تسجيل الدخول',
  },
  SESSION_INVALID: {
    en: 'Your session has expired. Please log in again',
    ar: 'انتهت جلستك. يرجى تسجيل الدخول مرة أخرى',
  },
  LOGOUT_SUCCESS: { en: 'You have been logged out', ar: 'تم تسجيل خروجك' },
  REFRESH_TOKEN_REQUIRED: {
    en: 'Refresh token is required',
    ar: 'رمز تجديد الجلسة مطلوب',
  },
  MFA_REQUIRED: {
    en: 'Two-step verification is required',
    ar: 'التحقق بخطوتين مطلوب',
  },
  MFA_CODE_REQUIRED: { en: 'Code is required', ar: 'الرمز مطلوب' },
  MFA_CODE_INVALID: {
    en: 'The code is incorrect or expired',
    ar: 'الرمز غير صحيح أو منتهي الصلاحية',
  },
  MFA_RECOVERY_INVALID: {
    en: 'The recovery code is incorrect or already used',
    ar: 'رمز الاسترداد غير صحيح أو مستخدم بالفعل',
  },
  MFA_CHALLENGE_EXPIRED: {
    en: 'The verification expired. Please sign in again',
    ar: 'انتهت صلاحية التحقق، يرجى تسجيل الدخول مرة أخرى',
  },
  MFA_LOCKED: {
    en: 'Too many wrong codes. Try again in 15 minutes',
    ar: 'رموز خاطئة كثيرة، حاول مرة أخرى بعد 15 دقيقة',
  },
  MFA_UNAVAILABLE: {
    en: 'Two-step verification is unavailable. Please contact support',
    ar: 'التحقق بخطوتين غير متاح. يرجى التواصل مع الدعم',
  },
  VALIDATION_FAILED: {
    en: 'Please correct the invalid fields',
    ar: 'يرجى تصحيح الحقول غير الصالحة',
  },
  INVALID_REQUEST: { en: 'Invalid request', ar: 'الطلب غير صالح' },
  FULL_NAME_REQUIRED: { en: 'Full name is required', ar: 'الاسم الكامل مطلوب' },
  FULL_NAME_LENGTH: {
    en: 'Full name must be between 2 and 100 characters',
    ar: 'يجب أن يتراوح الاسم الكامل بين 2 و100 حرف',
  },
  EMAIL_REQUIRED: { en: 'Email is required', ar: 'البريد الإلكتروني مطلوب' },
  EMAIL_INVALID: {
    en: 'Please enter a valid email address',
    ar: 'يرجى إدخال بريد إلكتروني صحيح',
  },
  EMAIL_ALREADY_REGISTERED: {
    en: 'This email is already registered',
    ar: 'هذا البريد الإلكتروني مسجّل بالفعل',
  },
  PASSWORD_REQUIRED: { en: 'Password is required', ar: 'كلمة المرور مطلوبة' },
  PASSWORD_WEAK: {
    en: 'Password must be at least 8 characters and include uppercase, lowercase and a number',
    ar: 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل وتتضمن حرفًا كبيرًا وحرفًا صغيرًا ورقمًا',
  },
  PASSWORD_TOO_LONG: {
    en: 'Password must not exceed 72 UTF-8 bytes',
    ar: 'يجب ألا تتجاوز كلمة المرور 72 بايت بترميز UTF-8',
  },
  CONFIRM_PASSWORD_REQUIRED: {
    en: 'Please confirm your password',
    ar: 'يرجى تأكيد كلمة المرور',
  },
  PASSWORDS_DO_NOT_MATCH: {
    en: 'Passwords do not match',
    ar: 'كلمتا المرور غير متطابقتين',
  },
  ROLE_REQUIRED: { en: 'Please choose your role', ar: 'يرجى اختيار دورك' },
  TERMS_NOT_ACCEPTED: {
    en: 'You must accept the Terms and Privacy Policy',
    ar: 'يجب الموافقة على الشروط وسياسة الخصوصية',
  },
  REGISTRATION_SUCCESS: {
    en: 'Your account was created. A verification link will arrive in your email shortly',
    ar: 'تم إنشاء حسابك. سيصلك رابط تفعيل على بريدك الإلكتروني قريبًا',
  },
  VERIFICATION_EMAIL_FAILED: {
    en: 'Your account was created, but we could not send the verification email. Please request a new link.',
    ar: 'تم إنشاء حسابك، لكن تعذر إرسال بريد التحقق. يرجى طلب رابط جديد.',
  },
  EMAIL_VERIFIED: {
    en: 'Your email is verified. You can now log in',
    ar: 'تم التحقق من بريدك. يمكنك تسجيل الدخول الآن',
  },
  VERIFICATION_LINK_EXPIRED: {
    en: 'This link has expired',
    ar: 'انتهت صلاحية هذا الرابط',
  },
  VERIFICATION_LINK_INVALID: {
    en: 'This link is invalid or already used',
    ar: 'هذا الرابط غير صالح أو مستخدم من قبل',
  },
  PORTFOLIO_NOT_FOUND: {
    en: 'This item no longer exists',
    ar: 'هذا العمل لم يعد موجودًا',
  },
  PORTFOLIO_UPDATED: { en: 'Portfolio item updated', ar: 'تم تعديل العمل' },
  PORTFOLIO_DELETED: {
    en: 'Portfolio item permanently deleted',
    ar: 'تم حذف العمل نهائيًا',
  },
  PORTFOLIO_IMAGES_CHANGED: {
    en: 'Some images were removed. Reload this item',
    ar: 'تم حذف بعض الصور. أعد تحميل العمل',
  },
  PORTFOLIO_EMPTY: {
    en: 'No portfolio items yet',
    ar: 'لا توجد أعمال حتى الآن',
  },
  PAGE_UNAVAILABLE: {
    en: 'This page is not available',
    ar: 'هذه الصفحة غير متاحة',
  },
  CLIENT_ONLY: {
    en: 'Only active Client accounts can edit this profile',
    ar: 'تعديل الملف متاح لحساب العميل النشط فقط',
  },
  CLIENT_PROFILE_UPDATED: {
    en: 'Client profile updated',
    ar: 'تم تحديث ملف العميل',
  },
  TEAM_NAME_TAKEN: {
    en: 'This team name is already used',
    ar: 'اسم الفريق مستخدم بالفعل',
  },
  TEAM_LEAD_LIMIT: {
    en: 'You can lead at most three teams',
    ar: 'يمكنك قيادة ثلاثة فرق بحد أقصى',
  },
  TEAM_PROFILE_REQUIRED: {
    en: 'Complete your developer profile first',
    ar: 'أكمل ملف المطور أولًا',
  },
  TEAM_LEAD_ONLY: {
    en: 'Only the current team lead can do this',
    ar: 'هذه العملية متاحة لقائد الفريق الحالي فقط',
  },
  TEAM_FULL: {
    en: 'This team has reached ten members',
    ar: 'وصل الفريق إلى عشرة أعضاء',
  },
  TEAM_MEMBER_EXISTS: {
    en: 'This developer is already a team member',
    ar: 'المطور عضو في الفريق بالفعل',
  },
  INVITATION_PENDING: {
    en: 'An unexpired invitation already exists',
    ar: 'توجد دعوة سارية بالفعل',
  },
  INVITATION_LIMIT: {
    en: 'A team can have at most ten pending invitations',
    ar: 'يمكن للفريق إرسال عشر دعوات سارية بحد أقصى',
  },
  INVITATION_COOLDOWN: {
    en: 'Wait seven days after a declined invitation',
    ar: 'انتظر سبعة أيام بعد رفض الدعوة',
  },
  INVITATION_EXPIRED: {
    en: 'This invitation has expired',
    ar: 'انتهت صلاحية الدعوة',
  },
  INVITATION_ANSWERED: {
    en: 'This invitation was already answered',
    ar: 'تم الرد على هذه الدعوة بالفعل',
  },
  INVITATION_SENT: { en: 'Invitation sent', ar: 'تم إرسال الدعوة' },
  INVITATION_ACCEPTED: { en: 'You joined the team', ar: 'تم انضمامك للفريق' },
  INVITATION_DECLINED: { en: 'Invitation declined', ar: 'تم رفض الدعوة' },
  TEAM_CREATED: { en: 'Team created', ar: 'تم إنشاء الفريق' },
  TEAM_UPDATED: { en: 'Team updated', ar: 'تم تحديث الفريق' },
  DELETE_BLOCKED_TEAM_LEAD: {
    en: 'Transfer leadership or disband your teams before deleting your account',
    ar: 'انقل قيادة فرقك أو احذفها قبل حذف الحساب',
  },
  TEAM_BUSY: {
    en: 'Your account is being updated. Try again',
    ar: 'يتم تحديث حسابك، حاول مرة أخرى',
  },
  TEAM_SAVE_FAILED: {
    en: 'Could not save. Please try again',
    ar: 'تعذر الحفظ، حاول مرة أخرى',
  },
} as const;

export type MessageCode = keyof typeof messages;

export function apiError(
  statusCode: number,
  code: MessageCode,
  details: Record<string, unknown> = {},
): HttpException {
  const limits: Partial<Record<MessageCode, { en: string; ar: string }>> = {
    TEAM_LEAD_LIMIT: {
      en: 'Teams led per user',
      ar: 'عدد الفرق التي يقودها المستخدم',
    },
    TEAM_FULL: { en: 'Members per team', ar: 'عدد أعضاء الفريق' },
    APPLICATION_PENDING_LIMIT: {
      en: 'Pending individual applications',
      ar: 'طلبات الأفراد المعلقة',
    },
    APPLICATION_TEAM_PENDING_LIMIT: {
      en: 'Pending team applications',
      ar: 'طلبات الفريق المعلقة',
    },
    APPLICATION_RUNNING_LIMIT: {
      en: 'Concurrent projects per developer',
      ar: 'المشاريع الجارية للمطور',
    },
    SAVED_SEARCH_LIMIT: { en: 'Saved searches', ar: 'الأبحاث المحفوظة' },
    PROJECT_DRAFT_LIMIT: { en: 'Project drafts', ar: 'مسودات المشاريع' },
    PROJECT_PUBLISH_LIMIT: {
      en: 'Lifetime free publications',
      ar: 'مرات النشر المجانية طوال عمر الحساب',
    },
    PROJECT_FILES_LIMIT: {
      en: 'Reference files per project',
      ar: 'الملفات المرجعية للمشروع',
    },
  };
  const label = limits[code];
  const message =
    label && typeof details.limit === 'number'
      ? {
          en: `${label.en}: the current limit is ${details.limit}`,
          ar: `${label.ar}: الحد الحالي ${details.limit}`,
        }
      : messages[code];
  return new HttpException(
    { statusCode, code, message, ...details },
    statusCode,
  );
}

export function fieldError(field: string, code: MessageCode) {
  return { field, code, message: messages[code] };
}
