/**
 * KEYFLOW Leaderboard Client Coordinator
 * ======================================
 * Provides scoped in-flight deduplication, query-parameter-keyed TTL caching,
 * and HTTP 429 Retry-After backoff for GlobalLeaderboardView fetches.
 */

import { leaderboardAPI } from './api.js';
import {
  createScopedResourceCoordinator,
  getHttpStatus,
  parseRetryAfterMs,
} from './publicApiCache.js';

export const LEADERBOARD_CACHE_TTL_MS = 45_000;
export const LEADERBOARD_DEFAULT_429_BACKOFF_MS = 60_000;

const leaderboardCoordinator = createScopedResourceCoordinator({
  ttlMs: LEADERBOARD_CACHE_TTL_MS,
  default429BackoffMs: LEADERBOARD_DEFAULT_429_BACKOFF_MS,
});

// Shared endpoint-level 429 backoff so switching filter params during active
// rate-limit cooldown does not trigger new requests across alternate keys.
let endpointBackoffUntil = 0;

export const buildLeaderboardCacheKey = (params = {}, authScope = 'anon') => {
  const scope = String(params.scope || 'global').trim();
  const period = scope === 'weekly' ? 'weekly' : String(params.period || 'all_time').trim();
  const category = String(params.category || 'speed').trim();
  const duration = String(params.duration || '15').trim();
  const sessionId = params.session_id ? String(params.session_id).trim() : '';
  const limit = Number(params.limit || 10);

  return JSON.stringify({
    authScope: String(authScope || 'anon'),
    scope,
    period,
    category,
    duration,
    session_id: sessionId,
    limit,
  });
};

export const getLeaderboardRetryAfterRemainingMs = (nowMs = Date.now()) => {
  if (nowMs >= endpointBackoffUntil) {
    endpointBackoffUntil = 0;
    return 0;
  }
  return endpointBackoffUntil - nowMs;
};

export const clearLeaderboardCache = () => {
  endpointBackoffUntil = 0;
  leaderboardCoordinator.clear();
};

/**
 * Fetches leaderboard data with in-flight deduplication, filter+auth keyed TTL caching,
 * and endpoint-wide 429 Retry-After backoff.
 */
export const fetchLeaderboardWithCache = async ({
  params = {},
  authScope = 'anon',
  forceRefresh = false,
} = {}) => {
  const cacheKey = buildLeaderboardCacheKey(params, authScope);
  const nowMs = Date.now();

  if (!forceRefresh) {
    const cached = leaderboardCoordinator.getCached(cacheKey, nowMs);
    if (cached !== null) {
      return { status: 'hit', data: cached, cacheKey };
    }
  }

  const remainingBackoffMs = getLeaderboardRetryAfterRemainingMs(nowMs);
  if (remainingBackoffMs > 0) {
    const fallbackCached = leaderboardCoordinator.getCached(cacheKey, nowMs);
    return {
      status: 'backoff',
      retryAfterMs: remainingBackoffMs,
      retryAfterSeconds: Math.max(1, Math.ceil(remainingBackoffMs / 1000)),
      data: fallbackCached,
      cacheKey,
    };
  }

  try {
    const result = await leaderboardCoordinator.execute(
      cacheKey,
      async () => {
        const res = await leaderboardAPI.getLeaderboard(params);
        return res.data;
      },
      { forceRefresh, bypassBackoff: true, nowMs }
    );
    return { ...result, cacheKey };
  } catch (error) {
    if (getHttpStatus(error) === 429) {
      const waitMs = parseRetryAfterMs(error, LEADERBOARD_DEFAULT_429_BACKOFF_MS, Date.now());
      endpointBackoffUntil = Math.max(endpointBackoffUntil, Date.now() + waitMs);
      error.retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
    }
    throw error;
  }
};
