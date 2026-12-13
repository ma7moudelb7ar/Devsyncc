export const accountMessages = {
  VERIFICATION_RESEND_ACCEPTED: {
    en: 'If this email is registered and not yet verified, you will receive a verification link shortly',
    ar: 'إذا كان هذا البريد مسجّلًا ولم يتم التحقق منه، سيصلك رابط تفعيل قريبًا',
  },
  VERIFICATION_RESEND_DELIVERY_FAILED: {
    en: "We couldn't send the email. Please try again later",
    ar: 'تعذّر إرسال الرسالة. يرجى المحاولة لاحقًا',
  },
  ACCOUNT_DELETION_ALLOWED: {
    en: 'Your account can be deleted',
    ar: 'يمكن حذف حسابك',
  },
  ACCOUNT_DELETION_WARNING: {
    en: 'Deleting your account is permanent. Your profile, portfolio and settings will be removed, you will be removed from your teams, and pending applications will be withdrawn.',
    ar: 'حذف الحساب نهائي. سيتم حذف ملفك الشخصي وأعمالك وإعداداتك، وستتم إزالتك من فرقك، وسيتم سحب طلباتك المعلّقة.',
  },
  ACCOUNT_DELETED: { en: 'Your account has been deleted', ar: 'تم حذف حسابك' },
  DELETE_CONFIRMATION_REQUIRED: {
    en: 'Please confirm that you understand',
    ar: 'يرجى تأكيد أنك تفهم ذلك',
  },
  DELETE_CURRENT_PASSWORD_REQUIRED: {
    en: 'Current password is required',
    ar: 'كلمة المرور الحالية مطلوبة',
  },
  DELETE_CURRENT_PASSWORD_INCORRECT: {
    en: 'Current password is incorrect',
    ar: 'كلمة المرور الحالية غير صحيحة',
  },
  DELETE_GOOGLE_CONFIRMATION_REQUIRED: {
    en: 'Please confirm your identity with Google',
    ar: 'يرجى تأكيد هويتك عبر Google',
  },
  DELETE_GOOGLE_ACCOUNT_MISMATCH: {
    en: 'This Google account does not match your account',
    ar: 'حساب Google هذا لا يطابق حسابك',
  },
  DELETE_GOOGLE_REAUTH_REQUIRED: {
    en: 'Please confirm your identity with Google again',
    ar: 'يرجى تأكيد هويتك عبر Google مرة أخرى',
  },
  DELETE_BLOCKED_TEAM_LEAD: {
    en: 'You are the leader of a team. Transfer leadership or disband the team before deleting your account.',
    ar: 'أنت قائد فريق. انقل القيادة أو فُكّ الفريق قبل حذف حسابك.',
  },
  DELETE_BLOCKED_PROJECT: {
    en: 'You have a project in progress. It must be completed or cancelled before you can delete your account.',
    ar: 'لديك مشروع قيد التنفيذ. يجب إكماله أو إلغاؤه قبل أن تتمكن من حذف حسابك.',
  },
  DELETE_BLOCKED_FORMER_PROJECT_MEMBER: {
    en: 'You worked on a project that is still in progress. You can delete your account after it is closed.',
    ar: 'عملت على مشروع لا يزال قيد التنفيذ. يمكنك حذف حسابك بعد إغلاقه.',
  },
  DELETE_BLOCKED_SUSPENDED: {
    en: 'Your account is suspended and cannot be deleted until it is reactivated.',
    ar: 'حسابك موقوف ولا يمكن حذفه إلا بعد إعادة تفعيله.',
  },
  DELETE_ACCOUNT_INACTIVE: {
    en: 'Only an active account can be deleted',
    ar: 'يمكن حذف الحساب النشط فقط',
  },
  DELETE_ACCOUNT_UNSUPPORTED: {
    en: 'Self-service deletion is not available for this account type',
    ar: 'الحذف الذاتي غير متاح لهذا النوع من الحسابات',
  },
  DELETE_ACCOUNT_CHANGED: {
    en: 'Your account changed. Please sign in again before deleting it',
    ar: 'تغيّرت بيانات حسابك. يرجى تسجيل الدخول مجددًا قبل حذفه',
  },
} as const;
