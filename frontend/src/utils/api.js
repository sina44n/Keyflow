/**
 * KEYFLOW API Client
 * ==================
 * Centralized axios instance with Knox token authentication.
 * Auto-injects Authorization header from stored token.
 * Handles 401 responses by clearing stale auth state.
 */

import axios from 'axios';

export const getApiBaseUrl = (customEnvUrl) => {
  let envUrl = '';
  if (customEnvUrl !== undefined) {
    envUrl = String(customEnvUrl || '').trim();
  } else if (typeof window !== 'undefined' && window.__KEYFLOW_API_URL__) {
    envUrl = String(window.__KEYFLOW_API_URL__).trim();
  } else if (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL) {
    envUrl = String(import.meta.env.VITE_API_URL).trim();
  }

  if (envUrl) {
    const cleanUrl = envUrl.replace(/\/+$/, '');
    return cleanUrl.endsWith('/api') ? cleanUrl : `${cleanUrl}/api`;
  }

  // When deployed on Vercel production, talk directly to the active Render backend
  if (typeof window !== 'undefined' && window.location && window.location.hostname.includes('vercel.app')) {
    return 'https://keyflow-3-7241.onrender.com/api';
  }

  return typeof window !== 'undefined' ? '/api' : 'http://127.0.0.1:8000/api';
};

export const API_BASE_URL = getApiBaseUrl();

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

// ---------------------------------------------------------------------------
// Token Storage & Dynamic Clerk Token Provider
// ---------------------------------------------------------------------------
const TOKEN_KEY = 'keyflow_auth_token';

let tokenGetter = null;
let authTokenVersion = 0;
export const registerTokenGetter = (fn) => {
  tokenGetter = fn;
};

export const getStoredToken = () => localStorage.getItem(TOKEN_KEY);
export const setStoredToken = (token) => {
  const nextToken = String(token);
  if (localStorage.getItem(TOKEN_KEY) !== nextToken) {
    authTokenVersion += 1;
    localStorage.setItem(TOKEN_KEY, nextToken);
  }
};
export const clearStoredToken = () => {
  authTokenVersion += 1;
  localStorage.removeItem(TOKEN_KEY);
};

