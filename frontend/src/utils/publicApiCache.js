/**
 * Shared Public API Request Coordination Utilities
 * =================================================
 * Provides clean in-flight request deduplication, scoped short-TTL caching,
 * and RFC-compliant HTTP 429 Retry-After parsing/backoff across public endpoints.
 */

export const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;

/**
 * Extracts a numeric HTTP status code from an Axios/Fetch error object.
 */
export const getHttpStatus = (error) => {
  const status = error?.response?.status ?? error?.status;
  return typeof status === 'number' ? status : null;
};

/**
 * Reads Retry-After header from an error or response headers map/object
 * and converts it into a millisecond cooldown duration.
 */
export const parseRetryAfterMs = (
  errorOrHeaders,
  defaultMs = DEFAULT_RATE_LIMIT_BACKOFF_MS,
  nowMs = Date.now()
) => {
  const headers = errorOrHeaders?.response?.headers ?? errorOrHeaders;
  if (!headers) return defaultMs;

  let raw = null;
  if (typeof headers.get === 'function') {
    raw = headers.get('retry-after') ?? headers.get('Retry-After');
  } else if (typeof headers === 'object') {
    raw = headers['retry-after'] ?? headers['Retry-After'];
  }

  if (raw === null || raw === undefined) return defaultMs;

  const trimmed = String(raw).trim();
  if (!trimmed) return defaultMs;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }

  return defaultMs;
};

/**
 * Checks whether the current document is in a hidden state.
 * Safe in SSR/test environments where document.visibilityState is undefined.
 */
export const isDocumentHidden = () =>
  typeof document !== 'undefined' &&
  document.visibilityState !== undefined &&
  document.visibilityState !== 'visible';

/**
 * Creates an isolated scoped coordinator supporting:
 * - In-flight promise deduplication per cache key
 * - Short TTL response caching per cache key
 * - 429 Retry-After backoff per cache key (or global key)
 */
export const createScopedResourceCoordinator = ({
  ttlMs = 60_000,
  default429BackoffMs = DEFAULT_RATE_LIMIT_BACKOFF_MS,
} = {}) => {
  const cache = new Map();
  const inFlight = new Map();
  const backoffUntil = new Map();

  const getBackoffRemainingMs = (key, nowMs = Date.now()) => {
    const until = backoffUntil.get(key) || 0;
    if (nowMs >= until) {
      if (until > 0) backoffUntil.delete(key);
      return 0;
    }
    return until - nowMs;
  };

  const setBackoff = (key, waitMs, nowMs = Date.now()) => {
    const clampedWait = Math.max(0, Number(waitMs) || 0);
    if (clampedWait <= 0) return 0;
    const nextUntil = nowMs + clampedWait;
    const prevUntil = backoffUntil.get(key) || 0;
    const targetUntil = Math.max(prevUntil, nextUntil);
    backoffUntil.set(key, targetUntil);
    return targetUntil;
  };

  const getCached = (key, nowMs = Date.now()) => {
    const entry = cache.get(key);
    if (!entry) return null;
    if (nowMs >= entry.expiresAt) {
      cache.delete(key);
      return null;
    }
    return entry.data;
  };

  const setCached = (key, data, nowMs = Date.now(), customTtlMs = ttlMs) => {
    cache.set(key, {
      data,
      updatedAt: nowMs,
      expiresAt: nowMs + Math.max(0, customTtlMs),
    });
  };

  const clear = (key) => {
    if (key !== undefined) {
      cache.delete(key);
      backoffUntil.delete(key);
      inFlight.delete(key);
      return;
    }
    cache.clear();
    backoffUntil.clear();
    inFlight.clear();
  };

  const execute = (
    key,
    fetcher,
    { forceRefresh = false, bypassBackoff = false, nowMs = Date.now() } = {}
  ) => {
    if (inFlight.has(key)) {
      return inFlight.get(key);
    }

    if (!bypassBackoff) {
      const remainingMs = getBackoffRemainingMs(key, nowMs);
      if (remainingMs > 0) {
        return Promise.resolve({
          status: 'backoff',
          retryAfterMs: remainingMs,
          retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
          data: cache.get(key)?.data ?? null,
        });
      }
    }

    if (!forceRefresh) {
      const cached = getCached(key, nowMs);
      if (cached !== null) {
        return Promise.resolve({ status: 'hit', data: cached });
      }
    }

    const promise = (async () => {
      try {
        const data = await fetcher();
        const completedAt = Date.now();
        setCached(key, data, completedAt);
        backoffUntil.delete(key);
        return { status: 'fetched', data };
      } catch (error) {
        if (getHttpStatus(error) === 429) {
          const currentNow = Date.now();
          const waitMs = parseRetryAfterMs(error, default429BackoffMs, currentNow);
          setBackoff(key, waitMs, currentNow);
        }
        throw error;
      } finally {
        inFlight.delete(key);
      }
    })();

    inFlight.set(key, promise);
    return promise;
  };

  return {
    getBackoffRemainingMs,
    setBackoff,
    getCached,
    setCached,
    clear,
    execute,
  };
};
