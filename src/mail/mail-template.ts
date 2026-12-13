export type MailTemplateKind =
  | 'verification'
  | 'password-reset'
  | 'google-reminder'
  | 'password-changed'
  | 'account-deleted'
  | 'team-invitation'
  | 'team-update'
  | 'project-update'
  | 'application'
  | 'saved-search';
// Team invitations reuse the branded, escaped bilingual layout.

const content: Record<
  MailTemplateKind,
  { title: string; subtitle: string; label: string; action?: string }
> = {
  application: {
    title: 'تحديث طلب التقديم',
    subtitle: 'Your DevSync application has an update',
    label: 'إشعار الطلبات',
    action: 'عرض الطلب | View application',
  },
  'saved-search': {
    title: 'نتائج جديدة لبحثك المحفوظ',
    subtitle: 'New results for your saved search',
    label: 'تنبيه البحث اليومي',
    action: 'فتح البحث | Open saved search',
  },
  'project-update': {
    title: 'تحديث المشروع',
    subtitle: 'Your DevSync project has an update',
    label: 'إشعار المشروع',
  },
  'team-update': {
    title: 'تحديث في فريقك',
    subtitle: 'Your DevSync team has an update',
    label: 'إشعار الفريق',
  },
  'team-invitation': {
    title: 'دعوة للانضمام لفريق',
    subtitle: 'You have a team invitation',
    label: 'دعوة فريق',
    action: 'عرض الدعوة | View invitation',
  },
  verification: {
    title: 'أهلًا بيك في DevSync',
    subtitle: 'Verify your email address',
    label: 'تفعيل الحساب',
    action: 'تفعيل البريد الإلكتروني',
  },
  'password-reset': {
    title: 'نرجّعك لحسابك بخطوة واحدة',
    subtitle: 'Reset your password',
    label: 'استعادة الحساب',
    action: 'تعيين كلمة مرور جديدة',
  },
  'google-reminder': {
    title: 'حسابك مرتبط بـ Google',
    subtitle: 'Continue with Google',
    label: 'تسجيل الدخول',
  },
  'password-changed': {
    title: 'تم تغيير كلمة المرور',
    subtitle: 'Your password has been changed',
    label: 'تنبيه أمان',
  },
  'account-deleted': {
    title: 'تم حذف حسابك على DevSync',
    subtitle: 'Your account has been deleted',
    label: 'تأكيد حذف الحساب',
  },
};

function escape(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ]!,
  );
}

export function renderMailTemplate(
  kind: MailTemplateKind,
  text: string,
  actionUrl?: string,
): string {
  const copy = content[kind];
  if (actionUrl) {
    const parsed = new URL(actionUrl);
    if (
      !['https:', 'http:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    )
      throw new Error('Invalid email action URL');
  }
  const paragraphs = text
    .split('\n')
    .filter((line) => line.trim() && line !== actionUrl);
  const arabic = paragraphs.filter((line) => /[\u0600-\u06ff]/.test(line));
  const english = paragraphs.filter((line) => !/[\u0600-\u06ff]/.test(line));
  const body = (lines: string[], direction: string) =>
    lines
      .map(
        (line) =>
          `<p dir="${direction}" style="margin:0 0 14px;font-size:14px;line-height:1.9;color:#526575;">${escape(line)}</p>`,
      )
      .join('');
  const url = actionUrl ? escape(actionUrl) : '';
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(copy.subtitle)}</title></head>
<body style="margin:0;padding:0;background-color:#f3f6f8;font-family:Tahoma,Arial,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escape(copy.title)} — ${escape(copy.subtitle)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f3f6f8;"><tr><td align="center" style="padding:36px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;">
<tr><td dir="ltr" style="padding:0 8px 22px;font-family:Arial,sans-serif;font-size:27px;font-weight:bold;color:#153148;text-align:left;">DevSync<span style="color:#138f88;">.</span></td></tr>
<tr><td style="background-color:#153148;padding:30px 32px;border-radius:18px 18px 0 0;text-align:right;">
<p style="margin:0 0 12px;color:#81d3c6;font-size:12px;">${escape(copy.label)}</p>
<h1 style="margin:0;color:#ffffff;font-size:25px;line-height:1.7;font-weight:bold;">${escape(copy.title)}</h1>
<p dir="ltr" style="margin:8px 0 0;color:#c0d1dd;font-size:14px;">${escape(copy.subtitle)}</p></td></tr>
<tr><td style="background-color:#ffffff;padding:32px;border:1px solid #e2e9ee;border-top:0;border-radius:0 0 18px 18px;text-align:right;">
${body(arabic, 'rtl')}
${
  url
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px auto;"><tr><td align="center" bgcolor="#138f88" style="border-radius:9px;"><a href="${url}" style="display:inline-block;padding:14px 27px;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold;">${escape(copy.action ?? copy.label)}</a></td></tr></table>
<p style="margin:0 0 8px;font-size:12px;color:#7a8b98;">لو الزر مش بيفتح، انسخ الرابط ده وافتحه في المتصفح:</p>
<p dir="ltr" style="margin:0 0 24px;word-break:break-all;font-size:11px;line-height:1.7;"><a href="${url}" style="color:#138f88;text-decoration:underline;">${url}</a></p>`
    : ''
}
<div dir="ltr" style="border-top:1px solid #edf1f4;padding-top:22px;margin-top:22px;text-align:left;">${body(english, 'ltr')}</div>
<p style="margin:22px 0 0;padding:14px;background-color:#f1f7f7;border-radius:8px;color:#526575;font-size:12px;line-height:1.8;">لحماية حسابك، ما تشاركش روابط الاستعادة أو التفعيل مع أي شخص.<br><span dir="ltr">Keep account recovery and verification links private.</span></p>
</td></tr><tr><td align="center" style="padding:22px 12px;font-size:11px;color:#8999a6;line-height:1.8;">© ${new Date().getFullYear()} DevSync<br>رسالة تلقائية من DevSync · Automated account notification</td></tr>
</table></td></tr></table></body></html>`;
}
