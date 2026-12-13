import { renderMailTemplate, type MailTemplateKind } from './mail-template.js';

describe('Email HTML templates', () => {
  it.each<MailTemplateKind>([
    'verification',
    'password-reset',
    'google-reminder',
    'password-changed',
    'account-deleted',
    'team-invitation',
    'team-update',
    'project-update',
    'application',
    'saved-search',
  ])('renders a bilingual, self-contained %s email', (kind) => {
    const html = renderMailTemplate(
      kind,
      'English account notice\nرسالة للحساب',
    );
    expect(html).toContain('lang="ar" dir="rtl"');
    expect(html).toContain('English account notice');
    expect(html).toContain('رسالة للحساب');
    expect(html).toContain('role="presentation"');
    expect(html).toContain('DevSync');
    expect(html).not.toMatch(/<script|<form|<link|<img|<iframe|@import|url\(/i);
  });

  it('keeps the action and copyable fallback links, escapes URL attributes and text', () => {
    const url =
      'https://api.example.com/reset-password?token=example&next="<unsafe>';
    const html = renderMailTemplate(
      'password-reset',
      `English <script>alert(1)</script>\nرسالة & خاصة\n${url}`,
      url,
    );
    expect(html).toContain('تعيين كلمة مرور جديدة');
    expect(html.match(/href="https:\/\/api.example.com/g)).toHaveLength(2);
    expect(html).toContain('&amp;next=&quot;&lt;unsafe&gt;');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('رسالة &amp; خاصة');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,unsafe',
    'https://user:secret@example.com/reset',
  ])('refuses unsafe action URLs: %s', (url) => {
    expect(() => renderMailTemplate('verification', 'Message', url)).toThrow(
      'Invalid email action URL',
    );
  });
});
