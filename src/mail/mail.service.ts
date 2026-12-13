import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import nodemailer, {
  type SMTPSentMessageInfo,
  type Transporter,
} from 'nodemailer';
import {
  MailEventsService,
  type MailEventKind,
} from './mail-events.service.js';
import { renderMailTemplate, type MailTemplateKind } from './mail-template.js';

@Injectable()
export class MailService implements OnApplicationShutdown {
  private readonly sender: string;
  private readonly transporter: Transporter<SMTPSentMessageInfo>;

  constructor(
    @Inject(ConfigService) config: ConfigService,
    @Inject(MailEventsService) private readonly events: MailEventsService,
  ) {
    this.sender = config.getOrThrow<string>('EMAIL');
    this.transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: this.sender,
        pass: config.getOrThrow<string>('PASSWORD'),
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  enqueue(kind: MailEventKind, operation: () => Promise<void>): Promise<void> {
    return this.events.enqueue(kind, operation);
  }

  async sendVerificationEmail(
    email: string,
    verificationUrl: string,
  ): Promise<void> {
    await this.send(
      email,
      'Verify your DevSync email | تأكيد بريدك الإلكتروني',
      [
        'Welcome to DevSync.',
        'مرحبًا بك في DevSync.',
        '',
        'Verify your email address using this link:',
        'فعّل بريدك الإلكتروني باستخدام هذا الرابط:',
        verificationUrl,
        '',
        'This link expires in 24 hours and can only be used once.',
        'هذا الرابط صالح لمدة 24 ساعة ويُستخدم مرة واحدة فقط.',
        '',
        'If you did not create this account, you can ignore this email.',
        'إذا لم تنشئ هذا الحساب، يمكنك تجاهل هذه الرسالة.',
      ].join('\n'),
      'Verification email',
      'verification',
      verificationUrl,
    );
  }

  async sendPasswordResetEmail(email: string, resetUrl: string): Promise<void> {
    await this.send(
      email,
      'Reset your DevSync password | إعادة تعيين كلمة مرور DevSync',
      [
        'We received a request to reset your password. Use the link below within 1 hour. If you did not request this, you can ignore this email.',
        'تلقينا طلبًا لإعادة تعيين كلمة المرور. استخدم الرابط أدناه خلال ساعة واحدة. إذا لم تطلب ذلك، يمكنك تجاهل هذه الرسالة.',
        '',
        resetUrl,
        '',
        'This link can only be used once.',
        'يُستخدم هذا الرابط مرة واحدة فقط.',
      ].join('\n'),
      'Email',
      'password-reset',
      resetUrl,
    );
  }

  async sendGoogleSignInReminder(email: string): Promise<void> {
    await this.send(
      email,
      'Your DevSync account uses Google sign-in | حسابك على DevSync يستخدم تسجيل الدخول عبر Google',
      [
        'You asked to reset your password, but this account signs in with Google. Use Continue with Google on the Login page.',
        'طلبت إعادة تعيين كلمة المرور، لكن هذا الحساب يسجّل الدخول عبر Google. استخدم المتابعة باستخدام Google في صفحة تسجيل الدخول.',
      ].join('\n'),
      'Email',
      'google-reminder',
    );
  }

  async sendPasswordChangedEmail(email: string): Promise<void> {
    await this.send(
      email,
      'Your DevSync password was changed | تم تغيير كلمة مرور DevSync',
      [
        "The password of your account was just changed. If this wasn't you, reset your password again and contact support.",
        'تم تغيير كلمة مرور حسابك للتو. إذا لم تكن أنت من قام بذلك، أعد تعيين كلمة المرور مرة أخرى وتواصل مع الدعم.',
      ].join('\n'),
      'Email',
      'password-changed',
    );
  }

  async sendAccountDeletedEmail(email: string): Promise<void> {
    await this.send(
      email,
      'Your DevSync account was deleted | تم حذف حسابك على DevSync',
      [
        "Your account and personal data were permanently deleted. If you didn't request this, contact support immediately.",
        'تم حذف حسابك وبياناتك الشخصية نهائيًا. إذا لم تطلب ذلك، تواصل مع الدعم فورًا.',
      ].join('\n'),
      'Email',
      'account-deleted',
    );
  }

  private async send(
    email: string,
    subject: string,
    text: string,
    failureLabel = 'Email',
    template: MailTemplateKind = 'verification',
    actionUrl?: string,
  ): Promise<void> {
    let result: SMTPSentMessageInfo;
    try {
      result = await this.transporter.sendMail({
        from: { name: 'DevSync', address: this.sender },
        to: { address: email, name: '' },
        subject,
        text,
        html: renderMailTemplate(template, text, actionUrl),
      });
    } catch {
      // Instrumentation can record a method's rejection before callers catch it.
      // Never retain raw SMTP errors or their causes in the recorded exception.
      throw new Error(`${failureLabel} delivery failed`);
    }

    const recipientAccepted = result.accepted.some(
      (recipient) => recipient.toLowerCase() === email.toLowerCase(),
    );

    if (!recipientAccepted || result.rejected.length > 0) {
      throw new Error(`${failureLabel} was not accepted by the mail server`);
    }
  }

  async sendTeamInvitationEmail(
    email: string,
    teamName: string,
    message: string,
    url: string,
  ): Promise<void> {
    await this.send(
      email,
      'DevSync team invitation | دعوة للانضمام لفريق',
      [
        `You have been invited to join ${teamName}.`,
        `تمت دعوتك للانضمام إلى فريق ${teamName}.`,
        ...(message
          ? [
              `Message from the team lead: ${message}`,
              `رسالة قائد الفريق: ${message}`,
            ]
          : []),
        'Open the invitation and sign in to accept or decline. The invitation expires in 14 days.',
        'افتح الدعوة وسجل دخولك للقبول أو الرفض. تنتهي الدعوة بعد 14 يومًا.',
        url,
      ].join('\n'),
      'Team invitation',
      'team-invitation',
      url,
    );
  }

  onApplicationShutdown(): void {
    this.transporter.close();
  }
  async sendProjectUpdateEmail(email: string, text: string) {
    await this.send(
      email,
      'DevSync project update | تحديث المشروع',
      text,
      'Project update',
      'project-update',
    );
  }
  async sendActivityEmail(
    email: string,
    kind: 'application' | 'saved-search',
    text: string,
    actionUrl?: string,
    notificationKind?: string,
  ) {
    await this.send(
      email,
      kind === 'saved-search'
        ? 'New results for your saved search | نتائج جديدة لبحثك المحفوظ'
        : notificationKind === 'direct-received'
          ? 'New project invitation | دعوة جديدة إلى مشروع'
          : notificationKind === 'direct-accept'
            ? 'Your project invitation was accepted | تم قبول دعوة مشروعك'
            : notificationKind === 'application-submitted'
              ? 'New application for your project | طلب تقديم جديد على مشروعك'
              : notificationKind === 'application-accepted'
                ? 'Your application was accepted | تم قبول طلبك'
                : 'DevSync application update | تحديث طلب التقديم',
      actionUrl ? `${text}\n\n${actionUrl}` : text,
      'Activity email',
      kind,
      actionUrl,
    );
  }
  async sendNotificationEmail(
    email: string,
    input: {
      language: 'ar' | 'en';
      firstName: string;
      category: string;
      count: number;
      actionUrl: string;
      preferencesUrl: string;
      unsubscribeUrl?: string;
      messageId: string;
    },
  ) {
    const escape = (text: string) =>
      text.replace(
        /[&<>"']/g,
        (char) =>
          ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
          })[char]!,
      );
    const ar = input.language === 'ar';
    const categories: Record<string, { ar: string; en: string }> = {
      applications: { ar: 'تحديث طلبات التقديم', en: 'Application update' },
      invitations: { ar: 'تحديث الدعوات', en: 'Invitation update' },
      teams: { ar: 'تحديث الفريق', en: 'Team update' },
      projects: { ar: 'تحديث المشروع', en: 'Project update' },
      savedSearches: { ar: 'نتائج البحث اليومية', en: 'Daily search results' },
      account: { ar: 'تحديث حسابك', en: 'Account update' },
    };
    const category = categories[input.category] ?? {
      ar: 'إشعار جديد',
      en: 'New notification',
    };
    const subject = `${ar ? category.ar : category.en} | DevSync`;
    const greeting = ar
      ? `أهلًا ${input.firstName}`
      : `Hello ${input.firstName}`;
    const summary = ar
      ? `${category.ar}: لديك ${input.count} تحديث. سجل الدخول لعرض التفاصيل بأمان.`
      : `${category.en}: you have ${input.count} update(s). Sign in to view the details securely.`;
    const action = ar ? 'عرض التفاصيل' : 'View details';
    const footer = `${ar ? 'قد توجد تحديثات إضافية في مركز الإشعارات.' : 'More updates may be available in your notification center.'}\n${input.preferencesUrl}${input.unsubscribeUrl ? `\n${input.unsubscribeUrl}` : ''}`;
    await this.transporter.sendMail({
      from: { name: 'DevSync', address: this.sender },
      to: email,
      subject,
      messageId: `<${createHash('sha256').update(input.messageId).digest('hex')}@devsync.local>`,
      text: `${greeting}\n\n${summary}\n${input.actionUrl}\n\n${footer}`,
      html: `<!doctype html><html lang="${input.language}" dir="${ar ? 'rtl' : 'ltr'}"><body style="margin:0;background:#eef2f7;font-family:Arial,sans-serif;color:#172554"><table role="presentation" style="width:100%;padding:32px"><tr><td><table role="presentation" style="max-width:600px;width:100%;margin:auto;background:white;border-radius:16px;padding:32px"><tr><td><h1 style="color:#2563eb">DevSync</h1><h2>${escape(greeting)}</h2><p>${escape(summary)}</p><p style="padding:20px 0"><a href="${escape(input.actionUrl)}" style="background:#2563eb;color:white;padding:14px 24px;border-radius:8px;text-decoration:none">${action}</a></p><hr><p style="font-size:13px">${escape(ar ? 'تابع باقي التحديثات في مركز الإشعارات.' : 'Visit your notification center for more updates.')}</p><a href="${escape(input.preferencesUrl)}">${ar ? 'إدارة الإشعارات' : 'Manage notifications'}</a>${input.unsubscribeUrl ? `<p><a href="${escape(input.unsubscribeUrl)}">${ar ? 'إيقاف إيميلات هذا النوع' : 'Unsubscribe from this category'}</a></p>` : ''}</td></tr></table></td></tr></table></body></html>`,
    });
  }
  async sendTeamMembershipEmail(
    email: string,
    kind: 'removed' | 'leadership' | 'disbanded',
    team: string,
    actor: string,
  ) {
    const text =
      kind === 'removed'
        ? [
            `You were removed from ${team}.`,
            `قام قائد فريق ${team} بإزالتك من الفريق.`,
          ]
        : kind === 'leadership'
          ? [
              `You are now the Team Lead of ${team}. ${actor} transferred leadership to you.`,
              `أصبحت قائد فريق ${team}. نقل ${actor} القيادة إليك.`,
            ]
          : [
              `${team} was disbanded by the Team Lead.`,
              `قام قائد الفريق بفك فريق ${team}.`,
            ];
    await this.send(
      email,
      kind === 'removed'
        ? 'You were removed from a team on DevSync | تمت إزالتك من فريق على DevSync'
        : kind === 'leadership'
          ? 'You are now the Team Lead of a team on DevSync | أصبحت قائد فريق على DevSync'
          : 'A team you belong to was disbanded | تم فك فريق كنت عضوًا فيه',
      text.join('\n'),
      'Team update',
      'team-update',
    );
  }
}
