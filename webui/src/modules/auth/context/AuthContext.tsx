import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';

import { IS_PLATFORM } from '@/shared/utils';
import { api } from '@/shared/api';
import {
  AUTH_SESSION_EXPIRED_EVENT,
  AUTH_TOKEN_REFRESHED_EVENT,
  getAuthTokenRefreshDelay,
  getStoredAuthToken,
  isValidRefreshedToken,
  storeAuthToken,
} from '@/shared/authToken';
import { hydrateChatDrafts, resetChatDrafts } from '@/shared/chatDrafts';
import { hydrateUserPreferences, resetUserPreferences } from '@/shared/userSettings';
/** The signed-in account held by AuthContext - a required `username` plus an optional id and any additional fields the auth API returns - and should be read through `useAuth()` rather than re-derived from raw auth responses. */
type AuthUser = {
  id?: number | string;
  username: string;
  [key: string]: unknown;
};

const AUTH_TOKEN_STORAGE_KEY = 'auth-token';

const AUTH_ERROR_MESSAGES = {
  authStatusCheckFailed: 'errors.authStatusCheckFailed',
  loginFailed: 'errors.loginFailed',
  registrationFailed: 'errors.registrationFailed',
  networkError: 'errors.networkError',
  sessionExpired: 'errors.sessionExpired',
} as const;

type AuthActionResult = { success: true } | { success: false; error: string };

type AuthSessionPayload = {
  token?: string;
  user?: AuthUser;
  error?: string | { code?: string; message?: string };
  message?: string;
};

type AuthStatusPayload = {
  needsSetup?: boolean;
};

type AuthUserPayload = {
  user?: AuthUser;
};

type OnboardingStatusPayload = {
  hasCompletedOnboarding?: boolean;
};

type ApiErrorPayload = {
  error?: string | { code?: string; message?: string };
  message?: string;
};

type AuthContextValue = {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  needsSetup: boolean;
  hasCompletedOnboarding: boolean;
  error: string | null;
  login: (username: string, password: string) => Promise<AuthActionResult>;
  register: (username: string, password: string) => Promise<AuthActionResult>;
  logout: () => void;
  refreshOnboardingStatus: () => Promise<void>;
};

type AuthProviderProps = {
  children: ReactNode;
};

async function parseJsonSafely<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

function resolveApiErrorMessage(
  payload: ApiErrorPayload | null,
  fallback: string,
  translate?: (key: string) => string,
): string {
  if (!payload) {
    return fallback;
  }

  const rawError = payload.error;
  if (typeof rawError === 'string' && rawError.trim()) {
    return rawError;
  }
  if (rawError && typeof rawError === 'object') {
    const code = typeof rawError.code === 'string' ? rawError.code : '';
    if (translate) {
      if (code === 'AUTH_INVALID_CREDENTIALS') {
        return translate('login.errors.invalidCredentials');
      }
      if (code === 'AUTH_CREDENTIALS_REQUIRED') {
        return translate('login.errors.requiredFields');
      }
      if (code === 'AUTH_USERNAME_CONFLICT') {
        return translate('register.errors.usernameTaken');
      }
      if (code === 'AUTH_CREDENTIALS_TOO_SHORT') {
        return translate('register.errors.passwordLength');
      }
    }
    if (typeof rawError.message === 'string' && rawError.message.trim()) {
      return rawError.message;
    }
  }

  if (typeof payload.message === 'string' && payload.message.trim()) {
    return payload.message;
  }
  return fallback;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const persistToken = (token: string) => {
  storeAuthToken(token);
};

const clearStoredToken = () => {
  localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
};

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
}

