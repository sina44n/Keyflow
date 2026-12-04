/**
 * KEYFLOW Main Application Router
 * ===============================
 * Integrates ThemeProvider, SoundProvider, I18nProvider, and AuthProvider.
 * Enforces ProtectedRoute guards on personal learning & arcade progress routes.
 * Exposes public landing and masterpiece authentication pages.
 */

import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import './App.css';
import { BrowserRouter, Routes, Route, useParams, useNavigate, Navigate, useLocation } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import { SoundProvider } from './context/SoundContext';
import { AuthProvider } from './context/AuthContext';
import { I18nProvider } from './i18n/I18nContext';
import { Navbar } from './components/common/Navbar';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { PageLoadingFallback } from './components/common/PageLoadingFallback';
import { AdminRouteGuard } from './admin/components/AdminRouteGuard';

// Lazy-loaded routes for performance & split chunks
const LandingPage = lazy(() => import('./pages/LandingPage').then((m) => ({ default: m.LandingPage })));
const Footer = lazy(() => import('./components/common/Footer').then((m) => ({ default: m.Footer })));
const AdminLayout = lazy(() => import('./admin/layout/AdminLayout').then((m) => ({ default: m.AdminLayout })));
const AdminOverviewPage = lazy(() => import('./admin/pages/AdminOverviewPage').then((m) => ({ default: m.AdminOverviewPage })));
const AdminUsersPage = lazy(() => import('./admin/pages/AdminUsersPage').then((m) => ({ default: m.AdminUsersPage })));
const AdminUserDetailPage = lazy(() => import('./admin/pages/AdminUserDetailPage').then((m) => ({ default: m.AdminUserDetailPage })));
const AdminTypingPage = lazy(() => import('./admin/pages/AdminTypingPage').then((m) => ({ default: m.AdminTypingPage })));
const AdminAcademyPage = lazy(() => import('./admin/pages/AdminAcademyPage').then((m) => ({ default: m.AdminAcademyPage })));
const AdminArcadePage = lazy(() => import('./admin/pages/AdminArcadePage').then((m) => ({ default: m.AdminArcadePage })));
const AdminLeaderboardPage = lazy(() => import('./admin/pages/AdminLeaderboardPage').then((m) => ({ default: m.AdminLeaderboardPage })));
const AdminAnalyticsPage = lazy(() => import('./admin/pages/AdminAnalyticsPage').then((m) => ({ default: m.AdminAnalyticsPage })));
const AdminAnnouncementsPage = lazy(() => import('./admin/pages/AdminAnnouncementsPage').then((m) => ({ default: m.AdminAnnouncementsPage })));
const AdminSettingsPage = lazy(() => import('./admin/pages/AdminSettingsPage').then((m) => ({ default: m.AdminSettingsPage })));
const AdminDatabasePage = lazy(() => import('./admin/pages/AdminDatabasePage').then((m) => ({ default: m.AdminDatabasePage })));
const AdminHealthPage = lazy(() => import('./admin/pages/AdminHealthPage').then((m) => ({ default: m.AdminHealthPage })));
const AdminAuditLogsPage = lazy(() => import('./admin/pages/AdminAuditLogsPage').then((m) => ({ default: m.AdminAuditLogsPage })));
const AuthPage = lazy(() => import('./pages/AuthPage').then((m) => ({ default: m.AuthPage })));
const AcademyPage = lazy(() => import('./pages/AcademyPage').then((m) => ({ default: m.AcademyPage })));
const WorkstationPage = lazy(() => import('./pages/WorkstationPage').then((m) => ({ default: m.WorkstationPage })));
const ArcadePage = lazy(() => import('./pages/ArcadePage').then((m) => ({ default: m.ArcadePage })));
const TelemetryPage = lazy(() => import('./pages/TelemetryPage'));
const LeaderboardPage = lazy(() => import('./pages/LeaderboardPage'));
const ThemesPage = lazy(() => import('./pages/ThemesPage'));
const CompetitionResultsPage = lazy(() => import('./pages/CompetitionResultsPage').then((m) => ({ default: m.CompetitionResultsPage || m.default })));

