/**
 * KEYFLOW — Shared Phase 2 Character Rendering & DOM Sync Engine
 * ==============================================================
 * Provides pure text-windowing helpers, strict read-before-write caret
 * geometry measurement with layout caching, O(1) span class updates,
 * and single-element GPU-composited caret positioning shared between
 * WorkstationPage and Academy LessonPlayer.
 */

import { getCharacterFeedback } from './typingFeedback.js';

export const INITIAL_TEXT_WINDOW = 600;
export const TEXT_WINDOW_STEP = 450;
export const WINDOW_EXPAND_BUFFER = 220;

/**
 * Computes a window end index >= desiredLimit (up to text.length) aligned cleanly
 * after a word delimiter so word wrapping above the boundary stays unchanged.
 *
 * @param {string} text
 * @param {number} [desiredLimit=INITIAL_TEXT_WINDOW]
 * @param {number} [maxSlack=48]
 * @returns {number}
 */
export function computeWordAlignedWindowEnd(text, desiredLimit = INITIAL_TEXT_WINDOW, maxSlack = 48) {
  if (!text || typeof text !== 'string') return 0;
  const len = text.length;
  if (desiredLimit >= len) return len;
  const start = Math.max(0, Math.floor(desiredLimit));
  const scanLimit = Math.min(len, start + maxSlack);
  for (let i = start; i < scanLimit; i++) {
    const ch = text[i];
    if (ch === ' ' || ch === '\n' || ch === '\t') {
      return i + 1;
    }
  }
  return Math.min(len, start);
}

/**
 * Returns the clamped index of the span representing the active cursor position.
 *
 * @param {number} typedLen
 * @param {number} targetLen
 * @returns {number}
 */
export function getActiveSpanIndex(typedLen, targetLen) {
  if (targetLen <= 0) return -1;
  return Math.min(Math.max(0, typedLen), targetLen - 1);
}

/**
 * Strictly READ-ONLY DOM helper that retrieves or lazily caches character
 * layout geometry relative to textTrackRef before any DOM class writes occur.
 *
 * @param {Object} params
 * @param {Array<HTMLElement|null>} params.spanRefs
 * @param {Object} params.charGeomCache
 * @param {number} params.caretIdx
 * @param {string} params.targetText
 * @param {boolean} [params.preferPrevWordEdge=false]
 * @param {number} [params.fallbackLineHeight=39]
 * @returns {{ left: number, top: number, width: number, height: number, spanTop: number } | null}
 */
export function measureCaretGeometry({
  spanRefs,
  charGeomCache,
  caretIdx,
  targetText,
  preferPrevWordEdge = false,
  fallbackLineHeight = 39,
}) {
  if (!spanRefs || caretIdx < 0 || !targetText || caretIdx >= targetText.length) {
    return null;
  }

  const readGeom = (idx) => {
    if (idx < 0) return null;
    if (charGeomCache && charGeomCache[idx]) {
      return charGeomCache[idx];
    }
    const el = spanRefs[idx];
    if (!el || !el.isConnected) return null;

    const left = el.offsetLeft;
    const top = el.offsetTop;
    const height = el.offsetHeight || fallbackLineHeight;
    const rawWidth = el.offsetWidth;
    const width = rawWidth > 0 ? rawWidth : Math.max(8, Math.round(height * 0.45));
    const entry = { left, top, width, height, rawWidth };
    if (charGeomCache) {
      charGeomCache[idx] = entry;
    }
    return entry;
  };

  // In word-pill mode (Academy), when waiting on the space right after a word,
  // place the bar caret flush at the right edge of the last typed letter.
  if (
    preferPrevWordEdge &&
    caretIdx > 0 &&
    targetText[caretIdx] === ' ' &&
    targetText[caretIdx - 1] !== ' '
  ) {
    const prevGeom = readGeom(caretIdx - 1);
    const spaceGeom = readGeom(caretIdx);
    if (prevGeom) {
      return {
        left: prevGeom.left + prevGeom.width + 1,
        top: prevGeom.top,
        width: 2,
        height: prevGeom.height,
        spanTop:
          spaceGeom && spaceGeom.rawWidth > 0 && spaceGeom.top >= prevGeom.top
            ? spaceGeom.top
            : prevGeom.top,
      };
    }
  }

  const curGeom = readGeom(caretIdx);
  if (!curGeom) return null;

  // Collapsed inline whitespace at line-wrap boundary fallback
  if (curGeom.rawWidth === 0 && caretIdx > 0) {
    const prevGeom = readGeom(caretIdx - 1);
    if (prevGeom && targetText[caretIdx] === ' ') {
      return {
        left: prevGeom.left + prevGeom.width + 1,
        top: prevGeom.top,
        width: curGeom.width,
        height: prevGeom.height,
        spanTop: prevGeom.top,
      };
    }
  }

  return {
    left: curGeom.left,
    top: curGeom.top,
    width: curGeom.width,
    height: curGeom.height,
    spanTop: curGeom.top,
  };
}

