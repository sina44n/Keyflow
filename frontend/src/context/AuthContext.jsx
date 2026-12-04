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
import { isJwtFormatToken } from '../utils/clerkBootPolicy';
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

const isAuthRejectionError = (error) => error?.response?.status === 401;

const isExplicitPermanentRevocationError = (error) => {
  if (!error) return false;
  const code = String(error?.code || error?.errors?.[0]?.code || '').toLowerCase();
  const msg = String(
    error?.message ||
    error?.errors?.[0]?.message ||
    error?.response?.data?.detail ||
    ''
  ).toLowerCase();
  return (
    code.includes('session_not_found') ||
    code.includes('session_revoked') ||
    code.includes('signed_out') ||
    msg.includes('permanently revoked') ||
    msg.includes('session revoked') ||
    msg.includes('session expired and cannot be refreshed')
  );
};

const isValidUserPayload = (data) =>
  Boolean(
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    (data.id || data.pk || data.clerk_id || data.username || data.email)
  );

const isNetworkOrUnavailableError = (error) => {
  if (!error) return false;
  if (!error.response) return true;
  const status = error.response.status;
  return status === 502 || status === 503 || status === 504;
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
  const [authError, setAuthError] = useState(null);
  const [clerkLoadError, setClerkLoadError] = useState(() => clerk?.status === 'error');
  const [syncRetryNonce, setSyncRetryNonce] = useState(0);
  const syncedClerkIdRef = useRef(null);
  const activeClerkUserIdRef = useRef(null);
  const lastSyncClerkIdRef = useRef(null);
  const syncGenerationRef = useRef(0);
  const rejectedSyncRef = useRef({ clerkId: null, token: null });
  const rejectedTokensRef = useRef(new Set());
  const signingOutRejectedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Settle loading if Clerk explicitly enters an initialization error state (e.g. CDN load failure/timeout)
  // while never assuming a visitor is signed out as long as Clerk is still actively loading.
  useEffect(() => {
    if (isLoaded || typeof clerk?.on !== 'function') return;
    let isActive = true;
    const activeClerk = clerk;
    const handleStatus = (nextStatus) => {
      if (!isActive || clerkRef.current !== activeClerk) return;
      if (nextStatus === 'error') {
        setClerkLoadError(true);
      } else if (nextStatus === 'ready' || nextStatus === 'loaded') {
        setClerkLoadError(false);
      }
    };
    activeClerk.on('status', handleStatus);
    return () => {
      isActive = false;
      try {
        activeClerk.off?.('status', handleStatus);
      } catch {}
    };
  }, [clerk, isLoaded]);

  const clerkUserId = clerkUser?.id ?? null;
  const isClerkFailed = !isLoaded && (clerk?.status === 'error' || clerkLoadError);
  const needsClerkSync = Boolean(
    isLoaded &&
    isSignedIn &&
    clerkUserId &&
    settledClerkId !== clerkUserId
  );
  // Keep initial readiness true while Clerk loads, resolve guest readiness in a single commit
  // once isLoaded turns true (or Clerk fails initialization), and gate signed-in sessions cleanly.
  const effectiveIsSyncing = (!isLoaded && !isClerkFailed) || isSyncing || needsClerkSync;

  // Register Clerk dynamic token getter with Axios client (refusing rejected JWTs)
  useEffect(() => {
    registerTokenGetter(async () => {
      try {
        const token = await getTokenRef.current?.();
        if (token && rejectedTokensRef.current.has(token)) {
          return null;
        }
        return token;
      } catch {
        return null;
      }
    });
  }, []);

  // Synchronize Clerk user identity with Django PostgreSQL backend
  useEffect(() => {
    activeClerkUserIdRef.current = isSignedIn && clerkUser ? clerkUser.id : null;

    if (!isLoaded) return;

    if (!isSignedIn || !clerkUser) {
      syncGenerationRef.current += 1;
      if (djangoUser) {
        setDjangoUser(null);
        applyUserSession(null);
      }
      setIsSyncing((prev) => (prev ? false : prev));
      syncedClerkIdRef.current = null;
      lastSyncClerkIdRef.current = null;
      rejectedSyncRef.current = { clerkId: null, token: null };
      setAuthError((prev) => (prev !== null ? null : prev));
      setSettledClerkId((prev) => (prev !== null ? null : prev));
      return;
    }

    // If already synchronized for this exact Clerk ID, skip redundant sync
    if (syncedClerkIdRef.current === clerkUser.id && djangoUser) {
      lastSyncClerkIdRef.current = clerkUser.id;
      setIsSyncing((prev) => (prev ? false : prev));
      setSettledClerkId((prev) => (prev === clerkUser.id ? prev : clerkUser.id));
      return;
    }

    let isMounted = true;
    const capturedClerkId = clerkUser.id;
    const syncAttemptId = ++syncGenerationRef.current;
    if (lastSyncClerkIdRef.current && lastSyncClerkIdRef.current !== capturedClerkId) {
      setAuthError((prev) => (prev !== null ? null : prev));
    }
    lastSyncClerkIdRef.current = capturedClerkId;

    const isCurrentSyncOperation = () => {
      if (!isMounted || !mountedRef.current) return false;
      if (syncGenerationRef.current !== syncAttemptId) return false;
      if (activeClerkUserIdRef.current !== capturedClerkId) return false;
      const liveClerkUserId = clerkRef.current?.user?.id;
      if (liveClerkUserId && liveClerkUserId !== capturedClerkId) return false;
      return true;
    };

    const performSync = async () => {
      let token = null;
      let hasAttemptedMeFallback = false;

      const buildOfflineFallbackSession = async () => {
        if (!isCurrentSyncOperation() || !clerkUser) return;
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
        if (!isCurrentSyncOperation()) return;
        syncedClerkIdRef.current = capturedClerkId;
        setSettledClerkId(capturedClerkId);
        setAuthError(null);
        setDjangoUser(fallbackUser);
        await applyUserSession(fallbackUser);
      };

      const finalizeRejectedSession = async (rejectedToken, reasonDetail) => {
        if (!isCurrentSyncOperation()) return;
        clearStoredToken();
        if (rejectedToken) {
          if (rejectedTokensRef.current.size >= 10) rejectedTokensRef.current.clear();
          rejectedTokensRef.current.add(rejectedToken);
        }
        rejectedSyncRef.current = { clerkId: capturedClerkId, token: rejectedToken || null };
        syncedClerkIdRef.current = null;
        setDjangoUser(null);
        await applyUserSession(null);
        if (!isCurrentSyncOperation()) return;
        setAuthError(
          reasonDetail || 'Your authentication session was rejected. Please sign in again.'
        );
        setSettledClerkId(capturedClerkId);
        setIsSyncing(false);

        if (
          isCurrentSyncOperation() &&
          !signingOutRejectedRef.current &&
          typeof clerkRef.current?.signOut === 'function'
        ) {
          signingOutRejectedRef.current = true;
          try {
            await clerkRef.current.signOut();
          } catch (signOutErr) {
            console.warn('[KEYFLOW Clerk] Rejected session cleanup signOut notice:', signOutErr?.message);
          } finally {
            signingOutRejectedRef.current = false;
          }
        }
      };

      const recordServerFailure = async (statusMsg, { markTokenRejected = null } = {}) => {
        if (!isCurrentSyncOperation()) return;
        clearStoredToken();
        if (markTokenRejected) {
          if (rejectedTokensRef.current.size >= 10) rejectedTokensRef.current.clear();
          rejectedTokensRef.current.add(markTokenRejected);
          rejectedSyncRef.current = { clerkId: capturedClerkId, token: markTokenRejected };
        }
        syncedClerkIdRef.current = null;
        setDjangoUser(null);
        await applyUserSession(null);
        if (!isCurrentSyncOperation()) return;
        setAuthError(statusMsg || 'Unable to verify authentication with the server.');
        setSettledClerkId(capturedClerkId);
      };

      try {
        token = await getTokenRef.current?.();
        if (!isCurrentSyncOperation()) return;
        if (!token) {
          clearStoredToken();
          syncedClerkIdRef.current = null;
          setSettledClerkId(capturedClerkId);
          setIsSyncing(false);
          return;
        }

        if (
          rejectedTokensRef.current.has(token) ||
          (rejectedSyncRef.current.clerkId === capturedClerkId &&
            rejectedSyncRef.current.token === token)
        ) {
          clearStoredToken();
          syncedClerkIdRef.current = null;
          setSettledClerkId(capturedClerkId);
          setIsSyncing(false);
          return;
        }

        setIsSyncing(true);
        setAuthError((prev) => (prev !== null ? null : prev));

        const syncPayload = {
          clerk_id: capturedClerkId,
          display_name: clerkUser.fullName || clerkUser.firstName || clerkUser.username || '',
          avatar_url: (clerkUser.hasImage !== false && isAuthenticAvatarUrl(clerkUser.imageUrl))
            ? clerkUser.imageUrl
            : '',
          email: clerkUser.primaryEmailAddress?.emailAddress || '',
        };

        const res = await authAPI.clerkSync(syncPayload);
        if (!isCurrentSyncOperation()) return;

        if (isValidUserPayload(res?.data?.user)) {
          rejectedTokensRef.current.delete(token);
          rejectedSyncRef.current = { clerkId: null, token: null };
          setStoredToken(token);
          syncedClerkIdRef.current = capturedClerkId;
          setSettledClerkId(capturedClerkId);
          setAuthError(null);
          setDjangoUser(res.data.user);
          await applyUserSession(res.data.user);
        } else {
          console.error('[KEYFLOW Clerk] Invalid /api/auth/clerk-sync/ response: missing user payload.');
          await recordServerFailure('Unable to verify account profile from server response.');
        }
      } catch (err) {
        if (!isCurrentSyncOperation()) return;
        clearStoredToken();

        if (isAuthRejectionError(err)) {
          if (token) {
            if (rejectedTokensRef.current.size >= 10) rejectedTokensRef.current.clear();
            rejectedTokensRef.current.add(token);
          }

          const detail = err?.response?.data?.detail || '';
          const isBackendPermanentRevocation = isExplicitPermanentRevocationError(err);

          if (isBackendPermanentRevocation) {
            console.warn('[KEYFLOW Clerk] Backend reported permanently revoked Clerk identity.');
            await finalizeRejectedSession(token, detail);
            return;
          }

          let freshToken = null;
          let tokenRefreshError = null;
          try {
            freshToken = await getTokenRef.current?.({ skipCache: true });
          } catch (refreshErr) {
            tokenRefreshError = refreshErr;
          }
          if (!isCurrentSyncOperation()) return;

          if (tokenRefreshError) {
            if (isExplicitPermanentRevocationError(tokenRefreshError)) {
              console.warn('[KEYFLOW Clerk] Token refresh confirmed permanent session revocation.');
              await finalizeRejectedSession(
                token,
                tokenRefreshError?.message || detail || 'Your authentication session has been revoked.'
              );
              return;
            }
            console.warn(
              '[KEYFLOW Clerk] Temporary token refresh failure after 401; preserving Clerk session for manual retry:',
              tokenRefreshError?.message || tokenRefreshError
            );
            await recordServerFailure(
              tokenRefreshError?.message ||
                'Temporary error refreshing authentication session. Please retry.',
              { markTokenRejected: token }
            );
            return;
          }

          const canTryFreshToken = Boolean(
            freshToken &&
            freshToken !== token &&
            !rejectedTokensRef.current.has(freshToken)
          );

          if (!canTryFreshToken) {
            console.warn(
              '[KEYFLOW Clerk] Rejected JWT on clerk-sync with no distinct fresh token; signing out rejected session.'
            );
            await finalizeRejectedSession(token, detail);
            return;
          }

          if (!hasAttemptedMeFallback) {
            hasAttemptedMeFallback = true;
            try {
              const meRes = await authAPI.me({
                headers: { Authorization: `Bearer ${freshToken}` },
              });
              if (!isCurrentSyncOperation()) return;
              if (isValidUserPayload(meRes?.data)) {
                rejectedTokensRef.current.delete(freshToken);
                rejectedSyncRef.current = { clerkId: null, token: null };
                setStoredToken(freshToken);
                syncedClerkIdRef.current = capturedClerkId;
                setSettledClerkId(capturedClerkId);
                setAuthError(null);
                setDjangoUser(meRes.data);
                await applyUserSession(meRes.data);
              } else {
                console.error('[KEYFLOW Clerk] Invalid /api/auth/me/ response after token refresh: missing user payload.');
                await recordServerFailure('Unable to verify account profile from server response.');
              }
            } catch (meErr) {
              if (!isCurrentSyncOperation()) return;
              if (isAuthRejectionError(meErr)) {
                await finalizeRejectedSession(freshToken, meErr?.response?.data?.detail);
              } else if (isNetworkOrUnavailableError(meErr)) {
                await buildOfflineFallbackSession();
              } else {
                console.error(
                  '[KEYFLOW Clerk] /api/auth/me/ failed with server error after token refresh:',
                  meErr?.response?.status,
                  meErr?.response?.data || meErr?.message
                );
                await recordServerFailure(meErr?.response?.data?.detail);
              }
            }
          }
          return;
        }

        const isSyncNetworkOutage = isNetworkOrUnavailableError(err);
        if (isSyncNetworkOutage) {
          console.warn('[KEYFLOW Clerk] User sync notice, trying /api/auth/me/:', err?.message);
        } else {
          console.error(
            '[KEYFLOW Clerk] User sync failed with server error:',
            err?.response?.status,
            err?.response?.data || err?.message
          );
        }

        if (!hasAttemptedMeFallback && token) {
          hasAttemptedMeFallback = true;
          try {
            const meRes = await authAPI.me({
              headers: { Authorization: `Bearer ${token}` },
            });
            if (!isCurrentSyncOperation()) return;
            if (isValidUserPayload(meRes?.data)) {
              rejectedSyncRef.current = { clerkId: null, token: null };
              setStoredToken(token);
              syncedClerkIdRef.current = capturedClerkId;
              setSettledClerkId(capturedClerkId);
              setAuthError(null);
              setDjangoUser(meRes.data);
              await applyUserSession(meRes.data);
              return;
            }
            console.error('[KEYFLOW Clerk] Invalid fallback /api/auth/me/ response: missing user payload.');
            await recordServerFailure('Unable to verify account profile from server response.');
            return;
          } catch (meErr) {
            if (!isCurrentSyncOperation()) return;
            if (isAuthRejectionError(meErr)) {
              await finalizeRejectedSession(token, meErr?.response?.data?.detail);
              return;
            }
            if (isSyncNetworkOutage && isNetworkOrUnavailableError(meErr)) {
              await buildOfflineFallbackSession();
              return;
            }
            console.error(
              '[KEYFLOW Clerk] Fallback /api/auth/me/ failed with server error:',
              meErr?.response?.status,
              meErr?.response?.data || meErr?.message
            );
            await recordServerFailure(
              meErr?.response?.data?.detail || err?.response?.data?.detail
            );
            return;
          }
        }

        if (isSyncNetworkOutage) {
          await buildOfflineFallbackSession();
        } else {
          await recordServerFailure(err?.response?.data?.detail);
        }
      } finally {
        if (isMounted && syncGenerationRef.current === syncAttemptId) {
          setIsSyncing(false);
        }
      }
    };

    performSync();

    return () => {
      isMounted = false;
      if (activeClerkUserIdRef.current === capturedClerkId) {
        activeClerkUserIdRef.current = null;
      }
    };
  }, [isLoaded, isSignedIn, clerkUser?.id, getToken, syncRetryNonce]);

  const logout = useCallback(async () => {
    const activeClerk = clerkRef.current;
    syncGenerationRef.current += 1;
    activeClerkUserIdRef.current = null;
    lastSyncClerkIdRef.current = null;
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
    setIsSyncing(false);
    syncedClerkIdRef.current = null;
    rejectedSyncRef.current = { clerkId: null, token: null };
    rejectedTokensRef.current.clear();
    setAuthError(null);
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

  const retryAuthSync = useCallback(() => {
    syncGenerationRef.current += 1;
    rejectedSyncRef.current = { clerkId: null, token: null };
    rejectedTokensRef.current.clear();
    syncedClerkIdRef.current = null;
    setDjangoUser(null);
    setAuthError(null);
    setSettledClerkId(null);
    setSyncRetryNonce((n) => n + 1);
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
    syncGenerationRef.current += 1;
    activeClerkUserIdRef.current = null;
    lastSyncClerkIdRef.current = null;
    clearStoredToken();
    try {
      localStorage.removeItem('keyflow_current_user_id');
    } catch {}
    setLessonProgressUser(null);
    setArcadeStorageUser(null);
    setDjangoUser(null);
    syncedClerkIdRef.current = null;
    rejectedSyncRef.current = { clerkId: null, token: null };
    rejectedTokensRef.current.clear();
    setAuthError(null);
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

  const isLoading = (!isLoaded && !isClerkFailed) || effectiveIsSyncing;

  const value = useMemo(
    () => ({
      user: djangoUser,
      clerkUser,
      isAuthenticated: Boolean(isSignedIn && djangoUser),
      isLoading,
      isSyncing: effectiveIsSyncing,
      isSigningOut,
      authError,
      isClerkConfigured: true,
      isAuthReady,
      isLoaded,
      getToken: stableGetToken,
      logout,
      refreshUser,
      retryAuthSync,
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
      authError,
      isAuthReady,
      isLoaded,
      stableGetToken,
      logout,
      refreshUser,
      retryAuthSync,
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
const shouldValidateFallbackToken = (token, reportedClerkConfigured) => {
  if (!token) return false;
  // In Clerk-deferred mode (guest route / dev_preview), never send or clear a Clerk JWT via Knox fallback.
  if (reportedClerkConfigured && isJwtFormatToken(token)) {
    return false;
  }
  return true;
};

const FallbackAuthBridge = ({
  children,
  reportedClerkConfigured = false,
  onActivateClerk = null,
}) => {
  const [user, setUser] = useState(null);
  const [isLoading, setIsLoading] = useState(() =>
    shouldValidateFallbackToken(getStoredToken(), reportedClerkConfigured)
  );
  const [isSigningOut, setIsSigningOut] = useState(false);

  useEffect(() => {
    const token = getStoredToken();
    if (!shouldValidateFallbackToken(token, reportedClerkConfigured)) {
      setIsLoading(false);
      return;
    }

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
  }, [reportedClerkConfigured]);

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
    if (reportedClerkConfigured && isJwtFormatToken(getStoredToken())) {
      return null;
    }
    try {
      const res = await authAPI.me();
      setUser(res.data);
      await applyUserSession(res.data);
      return res.data;
    } catch {
      return null;
    }
  }, [reportedClerkConfigured]);

  const getToken = useCallback(async () => {
    if (reportedClerkConfigured && !user) {
      return null;
    }
    return getStoredToken();
  }, [reportedClerkConfigured, user]);

  const login = useCallback(async ({ email, password }) => {
    if (reportedClerkConfigured && typeof onActivateClerk === 'function') {
      onActivateClerk();
      throw new Error('Authentication runtime is initializing. Please retry.');
    }
    const res = await authAPI.login({ email, password });
    setStoredToken(res.data.token);
    setUser(res.data.user);
    await applyUserSession(res.data.user);
    return res.data.user;
  }, [reportedClerkConfigured, onActivateClerk]);

  const register = useCallback(async (payload) => {
    if (reportedClerkConfigured && typeof onActivateClerk === 'function') {
      onActivateClerk();
      throw new Error('Authentication runtime is initializing. Please retry.');
    }
    const res = await authAPI.register(payload);
    setStoredToken(res.data.token);
    setUser(res.data.user);
    await applyUserSession(res.data.user);
    return res.data.user;
  }, [reportedClerkConfigured, onActivateClerk]);

  const loginWithGoogle = useCallback(async (payload) => {
    if (reportedClerkConfigured && typeof onActivateClerk === 'function') {
      onActivateClerk();
      return;
    }
    const res = await authAPI.googleLogin(payload);
    setStoredToken(res.data.token);
    setUser(res.data.user);
    await applyUserSession(res.data.user);
    return res.data.user;
  }, [reportedClerkConfigured, onActivateClerk]);

  const retryAuthSync = useCallback(async () => null, []);

  const isAuthenticated = Boolean(user);

  const value = useMemo(
    () => ({
      user,
      clerkUser: null,
      isAuthenticated,
      isLoading,
      isSyncing: isLoading,
      isSigningOut,
      authError: null,
      isClerkConfigured: Boolean(reportedClerkConfigured),
      isAuthReady: !isLoading,
      isLoaded: !isLoading,
      getToken,
      logout,
      refreshUser,
      retryAuthSync,
      login,
      register,
      loginWithGoogle,
    }),
    [user, isAuthenticated, isLoading, isSigningOut, reportedClerkConfigured, getToken, logout, refreshUser, retryAuthSync, login, register, loginWithGoogle]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

/**
 * Root AuthProvider.
 * Conditionally delegates to ClerkAuthBridge if Clerk is both configured and active
 * for the current session/route, otherwise safely uses FallbackAuthBridge.
 */
export const AuthProvider = ({
  children,
  isClerkConfigured = true,
  isClerkActive = isClerkConfigured,
  onActivateClerk = null,
}) => {
  if (isClerkConfigured && isClerkActive) {
    return <ClerkAuthBridge>{children}</ClerkAuthBridge>;
  }
  return (
    <FallbackAuthBridge
      reportedClerkConfigured={isClerkConfigured}
      onActivateClerk={onActivateClerk}
    >
      {children}
    </FallbackAuthBridge>
  );
};
