/**
 * KEYFLOW Masterpiece Auth Context
 * ================================
 * Unified Authentication Architecture:
 * - Powered by Clerk for identity, sign-in, registration, Google OAuth, and password recovery.
 * - Bridges verified Clerk sessions directly to Django REST Framework via Bearer JWTs.
 * - Authoritatively synchronizes Django User ID, Profile, and Preferences from PostgreSQL.
 * - Guarantees zero data loss for Academy progression, Practice history, Arcade personal bests,
 *   and Competition memberships.
 * - Supports graceful unconfigured fallback when VITE_CLERK_PUBLISHABLE_KEY is unset.
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAuth as useClerkAuth, useUser as useClerkUser, useClerk } from '@clerk/react';
import { useSignIn, useSignUp } from '@clerk/react';
import {
  authAPI,
  lessonsAPI,
  gamesAPI,
  practiceAPI,
  setStoredToken,
  clearStoredToken,
  getStoredToken,
  registerTokenGetter,
} from '../utils/api';
import {
  setLessonProgressUser,
  syncLessonProgressFromBackend,
  registerBackendSyncHandler,
  migrateGuestProgressToAccount,
  resetGuestProgress,
} from '../utils/lessonProgress';
import { isAuthenticAvatarUrl } from '../utils/avatarUtils';
import { getOrWaitAuthResource } from '../utils/clerkAuthHelper';
export { getOrWaitAuthResource } from '../utils/clerkAuthHelper';
import {
  setArcadeStorageUser,
  syncArcadeRecordsFromBackend,
  migrateGuestArcadeRecordsToAccount,
  resetGuestArcadeRecords,
} from '../utils/arcadeStorage';
import {
  syncTelemetrySessionsFromBackend,
  setPracticeGoal,
  setWeeklyPracticeGoal,
  setWeekStartPreference,
} from '../utils/telemetryStorage';

// Wire up asynchronous backend lesson progress synchronization
registerBackendSyncHandler((data) => {
  lessonsAPI.recordProgress(data).catch(() => {});
});

export const AuthContext = createContext(null);

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
};

/**
 * Shared helper to synchronize local offline storage, theme, and sound settings
 * once the authoritative Django user is loaded.
 */
const applyUserSession = async (userData) => {
  if (userData?.id) {
    try {
      localStorage.setItem('keyflow_current_user_id', String(userData.id));
      if (userData.clerk_id) {
        localStorage.setItem(`keyflow_user_alias_${userData.clerk_id}`, String(userData.id));
        localStorage.setItem(`keyflow_user_clerk_${userData.id}`, String(userData.clerk_id));
      }
    } catch {}
    setLessonProgressUser(userData.id);
    setArcadeStorageUser(userData.id);

    // Only fetch remote progress if this is an authoritative authenticated user, not an offline fallback
    if (!userData.is_offline_fallback && !userData.isOfflineFallback) {
      // 1. Safely migrate any existing guest data into authenticated user account
      try {
        await migrateGuestProgressToAccount(userData.id, lessonsAPI.recordProgress);
        await migrateGuestArcadeRecordsToAccount(userData.id);
      } catch (err) {
        console.warn('KEYFLOW guest data migration notice:', err);
      }

      // 2. Fetch authoritative lesson progress from backend PostgreSQL
      try {
        const summaryRes = await lessonsAPI.getProgressSummary();
        if (summaryRes?.data) {
          syncLessonProgressFromBackend(summaryRes.data);
        }
      } catch {
        // Safe fallback if offline
      }

      // 3. Fetch authoritative arcade records from backend
      try {
        const arcadeRes = await gamesAPI.getRecords();
        if (arcadeRes?.data) {
          syncArcadeRecordsFromBackend(arcadeRes.data);
        }
      } catch {
        // Safe fallback
      }

      // 4. Fetch authoritative workstation practice history from backend PostgreSQL
      try {
        const practiceRes = await practiceAPI.getHistory();
        const practiceList = Array.isArray(practiceRes?.data) ? practiceRes.data : (practiceRes?.data?.results || []);
        if (practiceList.length > 0) {
          syncTelemetrySessionsFromBackend(practiceList, userData.id);
        }
      } catch {
        // Safe fallback
      }
    }

    // 5. Dispatch theme and sound preference synchronization across contexts
    if (userData.preferences?.theme_preset && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('keyflow-theme-sync', { detail: userData.preferences.theme_preset })
      );
    }
    const prefs = userData.preferences;
    const hasSoundProfile = typeof prefs?.sound_profile === 'string' && prefs.sound_profile.trim().length > 0;
    const hasSoundEnabled = prefs?.sound_enabled !== undefined && prefs?.sound_enabled !== null;
    const hasSoundVolume = typeof prefs?.sound_volume === 'number' && !Number.isNaN(prefs.sound_volume);

    if ((hasSoundProfile || hasSoundEnabled || hasSoundVolume) && typeof window !== 'undefined') {
      const detail = {};
      if (hasSoundProfile) detail.profile = prefs.sound_profile;
      if (hasSoundEnabled) detail.enabled = prefs.sound_enabled;
      if (hasSoundVolume) detail.volume = prefs.sound_volume;
      window.dispatchEvent(new CustomEvent('keyflow-sound-sync', { detail }));
    }

    // 6. Synchronize persistent practice targets and calendar week start
    if (userData.preferences?.daily_goal_minutes) {
      setPracticeGoal(Number(userData.preferences.daily_goal_minutes), userData.id);
    }
    if (userData.preferences?.weekly_goal_minutes) {
      setWeeklyPracticeGoal(Number(userData.preferences.weekly_goal_minutes), userData.id);
    }
    if (userData.preferences?.first_day_of_week !== undefined && userData.preferences?.first_day_of_week !== null) {
      setWeekStartPreference(Number(userData.preferences.first_day_of_week), userData.id);
    }
  } else {
    try {
      localStorage.removeItem('keyflow_current_user_id');
    } catch {}
    setLessonProgressUser(null);
    setArcadeStorageUser(null);
    if (typeof window !== 'undefined' && window.dispatchEvent) {
      window.dispatchEvent(new CustomEvent('keyflow-telemetry-updated'));
    }
  }
};

