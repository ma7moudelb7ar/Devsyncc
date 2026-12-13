import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';
import { MailEventsService } from './mail-events.service.js';
import { MailService } from './mail.service.js';

const transport = vi.hoisted(() => ({
  sendMail: vi.fn(),
  close: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  default: { createTransport: vi.fn(() => transport) },
}));

describe('MailService', () => {
  const email = 'visitor@example.com';
  const verificationUrl =
    'https://api.example.com/auth/verify-email?token=example-verification-token';
  let service: MailService;

  beforeEach(() => {
    vi.clearAllMocks();
    const config = new ConfigService({
      EMAIL: 'sender@gmail.com',
      PASSWORD: 'example-app-password',
    });
    service = new MailService(config, {
      enqueue: vi.fn(),
    } as unknown as MailEventsService);
    transport.sendMail.mockResolvedValue({
      accepted: [email],
      rejected: [],
    });
  });

  it('configures Gmail with the existing environment names without sending mail at startup', () => {
    expect(nodemailer.createTransport).toHaveBeenCalledWith({
      service: 'gmail',
      auth: {
        user: 'sender@gmail.com',
        pass: 'example-app-password',
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    expect(transport.sendMail).not.toHaveBeenCalled();
  });

  it('sends the single-use 24-hour verification link in English and Arabic', async () => {
    await service.sendVerificationEmail(email, verificationUrl);

    expect(transport.sendMail).toHaveBeenCalledWith({
      from: { name: 'DevSync', address: 'sender@gmail.com' },
      to: { address: email, name: '' },
      subject: expect.stringContaining('Verify your DevSync email'),
      text: expect.stringContaining(verificationUrl),
      html: expect.stringContaining('DevSync'),
    });
    const message = transport.sendMail.mock.calls[0]?.[0];
    expect(message.text).toContain('24 hours');
    expect(message.text).toContain('only be used once');
    expect(message.text).toContain('24 ساعة');
  });

  it('accepts case-insensitive SMTP recipient addresses', async () => {
    transport.sendMail.mockResolvedValue({
      accepted: ['VISITOR@example.com'],
      rejected: [],
    });

    await expect(
      service.sendVerificationEmail(email, verificationUrl),
    ).resolves.toBeUndefined();
  });

  it.each([
    { accepted: [], rejected: [email] },
    { accepted: [], rejected: [] },
    { accepted: ['another@example.com'], rejected: [] },
    { accepted: [email], rejected: ['another@example.com'] },
  ])('rejects unsuccessful delivery reports: %j', async (delivery) => {
    transport.sendMail.mockResolvedValue(delivery);

    await expect(
      service.sendVerificationEmail(email, verificationUrl),
    ).rejects.toThrow('Verification email was not accepted by the mail server');
  });

  it('propagates transport errors so registration can retain the pending account', async () => {
    transport.sendMail.mockRejectedValue(new Error('SMTP unavailable'));

    await expect(
      service.sendVerificationEmail(email, verificationUrl),
    ).rejects.toThrow('Verification email delivery failed');
  });

  it('does not preserve a sensitive SMTP error in the recorded rejection', async () => {
    const smtpError = new Error(
      'SMTP rejected password=smtp-secret-value token=private-verification-token',
    );
    transport.sendMail.mockRejectedValue(smtpError);

    const error: unknown = await service
      .sendVerificationEmail(email, verificationUrl)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBe(smtpError);
    expect(error).toMatchObject({
      message: 'Verification email delivery failed',
    });
    expect(error).not.toHaveProperty('cause');
    expect((error as Error).stack).not.toContain('smtp-secret-value');
    expect((error as Error).stack).not.toContain('private-verification-token');
  });

  it('closes the transporter on application shutdown', () => {
    service.onApplicationShutdown();

    expect(transport.close).toHaveBeenCalledOnce();
  });

  it('sends the single-use one-hour password reset link with the documented EN/AR warning', async () => {
    const resetUrl =
      'https://api.example.com/auth/reset-password?token=private-reset-token';
    await service.sendPasswordResetEmail(email, resetUrl);
    const message = transport.sendMail.mock.calls[0]![0];
    expect(message.subject).toBe(
      'Reset your DevSync password | إعادة تعيين كلمة مرور DevSync',
    );
    expect(message.text).toContain('Use the link below within 1 hour');
    expect(message.text).toContain('خلال ساعة واحدة');
    expect(message.text).toContain('only be used once');
    expect(message.text).toContain(resetUrl);
    expect(message.text).toContain(
      'If you did not request this, you can ignore this email.',
    );
  });

  it('sends a Google sign-in reminder containing no reset or login token link', async () => {
    await service.sendGoogleSignInReminder(email);
    const message = transport.sendMail.mock.calls[0]![0];
    expect(message.subject).toBe(
      'Your DevSync account uses Google sign-in | حسابك على DevSync يستخدم تسجيل الدخول عبر Google',
    );
    expect(message.text).toContain(
      'Use Continue with Google on the Login page.',
    );
    expect(message.text).toContain('استخدم المتابعة باستخدام Google');
    expect(message.text).not.toMatch(/https?:|token=|reset-password/);
  });

  it('sends the password changed warning without an automatic login link', async () => {
    await service.sendPasswordChangedEmail(email);
    const message = transport.sendMail.mock.calls[0]![0];
    expect(message.subject).toBe(
      'Your DevSync password was changed | تم تغيير كلمة مرور DevSync',
    );
    expect(message.text).toContain(
      'reset your password again and contact support.',
    );
    expect(message.text).toContain('تم تغيير كلمة مرور حسابك للتو.');
    expect(message.text).not.toMatch(/https?:|token=/);
  });

  it('sends the permanent deletion confirmation to the supplied pre-deletion address', async () => {
    await service.sendAccountDeletedEmail(email);
    const message = transport.sendMail.mock.calls[0]![0];
    expect(message.to).toEqual({ address: email, name: '' });
    expect(message.subject).toBe(
      'Your DevSync account was deleted | تم حذف حسابك على DevSync',
    );
    expect(message.text).toContain(
      'Your account and personal data were permanently deleted.',
    );
    expect(message.text).toContain('contact support immediately.');
    expect(message.text).toContain('تم حذف حسابك وبياناتك الشخصية نهائيًا.');
  });

  it.each([
    [
      'reset',
      (mail: MailService) =>
        mail.sendPasswordResetEmail(
          email,
          'https://api.example.com/auth/reset-password?token=secret',
        ),
    ],
    [
      'Google reminder',
      (mail: MailService) => mail.sendGoogleSignInReminder(email),
    ],
    [
      'password changed',
      (mail: MailService) => mail.sendPasswordChangedEmail(email),
    ],
    [
      'account deleted',
      (mail: MailService) => mail.sendAccountDeletedEmail(email),
    ],
  ])('sanitizes SMTP failures for %s notifications', async (_name, send) => {
    const diagnostic = new Error(
      'password=private-password token=private-token',
    );
    transport.sendMail.mockRejectedValue(diagnostic);
    const caught = await send(service).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(diagnostic);
    expect(caught).not.toHaveProperty('cause');
    expect((caught as Error).message).toBe('Email delivery failed');
    expect((caught as Error).stack).not.toMatch(
      /private-password|private-token/,
    );
  });

  it('sanitizes synchronous transport exceptions as well as rejected promises', async () => {
    transport.sendMail.mockImplementationOnce(() => {
      throw new Error('password=private-password');
    });
    await expect(service.sendPasswordChangedEmail(email)).rejects.toThrow(
      'Email delivery failed',
    );
  });

  it('applies SMTP recipient acceptance checks to new notification types', async () => {
    transport.sendMail.mockResolvedValue({ accepted: [], rejected: [email] });
    await expect(service.sendPasswordChangedEmail(email)).rejects.toThrow(
      'Email was not accepted by the mail server',
    );
  });
});
