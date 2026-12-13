import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// Run the shipped browser script against a small DOM boundary. No real accounts,
// browser credentials, SMTP or database calls are involved.
class Element {
  hidden = false;
  disabled = false;
  value = '';
  type = 'password';
  textContent = '';
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children = new Map<string, Element>();
  listeners = new Map<
    string,
    (event: { preventDefault: () => void }) => unknown
  >();
  classList = { toggle: vi.fn() };
  focus = vi.fn();
  reset = vi.fn();
  checkValidity = () => true;
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  addEventListener(
    name: string,
    listener: (event: { preventDefault: () => void }) => unknown,
  ) {
    this.listeners.set(name, listener);
  }
  querySelector(name: string): Element {
    if (!this.children.has(name)) this.children.set(name, new Element());
    return this.children.get(name)!;
  }
  async fire(name: string) {
    await this.listeners.get(name)?.({ preventDefault: vi.fn() });
  }
}

const source = await readFile(new URL('./web/app.js', import.meta.url), 'utf8');
const token = 'a'.repeat(64);
const json = (code: string, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => ({ code }),
});

function page(
  fetch = vi.fn().mockResolvedValue(json('PASSWORD_RESET_LINK_VALID')),
  query = token,
) {
  const elements = new Map<string, Element>();
  const element = (id: string): Element => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  const location = {
    href: `https://devsync.example/reset-password?token=${query}`,
  };
  const replaceState = vi.fn((_state, _title, path: string) => {
    location.href = new URL(path, location.href).href;
  });
  runInNewContext(source, {
    document: {
      getElementById: element,
      querySelector: element,
      querySelectorAll: () => [],
    },
    window: { location, history: { replaceState } },
    fetch,
    URL,
    TextEncoder,
    Date,
  });
  return { element, fetch, location, replaceState };
}

describe('Password reset browser behavior', () => {
  it('checks a link without consuming it and exposes the password form', async () => {
    const ui = page();
    await vi.waitFor(() =>
      expect(ui.element('new-password').focus).toHaveBeenCalled(),
    );
    expect(ui.element('reset-form').hidden).toBe(false);
    expect(ui.fetch).toHaveBeenCalledExactlyOnceWith(
      `/auth/reset-password?token=${token}`,
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      }),
    );
    expect(ui.replaceState).not.toHaveBeenCalled();
  });

  it('blocks mismatched passwords without a reset request', async () => {
    const ui = page();
    await vi.waitFor(() =>
      expect(ui.element('new-password').focus).toHaveBeenCalled(),
    );
    ui.element('new-password').value = 'NewPassword9';
    ui.element('confirm-password').value = 'DifferentPassword9';
    await ui.element('reset-form').fire('submit');
    expect(ui.fetch).toHaveBeenCalledTimes(1);
    expect(ui.element('confirm-password').attributes['aria-invalid']).toBe(
      'true',
    );
    expect(ui.element('confirm-error').textContent).not.toBe('');
  });

  it('submits the emailed token automatically and removes it after success', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json('PASSWORD_RESET_LINK_VALID'))
      .mockResolvedValueOnce(json('PASSWORD_RESET_SUCCESS'));
    const ui = page(fetch);
    await vi.waitFor(() =>
      expect(ui.element('new-password').focus).toHaveBeenCalled(),
    );
    ui.element('new-password').value = 'NewPassword9';
    ui.element('confirm-password').value = 'NewPassword9';
    await ui.element('reset-form').fire('submit');
    expect(fetch).toHaveBeenLastCalledWith(
      '/auth/reset-password',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          token,
          newPassword: 'NewPassword9',
          confirmNewPassword: 'NewPassword9',
        }),
      }),
    );
    expect(ui.element('success-panel').hidden).toBe(false);
    expect(new URL(ui.location.href).searchParams.has('token')).toBe(false);
    expect(ui.element('reset-form').reset).toHaveBeenCalled();
    expect(ui.element('save-button').disabled).toBe(false);
  });

  it('offers a fresh email for an expired link without copying the token', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json('PASSWORD_RESET_LINK_INVALID', 400))
      .mockResolvedValueOnce(json('PASSWORD_RESET_REQUESTED'));
    const ui = page(fetch);
    await vi.waitFor(() =>
      expect(ui.element('invalid-panel').focus).toHaveBeenCalled(),
    );
    expect(ui.element('invalid-panel').hidden).toBe(false);
    expect(new URL(ui.location.href).searchParams.has('token')).toBe(false);
    ui.element('recovery-email').value = 'test@example.com';
    await ui.element('recovery-form').fire('submit');
    expect(fetch).toHaveBeenLastCalledWith(
      '/auth/forgot-password',
      expect.objectContaining({
        body: JSON.stringify({ email: 'test@example.com' }),
      }),
    );
    expect(ui.element('recovery-message').hidden).toBe(false);
  });

  it('preserves the link on connection failure and permits retry', async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(json('PASSWORD_RESET_LINK_VALID'));
    const ui = page(fetch);
    await vi.waitFor(() =>
      expect(ui.element('retry-panel').focus).toHaveBeenCalled(),
    );
    expect(ui.replaceState).not.toHaveBeenCalled();
    await ui.element('retry-button').fire('click');
    expect(ui.element('reset-form').hidden).toBe(false);
  });

  it('rejects malformed link input locally', () => {
    const ui = page(vi.fn(), 'malformed');
    expect(ui.fetch).not.toHaveBeenCalled();
    expect(ui.element('invalid-panel').hidden).toBe(false);
  });
});
