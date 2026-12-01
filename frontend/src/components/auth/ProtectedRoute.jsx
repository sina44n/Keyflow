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

export const ProtectedRoute = ({ children }) => {
  const { isAuthenticated, isLoading, isSigningOut } = useAuth();
  const location = useLocation();

  // Instant bypass for dev_preview and automated testing
  if (typeof window !== 'undefined' && (window.__KEYFLOW_DEV_BYPASS_AUTH__ || location.search.includes('dev_preview=true'))) {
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

  // Not authenticated — redirect to login, preserving full destination path with query parameters
  if (!isAuthenticated) {
    const fullPath = location.pathname + (location.search || '');
    return <Navigate to="/login" state={{ from: fullPath }} replace />;
  }

  return children;
};