/**
 * Computes the DOM class name and inline color needed for a single character span
 * while keeping non-composited `.char-current` border animations off individual spans.
 *
 * @param {number} idx
 * @param {string} typed
 * @param {string} targetText
 * @param {boolean} isCompleted
 * @param {Set<number>} correctedIndices
 * @param {boolean} [isSpaceToken=false]
 * @returns {{ className: string, isCurrent: boolean, status: string }}
 */
export function resolveSpanVisualState(
  idx,
  typed,
  targetText,
  isCompleted,
  correctedIndices,
  isSpaceToken = false
) {
  const fb = getCharacterFeedback(idx, typed, targetText, isCompleted, correctedIndices);
  const spaceDim = isSpaceToken && !fb.isTyped ? ' opacity-40' : '';
  const className = fb.isCurrent
    ? `char-untyped${spaceDim} typing-char`
    : `${fb.className}${spaceDim} typing-char`;

  return {
    className,
    isCurrent: fb.isCurrent,
    status: fb.status,
  };
}

/**
 * Updates one character DOM element directly if its visual class or status changed.
 */
export function syncCharacterSpanElement(
  spanEl,
  idx,
  typed,
  targetText,
  isCompleted,
  correctedIndices,
  isSpaceToken = false
) {
  if (!spanEl) return;
  const next = resolveSpanVisualState(
    idx,
    typed,
    targetText,
    isCompleted,
    correctedIndices,
    isSpaceToken
  );
  if (spanEl.className !== next.className) {
    spanEl.className = next.className;
  }
  const desiredColor = next.isCurrent ? 'var(--text-primary)' : '';
  if (spanEl.style.color !== desiredColor) {
    spanEl.style.color = desiredColor;
  }
  if (spanEl.dataset.charStatus !== next.status) {
    spanEl.dataset.charStatus = next.status;
  }
}

/**
 * Updates only the touched index range [minLen .. maxLen] plus active endpoints.
 */
export function syncCharacterSpanRange({
  spanRefs,
  prevLen,
  nextTyped,
  targetText,
  renderedLen,
  isCompleted,
  correctedIndices,
  isSpaceFn = null,
}) {
  if (!spanRefs || renderedLen <= 0) return;
  const nextLen = nextTyped.length;
  const maxAllowed = Math.min(renderedLen - 1, Math.max(prevLen, nextLen, 0));
  const minAllowed = Math.max(0, Math.min(prevLen, nextLen));
  const lastTargetIdx = Math.min(renderedLen - 1, Math.max(0, targetText.length - 1));

  for (let i = minAllowed; i <= maxAllowed; i++) {
    const isSp = isSpaceFn ? isSpaceFn(i) : false;
    syncCharacterSpanElement(
      spanRefs[i],
      i,
      nextTyped,
      targetText,
      isCompleted,
      correctedIndices,
      isSp
    );
  }

  // Ensure last character highlights properly when typing reaches end of passage
  if (nextLen >= targetText.length && lastTargetIdx >= 0 && (lastTargetIdx < minAllowed || lastTargetIdx > maxAllowed)) {
    const isSp = isSpaceFn ? isSpaceFn(lastTargetIdx) : false;
    syncCharacterSpanElement(
      spanRefs[lastTargetIdx],
      lastTargetIdx,
      nextTyped,
      targetText,
      isCompleted,
      correctedIndices,
      isSp
    );
  }
}

/**
 * Positions the single GPU-composited caret overlay using translate3d.
 */
export function positionCaretOverlay(
  caretEl,
  caretGeom,
  mode = 'underline',
  visible = true,
  animate = true
) {
  if (!caretEl) return;
  if (!visible || !caretGeom) {
    if (caretEl.style.display !== 'none') {
      caretEl.style.display = 'none';
    }
    return;
  }

  if (caretEl.style.display !== 'block') {
    caretEl.style.display = 'block';
  }
  const desiredTransition = animate ? 'transform 55ms cubic-bezier(0.2, 0, 0, 1)' : 'none';
  if (caretEl.style.transition !== desiredTransition) {
    caretEl.style.transition = desiredTransition;
  }

  if (mode === 'underline') {
    const w = `${Math.max(8, Math.round(caretGeom.width))}px`;
    if (caretEl.style.width !== w) {
      caretEl.style.width = w;
    }
    const nextTransform = `translate3d(${caretGeom.left}px, ${caretGeom.top + caretGeom.height - 2}px, 0)`;
    if (caretEl.style.transform !== nextTransform) {
      caretEl.style.transform = nextTransform;
    }
    return;
  }

  const hNum = Math.max(18, Math.round(caretGeom.height * 0.78));
  const h = `${hNum}px`;
  if (caretEl.style.height !== h) {
    caretEl.style.height = h;
  }
  const yOffset = Math.round((caretGeom.height - hNum) * 0.5);
  const nextTransform = `translate3d(${caretGeom.left - 1}px, ${caretGeom.top + yOffset}px, 0)`;
  if (caretEl.style.transform !== nextTransform) {
    caretEl.style.transform = nextTransform;
  }
}
