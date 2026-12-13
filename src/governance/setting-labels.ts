import type { SettingKey } from './governance.schemas.js';

export const SETTING_LABELS: Record<SettingKey, { en: string; ar: string }> = {
  teamMaxMembers: {
    en: 'Maximum team members',
    ar: 'الحد الأقصى لأعضاء الفريق',
  },
  teamMinActiveMembers: {
    en: 'Minimum active team members',
    ar: 'الحد الأدنى لأعضاء الفريق النشط',
  },
  teamsLed: { en: 'Teams led per developer', ar: 'عدد الفرق بقيادة المطور' },
  projectDrafts: {
    en: 'Project drafts per client',
    ar: 'مسودات المشاريع لكل عميل',
  },
  developerRunningProjects: {
    en: 'Concurrent developer projects',
    ar: 'مشاريع المطور المتزامنة',
  },
  freePostings: {
    en: 'Lifetime free project publications',
    ar: 'مرات نشر المشاريع المجانية',
  },
  savedSearches: {
    en: 'Saved searches per user',
    ar: 'عمليات البحث المحفوظة للمستخدم',
  },
  projectFiles: {
    en: 'Reference files per project',
    ar: 'الملفات المرجعية للمشروع',
  },
  projectFileMiB: {
    en: 'Reference file size in MiB',
    ar: 'حجم الملف المرجعي بالميبي بايت',
  },
  individualPendingApplications: {
    en: 'Pending individual applications',
    ar: 'التقديمات الفردية المعلقة',
  },
  teamPendingApplications: {
    en: 'Pending team applications',
    ar: 'تقديمات الفريق المعلقة',
  },
  projectPendingInvitations: {
    en: 'Pending project invitations',
    ar: 'دعوات المشروع المعلقة',
  },
  invitationDays: {
    en: 'Invitation validity in days',
    ar: 'صلاحية الدعوة بالأيام',
  },
  chatMessagesPerMinute: {
    en: 'Chat messages per minute',
    ar: 'رسائل المحادثة في الدقيقة',
  },
  chatFiles: { en: 'Files per chat message', ar: 'الملفات لكل رسالة محادثة' },
  chatFileMiB: {
    en: 'Chat file size in MiB',
    ar: 'حجم ملف المحادثة بالميبي بايت',
  },
  notificationEmailsPerDay: {
    en: 'Notification emails per day',
    ar: 'إيميلات الإشعارات اليومية',
  },
  notificationRetentionDays: {
    en: 'Notification retention in days',
    ar: 'مدة الاحتفاظ بالإشعارات بالأيام',
  },
  reportsPerDay: {
    en: 'Reports per user per day',
    ar: 'بلاغات المستخدم اليومية',
  },
  verificationWorkingDays: {
    en: 'Verification review working days',
    ar: 'أيام عمل مراجعة التوثيق',
  },
  priorityReportHours: {
    en: 'Priority report review hours',
    ar: 'ساعات مراجعة البلاغ العاجل',
  },
  disputeWorkingDays: {
    en: 'Dispute review working days',
    ar: 'أيام عمل مراجعة النزاع',
  },
};
