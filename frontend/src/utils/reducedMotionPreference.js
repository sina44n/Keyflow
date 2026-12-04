/**
 * KEYFLOW Reduced-Motion Preference Subscription Utility
 * =======================================================
 * Caches `(prefers-reduced-motion: reduce)` and `localStorage.keyflow_reduced_motion`
 * using event/observer subscriptions so hot typing paths perform zero repeated
 * `matchMedia()` or `localStorage.getItem()` calls while staying live across OS
 * toggles, same-tab accessibility modal changes, cross-tab storage updates, and
 * React StrictMode double-mount lifecycles.
 */

export const REDUCED_MOTION_MEDIA_QUERY = '(prefers-reduced-motion: reduce)';
export const REDUCED_MOTION_STORAGE_KEY = 'keyflow_reduced_motion';
export const REDUCED_MOTION_CHANGE_EVENT = 'keyflow-reduced-motion-change';

/**
 * Reads the current OS reduced-motion preference safely.
 *
 * @param {Window | null | undefined} win
 * @returns {{ mql: MediaQueryList | null, matches: boolean }}
 */
export function querySystemReducedMotion(
  win = typeof window !== 'undefined' ? window : null,
) {
  if (!win || typeof win.matchMedia !== 'function') {
    return { mql: null, matches: false };
  }
  try {
    const mql = win.matchMedia(REDUCED_MOTION_MEDIA_QUERY);
    return { mql: mql || null, matches: Boolean(mql?.matches) };
  } catch {
    return { mql: null, matches: false };
  }
}

/**
 * Reads the current persisted application reduced-motion override safely.
 *
 * @param {Storage | null | undefined} storage
 * @returns {boolean}
 */
export function readStoredReducedMotion(
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
) {
  if (!storage || typeof storage.getItem !== 'function') {
    return false;
  }
  try {
    return storage.getItem(REDUCED_MOTION_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Synchronously computes the effective reduced-motion preference from OS + storage.
 * Intended for initial mount snapshots and subscription change reconciliations.
 *
 * @param {Object} [env]
 * @returns {boolean}
 */
export function readReducedMotionSnapshot({
  win = typeof window !== 'undefined' ? window : null,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
} = {}) {
  return querySystemReducedMotion(win).matches || readStoredReducedMotion(storage);
}

/**
 * Subscribes cleanly to OS `prefers-reduced-motion` changes, cross-tab `storage`
 * updates, same-tab document class toggles (`reduce-motion`), custom preference
 * events, and focus/visibility reconciliations without polling on keystrokes.
 *
 * @param {Object} params
 * @param {(enabled: boolean) => void} params.onChange
 * @param {Window | null | undefined} [params.win]
 * @param {Document | null | undefined} [params.doc]
 * @param {Storage | null | undefined} [params.storage]
 * @returns {() => void} Cleanup function
 */
export function subscribeToReducedMotionPreference({
  onChange,
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
} = {}) {
  if (typeof onChange !== 'function') {
    return () => {};
  }

  let disposed = false;
  let { mql, matches: osMatches } = querySystemReducedMotion(win);
  let storageMatches = readStoredReducedMotion(storage);
  let lastEffective = Boolean(osMatches || storageMatches);

  const emitIfChanged = (forceNotify = false) => {
    if (disposed) return;
    const nextEffective = Boolean(osMatches || storageMatches);
    if (forceNotify || nextEffective !== lastEffective) {
      lastEffective = nextEffective;
      onChange(nextEffective);
    }
  };

  // Emit initial synchronized state on (re)subscribe so remounts stay accurate.
  onChange(lastEffective);

  const syncFromStorage = () => {
    storageMatches = readStoredReducedMotion(storage);
    emitIfChanged();
  };

  const handleMediaChange = (event) => {
    osMatches = Boolean(event?.matches ?? mql?.matches);
    emitIfChanged();
  };

  if (mql) {
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleMediaChange);
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(handleMediaChange);
    }
  }

  const handleStorage = (event) => {
    if (!event || event.key === REDUCED_MOTION_STORAGE_KEY || event.key === null) {
      syncFromStorage();
    }
  };

  const handleCustomChange = (event) => {
    if (typeof event?.detail === 'boolean') {
      storageMatches = event.detail;
      emitIfChanged();
    } else if (typeof event?.detail?.enabled === 'boolean') {
      storageMatches = event.detail.enabled;
      emitIfChanged();
    } else {
      syncFromStorage();
    }
  };

  const handleWindowReconcile = () => {
    osMatches = mql ? Boolean(mql.matches) : querySystemReducedMotion(win).matches;
    syncFromStorage();
  };

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('storage', handleStorage);
    win.addEventListener('focus', handleWindowReconcile);
    win.addEventListener(REDUCED_MOTION_CHANGE_EVENT, handleCustomChange);
  }

  const handleVisibilityChange = () => {
    if (!doc?.hidden) {
      handleWindowReconcile();
    }
  };

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', handleVisibilityChange);
  }

  let classObserver = null;
  const rootEl = doc?.documentElement;
  const ObserverCtor = win?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  if (rootEl && ObserverCtor) {
    classObserver = new ObserverCtor(() => {
      syncFromStorage();
    });
    classObserver.observe(rootEl, { attributes: true, attributeFilter: ['class'] });
  }

  return () => {
    disposed = true;
    if (mql) {
      if (typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', handleMediaChange);
      } else if (typeof mql.removeListener === 'function') {
        mql.removeListener(handleMediaChange);
      }
    }
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('storage', handleStorage);
      win.removeEventListener('focus', handleWindowReconcile);
      win.removeEventListener(REDUCED_MOTION_CHANGE_EVENT, handleCustomChange);
    }
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (classObserver && typeof classObserver.disconnect === 'function') {
      classObserver.disconnect();
      classObserver = null;
    }
  };
}
