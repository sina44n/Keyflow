/**
 * KEYFLOW Protected Route
 * =======================
 * Wraps protected pages. Redirects unauthenticated users to /login
 * while preserving the intended destination in state.
 * Shows a loading state during initial auth check to prevent flash redirects.
 */

import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { StickmanLoader } from '../common/StickmanLoader';
import { isDevPreviewBypassActive } from '../../utils/clerkBootPolicy';

export const ProtectedRoute = ({ children }) => {
  const {
    isAuthenticated,
    isLoading,
    isSigningOut,
    authError,
    clerkUser,
    logout,
    retryAuthSync,
  } = useAuth();
  const location = useLocation();

  // Instant bypass for strict ?dev_preview=true and automated test global flag
  if (typeof window !== 'undefined' && isDevPreviewBypassActive(location.search, window)) {
    return children;
  }

  // Still checking token validity or completing active sign-out — show loading
  if (isLoading || isSigningOut) {
    return (
      <StickmanLoader
        fullScreen
        size="md"
        message={isSigningOut ? 'Signing out...' : 'Verifying session...'}
      />
    );
  }

  // Avoid a /login <-> protected-route redirect loop if Clerk still reports a signed-in user
  // after the backend returned an explicit verification error (e.g. 403/500).
  if (!isAuthenticated && authError && clerkUser) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-[var(--bg-main)] text-[var(--text-primary)]">
        <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-6 space-y-4 text-center shadow-lg">
          <h2 className="text-lg font-mono font-bold">Session Verification Issue</h2>
          <p className="text-sm text-[var(--text-secondary)]">{authError}</p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {typeof retryAuthSync === 'function' && (
              <button
                type="button"
                onClick={() => retryAuthSync()}
                className="px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-mono font-bold cursor-pointer"
              >
                Retry Verification
              </button>
            )}
            {typeof logout === 'function' && (
              <button
                type="button"
                onClick={() => logout()}
                className="px-4 py-2 rounded-xl border border-[var(--border)] text-xs font-mono font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Sign Out
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Not authenticated — redirect to login, preserving full destination path with query parameters
  if (!isAuthenticated) {
    const fullPath = location.pathname + (location.search || '');
    return <Navigate to="/login" state={{ from: fullPath }} replace />;
  }

  return children;
};