import { ClerkProvider } from '@clerk/react';
import { AuthenticateWithRedirectCallback } from '@clerk/react';
import { ScrollToTop } from './components/common/ScrollToTop';
import { getClerkPublishableKey, getClerkEnvironmentStatus } from './utils/clerkEnv';
import { shouldActivateClerkOnBoot } from './utils/clerkBootPolicy';
import { PlatformConfigProvider, usePlatformConfig } from './context/PlatformConfigContext';
import { useAuth } from './context/AuthContext';
import { AnnouncementBanner } from './components/common/AnnouncementBanner';
import { MaintenanceScreen } from './components/common/MaintenanceScreen';
import { MaintenanceAlertBadge } from './components/common/MaintenanceAlertBadge';
import { FoxMascotProvider } from './context/FoxMascotContext';
import { FoxMascotWelcomeBanner } from './components/common/FoxMascotWelcomeBanner';

const CLERK_PUBLISHABLE_KEY =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_CLERK_PUBLISHABLE_KEY
    ? getClerkPublishableKey(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY)
    : '';

const clerkEnvStatus = getClerkEnvironmentStatus(CLERK_PUBLISHABLE_KEY);
const isClerkConfigured = Boolean(CLERK_PUBLISHABLE_KEY) && !clerkEnvStatus.validationError;

const AcademyStageRoute = () => {
  const { stageId } = useParams();
  const navigate = useNavigate();
  return (
    <AcademyPage
      initialLevelId={parseInt(stageId, 10) || 1}
      onExit={() => navigate('/')}
    />
  );
};

const AcademyHomeRoute = () => {
  const navigate = useNavigate();
  return (
    <AcademyPage
      initialLevelId={1}
      onExit={() => navigate('/')}
    />
  );
};

const AppShell = ({ children }) => {
  const location = useLocation();
  const isAdminRoute = location.pathname.startsWith('/admin');
  const isAuthRoute =
    location.pathname.startsWith('/login') ||
    location.pathname.startsWith('/register') ||
    location.pathname.startsWith('/reset-password') ||
    location.pathname.startsWith('/forgot-password') ||
    location.pathname.startsWith('/sso-callback');

  const { isMaintenanceMode } = usePlatformConfig();
  const { user } = useAuth();

  const isSuperAdmin = Boolean(
    user?.is_owner && (user?.is_super_admin || user?.role === 'SUPER_ADMIN')
  );

  // Pages where footer must be completely removed: Home, Workstation, Academy, Arcade, Telemetry, Leaderboard, Themes, Competitions
  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/';
  const isNoFooterRoute =
    isAuthRoute ||
    normalizedPath === '/' ||
    ['/workstation', '/practice', '/academy', '/arcade', '/telemetry', '/analytics', '/leaderboard', '/themes', '/competitions', '/competition'].some(
      (prefix) => normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
    );

  return (
    <>
      {isAdminRoute ? (
        <div className="min-h-screen bg-[#F7F7FC] text-[#29243B]">
          <Suspense fallback={<PageLoadingFallback />}>
            {children}
          </Suspense>
        </div>
      ) : isMaintenanceMode && !isSuperAdmin && !isAuthRoute ? (
        <MaintenanceScreen />
      ) : (
        <div
          className={`min-h-screen min-h-[100svh] flex flex-col text-[var(--text-primary)] transition-colors duration-200 ${
            isAuthRoute
              ? 'relative overflow-x-clip bg-gradient-to-b from-[#96cdf2] via-[#bde1f8] to-[#edf7fd]'
              : 'bg-[var(--bg-main)]'
          }`}
        >
          {/* Full-viewport Atmospheric Sky & Cloud Overlays for Auth Routes */}
          {isAuthRoute && (
            <div className="fixed inset-0 pointer-events-none overflow-hidden z-0" aria-hidden="true">
              <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-white/40 via-transparent to-transparent" />
              <div className="absolute -top-10 -left-10 w-96 h-48 bg-white/60 rounded-full blur-3xl" />
              <div className="absolute top-1/4 -right-20 w-[30rem] h-64 bg-white/70 rounded-full blur-3xl" />
              <div className="absolute -bottom-10 left-1/3 w-[36rem] h-56 bg-white/50 rounded-full blur-3xl" />
            </div>
          )}
          {isMaintenanceMode && isSuperAdmin && <MaintenanceAlertBadge />}
          <Navbar />
          {!isAuthRoute && <AnnouncementBanner />}
          {!isAuthRoute && <FoxMascotWelcomeBanner />}
          <div className={`flex-1 flex flex-col ${isAuthRoute ? 'relative z-10' : ''}`}>
            <Suspense fallback={<PageLoadingFallback />}>
              {children}
            </Suspense>
          </div>
          <Suspense fallback={null}>
            {!isNoFooterRoute && !isAuthRoute && <Footer />}
          </Suspense>
        </div>
      )}
    </>
  );
};

