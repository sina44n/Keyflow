/**
 * KEYFLOW Per-Account Fox Mascot Presentation Storage
 * ===================================================
 * Stores lightweight UI deduplication, cooldown, and foreground activity metadata
 * strictly partitioned per authenticated userId (`keyflow_fox_mascot_state_v1_u_<userId>`).
 * NEVER stores auth tokens, passwords, private typing records, or shares state across accounts.
 */

const STORAGE_PREFIX = 'keyflow_fox_mascot_state_v1';
const MAX_HANDLED_EVENTS = 120;

export function getFoxMascotStorageKey(userId = null) {
  const normalized =
    userId !== null && userId !== undefined && String(userId).trim() !== ''
      ? String(userId).trim()
      : null;
  return normalized ? `${STORAGE_PREFIX}_u_${normalized}` : `${STORAGE_PREFIX}_guest`;
}

export function createEmptyMascotPersistence() {
  return {
    lastAppOpenAt: null,
    lastMeaningfulPracticeAt: null,
    handledEventIds: [],
    dismissedWelcomeGapTs: null,
    acknowledgedStreakBreakDate: null,
    activeTransientEvent: null,
    cooldownUntil: null,
  };
}

function sanitizeOptionalPositiveNumber(val) {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

function sanitizePersistence(raw) {
  if (!raw || typeof raw !== 'object') return createEmptyMascotPersistence();
  const handled = Array.isArray(raw.handledEventIds)
    ? raw.handledEventIds.filter((x) => typeof x === 'string' && x.length > 0).slice(-MAX_HANDLED_EVENTS)
    : [];
  const activeTransient =
    raw.activeTransientEvent &&
    typeof raw.activeTransientEvent === 'object' &&
    typeof raw.activeTransientEvent.expressionId === 'string' &&
    typeof raw.activeTransientEvent.expiresAt === 'number' &&
    Number.isFinite(raw.activeTransientEvent.expiresAt)
      ? {
          expressionId: raw.activeTransientEvent.expressionId,
          eventId: String(raw.activeTransientEvent.eventId || ''),
          reason: String(raw.activeTransientEvent.reason || ''),
          message: raw.activeTransientEvent.message ? String(raw.activeTransientEvent.message) : null,
          startedAt: Number(raw.activeTransientEvent.startedAt || 0),
          expiresAt: Number(raw.activeTransientEvent.expiresAt),
        }
      : null;

  return {
    lastAppOpenAt: sanitizeOptionalPositiveNumber(raw.lastAppOpenAt),
    lastMeaningfulPracticeAt: sanitizeOptionalPositiveNumber(raw.lastMeaningfulPracticeAt),
    handledEventIds: handled,
    dismissedWelcomeGapTs: sanitizeOptionalPositiveNumber(raw.dismissedWelcomeGapTs),
    acknowledgedStreakBreakDate:
      typeof raw.acknowledgedStreakBreakDate === 'string' && raw.acknowledgedStreakBreakDate.length > 0
        ? raw.acknowledgedStreakBreakDate
        : null,
    activeTransientEvent: activeTransient,
    cooldownUntil: sanitizeOptionalPositiveNumber(raw.cooldownUntil),
  };
}

export function loadFoxMascotPersistence(userId = null, storage = null) {
  if (!userId) return createEmptyMascotPersistence();
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return createEmptyMascotPersistence();
  try {
    const raw = store.getItem(getFoxMascotStorageKey(userId));
    if (!raw) return createEmptyMascotPersistence();
    return sanitizePersistence(JSON.parse(raw));
  } catch {
    return createEmptyMascotPersistence();
  }
}

export function saveFoxMascotPersistence(userId = null, data, storage = null) {
  if (!userId) return createEmptyMascotPersistence();
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  const clean = sanitizePersistence(data);
  if (!store) return clean;
  try {
    store.setItem(getFoxMascotStorageKey(userId), JSON.stringify(clean));
  } catch {
    // Ignore storage quota or restricted mode failures
  }
  return clean;
}

export function markFoxEventHandled(persistence, eventId) {
  const clean = sanitizePersistence(persistence);
  if (!eventId) return clean;
  if (!clean.handledEventIds.includes(eventId)) {
    clean.handledEventIds = [...clean.handledEventIds, String(eventId)].slice(-MAX_HANDLED_EVENTS);
  }
  return clean;
}

export function hasFoxEventBeenHandled(persistence, eventId) {
  if (!eventId || !persistence || !Array.isArray(persistence.handledEventIds)) return false;
  return persistence.handledEventIds.includes(String(eventId));
}

export function clearTransientMascotState(userId = null, storage = null) {
  if (!userId) return createEmptyMascotPersistence();
  const current = loadFoxMascotPersistence(userId, storage);
  return saveFoxMascotPersistence(
    userId,
    {
      ...current,
      activeTransientEvent: null,
    },
    storage
  );
}
