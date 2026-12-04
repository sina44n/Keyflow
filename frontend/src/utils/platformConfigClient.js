/**
 * KEYFLOW Platform Config & Announcements Coordinator
 * ====================================================
 * Coordinates public platform configuration and active announcements requests with:
 * - In-flight promise deduplication
 * - 60-second focus cooldown & visible-tab guard
 * - 5-minute background polling cadence
 * - HTTP 429 Retry-After backoff without retry storms
 */

import { platformAPI, announcementsAPI } from './api.js';
import {
  DEFAULT_RATE_LIMIT_BACKOFF_MS,
  getHttpStatus,
  isDocumentHidden,
  parseRetryAfterMs,
} from './publicApiCache.js';

export const FOCUS_REFRESH_COOLDOWN_MS = 60_000;
export const BACKGROUND_POLL_INTERVAL_MS = 300_000;
export const INIT_FRESHNESS_WINDOW_MS = 10_000;

let inFlightPromise = null;
let lastCompletedAt = 0;
let lastFocusRefreshAt = 0;
let retryAfterUntil = 0;
let cachedSnapshot = null;

export const resetPlatformConfigClientState = () => {
  inFlightPromise = null;
  lastCompletedAt = 0;
  lastFocusRefreshAt = 0;
  retryAfterUntil = 0;
  cachedSnapshot = null;
};

export const getPlatformConfigClientStatus = (nowMs = Date.now()) => ({
  hasInFlight: Boolean(inFlightPromise),
  lastCompletedAt,
  lastFocusRefreshAt,
  retryAfterRemainingMs: Math.max(0, retryAfterUntil - nowMs),
  hasSnapshot: Boolean(cachedSnapshot),
});

export const fetchPlatformConfigBundle = async ({
  reason = 'manual',
  nowMs = Date.now(),
} = {}) => {
  const safeReason = typeof reason === 'string' ? reason : 'manual';
  if (inFlightPromise) {
    return inFlightPromise;
  }

  // Respect server-mandated 429 Retry-After cooldown across all triggers
  if (nowMs < retryAfterUntil) {
    return {
      status: 'backoff',
      retryAfterMs: retryAfterUntil - nowMs,
      configData: cachedSnapshot?.configData ?? null,
      announcementsData: cachedSnapshot?.announcementsData ?? null,
    };
  }

  // Guard passive triggers when the tab is hidden
  if ((safeReason === 'focus' || safeReason === 'poll') && isDocumentHidden()) {
    return {
      status: 'skipped-hidden',
      configData: cachedSnapshot?.configData ?? null,
      announcementsData: cachedSnapshot?.announcementsData ?? null,
    };
  }

  // Enforce minimum 60s cooldown on repeated focus refreshes (and right after mount)
  if (safeReason === 'focus') {
    const mostRecentRefreshAt = Math.max(lastFocusRefreshAt, lastCompletedAt);
    if (mostRecentRefreshAt > 0 && nowMs - mostRecentRefreshAt < FOCUS_REFRESH_COOLDOWN_MS) {
      return {
        status: 'skipped-cooldown',
        configData: cachedSnapshot?.configData ?? null,
        announcementsData: cachedSnapshot?.announcementsData ?? null,
      };
    }
    lastFocusRefreshAt = nowMs;
  }

  // Deduplicate rapid provider remounts (e.g. StrictMode / route wrappers)
  if (safeReason === 'init' && cachedSnapshot && lastCompletedAt > 0 && nowMs - lastCompletedAt < INIT_FRESHNESS_WINDOW_MS) {
    return {
      status: 'hit',
      configData: cachedSnapshot.configData,
      announcementsData: cachedSnapshot.announcementsData,
    };
  }

  const runPromise = (async () => {
    try {
      const [configRes, annRes] = await Promise.allSettled([
        platformAPI.getConfig(),
        announcementsAPI.getActive(),
      ]);

      const completedNow = Date.now();
      let max429WaitMs = 0;

      for (const result of [configRes, annRes]) {
        if (result.status === 'rejected' && getHttpStatus(result.reason) === 429) {
          const waitMs = parseRetryAfterMs(
            result.reason,
            DEFAULT_RATE_LIMIT_BACKOFF_MS,
            completedNow
          );
          if (waitMs > max429WaitMs) max429WaitMs = waitMs;
        }
      }

      if (max429WaitMs > 0) {
        retryAfterUntil = Math.max(retryAfterUntil, completedNow + max429WaitMs);
      }

      const nextConfigData =
        configRes.status === 'fulfilled' && configRes.value?.data
          ? configRes.value.data
          : null;
      const nextAnnouncementsData =
        annRes.status === 'fulfilled' && Array.isArray(annRes.value?.data?.announcements)
          ? annRes.value.data.announcements
          : null;

      if (nextConfigData !== null || nextAnnouncementsData !== null) {
        lastCompletedAt = completedNow;
        cachedSnapshot = {
          configData: nextConfigData ?? cachedSnapshot?.configData ?? null,
          announcementsData: nextAnnouncementsData ?? cachedSnapshot?.announcementsData ?? null,
        };
      }

      return {
        status: max429WaitMs > 0 ? 'rate-limited' : 'fetched',
        retryAfterMs: max429WaitMs,
        configData: nextConfigData,
        announcementsData: nextAnnouncementsData,
      };
    } finally {
      inFlightPromise = null;
    }
  })();

  inFlightPromise = runPromise;
  return runPromise;
};
