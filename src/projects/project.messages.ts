export const projectMessages = {
  SEARCH_FAILED: {
    en: 'Search is temporarily unavailable. Please retry',
    ar: 'البحث غير متاح مؤقتًا. حاول مجددًا',
  },
  PROJECT_EDITED: { en: 'Project saved', ar: 'تم حفظ المشروع' },
  PROJECT_EDIT_BLOCKED: {
    en: 'Only Draft and Open projects can be edited',
    ar: 'يمكن تعديل المسودة والمشروع المفتوح فقط',
  },
  PROJECT_ENGAGEMENT_LOCKED: {
    en: 'Engagement type cannot change after the first application',
    ar: 'لا يمكن تغيير نوع التعاقد بعد أول تقديم',
  },
  PROJECT_CLOSED: {
    en: 'Project closed permanently',
    ar: 'تم إغلاق المشروع نهائيًا',
  },
  PROJECT_CLOSE_BLOCKED: {
    en: 'This project cannot be closed with this outcome',
    ar: 'لا يمكن إغلاق المشروع بهذه النتيجة',
  },
  PROJECT_ALREADY_CLOSED: {
    en: 'Project is already closed',
    ar: 'المشروع مغلق بالفعل',
  },
  PROJECT_DRAFT_DELETED: {
    en: 'Draft permanently deleted',
    ar: 'تم حذف المسودة نهائيًا',
  },
  PROJECT_FILES_INVALID: {
    en: 'Choose a nonempty PDF, DOCX, XLSX, PPTX, TXT, PNG or JPG file, up to 10 MiB',
    ar: 'اختر ملف PDF أو DOCX أو XLSX أو PPTX أو TXT أو PNG أو JPG غير فارغ بحجم أقصى 10 ميجابايت',
  },
  PROJECT_FILES_LIMIT: {
    en: 'A project can have at most five reference files',
    ar: 'الحد الأقصى خمسة ملفات مراجع للمشروع',
  },
  PROJECT_FILE_UNSAFE: {
    en: 'The file failed the security scan',
    ar: 'لم يجتز الملف الفحص الأمني',
  },
  PROJECT_SCAN_UNAVAILABLE: {
    en: 'File scanning is temporarily unavailable. Please retry',
    ar: 'فحص الملفات غير متاح مؤقتًا. حاول مجددًا',
  },
  PROJECT_PRIVATE_STORAGE_REQUIRED: {
    en: 'Private attachment storage is not configured',
    ar: 'تخزين المرفقات الخاص غير مجهز',
  },
  SEARCH_KEYWORD_INVALID: {
    en: 'Enter between 2 and 100 characters, or leave search empty',
    ar: 'اكتب من حرفين إلى 100 حرف أو اترك البحث فارغًا',
  },
  SEARCH_FILTER_INVALID: {
    en: 'Please correct the selected filters',
    ar: 'يرجى تصحيح فلاتر البحث',
  },
  SEARCH_EMPTY: {
    en: 'No results match your search and filters',
    ar: 'لا توجد نتائج مطابقة للبحث والفلاتر',
  },
  PROJECTS_EMPTY: { en: 'You have no projects yet', ar: 'ليس لديك مشاريع بعد' },
  PROJECTS_TAB_EMPTY: {
    en: 'No projects in this tab',
    ar: 'لا توجد مشاريع في هذا القسم',
  },
} as const;
