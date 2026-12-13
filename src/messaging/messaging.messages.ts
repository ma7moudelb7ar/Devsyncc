export const messagingMessages = {
  APPLICATION_REJECTION_REASON_LONG: {
    en: 'Reason must not exceed 500 characters',
    ar: 'السبب لا يجب أن يتجاوز 500 حرف',
  },
  APPLICATION_REJECTION_REASON_CONTENT: {
    en: 'Links and tags are not allowed in the reason',
    ar: 'غير مسموح بالروابط أو الرموز في السبب',
  },
  APPLICATION_REJECTED: {
    en: 'The application was rejected',
    ar: 'تم رفض الطلب',
  },
  DIRECT_INVALID: {
    en: 'Please correct the invitation fields',
    ar: 'يرجى تصحيح بيانات الدعوة',
  },
  DIRECT_UNAVAILABLE: {
    en: 'This invitation is not available',
    ar: 'هذه الدعوة غير متاحة',
  },
  DIRECT_DECIDED: {
    en: 'This invitation can no longer be answered',
    ar: 'لم يعد من الممكن الرد على هذه الدعوة',
  },
  DIRECT_DUPLICATE: {
    en: 'This party already has a pending invitation or application',
    ar: 'لهذا الطرف دعوة أو طلب معلق بالفعل',
  },
  DIRECT_LIMIT: {
    en: 'This project has reached the limit of 10 pending invitations',
    ar: 'وصل المشروع إلى الحد الأقصى وهو 10 دعوات معلقة',
  },
  DIRECT_SENT: { en: 'Invitation sent', ar: 'تم إرسال الدعوة' },
  DIRECT_ACCEPTED: {
    en: 'Invitation accepted. The project is now In Progress',
    ar: 'تم قبول الدعوة. المشروع الآن قيد التنفيذ',
  },
  DIRECT_DECLINED: { en: 'Invitation declined', ar: 'تم رفض الدعوة' },
  CHAT_UNAVAILABLE: {
    en: 'You are not allowed to view this conversation',
    ar: 'غير مسموح لك بعرض هذه المحادثة',
  },
  CHAT_READ_ONLY: {
    en: 'This conversation is read-only',
    ar: 'هذه المحادثة للقراءة فقط',
  },
  CHAT_TEXT_INVALID: {
    en: 'Write a message of 1 to 2000 characters',
    ar: 'اكتب رسالة من حرف إلى 2000 حرف',
  },
  CHAT_RATE: {
    en: 'You are sending messages too fast. Please wait a moment',
    ar: 'أنت ترسل الرسائل بسرعة كبيرة، يرجى الانتظار قليلًا',
  },
  CHAT_SEARCH_RATE: {
    en: 'You are searching too fast. Please wait a moment',
    ar: 'أنت تبحث بسرعة كبيرة، يرجى الانتظار قليلًا',
  },
  CHAT_FILES_INVALID: {
    en: 'Choose up to 5 safe supported nonempty files, 10 MiB each',
    ar: 'اختر حتى 5 ملفات آمنة مدعومة وغير فارغة، بحد 10 ميجابايت لكل ملف',
  },
  CHAT_QUOTA: {
    en: 'This conversation has reached its file storage limit',
    ar: 'وصلت المحادثة إلى الحد الأقصى لمساحة الملفات',
  },
  CHAT_FILES_PRIVATE: {
    en: 'Private chat storage is not ready',
    ar: 'التخزين الخاص للشات غير جاهز',
  },
  CHAT_INFO_OWNER: {
    en: 'Message info is available only for your messages',
    ar: 'معلومات الرسالة متاحة لرسائلك فقط',
  },
  CHAT_ID_CONFLICT: {
    en: 'This request ID was already used for different content',
    ar: 'تم استخدام معرّف الطلب لمحتوى مختلف بالفعل',
  },
  CHAT_INVALID: {
    en: 'Please correct the messaging fields',
    ar: 'يرجى تصحيح بيانات المحادثة',
  },
} as const;
