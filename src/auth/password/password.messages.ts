export const passwordMessages = {
  PASSWORD_RESET_REQUESTED: {
    en: 'If this email is registered, you will receive password recovery instructions shortly',
    ar: 'إذا كان هذا البريد مسجّلًا، ستصلك رسالة بتعليمات استعادة الحساب قريبًا',
  },
  PASSWORD_RESET_LINK_INVALID: {
    en: 'This link is invalid or has expired',
    ar: 'هذا الرابط غير صالح أو منتهي الصلاحية',
  },
  PASSWORD_RESET_LINK_VALID: {
    en: 'You can now set a new password',
    ar: 'يمكنك الآن تعيين كلمة مرور جديدة',
  },
  PASSWORD_RESET_SUCCESS: {
    en: 'Your password has been reset. You can now log in',
    ar: 'تمت إعادة تعيين كلمة المرور. يمكنك تسجيل الدخول الآن',
  },
  NEW_PASSWORD_REQUIRED: {
    en: 'New password is required',
    ar: 'كلمة المرور الجديدة مطلوبة',
  },
  CONFIRM_NEW_PASSWORD_REQUIRED: {
    en: 'Please confirm your new password',
    ar: 'يرجى تأكيد كلمة المرور الجديدة',
  },
  CURRENT_PASSWORD_REQUIRED: {
    en: 'Current password is required',
    ar: 'كلمة المرور الحالية مطلوبة',
  },
  CURRENT_PASSWORD_INCORRECT: {
    en: 'Current password is incorrect',
    ar: 'كلمة المرور الحالية غير صحيحة',
  },
  PASSWORD_SAME_AS_CURRENT: {
    en: 'New password must be different from the current password',
    ar: 'يجب أن تختلف كلمة المرور الجديدة عن الحالية',
  },
  PASSWORD_CHANGED: {
    en: 'Your password has been changed',
    ar: 'تم تغيير كلمة المرور',
  },
  PASSWORD_ACCOUNT_REQUIRED: {
    en: 'This account signs in with Google, so it has no password',
    ar: 'هذا الحساب يسجّل الدخول عبر Google، لذلك لا توجد له كلمة مرور',
  },
  PASSWORD_EMAIL_FAILED: {
    en: "We couldn't send the email. Please try again later",
    ar: 'تعذّر إرسال الرسالة. يرجى المحاولة لاحقًا',
  },
  PASSWORD_SESSION_EXPIRED: {
    en: 'Your session has expired. Please log in again',
    ar: 'انتهت جلستك. يرجى تسجيل الدخول مرة أخرى',
  },
} as const;
