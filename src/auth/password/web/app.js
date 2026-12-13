'use strict';

(() => {
  const byId = (id) => document.getElementById(id);
  const panels = [
    'loading-panel',
    'reset-form',
    'success-panel',
    'invalid-panel',
    'retry-panel',
  ];
  const password = byId('new-password');
  const confirmation = byId('confirm-password');
  const form = byId('reset-form');
  const saveButton = byId('save-button');
  const recoveryForm = byId('recovery-form');
  const recoveryButton = byId('recovery-button');
  const email = byId('recovery-email');
  let token = new URL(window.location.href).searchParams.get('token') || '';
  let saving = false;
  let recovering = false;

  byId('year').textContent = String(new Date().getFullYear());

  function showPanel(id) {
    for (const panel of panels) byId(panel).hidden = panel !== id;
    byId('loading-panel').setAttribute(
      'aria-busy',
      String(id === 'loading-panel'),
    );
    if (id === 'reset-form') password.focus();
    else if (id !== 'loading-panel') byId(id).focus();
  }

  function hideToken() {
    const url = new URL(window.location.href);
    url.searchParams.delete('token');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    token = '';
  }

  function invalidLink() {
    form.reset();
    hideToken();
    byId('intro').textContent = 'اطلب رابط جديد، وكمّل استعادة حسابك.';
    showPanel('invalid-panel');
  }

  function message(body, fallback) {
    return typeof body?.message?.ar === 'string' ? body.message.ar : fallback;
  }

  async function api(path, body) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  }

  async function inspectLink() {
    if (!/^[a-f0-9]{64}$/.test(token)) {
      invalidLink();
      return;
    }
    showPanel('loading-panel');
    try {
      const { response, data } = await api(
        '/auth/reset-password?token=' + encodeURIComponent(token),
      );
      if (response.ok && data.code === 'PASSWORD_RESET_LINK_VALID')
        showPanel('reset-form');
      else if (
        response.status === 400 &&
        data.code === 'PASSWORD_RESET_LINK_INVALID'
      )
        invalidLink();
      else showPanel('retry-panel');
    } catch {
      showPanel('retry-panel');
    }
  }

  function requirements(value) {
    return {
      length: value.length >= 8,
      uppercase: /[A-Z]/.test(value),
      lowercase: /[a-z]/.test(value),
      number: /[0-9]/.test(value),
    };
  }

  function updateRules() {
    for (const [rule, valid] of Object.entries(requirements(password.value))) {
      document
        .querySelector('[data-rule="' + rule + '"]')
        .classList.toggle('valid', valid);
    }
  }

  function fieldError(input, output, text) {
    input.setAttribute('aria-invalid', String(Boolean(text)));
    byId(output).textContent = text;
  }

  function validPasswords() {
    let error = '';
    if (!password.value) error = 'كلمة المرور الجديدة مطلوبة.';
    else if (!Object.values(requirements(password.value)).every(Boolean))
      error =
        'استخدم 8 أحرف على الأقل، وحرفًا إنجليزيًا كبيرًا وصغيرًا ورقمًا.';
    else if (new TextEncoder().encode(password.value).length > 72)
      error = 'كلمة المرور طويلة جدًا. جرّب كلمة أقصر.';
    const confirmError = !confirmation.value
      ? 'يرجى تأكيد كلمة المرور الجديدة.'
      : password.value !== confirmation.value
        ? 'كلمتا المرور غير متطابقتين.'
        : '';
    fieldError(password, 'password-error', error);
    fieldError(confirmation, 'confirm-error', confirmError);
    if (error) password.focus();
    else if (confirmError) confirmation.focus();
    return !error && !confirmError;
  }

  function busy(button, active, label) {
    button.disabled = active;
    button.querySelector('.button-spinner').hidden = !active;
    button.querySelector('.button-label').textContent = label;
  }

  for (const button of document.querySelectorAll('[data-toggle]')) {
    button.addEventListener('click', () => {
      const input = byId(button.dataset.toggle);
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(visible));
      button.setAttribute(
        'aria-label',
        (visible ? 'إخفاء ' : 'إظهار ') +
          (input === password ? 'كلمة المرور الجديدة' : 'تأكيد كلمة المرور'),
      );
    });
  }

  password.addEventListener('input', () => {
    updateRules();
    fieldError(password, 'password-error', '');
    byId('form-error').hidden = true;
  });
  confirmation.addEventListener('input', () =>
    fieldError(confirmation, 'confirm-error', ''),
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || !validPasswords()) return;
    saving = true;
    busy(saveButton, true, 'جاري حفظ كلمة المرور…');
    byId('form-error').hidden = true;
    form.setAttribute('aria-busy', 'true');
    try {
      const { response, data } = await api('/auth/reset-password', {
        token,
        newPassword: password.value,
        confirmNewPassword: confirmation.value,
      });
      if (response.ok && data.code === 'PASSWORD_RESET_SUCCESS') {
        form.reset();
        hideToken();
        byId('intro').textContent = 'تمت استعادة الوصول لحسابك.';
        showPanel('success-panel');
      } else if (data.code === 'PASSWORD_RESET_LINK_INVALID') invalidLink();
      else {
        const errors = Array.isArray(data.errors) ? data.errors : [];
        for (const error of errors) {
          if (error.field === 'newPassword')
            fieldError(
              password,
              'password-error',
              message(error, 'راجع متطلبات كلمة المرور.'),
            );
          if (error.field === 'confirmNewPassword')
            fieldError(
              confirmation,
              'confirm-error',
              message(error, 'راجع تأكيد كلمة المرور.'),
            );
        }
        byId('form-error').textContent = message(
          data,
          'تعذّر حفظ كلمة المرور. حاول مرة أخرى.',
        );
        byId('form-error').hidden = false;
      }
    } catch {
      byId('form-error').textContent =
        'تعذّر الاتصال بالخدمة. اتأكد من الإنترنت وحاول مرة أخرى.';
      byId('form-error').hidden = false;
    } finally {
      saving = false;
      form.setAttribute('aria-busy', 'false');
      busy(saveButton, false, 'حفظ كلمة المرور الجديدة');
    }
  });

  recoveryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (recovering) return;
    const value = email.value.trim();
    if (!value || !email.checkValidity()) {
      fieldError(
        email,
        'recovery-error',
        !value ? 'البريد الإلكتروني مطلوب.' : 'يرجى إدخال بريد إلكتروني صحيح.',
      );
      email.focus();
      return;
    }
    fieldError(email, 'recovery-error', '');
    recovering = true;
    busy(recoveryButton, true, 'جاري إرسال الرسالة…');
    byId('recovery-message').hidden = true;
    try {
      const { response, data } = await api('/auth/forgot-password', {
        email: value,
      });
      if (response.ok) {
        byId('recovery-message').textContent = message(
          data,
          'إذا كان هذا البريد مسجّلًا، فقد أرسلنا رسالة بتعليمات الاستعادة.',
        );
        byId('recovery-message').hidden = false;
      } else
        fieldError(
          email,
          'recovery-error',
          message(data, 'تعذّر إرسال الرسالة. حاول لاحقًا.'),
        );
    } catch {
      fieldError(
        email,
        'recovery-error',
        'تعذّر الاتصال بالخدمة. حاول مرة أخرى.',
      );
    } finally {
      recovering = false;
      busy(recoveryButton, false, 'إرسال رابط جديد');
    }
  });

  byId('retry-button').addEventListener('click', inspectLink);
  void inspectLink();
})();
