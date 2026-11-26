import React, { useMemo, useRef, useEffect, useLayoutEffect, useCallback, Suspense, lazy } from 'react';
import { HandGuide } from './HandGuide';

const Hand3DGuide = lazy(() => import('./Hand3DGuide'));

/**
 * KeyboardGuide — Ultra-Realistic Redragon K617 Fizz 60% Mechanical Keyboard.
 *
 * Recreated with photographic precision from the custom 60% mechanical reference:
 * - CNC-milled aluminum chassis with authentic 45-degree chamfered corners
 * - High-contrast Monochrome Two-Tone:
 *   • 46 Chalk White keycaps (Alphanumerics, numbers 1 to =, and 6.25u Spacebar)
 *   • 15 Matte Obsidian Black modifier keycaps (Esc, Tab, Caps, Shifts, Ctrl, Code, Alt, Fn, Backspace, Enter, \)
 * - Multi-layered 3D mechanical keycaps with realistic plastic thickness, angled skirts, and dished typing surfaces
 * - Lightweight vector contact shadows (zero per-keycap Gaussian SVG filter overhead)
 * - Target key highlight in rich darker red matching KEYFLOW's burgundy/crimson palette
 * - O(1) imperative DOM keycap highlighting and switch depression via bridgeRef (zero per-keystroke React commits)
 * - Coordinated with WebGL 3D anatomical skeletal hand rig for genuine human touch-typing kinematics
 */

import {
  SHIFT_MAP,
  CALIBRATED_KEYS,
  resolveKeyToFinger,
} from '../../utils/touchTypingMap.js';

export { SHIFT_MAP, CALIBRATED_KEYS };

const KEY_BY_ID = Object.fromEntries(CALIBRATED_KEYS.map((k) => [k.id, k]));

function resolveTargetState(targetChar) {
  if (!targetChar) return { targetKeyId: null, needsShift: false };
  if (targetChar === ' ') return { targetKeyId: 'space', needsShift: false };
  if (SHIFT_MAP[targetChar]) {
    return { targetKeyId: SHIFT_MAP[targetChar], needsShift: true };
  }
  if (targetChar >= 'A' && targetChar <= 'Z') {
    return { targetKeyId: targetChar.toLowerCase(), needsShift: true };
  }
  return { targetKeyId: targetChar.toLowerCase(), needsShift: false };
}

function getKeyVisualColors(k, isHighlighted) {
  if (isHighlighted) {
    return {
      skirtFill: '#58101E',
      dishFill: 'url(#targetKeyBurgundyGrad)',
      dishStroke: '#7A1628',
      strokeWidth: '1.2',
      textColor: '#FFFFFF',
      secondaryColor: 'rgba(255, 255, 255, 0.95)',
      rimStroke: 'rgba(255, 255, 255, 0.70)',
      fontWeight: '800',
      spaceStroke: '#FFFFFF',
      bumpDarkFill: 'rgba(0,0,0,0.30)',
      bumpLightFill: '#FFFFFF',
    };
  }
  if (k.color === 'black') {
    return {
      skirtFill: 'url(#matteBlackSkirtGrad)',
      dishFill: 'url(#matteBlackDishGrad)',
      dishStroke: '#3D4452',
      strokeWidth: '0.8',
      textColor: '#F8FAFC',
      secondaryColor: '#CBD5E1',
      rimStroke: 'rgba(255, 255, 255, 0.20)',
      fontWeight: '700',
      spaceStroke: '#D1D5DB',
      bumpDarkFill: 'rgba(0,0,0,0.18)',
      bumpLightFill: '#94A3B8',
    };
  }
  return {
    skirtFill: 'url(#chalkWhiteSkirtGrad)',
    dishFill: 'url(#chalkWhiteDishGrad)',
    dishStroke: '#D7DCE4',
    strokeWidth: '0.8',
    textColor: '#0F131A',
    secondaryColor: '#1E2530',
    rimStroke: 'rgba(255, 255, 255, 0.85)',
    fontWeight: '700',
    spaceStroke: '#D1D5DB',
    bumpDarkFill: 'rgba(0,0,0,0.18)',
    bumpLightFill: '#94A3B8',
  };
}

