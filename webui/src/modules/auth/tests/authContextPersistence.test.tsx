import assert from 'node:assert/strict';

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

const stableTranslate = (key: string) => key;
const stableI18n = { language: 'zh-CN', changeLanguage: vi.fn() };

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: stableTranslate,
    i18n: stableI18n,
  }),
}));

vi.mock('@/modules/onboarding', () => ({
  Onboarding: () => React.createElement('div', { 'data-testid': 'onboarding' }),
}));

import { AuthProvider, ProtectedRoute, useAuth } from '@/modules/auth';
import { PluginsProvider } from '@/modules/plugins';
import { TasksSettingsProvider } from '@/modules/task-master';
import { AUTH_TOKEN_REFRESHED_EVENT } from '@/shared/authToken';

const makeToken = (suffix = 'sig') => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iat: now, exp: now + 3600 })}.${suffix}`;
};

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

test('AuthProvider keeps loading state and restores session on transient network error when token exists', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const token = makeToken();
  localStorage.setItem('auth-token', token);

  let statusAttempts = 0;
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/auth/status') {
      statusAttempts += 1;
      if (statusAttempts === 1) {
        throw new TypeError('Failed to fetch');
      }
      return jsonResponse({ needsSetup: false, isAuthenticated: false });
    }
    if (url === '/api/auth/user') {
      return jsonResponse({ user: { id: 1, username: 'DJSeven' } });
    }
    if (url === '/api/user/onboarding-status') {
      return jsonResponse({ hasCompletedOnboarding: true });
    }
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <AuthProvider>
      <ProtectedRoute>
        <div data-testid="app-workspace">Workspace Ready</div>
      </ProtectedRoute>
    </AuthProvider>,
  );

  await flushMicrotasks();

  assert.equal(statusAttempts, 1);
  // Must remain in loading screen (never flash LoginForm) and keep the stored token.
  assert.equal(localStorage.getItem('auth-token'), token);
  assert.equal(screen.queryByTestId('app-workspace'), null);
  assert.equal(screen.queryByRole('button', { name: 'login.submit' }), null);

  // Advance the 3s retry timer so the server recovery path completes.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  await flushMicrotasks();

  assert.equal(statusAttempts, 2);
  assert.ok(screen.getByTestId('app-workspace'));
});

test('AuthProvider keeps loading state and recovers after transient 502 status response when token exists', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const token = makeToken();
  localStorage.setItem('auth-token', token);

  let statusAttempts = 0;
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/auth/status') {
      statusAttempts += 1;
      if (statusAttempts === 1) {
        return new Response('<html>502 Bad Gateway</html>', { status: 502 });
      }
      return jsonResponse({ needsSetup: false, isAuthenticated: false });
    }
    if (url === '/api/auth/user') {
      return jsonResponse({ user: { id: 1, username: 'DJSeven' } });
    }
    if (url === '/api/user/onboarding-status') {
      return jsonResponse({ hasCompletedOnboarding: true });
    }
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <AuthProvider>
      <ProtectedRoute>
        <div data-testid="app-workspace">Workspace Ready</div>
      </ProtectedRoute>
    </AuthProvider>,
  );

  await flushMicrotasks();

  assert.equal(statusAttempts, 1);
  assert.equal(localStorage.getItem('auth-token'), token);
  assert.equal(screen.queryByRole('button', { name: 'login.submit' }), null);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  await flushMicrotasks();

  assert.equal(statusAttempts, 2);
  assert.ok(screen.getByTestId('app-workspace'));
});

test('AuthProvider clears session and renders login form when /api/auth/user returns 401', async () => {
  const token = makeToken();
  localStorage.setItem('auth-token', token);

  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/auth/status') {
      return jsonResponse({ needsSetup: false, isAuthenticated: false });
    }
    if (url === '/api/auth/user') {
      return jsonResponse(
        { error: 'Invalid token' },
        401,
        { 'X-Auth-Error': 'invalid-token' },
      );
    }
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <AuthProvider>
      <ProtectedRoute>
        <div data-testid="app-workspace">Workspace Ready</div>
      </ProtectedRoute>
    </AuthProvider>,
  );

  await waitFor(() => {
    assert.ok(screen.getByRole('button', { name: 'login.submit' }));
  });
  assert.equal(localStorage.getItem('auth-token'), null);
});

test('token rotation via AUTH_TOKEN_REFRESHED_EVENT does not re-run checkAuthStatus or unmount workspace', async () => {
  const initialToken = makeToken('initial');
  const rotatedToken = makeToken('rotated');
  localStorage.setItem('auth-token', initialToken);

  let authUserCalls = 0;
  let workspaceMounts = 0;
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/auth/status') {
      return jsonResponse({ needsSetup: false, isAuthenticated: false });
    }
    if (url === '/api/auth/user') {
      authUserCalls += 1;
      return jsonResponse({ user: { id: 1, username: 'DJSeven' } });
    }
    if (url === '/api/user/onboarding-status') {
      return jsonResponse({ hasCompletedOnboarding: true });
    }
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);

  function WorkspaceProbe() {
    React.useEffect(() => {
      workspaceMounts += 1;
    }, []);
    return <div data-testid="app-workspace">Workspace Ready</div>;
  }

  render(
    <AuthProvider>
      <ProtectedRoute>
        <WorkspaceProbe />
      </ProtectedRoute>
    </AuthProvider>,
  );

  await waitFor(() => {
    assert.ok(screen.getByTestId('app-workspace'));
  });

  assert.equal(workspaceMounts, 1);
  assert.equal(authUserCalls, 1);

  await act(async () => {
    localStorage.setItem('auth-token', rotatedToken);
    window.dispatchEvent(new CustomEvent(AUTH_TOKEN_REFRESHED_EVENT, { detail: rotatedToken }));
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.equal(workspaceMounts, 1);
  assert.equal(authUserCalls, 1);
  assert.ok(screen.getByTestId('app-workspace'));
});

test('PluginsProvider and TasksSettingsProvider wait for authentication before calling protected endpoints', async () => {
  const requestedUrls: string[] = [];
  const fetchMock = vi.fn(async (url: string) => {
    requestedUrls.push(url);
    if (url === '/api/auth/status') {
      return jsonResponse({ needsSetup: false, isAuthenticated: false });
    }
    if (url === '/api/auth/login') {
      return jsonResponse({
        success: true,
        user: { id: 1, username: 'DJSeven' },
        token: makeToken('logged-in'),
      });
    }
    if (url === '/api/user/onboarding-status') {
      return jsonResponse({ hasCompletedOnboarding: true });
    }
    if (url === '/api/plugins') {
      return jsonResponse({ plugins: [] });
    }
    if (url === '/api/taskmaster/installation-status') {
      return jsonResponse({ isReady: false, installation: { isInstalled: false } });
    }
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);

  function LoginTrigger() {
    const { login } = useAuth();
    return (
      <button type="button" onClick={() => void login('DJSeven', 'secret')}>
        trigger-login
      </button>
    );
  }

  render(
    <AuthProvider>
      <PluginsProvider>
        <TasksSettingsProvider>
          <LoginTrigger />
          <ProtectedRoute>
            <div data-testid="app-workspace">Workspace Ready</div>
          </ProtectedRoute>
        </TasksSettingsProvider>
      </PluginsProvider>
    </AuthProvider>,
  );

  await waitFor(() => {
    assert.ok(screen.getByRole('button', { name: 'login.submit' }));
  });

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requestedUrls.includes('/api/plugins'), false);
  assert.equal(requestedUrls.includes('/api/taskmaster/installation-status'), false);

  await act(async () => {
    screen.getByRole('button', { name: 'trigger-login' }).click();
  });

  await waitFor(() => {
    assert.equal(requestedUrls.includes('/api/plugins'), true);
    assert.equal(requestedUrls.includes('/api/taskmaster/installation-status'), true);
  });
});
