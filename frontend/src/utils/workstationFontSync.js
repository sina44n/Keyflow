/**
 * KEYFLOW Workstation Font Loading & Caret Metric Sync Utilities
 * ==============================================================
 * Pure, framework-agnostic helpers that detect genuine typographic metric
 * shifts when monospace fonts load or swap, and manage FontFaceSet lifecycle
 * subscriptions safely under React StrictMode and route unmount.
 */

const MONOSPACE_FONT_FAMILY_PATTERN = /jetbrains|mono|fira|cascadia|courier|consolas/i;

function roundMetric(val) {
  return Number.isFinite(val) ? Number(val.toFixed(3)) : 0;
}

/**
 * Returns true when a FontFaceSet `loadingdone` event could affect the
 * Workstation's monospace typing track. Skips unrelated sans/display fonts.
 *
 * @param {FontFaceSetLoadEvent | null | undefined} event
 * @returns {boolean}
 */
export function doesFontEventAffectMonospaceTrack(event) {
  if (!event || !Array.isArray(event.fontfaces) || event.fontfaces.length === 0) {
    return true;
  }
  return event.fontfaces.some((face) =>
    MONOSPACE_FONT_FAMILY_PATTERN.test(String(face?.family || '')),
  );
}

/**
 * Reads sub-pixel geometry when `getBoundingClientRect` is available, falling
 * back to integer offset metrics in headless/mock DOM environments.
 *
 * @param {HTMLElement | Object | null | undefined} el
 * @returns {{ width: number, height: number, left: number, top: number } | null}
 */
export function readSpanGeometryMetrics(el) {
  if (!el || el.isConnected === false) {
    return null;
  }
  const hasRect = typeof el.getBoundingClientRect === 'function';
  const rect = hasRect ? el.getBoundingClientRect() : null;

  const width = rect && Number.isFinite(rect.width) && rect.width > 0
    ? rect.width
    : (Number(el.offsetWidth) || 0);
  const height = rect && Number.isFinite(rect.height) && rect.height > 0
    ? rect.height
    : (Number(el.offsetHeight) || 0);
  const left = rect && Number.isFinite(rect.left)
    ? rect.left
    : (Number(el.offsetLeft) || 0);
  const top = rect && Number.isFinite(rect.top)
    ? rect.top
    : (Number(el.offsetTop) || 0);

  return { width, height, left, top };
}

/**
 * Computes an O(1) typographic metric signature for the Workstation typing track.
 * Uses fixed track indices (`0`, `min(len-1, 12)`, `min(len-1, 32)`) so the
 * signature stays strictly invariant as the typist advances (`typedLen`), only
 * changing when font glyph metrics, line heights, or container reflow shift.
 *
 * @param {Object} params
 * @param {HTMLElement | null} params.viewportEl
 * @param {Array<HTMLElement|null>} params.spanRefs
 * @param {number} params.renderedLength
 * @param {typeof window} [params.win]
 * @returns {string | null}
 */
export function probeTypingTrackFontMetrics({
  viewportEl,
  spanRefs,
  renderedLength,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  if (!viewportEl || !spanRefs || !renderedLength || renderedLength <= 0) {
    return null;
  }

  const firstSpan = spanRefs[0];
  const firstRect = readSpanGeometryMetrics(firstSpan);
  if (!firstRect) {
    return null;
  }

  const midIdx = Math.min(renderedLength - 1, 12);
  const farIdx = Math.min(renderedLength - 1, 32);
  const midRect = readSpanGeometryMetrics(spanRefs[midIdx]) || firstRect;
  const farRect = readSpanGeometryMetrics(spanRefs[farIdx]) || midRect;

  let lineHeight = Number(firstSpan?.offsetHeight) || firstRect.height || 0;
  try {
    if (win && typeof win.getComputedStyle === 'function') {
      const parsed = parseFloat(win.getComputedStyle(viewportEl).lineHeight);
      if (Number.isFinite(parsed) && parsed > 0) {
        lineHeight = parsed;
      }
    }
  } catch {
    // Fallback to span offsetHeight cleanly
  }

  return [
    roundMetric(lineHeight),
    roundMetric(firstRect.width),
    roundMetric(firstRect.height),
    roundMetric(midRect.left - firstRect.left),
    roundMetric(midRect.top - firstRect.top),
    roundMetric(farRect.left - firstRect.left),
    roundMetric(farRect.top - firstRect.top),
  ].join('|');
}

/**
 * Subscribes safely to FontFaceSet lifecycle events (`ready` and `loadingdone`)
 * with strict unmount cancellation for React StrictMode compatibility.
 *
 * @param {Object} params
 * @param {FontFaceSet | null | undefined} params.fontSet
 * @param {(source: 'ready' | 'loadingdone') => void} params.onFontsUpdated
 * @returns {() => void} Cleanup function
 */
export function subscribeToFontLayoutChanges({ fontSet, onFontsUpdated } = {}) {
  if (!fontSet || typeof onFontsUpdated !== 'function') {
    return () => {};
  }

  let disposed = false;

  if (fontSet.ready && typeof fontSet.ready.then === 'function') {
    fontSet.ready
      .then(() => {
        if (!disposed) {
          onFontsUpdated('ready');
        }
      })
      .catch(() => {});
  }

  const handleLoadingDone = (event) => {
    if (disposed || !doesFontEventAffectMonospaceTrack(event)) {
      return;
    }
    onFontsUpdated('loadingdone');
  };

  if (typeof fontSet.addEventListener === 'function') {
    fontSet.addEventListener('loadingdone', handleLoadingDone);
  }

  return () => {
    disposed = true;
    if (typeof fontSet.removeEventListener === 'function') {
      fontSet.removeEventListener('loadingdone', handleLoadingDone);
    }
  };
}
