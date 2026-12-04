/**
 * KEYFLOW Clerk Boot Isolation Policy
 * ===================================
 * Determines when @clerk/react's <ClerkProvider> needs to initialize on boot or
 * SPA navigation versus when a genuine guest or dev-preview session can run
 * without loading external Clerk SDK / Clerk Protect scripts.
 *
 * Security & correctness invariants:
 * - Auth routes (/login, /register, /forgot-password, /reset-password, /sso-callback)
 *   and Clerk redirect/handshake params ALWAYS activate Clerk when configured.
 * - Non-bypassed protected routes (/workstation, /practice, /academy, /arcade, /admin)
 *   activate Clerk unless a non-JWT Knox token is being validated cleanly.
 * - Dev-preview bypass (?dev_preview=true / __KEYFLOW_DEV_BYPASS_AUTH__) suppresses
 *   Clerk initialization on non-auth routes without granting authentication.
 * - Signed-out artifacts (__client_uat=0, __clerk_db_jwt cookies, account-switch
 *   lookup keys keyflow_user_alias_* / keyflow_user_clerk_*) NEVER trigger Clerk boot.
 */

export const CLERK_REDIRECT_QUERY_PARAMS = Object.freeze([
  '__clerk_db_jwt',
  '__clerk_status',
  '__clerk_created_session',
  '__clerk_handshake',
  '__clerk_handshake_nonce',
  '__clerk_ticket',
  '__clerk_invitation_token',
  '__clerk_modal_state',
  '__clerk_synced',
  '__clerk_redirect_url',
  '__dev_session',
]);

const AUTH_ROUTE_PREFIXES = Object.freeze([
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/sso-callback',
]);

const PROTECTED_ROUTE_PREFIXES = Object.freeze([
  '/workstation',
  '/practice',
  '/academy',
  '/arcade',
  '/admin',
  '/curriculum',
]);

const TOKEN_STORAGE_KEY = 'keyflow_auth_token';
const CURRENT_USER_ID_STORAGE_KEY = 'keyflow_current_user_id';

function normalizePathname(pathname) {
  if (typeof pathname !== 'string' || !pathname.trim()) {
    return '/';
  }
  const trimmed = pathname.trim().toLowerCase();
  if (trimmed.length > 1 && trimmed.endsWith('/')) {
    return trimmed.replace(/\/+$/, '') || '/';
  }
  return trimmed;
}