// ---------------------------------------------------------------------------
// Request Interceptor — inject Clerk Bearer JWT or Knox token
// ---------------------------------------------------------------------------
api.interceptors.request.use(
  async (config) => {
    // If request already carries an explicit Authorization header, preserve it
    const hasExplicitAuth = Boolean(
      config.headers?.Authorization ||
      config.headers?.authorization ||
      (typeof config.headers?.get === 'function' && config.headers.get('Authorization'))
    );
    if (hasExplicitAuth) {
      config._authTokenVersion = authTokenVersion;
      return config;
    }

    const versionBeforeTokenGetter = authTokenVersion;
    let token = null;
    let resolvedFromGetter = false;
    if (tokenGetter) {
      try {
        token = await tokenGetter();
        resolvedFromGetter = Boolean(token);
      } catch {}
    }
    if (!token) {
      token = getStoredToken();
      // If token in localStorage is an expired JWT, clear it to prevent stale 401s
      if (token && typeof token === 'string' && token.split('.').length === 3) {
        try {
          const payload = JSON.parse(atob(token.split('.')[1]));
          if (payload.exp && (payload.exp * 1000) <= Date.now()) {
            clearStoredToken();
            token = null;
          }
        } catch {
          clearStoredToken();
          token = null;
        }
      }
      config._authTokenVersion = authTokenVersion;
    } else if (
      resolvedFromGetter &&
      authTokenVersion !== versionBeforeTokenGetter &&
      getStoredToken() !== token
    ) {
      // Concurrent session/token update occurred while tokenGetter() was pending and
      // tokenGetter() returned a token that does not match the current stored token.
      config._authTokenVersion = versionBeforeTokenGetter;
    } else {
      config._authTokenVersion = authTokenVersion;
    }

    if (token) {
      // If token is JWT (3 dot-separated segments), use Bearer for Clerk
      if (typeof token === 'string' && token.split('.').length === 3) {
        config.headers.Authorization = `Bearer ${token}`;
      } else {
        config.headers.Authorization = `Token ${token}`;
      }
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// ---------------------------------------------------------------------------
// Response Interceptor — handle 401 & HTML SPA fallback responses
// ---------------------------------------------------------------------------
api.interceptors.response.use(
  (response) => {
    // If the backend returns HTML (e.g. Vercel SPA rewrite fallback when VITE_API_URL is missing)
    if (typeof response.data === 'string' && /^\s*<!doctype\s+html/i.test(response.data)) {
      const err = new Error(
        'Received an HTML response instead of JSON. Ensure VITE_API_URL is configured to point to the Django API.'
      );
      err.isSpaFallback = true;
      err.response = response;
      return Promise.reject(err);
    }
    return response;
  },
  (error) => {
    if (error.response?.status === 401) {
      const requestVersion = error.config?._authTokenVersion;
      const isSupersededSession =
        requestVersion !== undefined && requestVersion < authTokenVersion;

      if (!isSupersededSession) {
        clearStoredToken();
        // Dispatch a custom event so AuthContext can react
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('keyflow-auth-expired'));
        }
      }
    } else if (error.response?.status === 502) {
      console.warn(
        `[KEYFLOW 502 Bad Gateway] Backend service is currently unreachable for ${error.config?.url}. ` +
        `Ensure Django backend process is running and healthy on the target server.`
      );
    } else if (error.response?.status === 503) {
      console.warn(
        `[KEYFLOW 503 Service Unavailable] Backend service is currently suspended or down for ${error.config?.url}. ` +
        `Check hosting provider (Render / Railway) dashboard to verify service status.`
      );
    }
    return Promise.reject(error);
  }
);

// ---------------------------------------------------------------------------
// Auth API Methods
// ---------------------------------------------------------------------------
export const authAPI = {
  clerkSync: (data) => api.post('/auth/clerk-sync/', data || {}),
  register: (data) => api.post('/auth/register/', data),
  login: (data) => api.post('/auth/login/', data),
  googleLogin: (payload) =>
    api.post('/auth/google/', typeof payload === 'string' ? { id_token: payload } : payload),
  logout: () => api.post('/auth/logout/'),
  logoutAll: () => api.post('/auth/logout-all/'),
  me: (config) => (config !== undefined ? api.get('/auth/me/', config) : api.get('/auth/me/')),
  updateMe: (data) => api.patch('/auth/me/', data),
  deleteAccount: (password) => api.delete('/auth/me/', { data: { password } }),
  changePassword: (data) => api.post('/auth/change-password/', data),
  verifyEmail: (token) => api.post('/auth/verify-email/', { token }),
  resendVerification: () => api.post('/auth/resend-verification/'),
  passwordResetRequest: (email) => api.post('/auth/password-reset/', { email }),
  passwordResetValidate: (token) => api.post('/auth/password-reset/validate_token/', { token }),
  passwordResetConfirm: (token, password) =>
    api.post('/auth/password-reset/confirm/', { token, password }),
};

// ---------------------------------------------------------------------------
// Profile API Methods
// ---------------------------------------------------------------------------
export const profileAPI = {
  get: () => api.get('/profile/'),
  update: (data) => api.patch('/profile/', data),
  getPreferences: () => api.get('/profile/preferences/'),
  updatePreferences: (data) => api.patch('/profile/preferences/', data),
};

// ---------------------------------------------------------------------------
// Lessons & Progression API Methods
// ---------------------------------------------------------------------------
export const lessonsAPI = {
  recordProgress: (data) => api.post('/lessons/record/', data),
  getProgress: () => api.get('/lessons/progress/'),
  getProgressSummary: () => api.get('/lessons/progress/summary/'),
};

// ---------------------------------------------------------------------------
// Practice & Typing Sessions API Methods
// ---------------------------------------------------------------------------
export const practiceAPI = {
  getPassages: (params) => api.get('/practice/passages/', { params }),
  getPassage: (id) => api.get(`/practice/passages/${id}/`),
  recordSession: (data) => api.post('/practice/sessions/', data),
  getHistory: () => api.get('/practice/history/'),
  getKeyboardMastery: (params) => api.get('/practice/keyboard-mastery/', { params }),
  getFingerMastery: (params) => api.get('/practice/finger-mastery/', { params }),
  getCompetitions: (params) => api.get('/practice/competitions/', { params }),
  createCompetition: (data) => api.post('/practice/competitions/', data),
  getCompetition: (code) => api.get(`/practice/competitions/${code}/`),
  joinCompetition: (code, data) => api.post(`/practice/competitions/${code}/join/`, data),
  submitCompetition: (code, data) => api.post(`/practice/competitions/${code}/submit/`, data),
  getMyCompetitions: () => api.get('/practice/competitions/my/'),
  getCustomPassages: () => api.get('/practice/custom-passages/'),
  createCustomPassage: (data) => api.post('/practice/custom-passages/', data),
  updateCustomPassage: (id, data) => api.put(`/practice/custom-passages/${id}/`, data),
  deleteCustomPassage: (id) => api.delete(`/practice/custom-passages/${id}/`),
};

export const competitionAPI = {
  list: (params) => api.get('/practice/competitions/', { params }),
  create: (data) => api.post('/practice/competitions/', data),
  get: (code) => api.get(`/practice/competitions/${code}/`),
  update: (code, data) => api.patch(`/practice/competitions/${code}/`, data),
  join: (code, data) => api.post(`/practice/competitions/${code}/join/`, data),
  submit: (code, data) => api.post(`/practice/competitions/${code}/submit/`, data),
  start: (code) => api.post(`/practice/competitions/${code}/start/`),
  delete: (code, params) => api.delete(`/practice/competitions/${code}/`, { data: params, params }),
  my: () => api.get('/practice/competitions/my/'),
};

// ---------------------------------------------------------------------------
// Arcade Games API Methods
// ---------------------------------------------------------------------------
export const gamesAPI = {
  recordSession: (data) => api.post('/games/record/', data),
  getRecords: () => api.get('/games/records/'),
  getStats: (guestId) => api.get('/games/stats/', { params: guestId ? { guest_id: guestId } : {} }),
  toggleLike: (gameId, guestId) => api.post(`/games/${gameId}/like/`, { guest_id: guestId }),
  recordPlay: (gameId, sessionId, guestId) =>
    api.post(`/games/${gameId}/play/`, { sessionId, guest_id: guestId }),
};

// ---------------------------------------------------------------------------
// Quotes API Methods
// ---------------------------------------------------------------------------
export const quotesAPI = {
  getCurrent: (lang) => api.get('/quotes/current/', { params: lang ? { lang } : {} }),
  rotate: (lang) => api.post('/quotes/rotate/', {}, { params: lang ? { lang } : {} }),
};

// ---------------------------------------------------------------------------
// Leaderboard API Methods
// ---------------------------------------------------------------------------
export const leaderboardAPI = {
  getLeaderboard: (params) => api.get('/leaderboard/', { params }),
  getHealth: () => api.get('/leaderboard/health/'),
};

// ---------------------------------------------------------------------------
// Platform Configuration & Announcements API Methods
// ---------------------------------------------------------------------------
export const platformAPI = {
  getConfig: () => api.get('/platform/config/'),
};

export const announcementsAPI = {
  getActive: () => api.get('/announcements/active/'),
  dismiss: (id) => api.post(`/announcements/${id}/dismiss/`),
};

export default api;
