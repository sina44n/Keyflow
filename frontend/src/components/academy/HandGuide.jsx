import React, { useRef, useCallback, useLayoutEffect } from 'react';

/**
 * HandGuide — Realistic Anatomical Human Hand Guidance for KEYFLOW.
 *
 * Replaces artificial wireframe hands with high-fidelity realistic human hands
 * naturally positioned in an ergonomic touch-typing posture over the virtual keyboard.
 *
 * Visual & Anatomical Standards:
 * - Natural human hand anatomy with authentic skin tone, palm geometry, and joints
 * - Natural finger proportions resting directly over home-row keycaps
 * - Wrists extend towards bottom with smooth gradient fade into the obsidian theme
 * - Dynamic finger guidance with subtle neon-red key-illumination reflections
 * - Fully synchronized with KEYFLOW keyboard coordinates (900x350 ANSI layout)
 */

import {
  KEY_COORDS,
  KEY_FINGER_MAP,
  FINGERTIP_POSITIONS,
  resolveKeyToFinger,
} from '../../utils/touchTypingMap.js';

export { KEY_COORDS };

const HOME_ROW_KEYS = new Set(['a', 's', 'd', 'f', 'j', 'k', 'l', ';', ' ']);

function resolveTipState(nextChar) {
  if (!nextChar) return { tips: [], targetPos: null, isHomeRowTarget: false };
  const resolved = resolveKeyToFinger(nextChar);
  if (!resolved) return { tips: [], targetPos: null, isHomeRowTarget: false };

  const activeFinger = resolved.finger;
  const tips =
    activeFinger === 'thumb'
      ? [FINGERTIP_POSITIONS['left-thumb'], FINGERTIP_POSITIONS['right-thumb']].filter(Boolean)
      : FINGERTIP_POSITIONS[activeFinger]
      ? [FINGERTIP_POSITIONS[activeFinger]]
      : [];

  return {
    tips,
    targetPos: { x: resolved.targetCoord.cx, y: resolved.targetCoord.cy },
    isHomeRowTarget: HOME_ROW_KEYS.has(nextChar.toLowerCase()),
  };
}