/**
 * Isolates ClerkProvider initialization to auth routes, OAuth/handshake callbacks,
 * protected routes (when not in dev preview), and active Clerk sessions.
 * Keeps ThemeProvider, SoundProvider, PlatformConfigProvider, and BrowserRouter mounted
 * above this boundary so SPA guest-to-login transitions never reset root state or history.
 */
const ClerkActivationBoundary = ({ clerkConfigured, children }) => {
  const location = useLocation();
  const shouldActivateForLocation = shouldActivateClerkOnBoot({
    isClerkConfigured: clerkConfigured,
    pathname: location.pathname,
    search: location.search,
    hash: location.hash,
  });

  // One-way monotonic latch: once ClerkProvider mounts in a browser session, keep it
  // mounted for the remainder of the session so logout and navigation never tear down
  // IsomorphicClerk's singleton instance.
  const [clerkLatched, setClerkLatched] = useState(() =>
    Boolean(clerkConfigured && shouldActivateForLocation),
  );

  useEffect(() => {
    if (clerkConfigured && shouldActivateForLocation && !clerkLatched) {
      setClerkLatched(true);
    }
  }, [clerkConfigured, shouldActivateForLocation, clerkLatched]);

  useEffect(() => {
    if (!clerkConfigured || clerkLatched || typeof window === 'undefined') {
      return undefined;
    }

    const handleStorageChange = (event) => {
      if (event.key === 'keyflow_current_user_id' && event.newValue) {
        setClerkLatched(true);
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [clerkConfigured, clerkLatched]);

  const activateClerk = useCallback(() => {
    if (clerkConfigured) {
      setClerkLatched(true);
    }
  }, [clerkConfigured]);

  const isClerkActive = Boolean(clerkConfigured && (clerkLatched || shouldActivateForLocation));

  if (clerkConfigured && isClerkActive) {
    return (
      <ClerkProvider publishableKey={CLERK_PUBLISHABLE_KEY}>
        <AuthProvider isClerkConfigured={true}>
          <I18nProvider>
            <FoxMascotProvider>{children}</FoxMascotProvider>
          </I18nProvider>
        </AuthProvider>
      </ClerkProvider>
    );
  }

  if (clerkConfigured) {
    return (
      <AuthProvider isClerkConfigured={true} isClerkActive={false} onActivateClerk={activateClerk}>
        <I18nProvider>
          <FoxMascotProvider>{children}</FoxMascotProvider>
        </I18nProvider>
      </AuthProvider>
    );
  }

  return (
    <AuthProvider isClerkConfigured={false}>
      <I18nProvider>
        <FoxMascotProvider>{children}</FoxMascotProvider>
      </I18nProvider>
    </AuthProvider>
  );
};

function App() {
  return (
    <ThemeProvider>
      <SoundProvider>
        <PlatformConfigProvider>
          <BrowserRouter>
            <ClerkActivationBoundary clerkConfigured={isClerkConfigured}>
              <ScrollToTop />
              <AppShell>
              <Routes>
                {/* Public Pages */}
                <Route path="/" element={<LandingPage />} />
                <Route path="/login/*" element={<AuthPage mode="login" />} />
                <Route path="/login" element={<AuthPage mode="login" />} />
                <Route path="/register/*" element={<AuthPage mode="register" />} />
                <Route path="/register" element={<AuthPage mode="register" />} />
                <Route path="/forgot-password/*" element={<AuthPage mode="forgot" />} />
                <Route path="/forgot-password" element={<AuthPage mode="forgot" />} />
                <Route path="/reset-password/*" element={<AuthPage mode="reset" />} />
                <Route path="/reset-password" element={<AuthPage mode="reset" />} />
                <Route path="/reset-password/:token" element={<AuthPage mode="reset" />} />
                <Route
                  path="/sso-callback/*"
                  element={
                    isClerkConfigured ? (
                      <AuthenticateWithRedirectCallback
                        signInFallbackRedirectUrl="/"
                        signUpFallbackRedirectUrl="/"
                      />
                    ) : (
                      <Navigate to="/login" replace />
                    )
                  }
                />
                <Route
                  path="/sso-callback"
                  element={
                    isClerkConfigured ? (
                      <AuthenticateWithRedirectCallback
                        signInFallbackRedirectUrl="/"
                        signUpFallbackRedirectUrl="/"
                      />
                    ) : (
                      <Navigate to="/login" replace />
                    )
                  }
                />
                <Route path="/telemetry" element={<TelemetryPage />} />
                <Route path="/leaderboard" element={<LeaderboardPage />} />
                <Route path="/competitions/:code/results" element={<CompetitionResultsPage />} />
                <Route path="/competition/:code/results" element={<CompetitionResultsPage />} />
                <Route path="/analytics" element={<Navigate to="/telemetry" replace />} />
                <Route path="/themes" element={<ThemesPage />} />

                {/* Core Protected Learning, Practice & Arcade Routes */}
                <Route
                      path="/workstation"
                      element={
                        <ProtectedRoute>
                          <WorkstationPage />
                        </ProtectedRoute>
                      }
                    />
                <Route
                      path="/practice"
                      element={
                        <ProtectedRoute>
                          <WorkstationPage />
                        </ProtectedRoute>
                      }
                    />
                <Route
                      path="/academy"
                      element={
                        <ProtectedRoute>
                          <AcademyHomeRoute />
                        </ProtectedRoute>
                      }
                    />
                <Route
                      path="/academy/stage/:stageId"
                      element={
                        <ProtectedRoute>
                          <AcademyStageRoute />
                        </ProtectedRoute>
                      }
                    />
                <Route
                      path="/arcade"
                      element={
                        <ProtectedRoute>
                          <ArcadePage />
                        </ProtectedRoute>
                      }
                    />
                <Route
                      path="/arcade/:gameId"
                      element={
                        <ProtectedRoute>
                          <ArcadePage />
                        </ProtectedRoute>
                      }
                    />

                {/* Super Admin Control Center (Strict Server & Client Authentication Guard) */}
                <Route
                  path="/admin"
                  element={
                    <AdminRouteGuard>
                      <AdminLayout />
                    </AdminRouteGuard>
                  }
                >
                  <Route index element={<AdminOverviewPage />} />
                  <Route path="users" element={<AdminUsersPage />} />
                  <Route path="users/:userId" element={<AdminUserDetailPage />} />
                  <Route path="typing" element={<AdminTypingPage />} />
                  <Route path="academy" element={<AdminAcademyPage />} />
                  <Route path="arcade" element={<AdminArcadePage />} />
                  <Route path="leaderboard" element={<AdminLeaderboardPage />} />
                  <Route path="analytics" element={<AdminAnalyticsPage />} />
                  <Route path="announcements" element={<AdminAnnouncementsPage />} />
                  <Route path="settings" element={<AdminSettingsPage />} />
                  <Route path="database" element={<AdminDatabasePage />} />
                  <Route path="health" element={<AdminHealthPage />} />
                  <Route path="audit-logs" element={<AdminAuditLogsPage />} />
                </Route>

                {/* Aliases & Fallbacks */}
                <Route path="/curriculum" element={<Navigate to="/academy" replace />} />
                <Route path="*" element={<LandingPage />} />
              </Routes>
              </AppShell>
            </ClerkActivationBoundary>
          </BrowserRouter>
        </PlatformConfigProvider>
      </SoundProvider>
    </ThemeProvider>
  );
}

export default App;
