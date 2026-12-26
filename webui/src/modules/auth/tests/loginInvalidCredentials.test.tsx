import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AuthProvider } from '@/modules/auth/context/AuthContext';
import LoginForm from '@/modules/auth/LoginForm';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        'login.errors.invalidCredentials': '用户名或密码无效',
        'login.errors.requiredFields': '请填写所有字段',
        'login.submit': '登录',
        'login.username': '用户名',
        'login.password': '密码',
      };
      return map[key] ?? key;
    },
  }),
}));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/auth/status')) {
      return new Response(JSON.stringify({ needsSetup: false }), { status: 200 });
    }
    if (url.includes('/api/auth/login')) {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: 'AUTH_INVALID_CREDENTIALS', message: 'Invalid username or password' },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('LoginForm renders invalid credentials message instead of crashing on structured error payload', async () => {
  render(
    <AuthProvider>
      <LoginForm />
    </AuthProvider>,
  );

  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'wronguser' } });
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'wrongpass' } });
  fireEvent.click(screen.getByRole('button', { name: '登录' }));

  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toContain('用户名或密码无效');
  });
});