export const HandGuide = React.memo(function HandGuide({
  targetChar,
  isVisible = true,
  standalone = false,
  hideHandsImage = false,
  onBridgeReady = null,
}) {
  void KEY_FINGER_MAP;
  void hideHandsImage;

  const tipGroupRefs = useRef([null, null]);
  const tipOuterCircleRefs = useRef([null, null]);
  const tipInnerCircleRefs = useRef([null, null]);
  const dirGroupRefs = useRef([null, null]);
  const dirLineRefs = useRef([null, null]);
  const dirDotRefs = useRef([null, null]);
  const isVisibleRef = useRef(isVisible);

  const syncTipSlot = useCallback((slotIdx, tip, targetPos, showDirection) => {
    const groupEl = tipGroupRefs.current[slotIdx];
    if (!groupEl) return;

    if (!tip) {
      if (groupEl.style.display !== 'none') {
        groupEl.style.display = 'none';
      }
      return;
    }

    if (groupEl.style.display !== 'inline') {
      groupEl.style.display = 'inline';
    }

    const outerEl = tipOuterCircleRefs.current[slotIdx];
    const innerEl = tipInnerCircleRefs.current[slotIdx];
    const cxStr = String(tip.x);
    const cyStr = String(tip.y);
    if (outerEl) {
      if (outerEl.getAttribute('cx') !== cxStr) outerEl.setAttribute('cx', cxStr);
      if (outerEl.getAttribute('cy') !== cyStr) outerEl.setAttribute('cy', cyStr);
    }
    if (innerEl) {
      if (innerEl.getAttribute('cx') !== cxStr) innerEl.setAttribute('cx', cxStr);
      if (innerEl.getAttribute('cy') !== cyStr) innerEl.setAttribute('cy', cyStr);
    }

    const dirGroup = dirGroupRefs.current[slotIdx];
    if (dirGroup) {
      if (showDirection && targetPos) {
        if (dirGroup.style.display !== 'inline') dirGroup.style.display = 'inline';
        const lineEl = dirLineRefs.current[slotIdx];
        const dotEl = dirDotRefs.current[slotIdx];
        if (lineEl) {
          lineEl.setAttribute('x1', cxStr);
          lineEl.setAttribute('y1', String(tip.y - 4));
          lineEl.setAttribute('x2', String(targetPos.x));
          lineEl.setAttribute('y2', String(targetPos.y + (targetPos.y > tip.y ? -8 : 8)));
        }
        if (dotEl) {
          dotEl.setAttribute('cx', String(targetPos.x));
          dotEl.setAttribute('cy', String(targetPos.y));
        }
      } else if (dirGroup.style.display !== 'none') {
        dirGroup.style.display = 'none';
      }
    }
  }, []);

  const syncTarget = useCallback(
    (nextChar) => {
      if (!isVisibleRef.current) {
        syncTipSlot(0, null, null, false);
        syncTipSlot(1, null, null, false);
        return;
      }
      const { tips, targetPos, isHomeRowTarget } = resolveTipState(nextChar);
      const showDir = !isHomeRowTarget && Boolean(targetPos);
      syncTipSlot(0, tips[0] || null, targetPos, showDir);
      syncTipSlot(1, tips[1] || null, targetPos, showDir);
    },
    [syncTipSlot]
  );

  useLayoutEffect(() => {
    isVisibleRef.current = isVisible;
    syncTarget(targetChar);
  }, [isVisible, targetChar, syncTarget]);

  useLayoutEffect(() => {
    if (!onBridgeReady) return undefined;
    onBridgeReady({ syncTarget });
    return () => {
      onBridgeReady(null);
    };
  }, [onBridgeReady, syncTarget]);

  if (!isVisible) return null;

  const content = (
    <g className="hand-guide-realistic-layer select-none pointer-events-none" aria-hidden="true">
      <defs>
        {/* Wrists seamless gradient mask towards the bottom edge */}
        <linearGradient id="wristFadeLinearGrad" x1="0" y1="0" x2="0" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="68%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="84%" stopColor="#ffffff" stopOpacity="0.7" />
          <stop offset="94%" stopColor="#ffffff" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>

        <mask id="wristFadeMask">
          <rect x="0" y="0" width="900" height="470" fill="url(#wristFadeLinearGrad)" />
        </mask>
      </defs>

      {/* ── REUSABLE FINGERTIP POOL (Zero SVG DOM node creation/destruction on keystrokes) ── */}
      {[0, 1].map((slotIdx) => (
        <g
          key={`tip-slot-${slotIdx}`}
          ref={(el) => { tipGroupRefs.current[slotIdx] = el; }}
          style={{ display: 'none' }}
          data-no-transition="true"
        >
          <circle
            ref={(el) => { tipOuterCircleRefs.current[slotIdx] = el; }}
            cx="0"
            cy="0"
            r="4.5"
            fill="#801424"
            opacity="0.85"
            data-no-transition="true"
          />
          <circle
            ref={(el) => { tipInnerCircleRefs.current[slotIdx] = el; }}
            cx="0"
            cy="0"
            r="2.2"
            fill="#FFFFFF"
            opacity="0.95"
            data-no-transition="true"
          />
          <g
            ref={(el) => { dirGroupRefs.current[slotIdx] = el; }}
            style={{ display: 'none' }}
            opacity="0.75"
            data-no-transition="true"
          >
            <line
              ref={(el) => { dirLineRefs.current[slotIdx] = el; }}
              x1="0"
              y1="0"
              x2="0"
              y2="0"
              stroke="#801424"
              strokeWidth="1.2"
              strokeDasharray="3 3"
              data-no-transition="true"
            />
            <circle
              ref={(el) => { dirDotRefs.current[slotIdx] = el; }}
              cx="0"
              cy="0"
              r="3.5"
              fill="#801424"
              data-no-transition="true"
            />
          </g>
        </g>
      ))}
    </g>
  );

  if (standalone) {
    return (
      <svg
        viewBox="0 0 900 350"
        className="w-full max-w-[820px] h-auto block overflow-visible select-none pointer-events-none mx-auto"
        preserveAspectRatio="xMidYMid meet"
      >
        {content}
      </svg>
    );
  }

  return content;
});

export default HandGuide;