function matchesRoutePrefix(pathname, prefixes) {
  const normalized = normalizePathname(pathname);
  return prefixes.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

function parseQueryParams(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return [];
  }
  const results = [];
  const trimmed = raw.trim();
  const qIndex = trimmed.indexOf('?');
  if (qIndex !== -1) {
    results.push(new URLSearchParams(trimmed.slice(qIndex + 1)));
  }
  const strippedHash = trimmed.replace(/^#!?/, '');
  if (strippedHash && strippedHash.includes('=')) {
    const hashQueryIndex = strippedHash.indexOf('?');
    results.push(
      new URLSearchParams(
        hashQueryIndex !== -1 ? strippedHash.slice(hashQueryIndex + 1) : strippedHash,
      ),
    );
  }
  return results;
}

export function isAuthRoutePath(pathname) {
  return matchesRoutePrefix(pathname, AUTH_ROUTE_PREFIXES);
}

export function isProtectedRoutePath(pathname) {
  return matchesRoutePrefix(pathname, PROTECTED_ROUTE_PREFIXES);
}

export function hasClerkCallbackParams(search = '', hash = '') {
  try {
    const paramSets = [
      ...parseQueryParams(typeof search === 'string' ? search : ''),
      ...parseQueryParams(typeof hash === 'string' ? hash : ''),
    ];
    for (const params of paramSets) {
      for (const key of CLERK_REDIRECT_QUERY_PARAMS) {
        if (params.has(key)) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function isDevPreviewBypassActive(search, win = typeof window !== 'undefined' ? window : null) {
  try {
    if (win && Boolean(win.__KEYFLOW_DEV_BYPASS_AUTH__)) {
      return true;
    }
  } catch {
    // Ignore restricted window access
  }

  let effectiveSearch = search;
  if (effectiveSearch === undefined) {
    try {
      effectiveSearch = win?.location?.search ?? '';
    } catch {
      effectiveSearch = '';
    }
  }

  if (typeof effectiveSearch !== 'string' || !effectiveSearch) {
    return false;
  }

  try {
    const clean = effectiveSearch.startsWith('?') ? effectiveSearch.slice(1) : effectiveSearch;
    const params = new URLSearchParams(clean);
    if (params.get('dev_preview') === 'true') {
      return true;
    }
  } catch {
    // Fallback string check below
  }

  return /(?:^|[?&])dev_preview=true(?:&|$)/.test(effectiveSearch);
}

export function hasActiveClerkCookieSignal(
  cookieString,
  doc = typeof document !== 'undefined' ? document : null,
) {
  let rawCookie = cookieString;
  if (rawCookie === undefined) {
    try {
      rawCookie = doc?.cookie ?? '';
    } catch {
      return false;
    }
  }

  if (typeof rawCookie !== 'string' || !rawCookie.trim()) {
    return false;
  }

  const parts = rawCookie.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;

    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!rawValue || rawValue === 'null' || rawValue === 'undefined') {
      continue;
    }

    if (name === '__session' || name.startsWith('__session_')) {
      return true;
    }

    if (name === '__client_uat' || name.startsWith('__client_uat_')) {
      const parsedTimestamp = Number(rawValue);
      if (Number.isFinite(parsedTimestamp) && parsedTimestamp > 0) {
        return true;
      }
    }
  }

  return false;
}

function safeReadStorageItem(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const value = storage.getItem(key);
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

function resolveDefaultStorage(win = typeof window !== 'undefined' ? window : null) {
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

export function isJwtFormatToken(token) {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (!trimmed) return false;
  const segments = trimmed.split('.');
  return segments.length === 3 && segments.every((segment) => segment.length > 0);
}

export function hasPersistedKnoxToken(storage = resolveDefaultStorage()) {
  const token = safeReadStorageItem(storage, TOKEN_STORAGE_KEY);
  return Boolean(token && !isJwtFormatToken(token));
}

export function hasPersistedClerkSessionHint(storage = resolveDefaultStorage()) {
  const token = safeReadStorageItem(storage, TOKEN_STORAGE_KEY);
  if (token && isJwtFormatToken(token)) {
    return true;
  }
  if (token && !isJwtFormatToken(token)) {
    // Non-JWT Knox token owns this browser's persisted user id unless Clerk cookies exist.
    return false;
  }
  return Boolean(safeReadStorageItem(storage, CURRENT_USER_ID_STORAGE_KEY));
}

export function getClerkBootDecision(options = {}) {
  const win = options.win !== undefined
    ? options.win
    : (typeof window !== 'undefined' ? window : null);

  if (options.isClerkConfigured === false) {
    return { activate: false, reason: 'clerk-not-configured' };
  }

  const pathname = options.pathname !== undefined
    ? options.pathname
    : (() => {
        try {
          return win?.location?.pathname ?? '/';
        } catch {
          return '/';
        }
      })();

  const search = options.search !== undefined
    ? options.search
    : (() => {
        try {
          return win?.location?.search ?? '';
        } catch {
          return '';
        }
      })();

  const hash = options.hash !== undefined
    ? options.hash
    : (() => {
        try {
          return win?.location?.hash ?? '';
        } catch {
          return '';
        }
      })();

  if (isAuthRoutePath(pathname)) {
    return { activate: true, reason: 'auth-route' };
  }

  if (hasClerkCallbackParams(search, hash)) {
    return { activate: true, reason: 'clerk-callback-param' };
  }

  if (isDevPreviewBypassActive(search, win)) {
    return { activate: false, reason: 'dev-preview-bypass' };
  }

  if (hasActiveClerkCookieSignal(options.cookieString, options.doc)) {
    return { activate: true, reason: 'clerk-cookie-signal' };
  }

  const storage = options.storage !== undefined ? options.storage : resolveDefaultStorage(win);
  if (hasPersistedClerkSessionHint(storage)) {
    return { activate: true, reason: 'persisted-clerk-session' };
  }

  if (isProtectedRoutePath(pathname)) {
    if (hasPersistedKnoxToken(storage)) {
      return { activate: false, reason: 'knox-token-deferred' };
    }
    return { activate: true, reason: 'protected-route' };
  }

  return { activate: false, reason: 'guest-public-route' };
}

export function shouldActivateClerkOnBoot(options = {}) {
  return getClerkBootDecision(options).activate;
}