/**
 * Inner Consumer when ClerkProvider is active.
 * Uses official Clerk hooks: useClerkAuth, useClerkUser, useClerk.
 */
const ClerkAuthBridge = ({ children }) => {
  const { isSignedIn, isLoaded, getToken } = useClerkAuth();
  const { user: clerkUser } = useClerkUser();
  const clerk = useClerk();
  const { isLoaded: isSignInLoaded, signIn } = useSignIn();
  const { isLoaded: _isSignUpLoaded, signUp } = useSignUp();

  const isAuthReady = Boolean(
    isLoaded && (isSignInLoaded || clerk?.loaded || clerk?.client?.signIn)
  );

  // Sync mutable Clerk handles to refs after commit so context callbacks remain
  // referentially stable without accessing refs during render.
  const clerkRef = useRef(clerk);
  const signInRef = useRef(signIn);
  const signUpRef = useRef(signUp);
  const getTokenRef = useRef(getToken);
  useEffect(() => {
    clerkRef.current = clerk;
    signInRef.current = signIn;
    signUpRef.current = signUp;
    getTokenRef.current = getToken;
  }, [clerk, signIn, signUp, getToken]);

  const [djangoUser, setDjangoUser] = useState(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [settledClerkId, setSettledClerkId] = useState(null);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const syncedClerkIdRef = useRef(null);
  const mountedRef = useRef(true);

  const clerkUserId = clerkUser?.id ?? null;
  const needsClerkSync = Boolean(
    isLoaded &&
    isSignedIn &&
    clerkUserId &&
    settledClerkId !== clerkUserId
  );
  // Keep initial readiness true while Clerk loads, resolve guest readiness in a single commit
  // once isLoaded turns true, and gate signed-in sessions synchronously until backend sync settles.
  const effectiveIsSyncing = !isLoaded || isSyncing || needsClerkSync;

  // Register Clerk dynamic token getter with Axios client
  useEffect(() => {
    registerTokenGetter(async () => {
      try {
        const token = await getTokenRef.current?.();
        return token;
      } catch {
        return null;
      }
    });
  }, []);

  // Synchronize Clerk user identity with Django PostgreSQL backend
  useEffect(() => {
    if (!isLoaded) return;

    if (!isSignedIn || !clerkUser) {
      if (djangoUser) {
        setDjangoUser(null);
        applyUserSession(null);
      }
      setIsSyncing((prev) => (prev ? false : prev));
      syncedClerkIdRef.current = null;
      setSettledClerkId((prev) => (prev !== null ? null : prev));
      return;
    }

    // If already synchronized for this exact Clerk ID, skip redundant sync
    if (syncedClerkIdRef.current === clerkUser.id && djangoUser) {
      setIsSyncing((prev) => (prev ? false : prev));
      setSettledClerkId((prev) => (prev === clerkUser.id ? prev : clerkUser.id));
      return;
    }

    let isMounted = true;
    setIsSyncing(true);

    const performSync = async () => {
      try {
        const token = await getTokenRef.current?.();
        if (!token) {
          if (isMounted) {
            syncedClerkIdRef.current = null;
            setSettledClerkId(clerkUser.id);
            setIsSyncing(false);
          }
          return;
        }

        // Keep local token cache in sync for non-Clerk helper routines
        setStoredToken(token);

        const syncPayload = {
          clerk_id: clerkUser.id,
          display_name: clerkUser.fullName || clerkUser.firstName || clerkUser.username || '',
          avatar_url: (clerkUser.hasImage !== false && isAuthenticAvatarUrl(clerkUser.imageUrl))
            ? clerkUser.imageUrl
            : '',
          email: clerkUser.primaryEmailAddress?.emailAddress || '',
        };

        const res = await authAPI.clerkSync(syncPayload);

        if (isMounted && res?.data?.user) {
          syncedClerkIdRef.current = clerkUser.id;
          setSettledClerkId(clerkUser.id);
          setDjangoUser(res.data.user);
          await applyUserSession(res.data.user);
        }
      } catch (err) {
        console.warn('[KEYFLOW Clerk] User sync notice, falling back to /api/auth/me/:', err?.response?.data || err?.message);
        try {
          const freshToken = (await getTokenRef.current?.()) || getStoredToken();
          const meHeaders = freshToken ? { Authorization: `Bearer ${freshToken}` } : {};
          const meRes = await authAPI.me({ headers: meHeaders });
          if (isMounted && meRes?.data) {
            syncedClerkIdRef.current = clerkUser.id;
            setSettledClerkId(clerkUser.id);
            setDjangoUser(meRes.data);
            await applyUserSession(meRes.data);
          }
        } catch {
          // If the backend is temporarily offline or unreachable, build a graceful fallback
          // user from clerkUser so the authenticated user isn't immediately ejected into a redirect loop
          if (isMounted && clerkUser) {
            const fallbackUser = {
              id: clerkUser.id,
              email: clerkUser.primaryEmailAddress?.emailAddress || '',
              username:
                clerkUser.username ||
                (clerkUser.primaryEmailAddress?.emailAddress
                  ? clerkUser.primaryEmailAddress.emailAddress.split('@')[0]
                  : 'typist'),
              clerk_id: clerkUser.id,
              is_email_verified: Boolean(
                clerkUser.primaryEmailAddress?.verification?.status === 'verified'
              ),
              profile: {
                display_name:
                  clerkUser.fullName || clerkUser.firstName || clerkUser.username || 'Typist',
                avatar_url: (clerkUser.hasImage !== false && isAuthenticAvatarUrl(clerkUser.imageUrl))
                  ? clerkUser.imageUrl
                  : '',
              },
              preferences: {},
              is_offline_fallback: true,
              isOfflineFallback: true,
            };
            syncedClerkIdRef.current = clerkUser.id;
            setSettledClerkId(clerkUser.id);
            setDjangoUser(fallbackUser);
            await applyUserSession(fallbackUser);
          }
        }
      } finally {
        if (isMounted) {
          setIsSyncing(false);
        }
      }
    };

    performSync();

    return () => {
      isMounted = false;
    };
  }, [isLoaded, isSignedIn, clerkUser?.id, getToken]);

  const logout = useCallback(async () => {
    const activeClerk = clerkRef.current;
    setIsSigningOut(true);
    try {
      localStorage.removeItem('keyflow_current_user_id');
    } catch {}

    clearStoredToken();
    setLessonProgressUser(null);
    setArcadeStorageUser(null);
    resetGuestProgress();
    resetGuestArcadeRecords();
    if (typeof window !== 'undefined' && window.dispatchEvent) {
      window.dispatchEvent(new CustomEvent('keyflow-telemetry-updated'));
    }
    setDjangoUser(null);
    syncedClerkIdRef.current = null;
    setSettledClerkId(null);

    try {
      if (activeClerk?.signOut) {
        await activeClerk.signOut();
      }
    } catch (err) {
      console.warn('[KEYFLOW Auth] Clerk signOut notice:', err?.message);
    } finally {
      setIsSigningOut(false);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const res = await authAPI.me();
      if (mountedRef.current && res.data) {
        setDjangoUser(res.data);
        await applyUserSession(res.data);
      }
      return res.data;
    } catch {
      return null;
    }
  }, []);

  const stableGetToken = useCallback(async (...args) => {
    return getTokenRef.current ? await getTokenRef.current(...args) : null;
  }, []);

  // Compat stubs for components calling legacy context methods
  const login = useCallback(async () => {
    clerkRef.current?.openSignIn();
  }, []);

  const register = useCallback(async () => {
    clerkRef.current?.openSignUp();
  }, []);

  const loginWithGoogle = useCallback(async (options = {}) => {
    const clerk = clerkRef.current;
    const signIn = signInRef.current;
    const signUp = signUpRef.current;

    // 1. Inspect and clear any active Clerk session before initiating a new OAuth flow
    if (clerk?.session || clerk?.user) {
      try {
        await clerk.signOut();
      } catch (signOutErr) {
        console.error('[KEYFLOW Clerk] Pre-login sign out failed:', signOutErr);
        throw new Error('Unable to clear previous session before Google login. Please sign out manually.');
      }
    }
    // 2. Clear any stored tokens or cached user IDs to prevent cross-account contamination
    clearStoredToken();
    try {
      localStorage.removeItem('keyflow_current_user_id');
    } catch {}
    setLessonProgressUser(null);
    setArcadeStorageUser(null);
    setDjangoUser(null);
    syncedClerkIdRef.current = null;
    setSettledClerkId(null);

    // 3. Resolve live authentication resource, waiting for Clerk readiness if initialization is in progress
    const authResource = await getOrWaitAuthResource(clerk, signIn, signUp);
    if (authResource?.authenticateWithRedirect) {
      return await authResource.authenticateWithRedirect({
        strategy: 'oauth_google',
        redirectUrl: '/sso-callback',
        redirectUrlComplete: options?.destination || '/',
        oidcPrompt: 'select_account',
      });
    }
    throw new Error('Authentication service is still initializing. Please wait a moment and try again.');
  }, []);

  const isLoading = !isLoaded || effectiveIsSyncing;

  const value = useMemo(
    () => ({
      user: djangoUser,
      clerkUser,
      isAuthenticated: Boolean(isSignedIn && djangoUser),
      isLoading,
      isSyncing: effectiveIsSyncing,
      isSigningOut,
      isClerkConfigured: true,
      isAuthReady,
      isLoaded,
      getToken: stableGetToken,
      logout,
      refreshUser,
      login,
      register,
      loginWithGoogle,
    }),
    [
      djangoUser,
      clerkUser,
      isSignedIn,
      isLoading,
      effectiveIsSyncing,
      isSigningOut,
      isAuthReady,
      isLoaded,
      stableGetToken,
      logout,
      refreshUser,
      login,
      register,
      loginWithGoogle,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

/**
 * Fallback Consumer when Clerk is not configured.
 * Preserves app functionality and diagnostics without throwing.
 */
const FallbackAuthBridge = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) return;

    let isMounted = true;
    setIsLoading(true);
    authAPI
      .me()
      .then((res) => {
        if (isMounted && res.data) {
          setUser(res.data);
          applyUserSession(res.data);
        }
      })
      .catch(() => {
        clearStoredToken();
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, []);

  const logout = useCallback(async () => {
    setIsSigningOut(true);
    try {
      localStorage.removeItem('keyflow_current_user_id');
    } catch {}

    clearStoredToken();
    try {
      await authAPI.logout();
    } catch {}
    setLessonProgressUser(null);
    setArcadeStorageUser(null);
    resetGuestProgress();
    resetGuestArcadeRecords();
    setUser(null);
    setIsSigningOut(false);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const res = await authAPI.me();
      setUser(res.data);
      await applyUserSession(res.data);
      return res.data;
    } catch {
      return null;
    }
  }, []);

  const getToken = useCallback(async () => getStoredToken(), []);

  const login = useCallback(async ({ email, password }) => {
    const res = await authAPI.login({ email, password });
    setStoredToken(res.data.token);
    setUser(res.data.user);
    await applyUserSession(res.data.user);
    return res.data.user;
  }, []);

  const register = useCallback(async (payload) => {
    const res = await authAPI.register(payload);
    setStoredToken(res.data.token);
    setUser(res.data.user);
    await applyUserSession(res.data.user);
    return res.data.user;
  }, []);

  const loginWithGoogle = useCallback(async (payload) => {
    const res = await authAPI.googleLogin(payload);
    setStoredToken(res.data.token);
    setUser(res.data.user);
    await applyUserSession(res.data.user);
    return res.data.user;
  }, []);

  const isAuthenticated = Boolean(user);

  const value = useMemo(
    () => ({
      user,
      clerkUser: null,
      isAuthenticated,
      isLoading,
      isSyncing: isLoading,
      isSigningOut,
      isClerkConfigured: false,
      isAuthReady: !isLoading,
      isLoaded: !isLoading,
      getToken,
      logout,
      refreshUser,
      login,
      register,
      loginWithGoogle,
    }),
    [user, isAuthenticated, isLoading, isSigningOut, getToken, logout, refreshUser, login, register, loginWithGoogle]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

/**
 * Root AuthProvider.
 * Conditionally delegates to ClerkAuthBridge if isClerkConfigured is true,
 * otherwise safely uses FallbackAuthBridge.
 */
export const AuthProvider = ({ children, isClerkConfigured = true }) => {
  if (isClerkConfigured) {
    return <ClerkAuthBridge>{children}</ClerkAuthBridge>;
  }
  return <FallbackAuthBridge>{children}</FallbackAuthBridge>;
};