/** Used by App to expose the session, and its login/logout actions, to every module through useAuth. */
export function AuthProvider({ children }: AuthProviderProps) {
  const { t } = useTranslation('auth');
  const tRef = useRef(t);
  tRef.current = t;
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(() => getStoredAuthToken());
  const [isLoading, setIsLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [hasCompletedOnboarding, setHasCompletedOnboarding] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const authRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  const cancelPendingAuthRetry = useCallback(() => {
    if (authRetryTimerRef.current !== null) {
      clearTimeout(authRetryTimerRef.current);
      authRetryTimerRef.current = null;
    }
  }, []);

  const setSession = useCallback((nextUser: AuthUser, nextToken: string) => {
    setUser(nextUser);
    setToken(nextToken);
    persistToken(nextToken);
  }, []);

  const clearSession = useCallback(() => {
    cancelPendingAuthRetry();
    setUser(null);
    setToken(null);
    clearStoredToken();
    // Otherwise the next person to sign in on this device would start out
    // looking at the previous user's theme, language, permissions and drafts.
    resetUserPreferences();
    resetChatDrafts();
  }, [cancelPendingAuthRetry]);

  // Preferences live in auth.db, so they can only be fetched once there is a
  // user to fetch them for. Until this resolves, every reader falls back to the
  // localStorage mirror of the last known server state.
  const userKey = user ? String(user.id ?? user.username) : null;
  useEffect(() => {
    if (!userKey) {
      return;
    }
    void hydrateUserPreferences();
    void hydrateChatDrafts();
  }, [userKey]);

  const checkOnboardingStatus = useCallback(async () => {
    try {
      const response = await api.user.onboardingStatus();
      if (!response.ok) {
        return;
      }

      const payload = await parseJsonSafely<OnboardingStatusPayload>(response);
      setHasCompletedOnboarding(Boolean(payload?.hasCompletedOnboarding));
    } catch (caughtError) {
      console.error('Error checking onboarding status:', caughtError);
      // Fail open to avoid blocking access on transient onboarding status errors.
      setHasCompletedOnboarding(true);
    }
  }, []);

  const refreshOnboardingStatus = useCallback(async () => {
    await checkOnboardingStatus();
  }, [checkOnboardingStatus]);

  const refreshSession = useCallback(async () => {
    if (IS_PLATFORM || !token || !user) {
      return;
    }

    try {
      const response = await api.auth.refresh();
      if (!response.ok) {
        return;
      }

      const payload = await parseJsonSafely<AuthSessionPayload>(response);
      if (isValidRefreshedToken(payload?.token)) {
        setToken(payload.token);
        persistToken(payload.token);
      }
    } catch (caughtError) {
      // A transient network failure must not sign the user out. Focus/visibility
      // and the next scheduled refresh will retry while the token remains valid.
      console.warn('[Auth] Session refresh failed:', caughtError);
    }
  }, [token, user]);

  useEffect(() => {
    const handleTokenRefreshed = (event: Event) => {
      const nextToken = (event as CustomEvent<unknown>).detail;
      if (isValidRefreshedToken(nextToken)) {
        setToken(nextToken);
      }
    };
    const handleSessionExpired = () => {
      clearSession();
      setError(tRef.current(AUTH_ERROR_MESSAGES.sessionExpired));
    };

    window.addEventListener(AUTH_TOKEN_REFRESHED_EVENT, handleTokenRefreshed);
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => {
      window.removeEventListener(AUTH_TOKEN_REFRESHED_EVENT, handleTokenRefreshed);
      window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    };
  }, [clearSession]);

  const checkAuthStatus = useCallback(async () => {
    // Track retry state explicitly because `return` inside `try`/`catch` still
    // runs `finally`; clearing `isLoading` during a scheduled retry would flash
    // the login screen while the server is restarting.
    let keepLoadingForRetry = false;

    const scheduleRetry = (reason: string, detail?: unknown) => {
      cancelPendingAuthRetry();
      if (!isMountedRef.current) {
        return;
      }
      keepLoadingForRetry = true;
      console.warn(`[Auth] ${reason}, retrying in 3s…`, detail);
      authRetryTimerRef.current = setTimeout(() => {
        authRetryTimerRef.current = null;
        if (isMountedRef.current) {
          void checkAuthStatus();
        }
      }, 3000);
    };

    try {
      setIsLoading(true);
      setError(null);

      // Read the latest stored token directly so token rotations or language
      // changes never recreate `checkAuthStatus` and re-mount ProtectedRoute.
      const currentToken = getStoredAuthToken();

      const statusResponse = await api.auth.status();
      if (!statusResponse.ok) {
        if (currentToken) {
          scheduleRetry(`Auth status check returned HTTP ${statusResponse.status}`);
          return;
        }
        setError(tRef.current(AUTH_ERROR_MESSAGES.authStatusCheckFailed));
        return;
      }

      const statusPayload = await parseJsonSafely<AuthStatusPayload>(statusResponse);
      if (!statusPayload) {
        if (currentToken) {
          scheduleRetry('Auth status response was not valid JSON');
          return;
        }
        setError(tRef.current(AUTH_ERROR_MESSAGES.authStatusCheckFailed));
        return;
      }

      if (statusPayload.needsSetup) {
        setNeedsSetup(true);
        return;
      }

      setNeedsSetup(false);

      if (!currentToken) {
        return;
      }

      const userResponse = await api.auth.user();
      if (!userResponse.ok) {
        if (userResponse.status === 401 || userResponse.status === 403) {
          if (getStoredAuthToken() === currentToken) {
            clearSession();
          }
        } else {
          // Server error (5xx) or proxy 502/503 during restart: keep loading
          // and retry while the stored token remains valid.
          scheduleRetry(`Auth user check returned HTTP ${userResponse.status}`);
        }
        return;
      }

      const userPayload = await parseJsonSafely<AuthUserPayload>(userResponse);
      if (userPayload === null) {
        scheduleRetry('Auth user response was not valid JSON');
        return;
      }

      if (!userPayload.user) {
        if (getStoredAuthToken() === currentToken) {
          clearSession();
        }
        return;
      }

      cancelPendingAuthRetry();
      if (!isMountedRef.current) {
        return;
      }
      setUser(userPayload.user);
      await checkOnboardingStatus();
    } catch (caughtError) {
      // Network-level failure (server down / restarting). If the user has a
      // stored token it is almost certainly still valid — the server just isn't
      // reachable yet. Keep isLoading=true and schedule a retry so the login
      // screen never flashes when the backend is briefly unavailable.
      const currentToken = getStoredAuthToken();
      if (currentToken) {
        scheduleRetry('Auth status check failed (network)', caughtError);
        return;
      }
      console.error('[Auth] Auth status check failed:', caughtError);
      setError(tRef.current(AUTH_ERROR_MESSAGES.authStatusCheckFailed));
    } finally {
      if (!keepLoadingForRetry && isMountedRef.current) {
        setIsLoading(false);
      }
    }
  }, [cancelPendingAuthRetry, checkOnboardingStatus, clearSession]);

  useEffect(() => {
    isMountedRef.current = true;

    if (IS_PLATFORM) {
      setUser({ username: 'platform-user' });
      setNeedsSetup(false);
      void checkOnboardingStatus().finally(() => {
        if (isMountedRef.current) {
          setIsLoading(false);
        }
      });
      return () => {
        isMountedRef.current = false;
        cancelPendingAuthRetry();
      };
    }

    void checkAuthStatus();

    return () => {
      isMountedRef.current = false;
      cancelPendingAuthRetry();
    };
  }, [cancelPendingAuthRetry, checkAuthStatus, checkOnboardingStatus]);

  useEffect(() => {
    if (IS_PLATFORM || !token || !user) {
      return undefined;
    }

    const refreshIfNeeded = () => {
      const refreshDelay = getAuthTokenRefreshDelay(token);
      if (refreshDelay !== null && refreshDelay <= 0) {
        void refreshSession();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshIfNeeded();
      }
    };

    const refreshDelay = getAuthTokenRefreshDelay(token);
    const refreshTimer = refreshDelay === null
      ? null
      : window.setTimeout(() => void refreshSession(), refreshDelay);

    window.addEventListener('focus', refreshIfNeeded);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      window.removeEventListener('focus', refreshIfNeeded);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refreshSession, token, user]);

  const login = useCallback<AuthContextValue['login']>(
    async (username, password) => {
      try {
        setError(null);
        const response = await api.auth.login(username, password);
        const payload = await parseJsonSafely<AuthSessionPayload>(response);

        if (!response.ok || !payload?.token || !payload.user) {
          const message = resolveApiErrorMessage(
            payload,
            tRef.current(AUTH_ERROR_MESSAGES.loginFailed),
            (key) => tRef.current(key),
          );
          setError(message);
          return { success: false, error: message };
        }

        cancelPendingAuthRetry();
        setSession(payload.user, payload.token);
        setNeedsSetup(false);
        setIsLoading(false);
        await checkOnboardingStatus();
        return { success: true };
      } catch (caughtError) {
        console.error('Login error:', caughtError);
        setError(tRef.current(AUTH_ERROR_MESSAGES.networkError));
        return { success: false, error: tRef.current(AUTH_ERROR_MESSAGES.networkError) };
      }
    },
    [cancelPendingAuthRetry, checkOnboardingStatus, setSession],
  );

  const register = useCallback<AuthContextValue['register']>(
    async (username, password) => {
      try {
        setError(null);
        const response = await api.auth.register(username, password);
        const payload = await parseJsonSafely<AuthSessionPayload>(response);

        if (!response.ok || !payload?.token || !payload.user) {
          const message = resolveApiErrorMessage(
            payload,
            tRef.current(AUTH_ERROR_MESSAGES.registrationFailed),
            (key) => tRef.current(key),
          );
          setError(message);
          return { success: false, error: message };
        }

        cancelPendingAuthRetry();
        setSession(payload.user, payload.token);
        setNeedsSetup(false);
        setIsLoading(false);
        await checkOnboardingStatus();
        return { success: true };
      } catch (caughtError) {
        console.error('Registration error:', caughtError);
        setError(tRef.current(AUTH_ERROR_MESSAGES.networkError));
        return { success: false, error: tRef.current(AUTH_ERROR_MESSAGES.networkError) };
      }
    },
    [cancelPendingAuthRetry, checkOnboardingStatus, setSession],
  );

  const logout = useCallback(() => {
    // JWT logout is client-side: the server endpoint does not maintain a
    // revocation list, so clearing the session is the complete operation.
    clearSession();
  }, [clearSession]);

  const contextValue = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      isLoading,
      needsSetup,
      hasCompletedOnboarding,
      error,
      login,
      register,
      logout,
      refreshOnboardingStatus,
    }),
    [
      error,
      hasCompletedOnboarding,
      isLoading,
      login,
      logout,
      needsSetup,
      refreshOnboardingStatus,
      register,
      token,
      user,
    ],
  );

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
}