export const KeyboardGuide = React.memo(function KeyboardGuide({
  targetChar,
  lastKeystroke,
  isVisible = true,
  handGuideVisible = true,
  spaceThumb = 'right-thumb',
  onBridgeReady = null,
  children,
}) {
  // Ref-driven pressed keycap & target highlighting: eliminates 61-key SVG React commits per keystroke
  const rootContainerRef = useRef(null);
  const activePressedKeyRef = useRef(null);
  const keyGroupRefs = useRef({});
  const keySkirtRefs = useRef({});
  const keyDishRefs = useRef({});
  const keyRimRefs = useRef({});
  const keyTopTextRefs = useRef({});
  const keyBotTextRefs = useRef({});
  const keySingleTextRefs = useRef({});
  const keySpaceLineRefs = useRef({});
  const keyBumpDarkRefs = useRef({});
  const keyBumpLightRefs = useRef({});
  const highlightedKeySetRef = useRef(new Set());
  const pressTimersRef = useRef({ contact: null, release: null });
  const isVisibleRef = useRef(isVisible);
  const spaceThumbRef = useRef(spaceThumb);
  const handGuideBridgeRef = useRef(null);
  const hand3dBridgeRef = useRef(null);
  const lastTargetCharRef = useRef(targetChar);
  const hasSyncedTargetRef = useRef(false);
  const lastSyncVisibleRef = useRef(isVisible);
  const lastStrokeDispatchRef = useRef({ key: null, code: '', time: 0 });

  const initialTargetState = useMemo(() => resolveTargetState(targetChar), [targetChar]);

  const applyKeyPressVisual = useCallback((keyId, pressed) => {
    const groupEl = keyGroupRefs.current[keyId];
    if (groupEl) {
      const nextTransform = pressed ? 'translate3d(0, 3.8px, 0)' : 'translate3d(0, 0px, 0)';
      if (groupEl.style.transform !== nextTransform) {
        groupEl.style.transform = nextTransform;
      }
    }
  }, []);

  const applyKeyHighlightVisual = useCallback((keyId, highlighted) => {
    const keyObj = KEY_BY_ID[keyId];
    if (!keyObj) return;
    const c = getKeyVisualColors(keyObj, highlighted);

    const skirtEl = keySkirtRefs.current[keyId];
    if (skirtEl && skirtEl.getAttribute('fill') !== c.skirtFill) {
      skirtEl.setAttribute('fill', c.skirtFill);
    }

    const dishEl = keyDishRefs.current[keyId];
    if (dishEl) {
      if (dishEl.getAttribute('fill') !== c.dishFill) dishEl.setAttribute('fill', c.dishFill);
      if (dishEl.getAttribute('stroke') !== c.dishStroke) dishEl.setAttribute('stroke', c.dishStroke);
      if (dishEl.getAttribute('stroke-width') !== c.strokeWidth) dishEl.setAttribute('stroke-width', c.strokeWidth);
    }

    const rimEl = keyRimRefs.current[keyId];
    if (rimEl && rimEl.getAttribute('stroke') !== c.rimStroke) {
      rimEl.setAttribute('stroke', c.rimStroke);
    }

    const topTextEl = keyTopTextRefs.current[keyId];
    if (topTextEl && topTextEl.getAttribute('fill') !== c.secondaryColor) {
      topTextEl.setAttribute('fill', c.secondaryColor);
    }

    const botTextEl = keyBotTextRefs.current[keyId];
    if (botTextEl) {
      if (botTextEl.getAttribute('fill') !== c.textColor) botTextEl.setAttribute('fill', c.textColor);
      if (botTextEl.getAttribute('font-weight') !== c.fontWeight) botTextEl.setAttribute('font-weight', c.fontWeight);
    }

    const singleTextEl = keySingleTextRefs.current[keyId];
    if (singleTextEl) {
      if (singleTextEl.getAttribute('fill') !== c.textColor) singleTextEl.setAttribute('fill', c.textColor);
      if (singleTextEl.getAttribute('font-weight') !== c.fontWeight) singleTextEl.setAttribute('font-weight', c.fontWeight);
    }

    const spaceLineEl = keySpaceLineRefs.current[keyId];
    if (spaceLineEl && spaceLineEl.getAttribute('stroke') !== c.spaceStroke) {
      spaceLineEl.setAttribute('stroke', c.spaceStroke);
    }

    const bumpDarkEl = keyBumpDarkRefs.current[keyId];
    if (bumpDarkEl && bumpDarkEl.getAttribute('fill') !== c.bumpDarkFill) {
      bumpDarkEl.setAttribute('fill', c.bumpDarkFill);
    }

    const bumpLightEl = keyBumpLightRefs.current[keyId];
    if (bumpLightEl && bumpLightEl.getAttribute('fill') !== c.bumpLightFill) {
      bumpLightEl.setAttribute('fill', c.bumpLightFill);
    }
  }, []);

  const syncTargetCharVisual = useCallback(
    (nextTargetChar) => {
      const normalized = nextTargetChar ?? null;
      if (
        hasSyncedTargetRef.current &&
        normalized === lastTargetCharRef.current &&
        lastSyncVisibleRef.current === isVisibleRef.current
      ) {
        return;
      }
      hasSyncedTargetRef.current = true;
      lastTargetCharRef.current = normalized;
      lastSyncVisibleRef.current = isVisibleRef.current;

      if (rootContainerRef.current) {
        const nextLabel = `Virtual keyboard, target key: ${normalized || 'none'}`;
        if (rootContainerRef.current.getAttribute('aria-label') !== nextLabel) {
          rootContainerRef.current.setAttribute('aria-label', nextLabel);
        }
      }

      const nextSet = new Set();
      if (isVisibleRef.current) {
        const { targetKeyId, needsShift } = resolveTargetState(normalized);
        if (targetKeyId) nextSet.add(targetKeyId);
        if (needsShift) {
          nextSet.add('shift-left');
          nextSet.add('shift-right');
        }
      }

      const prevSet = highlightedKeySetRef.current;
      for (const prevId of prevSet) {
        if (!nextSet.has(prevId)) {
          applyKeyHighlightVisual(prevId, false);
        }
      }
      for (const nextId of nextSet) {
        if (!prevSet.has(nextId)) {
          applyKeyHighlightVisual(nextId, true);
        }
      }
      highlightedKeySetRef.current = nextSet;

      handGuideBridgeRef.current?.syncTarget(normalized);
    },
    [applyKeyHighlightVisual]
  );

  const clearPressTimers = useCallback(() => {
    if (pressTimersRef.current.contact) {
      clearTimeout(pressTimersRef.current.contact);
      pressTimersRef.current.contact = null;
    }
    if (pressTimersRef.current.release) {
      clearTimeout(pressTimersRef.current.release);
      pressTimersRef.current.release = null;
    }
  }, []);

  const clearPressed = useCallback(() => {
    clearPressTimers();
    if (activePressedKeyRef.current) {
      const prevKey = activePressedKeyRef.current;
      activePressedKeyRef.current = null;
      applyKeyPressVisual(prevKey, false);
    }
  }, [clearPressTimers, applyKeyPressVisual]);

  const syncStrokeImpulse = useCallback(
    (nextStroke) => {
      if (nextStroke) {
        const strokeKey = typeof nextStroke === 'string'
          ? nextStroke.toLowerCase()
          : String(nextStroke.key || '').toLowerCase();
        const strokeCode = typeof nextStroke === 'object' ? String(nextStroke.code || '') : '';
        const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const prev = lastStrokeDispatchRef.current;
        if (!strokeCode && prev.code && prev.key === strokeKey && nowPerf - prev.time < 2.5) {
          return;
        }
        lastStrokeDispatchRef.current = { key: strokeKey, code: strokeCode, time: nowPerf };
      }

      clearPressTimers();

      if (!isVisible) {
        clearPressed();
        hand3dBridgeRef.current?.triggerKeystroke(nextStroke);
        return;
      }

      const resolved = nextStroke
        ? resolveKeyToFinger(nextStroke, { spaceThumb: spaceThumbRef.current })
        : null;

      if (!resolved) {
        clearPressed();
        hand3dBridgeRef.current?.triggerKeystroke(nextStroke);
        return;
      }

      const keyId = resolved.keyId;
      hand3dBridgeRef.current?.triggerKeystroke(nextStroke);

      pressTimersRef.current.contact = setTimeout(() => {
        if (activePressedKeyRef.current && activePressedKeyRef.current !== keyId) {
          applyKeyPressVisual(activePressedKeyRef.current, false);
        }
        activePressedKeyRef.current = keyId;
        applyKeyPressVisual(keyId, true);
      }, 30);

      pressTimersRef.current.release = setTimeout(() => {
        if (activePressedKeyRef.current === keyId) {
          activePressedKeyRef.current = null;
          applyKeyPressVisual(keyId, false);
        }
      }, 90);
    },
    [isVisible, clearPressTimers, clearPressed, applyKeyPressVisual]
  );

  useLayoutEffect(() => {
    isVisibleRef.current = isVisible;
    spaceThumbRef.current = spaceThumb;
    syncTargetCharVisual(lastTargetCharRef.current ?? targetChar);
  }, [isVisible, handGuideVisible, spaceThumb, targetChar, syncTargetCharVisual]);

  const handleHandGuideBridge = useCallback((api) => {
    handGuideBridgeRef.current = api;
    if (api && hasSyncedTargetRef.current) {
      api.syncTarget(lastTargetCharRef.current);
    }
  }, []);

  const handleHand3dBridge = useCallback((api) => {
    hand3dBridgeRef.current = api;
  }, []);

  useLayoutEffect(() => {
    if (!onBridgeReady) return undefined;
    onBridgeReady({
      sync: (nextChar, nextStroke) => {
        syncTargetCharVisual(nextChar);
        if (nextStroke !== undefined) {
          syncStrokeImpulse(nextStroke);
        }
      },
      reset: () => {
        syncTargetCharVisual(null);
        clearPressed();
        hand3dBridgeRef.current?.reset();
      },
    });
    return () => {
      onBridgeReady(null);
    };
  }, [onBridgeReady, syncTargetCharVisual, syncStrokeImpulse, clearPressed]);

  // Declarative prop compatibility (e.g. HeroSection & tests)
  useEffect(() => {
    syncTargetCharVisual(targetChar);
  }, [targetChar, syncTargetCharVisual]);

  useEffect(() => {
    if (!isVisible) {
      clearPressed();
      return;
    }
    syncStrokeImpulse(lastKeystroke);
    return () => clearPressTimers();
  }, [lastKeystroke, isVisible, syncStrokeImpulse, clearPressed, clearPressTimers]);

  // If both keyboard and hand guide are disabled, render nothing
  if (!isVisible && !handGuideVisible) return null;

  return (
    <div
      ref={rootContainerRef}
      data-guide-surface="true"
      className="relative w-full min-w-0 max-w-[820px] mx-auto select-none"
      role="img"
      aria-label={`Virtual keyboard, target key: ${targetChar || 'none'}`}
    >
      <svg
        viewBox="0 0 900 350"
        className="w-full h-auto block overflow-visible"
      >
        <defs>
          {/* Target Key Authentic Dyed PBT Burgundy Cap (Physical Matte Texture, Strictly No RGB/Neon) */}
          <linearGradient id="targetKeyBurgundyGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#8A1828" />
            <stop offset="50%" stopColor="#701220" />
            <stop offset="100%" stopColor="#550A16" />
          </linearGradient>

          {/* CNC Aluminum Chassis Gradient (Silver-Grey Anodized Aluminum with Specular Edge) */}
          <linearGradient id="chassisAlumGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#C4CCD6" />
            <stop offset="12%" stopColor="#A8B2BF" />
            <stop offset="85%" stopColor="#87919E" />
            <stop offset="100%" stopColor="#6C7581" />
          </linearGradient>

          {/* Inner Recessed Switch Plate Cavity */}
          <linearGradient id="plateCavityGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#1A202C" />
            <stop offset="100%" stopColor="#0F131A" />
          </linearGradient>

          {/* Chalk White Keycap Top Dish Gradient (Matte Plastic with Directional Studio Highlight) */}
          <linearGradient id="chalkWhiteDishGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="40%" stopColor="#F8FAFC" />
            <stop offset="100%" stopColor="#EEF1F5" />
          </linearGradient>

          {/* Chalk White Keycap Skirt/Wall Gradient */}
          <linearGradient id="chalkWhiteSkirtGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#CBD1DC" />
            <stop offset="100%" stopColor="#B4BAC6" />
          </linearGradient>

          {/* Matte Obsidian Black Keycap Top Dish Gradient */}
          <linearGradient id="matteBlackDishGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#323742" />
            <stop offset="45%" stopColor="#21252E" />
            <stop offset="100%" stopColor="#161920" />
          </linearGradient>

          {/* Matte Obsidian Black Keycap Skirt/Wall Gradient */}
          <linearGradient id="matteBlackSkirtGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#1C2028" />
            <stop offset="100%" stopColor="#101318" />
          </linearGradient>
        </defs>

        {/* ── CNC ALUMINUM CHAMFERED CHASSIS (Matches Physical Reference, Zero Blur Filter Cost) ── */}
        {isVisible && (
          <g className="chassis-group">
            {/* Vector Soft Chassis Footprint Shadow (replaces full-SVG CSS drop-shadow blur) */}
            <path
              transform="translate(0, 10)"
              d="
                M 22 6
                L 878 6
                L 894 22
                L 894 262
                L 878 278
                L 22 278
                L 6 262
                L 6 22
                Z
              "
              fill="rgba(4, 7, 14, 0.42)"
            />

            {/* Outer Case with 45-Degree Chamfered Corners */}
            <path
              d="
                M 22 6
                L 878 6
                L 894 22
                L 894 262
                L 878 278
                L 22 278
                L 6 262
                L 6 22
                Z
              "
              fill="url(#chassisAlumGrad)"
              stroke="#CBD5E1"
              strokeWidth="1.2"
            />

            {/* Chamfered Bevel Highlight Lip */}
            <path
              d="
                M 23 8
                L 877 8
                L 892 23
                L 892 261
                L 877 276
                L 23 276
                L 8 261
                L 8 23
                Z
              "
              fill="none"
              stroke="rgba(255, 255, 255, 0.45)"
              strokeWidth="0.8"
            />

            {/* Recessed Switch Plate Cavity */}
            <path
              d="
                M 25 12
                L 875 12
                L 888 25
                L 888 259
                L 875 272
                L 25 272
                L 12 259
                L 12 25
                Z
              "
              fill="url(#plateCavityGrad)"
              stroke="#262F3D"
              strokeWidth="1"
            />

            {/* CNC Hardware Hex Bolts (Four Chamfered Corner Fasteners) */}
            {[
              { cx: 34, cy: 19 },
              { cx: 866, cy: 19 },
              { cx: 34, cy: 265 },
              { cx: 866, cy: 265 },
            ].map((bolt, bIdx) => (
              <g key={`bolt-${bIdx}`} opacity="0.60">
                <circle cx={bolt.cx} cy={bolt.cy} r="3.0" fill="#525E6F" stroke="#3A4350" strokeWidth="0.6" />
                <circle cx={bolt.cx} cy={bolt.cy} r="1.6" fill="#2E3744" />
                <circle cx={bolt.cx - 0.5} cy={bolt.cy - 0.5} r="0.7" fill="rgba(255,255,255,0.45)" />
              </g>
            ))}

            {/* Redragon K617 Fizz subtle CNC aluminum engraving */}
            <text
              x="866"
              y="288"
              textAnchor="end"
              fill="#64748B"
              fontSize="7.5"
              fontFamily="Inter, ui-monospace, monospace"
              fontWeight="700"
              letterSpacing="0.10em"
              opacity="0.70"
            >
              K617 FIZZ • 60% MECHANICAL
            </text>
          </g>
        )}

        {/* ── KEYBOARD-OFF SILHOUETTE (When Hands ON but Keyboard OFF) ── */}
        {!isVisible && handGuideVisible && (
          <path
            d="
              M 22 6
              L 878 6
              L 894 22
              L 894 262
              L 878 278
              L 22 278
              L 6 262
              L 6 22
              Z
            "
            fill="rgba(10, 14, 22, 0.45)"
            stroke="rgba(255, 23, 68, 0.20)"
            strokeWidth="1"
            strokeDasharray="4 4"
          />
        )}

        {/* ── 61-KEY MECHANICAL KEYCAPS (46 Chalk White + 15 Obsidian Black) ── */}
        {isVisible &&
          CALIBRATED_KEYS.map((k) => {
            const isTarget = k.id === initialTargetState.targetKeyId;
            const isShiftActive =
              (k.id === 'shift-left' || k.id === 'shift-right') && initialTargetState.needsShift;
            const isHighlighted = isTarget || isShiftActive;
            const c = getKeyVisualColors(k, isHighlighted);

            return (
              <g
                key={k.id}
                ref={(el) => {
                  if (el) keyGroupRefs.current[k.id] = el;
                  else delete keyGroupRefs.current[k.id];
                }}
                data-key-group="true"
                className="select-none"
                style={{
                  transform: 'translate3d(0, 0px, 0)',
                }}
              >
                {/* Crisp Lightweight Vector Contact Shadow (Zero SVG feDropShadow Blur Cost) */}
                <rect
                  x={k.x + 0.5}
                  y={k.y + 4.2}
                  width={k.w - 1}
                  height={k.h}
                  rx="4.5"
                  ry="4.5"
                  fill="rgba(4, 7, 13, 0.48)"
                />

                {/* 3D Extruded Keycap Skirt (Side Walls) */}
                <rect
                  ref={(el) => {
                    if (el) keySkirtRefs.current[k.id] = el;
                    else delete keySkirtRefs.current[k.id];
                  }}
                  x={k.x}
                  y={k.y + 2.5}
                  width={k.w}
                  height={k.h}
                  rx="4.5"
                  ry="4.5"
                  fill={c.skirtFill}
                />

                {/* 3D Cradled Keycap Top Dish (Typing Surface) */}
                <rect
                  ref={(el) => {
                    if (el) keyDishRefs.current[k.id] = el;
                    else delete keyDishRefs.current[k.id];
                  }}
                  x={k.x + 1.2}
                  y={k.y + 0.8}
                  width={k.w - 2.4}
                  height={k.h - 4.2}
                  rx="3.5"
                  ry="3.5"
                  fill={c.dishFill}
                  stroke={c.dishStroke}
                  strokeWidth={c.strokeWidth}
                />

                {/* Specular edge highlight along top rim catching ambient studio light */}
                <line
                  ref={(el) => {
                    if (el) keyRimRefs.current[k.id] = el;
                    else delete keyRimRefs.current[k.id];
                  }}
                  x1={k.x + 4.5}
                  y1={k.y + 1.8}
                  x2={k.x + k.w - 4.5}
                  y2={k.y + 1.8}
                  stroke={c.rimStroke}
                  strokeWidth="0.8"
                  strokeLinecap="round"
                />

                {/* ── KEYCAP LEGENDS (Exact Match to Physical Reference) ── */}
                {k.top && k.bot ? (
                  <g textAnchor="middle" className="select-none pointer-events-none">
                    <text
                      ref={(el) => {
                        if (el) keyTopTextRefs.current[k.id] = el;
                        else delete keyTopTextRefs.current[k.id];
                      }}
                      x={k.cx}
                      y={k.y + 15}
                      fill={c.secondaryColor}
                      fontSize="10"
                      fontFamily="Inter, ui-monospace, monospace"
                      fontWeight="700"
                    >
                      {k.top}
                    </text>

                    <text
                      ref={(el) => {
                        if (el) keyBotTextRefs.current[k.id] = el;
                        else delete keyBotTextRefs.current[k.id];
                      }}
                      x={k.cx}
                      y={k.y + 30}
                      fill={c.textColor}
                      fontSize="13"
                      fontFamily="Inter, ui-monospace, monospace"
                      fontWeight={c.fontWeight}
                    >
                      {k.bot}
                    </text>
                  </g>
                ) : k.id === 'space' ? (
                  <g className="select-none pointer-events-none">
                    <line
                      ref={(el) => {
                        if (el) keySpaceLineRefs.current[k.id] = el;
                        else delete keySpaceLineRefs.current[k.id];
                      }}
                      x1={k.cx - 24}
                      y1={k.cy + 1}
                      x2={k.cx + 24}
                      y2={k.cy + 1}
                      stroke={c.spaceStroke}
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                  </g>
                ) : (
                  <g textAnchor="middle" className="select-none pointer-events-none">
                    <text
                      ref={(el) => {
                        if (el) keySingleTextRefs.current[k.id] = el;
                        else delete keySingleTextRefs.current[k.id];
                      }}
                      x={k.cx}
                      y={k.cy + (k.isSpecial ? 4 : 5)}
                      fill={c.textColor}
                      fontSize={k.u >= 2.0 ? '12' : k.isSpecial ? '11.5' : '14'}
                      fontFamily="Inter, ui-monospace, monospace"
                      fontWeight={c.fontWeight}
                    >
                      {k.label || k.id.toUpperCase()}
                    </text>
                  </g>
                )}

                {/* Tactile Homing Bars on 'F' and 'J' Keycaps (Physical 3D Molded Relief) */}
                {k.hasBump && (
                  <g>
                    <rect
                      ref={(el) => {
                        if (el) keyBumpDarkRefs.current[k.id] = el;
                        else delete keyBumpDarkRefs.current[k.id];
                      }}
                      x={k.cx - 7}
                      y={k.y + k.h - 8.0}
                      width="14"
                      height="2.2"
                      rx="1.1"
                      fill={c.bumpDarkFill}
                    />
                    <rect
                      ref={(el) => {
                        if (el) keyBumpLightRefs.current[k.id] = el;
                        else delete keyBumpLightRefs.current[k.id];
                      }}
                      x={k.cx - 7}
                      y={k.y + k.h - 8.8}
                      width="14"
                      height="2.0"
                      rx="1.0"
                      fill={c.bumpLightFill}
                    />
                  </g>
                )}
              </g>
            );
          })}

        {/* Any injected children */}
        {children}
      </svg>

      {/* ── ACTIVE FINGERTIP ILLUMINATION LAYER (UNDERNEATH 3D HAND) ── */}
      {handGuideVisible && (
        <div className="absolute inset-0 w-full h-full pointer-events-none select-none z-0">
          <svg
            viewBox="0 0 900 350"
            className="w-full h-auto block overflow-visible"
          >
            <HandGuide
              targetChar={targetChar}
              isVisible={handGuideVisible}
              hideHandsImage={true}
              onBridgeReady={handleHandGuideBridge}
            />
          </svg>
        </div>
      )}

      {/* ── 3D ARTICULATED REALISTIC HUMAN HAND RIG ─────────────────── */}
      {handGuideVisible && (
        <Suspense fallback={null}>
          <Hand3DGuide
            _targetChar={targetChar}
            lastKeystroke={lastKeystroke}
            isVisible={handGuideVisible}
            spaceThumb={spaceThumb}
            onBridgeReady={handleHand3dBridge}
          />
        </Suspense>
      )}
    </div>
  );
});

export default KeyboardGuide;
