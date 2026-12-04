import React, { useMemo, useRef, useEffect, useLayoutEffect, useCallback, useId, Suspense, lazy } from 'react';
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
import { subscribeToReducedMotionPreference } from '../../utils/reducedMotionPreference.js';

export { SHIFT_MAP, CALIBRATED_KEYS };

const KEY_PRESS_TRANSFORM = 'translate(0, 3.8)';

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

const DEFAULT_LIGHT_KEY_PALETTE = {
  caseTop: '#F6F4FD',
  caseDeck: '#ECE9FA',
  caseFrontTop: '#D6CFF2',
  caseFrontBottom: '#C0B7E8',
  caseStroke: '#D9D3F3',
  wellTop: '#CFC8EE',
  wellBottom: '#DDD7F5',
  wellStroke: '#BDB5E4',
  keyContactShadow: 'rgba(38, 30, 82, 0.22)',
  keyboardChassisShadow: 'rgba(38, 30, 82, 0.18)',
  skirtSideHighlight: 'rgba(255, 255, 255, 0.34)',
  skirtSideShade: 'rgba(36, 28, 84, 0.10)',
  keyLegendInk: '#2B2652',
  keyLegendSecondaryInk: '#544E7C',
  alphaDishTop: '#FFFFFF',
  alphaDishMid: '#FCFCFF',
  alphaDishBottom: '#F4F2FC',
  alphaDishStroke: '#DDD8F2',
  alphaSkirtTop: '#D7D1F1',
  alphaSkirtBottom: '#C1B8E8',
  modDishTop: '#F3F1FB',
  modDishMid: '#ECE9F8',
  modDishBottom: '#E3DFF4',
  modDishStroke: '#CFC9EC',
  modSkirtTop: '#C9C0EB',
  modSkirtBottom: '#B1A5DD',
  accentModDishTop: '#C6BEE7',
  accentModDishBottom: '#B0A6DA',
  accentModDishStroke: '#9A8ECE',
  accentModSkirtTop: '#968AC9',
  accentModSkirtBottom: '#8174BA',
  accentModInk: '#FFFFFF',
  targetDishTop: '#D6CEFA',
  targetDishBottom: '#C2B7F7',
  targetSkirt: '#9B8CEB',
  targetStroke: '#8474DE',
  targetInk: '#2B2652',
};

function getKeyVisualColors(k, isHighlighted, surfaceVariant = 'default', lightPalette = null, gradIds = null) {
  if (surfaceVariant === 'light-adaptive' && gradIds) {
    const pal = lightPalette || DEFAULT_LIGHT_KEY_PALETTE;
    if (isHighlighted) {
      return {
        skirtFill: pal.targetSkirt,
        dishFill: `url(#${gradIds.targetDish})`,
        dishStroke: pal.targetStroke,
        strokeWidth: '0.9',
        textColor: pal.targetInk,
        secondaryColor: pal.targetInk,
        rimStroke: 'rgba(255, 255, 255, 0.75)',
        fontWeight: '700',
        spaceStroke: pal.targetInk,
        bumpDarkFill: 'rgba(0,0,0,0.18)',
        bumpLightFill: pal.targetInk,
      };
    }
    const isRightAccent = k.id === 'backspace' || k.id === 'enter';
    if (isRightAccent) {
      return {
        skirtFill: `url(#${gradIds.accentModSkirt})`,
        dishFill: `url(#${gradIds.accentModDish})`,
        dishStroke: pal.accentModDishStroke,
        strokeWidth: '0.85',
        textColor: pal.accentModInk,
        secondaryColor: pal.accentModInk,
        rimStroke: 'rgba(255, 255, 255, 0.45)',
        fontWeight: '700',
        spaceStroke: pal.accentModInk,
        bumpDarkFill: 'rgba(0,0,0,0.16)',
        bumpLightFill: pal.accentModInk,
      };
    }
    if (k.color === 'black') {
      return {
        skirtFill: `url(#${gradIds.modSkirt})`,
        dishFill: `url(#${gradIds.modDish})`,
        dishStroke: pal.modDishStroke,
        strokeWidth: '0.85',
        textColor: pal.keyLegendInk,
        secondaryColor: pal.keyLegendSecondaryInk,
        rimStroke: 'rgba(255, 255, 255, 0.72)',
        fontWeight: '700',
        spaceStroke: pal.keyLegendSecondaryInk,
        bumpDarkFill: 'rgba(0,0,0,0.12)',
        bumpLightFill: pal.keyLegendSecondaryInk,
      };
    }
    return {
      skirtFill: `url(#${gradIds.alphaSkirt})`,
      dishFill: `url(#${gradIds.alphaDish})`,
      dishStroke: pal.alphaDishStroke,
      strokeWidth: '0.85',
      textColor: pal.keyLegendInk,
      secondaryColor: pal.keyLegendSecondaryInk,
      rimStroke: 'rgba(255, 255, 255, 0.92)',
      fontWeight: '700',
      spaceStroke: pal.alphaSkirtBottom,
      bumpDarkFill: 'rgba(0,0,0,0.12)',
      bumpLightFill: pal.keyLegendSecondaryInk,
    };
  }

  if (isHighlighted) {
    return {
      skirtFill: '#58101E',
      dishFill: 'url(#targetKeyBurgundyGrad)',
      dishStroke: '#7A1628',
      strokeWidth: '0.8',
      textColor: '#FFFFFF',
      secondaryColor: 'rgba(255, 255, 255, 0.95)',
      rimStroke: 'rgba(255, 255, 255, 0.70)',
      fontWeight: '700',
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
  reducedMotion = undefined,
  surfaceVariant = 'default',
  lightPalette = null,
  maxWidthClass = 'max-w-[820px]',
  children,
}) {
  // Scoped SVG gradient IDs for optional theme-adaptive light mechanical surface
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const isLightAdaptive = surfaceVariant === 'light-adaptive';
  const pal = lightPalette || DEFAULT_LIGHT_KEY_PALETTE;
  const gradIds = useMemo(
    () => ({
      caseDeck: `kgCaseDeck-${uid}`,
      caseFront: `kgCaseFront-${uid}`,
      wellBg: `kgWell-${uid}`,
      targetDish: `kgTarget-${uid}`,
      alphaDish: `kgAlphaDish-${uid}`,
      alphaSkirt: `kgAlphaSkirt-${uid}`,
      modDish: `kgModDish-${uid}`,
      modSkirt: `kgModSkirt-${uid}`,
      accentModDish: `kgAccModDish-${uid}`,
      accentModSkirt: `kgAccModSkirt-${uid}`,
    }),
    [uid]
  );

  // Ref-driven pressed keycap & target highlighting: eliminates 61-key SVG React commits per keystroke
  const rootContainerRef = useRef(null);
  const activePressedKeyRef = useRef(null);
  const keyGroupRefs = useRef({});
  const highlightedKeySetRef = useRef(null);
  const pressTimersRef = useRef({ contact: null, release: null });
  const pressGenerationRef = useRef(0);
  const effectiveReducedMotionRef = useRef(
    typeof reducedMotion === 'boolean' ? reducedMotion : false
  );
  const isVisibleRef = useRef(isVisible);
  const spaceThumbRef = useRef(spaceThumb);
  const handGuideBridgeRef = useRef(null);
  const hand3dBridgeRef = useRef(null);
  const lastTargetCharRef = useRef(targetChar);
  const prevTargetPropRef = useRef(Symbol('init-target'));
  const hasSyncedTargetRef = useRef(false);
  const lastSyncVisibleRef = useRef(isVisible);
  const lastStrokeDispatchRef = useRef({ key: null, code: '', time: 0 });

  const initialTargetState = useMemo(() => resolveTargetState(targetChar), [targetChar]);
  const initialHighlightedSet = useMemo(() => {
    const next = new Set();
    if (isVisible) {
      if (initialTargetState.targetKeyId) next.add(initialTargetState.targetKeyId);
      if (initialTargetState.needsShift) {
        next.add('shift-left');
        next.add('shift-right');
      }
    }
    return next;
  }, [initialTargetState, isVisible]);

  const applyKeyPressVisual = useCallback((keyId, pressed) => {
    const groupEl = keyGroupRefs.current[keyId];
    if (!groupEl) return;
    if (pressed) {
      if (groupEl.getAttribute('transform') !== KEY_PRESS_TRANSFORM) {
        groupEl.setAttribute('transform', KEY_PRESS_TRANSFORM);
      }
    } else if (
      typeof groupEl.hasAttribute === 'function'
        ? groupEl.hasAttribute('transform')
        : groupEl.getAttribute('transform') !== null
    ) {
      groupEl.removeAttribute('transform');
    }
  }, []);

  const applyKeyHighlightVisual = useCallback((keyId, highlighted) => {
    const groupEl = keyGroupRefs.current[keyId];
    if (!groupEl) return;
    if (groupEl.classList) {
      if (highlighted) {
        if (!groupEl.classList.contains('kg-key-target')) {
          groupEl.classList.add('kg-key-target');
        }
      } else if (groupEl.classList.contains('kg-key-target')) {
        groupEl.classList.remove('kg-key-target');
      }
    } else if (typeof groupEl.setAttribute === 'function') {
      const nextClass = highlighted ? 'select-none kg-key-target' : 'select-none';
      if (groupEl.getAttribute('class') !== nextClass) {
        groupEl.setAttribute('class', nextClass);
      }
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

      if (highlightedKeySetRef.current === null) {
        highlightedKeySetRef.current = new Set(initialHighlightedSet);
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
    [applyKeyHighlightVisual, initialHighlightedSet]
  );

  const clearPressTimers = useCallback(() => {
    pressGenerationRef.current += 1;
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

  useLayoutEffect(() => {
    if (typeof reducedMotion === 'boolean') {
      effectiveReducedMotionRef.current = reducedMotion;
      if (reducedMotion) {
        clearPressed();
      }
      return undefined;
    }

    return subscribeToReducedMotionPreference({
      onChange: (nextReduced) => {
        effectiveReducedMotionRef.current = Boolean(nextReduced);
        if (nextReduced) {
          clearPressed();
        }
      },
    });
  }, [reducedMotion, clearPressed]);

  const syncStrokeImpulse = useCallback(
    (nextStroke) => {
      if (nextStroke) {
        const strokeKey = typeof nextStroke === 'string'
          ? nextStroke.toLowerCase()
          : String(nextStroke.key || '').toLowerCase();
        const strokeCode = typeof nextStroke === 'object' ? String(nextStroke.code || '') : '';
        const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const prev = lastStrokeDispatchRef.current;
        const hasPartialCodePair = Boolean(strokeCode) !== Boolean(prev.code);
        if (hasPartialCodePair && prev.key === strokeKey && nowPerf - prev.time < 5) {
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

      if (effectiveReducedMotionRef.current) {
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
      const strokeGeneration = pressGenerationRef.current;
      hand3dBridgeRef.current?.triggerKeystroke(nextStroke);

      pressTimersRef.current.contact = setTimeout(() => {
        pressTimersRef.current.contact = null;
        if (
          pressGenerationRef.current !== strokeGeneration ||
          effectiveReducedMotionRef.current ||
          !isVisibleRef.current
        ) {
          return;
        }
        if (activePressedKeyRef.current && activePressedKeyRef.current !== keyId) {
          applyKeyPressVisual(activePressedKeyRef.current, false);
        }
        activePressedKeyRef.current = keyId;
        applyKeyPressVisual(keyId, true);
      }, 30);

      pressTimersRef.current.release = setTimeout(() => {
        pressTimersRef.current.release = null;
        if (
          pressGenerationRef.current !== strokeGeneration ||
          effectiveReducedMotionRef.current
        ) {
          return;
        }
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
    const propChanged = prevTargetPropRef.current !== targetChar;
    prevTargetPropRef.current = targetChar;
    const effectiveTarget = propChanged
      ? targetChar
      : (hasSyncedTargetRef.current ? lastTargetCharRef.current : targetChar);
    syncTargetCharVisual(effectiveTarget);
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
      data-surface-variant={surfaceVariant}
      className={`relative w-full min-w-0 ${maxWidthClass} mx-auto select-none`}
      role="img"
      aria-label={`Virtual keyboard, target key: ${targetChar || 'none'}`}
    >
      <svg
        viewBox="0 0 900 350"
        className="w-full h-auto block overflow-visible"
      >
        <defs>
          {isLightAdaptive ? (
            <>
              <linearGradient id={gradIds.caseDeck} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.caseTop || '#F6F4FD'} />
                <stop offset="100%" stopColor={pal.caseDeck || '#ECE9FA'} />
              </linearGradient>

              <linearGradient id={gradIds.caseFront} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.caseFrontTop || '#D6CFF2'} />
                <stop offset="100%" stopColor={pal.caseFrontBottom || '#C0B7E8'} />
              </linearGradient>

              <linearGradient id={gradIds.wellBg} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.wellTop} />
                <stop offset="100%" stopColor={pal.wellBottom} />
              </linearGradient>

              <linearGradient id={gradIds.targetDish} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.targetDishTop} />
                <stop offset="100%" stopColor={pal.targetDishBottom} />
              </linearGradient>

              <linearGradient id={gradIds.alphaDish} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.alphaDishTop} />
                <stop offset="55%" stopColor={pal.alphaDishMid} />
                <stop offset="100%" stopColor={pal.alphaDishBottom} />
              </linearGradient>

              <linearGradient id={gradIds.alphaSkirt} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.alphaSkirtTop} />
                <stop offset="100%" stopColor={pal.alphaSkirtBottom} />
              </linearGradient>

              <linearGradient id={gradIds.modDish} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.modDishTop} />
                <stop offset="55%" stopColor={pal.modDishMid} />
                <stop offset="100%" stopColor={pal.modDishBottom} />
              </linearGradient>

              <linearGradient id={gradIds.modSkirt} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.modSkirtTop} />
                <stop offset="100%" stopColor={pal.modSkirtBottom} />
              </linearGradient>

              <linearGradient id={gradIds.accentModDish} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.accentModDishTop} />
                <stop offset="100%" stopColor={pal.accentModDishBottom} />
              </linearGradient>

              <linearGradient id={gradIds.accentModSkirt} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={pal.accentModSkirtTop} />
                <stop offset="100%" stopColor={pal.accentModSkirtBottom} />
              </linearGradient>

              <style>{`
                .kg-key-target > .kg-skirt { fill: ${pal.targetSkirt}; }
                .kg-key-target > .kg-dish { fill: url(#${gradIds.targetDish}); stroke: ${pal.targetStroke}; }
                .kg-key-target > .kg-rim { stroke: rgba(255, 255, 255, 0.78); }
                .kg-key-target .kg-top-text { fill: ${pal.targetInk}; }
                .kg-key-target .kg-main-text { fill: ${pal.targetInk}; }
                .kg-key-target .kg-space-line { stroke: ${pal.targetInk}; }
                .kg-key-target .kg-bump-dark { fill: rgba(0, 0, 0, 0.22); }
                .kg-key-target .kg-bump-light { fill: ${pal.targetInk}; }
              `}</style>
            </>
          ) : (
            <>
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

              <style>{`
                .kg-key-target > .kg-skirt { fill: #58101E; }
                .kg-key-target > .kg-dish { fill: url(#targetKeyBurgundyGrad); stroke: #7A1628; }
                .kg-key-target > .kg-rim { stroke: rgba(255, 255, 255, 0.70); }
                .kg-key-target .kg-top-text { fill: rgba(255, 255, 255, 0.95); }
                .kg-key-target .kg-main-text { fill: #FFFFFF; }
                .kg-key-target .kg-space-line { stroke: #FFFFFF; }
                .kg-key-target .kg-bump-dark { fill: rgba(0, 0, 0, 0.30); }
                .kg-key-target .kg-bump-light { fill: #FFFFFF; }
              `}</style>
            </>
          )}
        </defs>

        {/* ── KEYBOARD CHASSIS OR FLUSH RECESSED KEYBOARD BAY ── */}
        {isVisible && isLightAdaptive && (
          <g className="chassis-group">
            {/* Subtle Outer Bevel Lip Seamlessly Meeting Platform Deck */}
            <rect
              x="2"
              y="3"
              width="896"
              height="279"
              rx="18"
              ry="18"
              fill={`url(#${gradIds.caseDeck})`}
              stroke="rgba(255, 255, 255, 0.75)"
              strokeWidth="1"
            />

            {/* Flush Recessed Switch Plate Cavity Carved Directly Into Platform */}
            <rect
              x="5"
              y="6"
              width="890"
              height="273"
              rx="16"
              ry="16"
              fill={`url(#${gradIds.wellBg})`}
              stroke={pal.wellStroke}
              strokeWidth="1.2"
            />

            {/* Soft Top & Side Interior Wall Shadow (Indicates Recessed Mount Depth) */}
            <path
              d="M 8 24 L 8 12 Q 8 7.5 20 7.5 L 880 7.5 Q 892 7.5 892 12 L 892 24"
              fill="none"
              stroke="rgba(24, 20, 62, 0.16)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />

            {/* Subtle Lower Inner Lip Highlight Transitioning Out to Front Bezel */}
            <path
              d="M 18 278 L 882 278"
              fill="none"
              stroke="rgba(255, 255, 255, 0.72)"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </g>
        )}

        {/* ── CNC ALUMINUM CHAMFERED CHASSIS (Default Workstation / Academy Surface) ── */}
        {isVisible && !isLightAdaptive && (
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
            fill={isLightAdaptive ? pal.wellBottom : 'rgba(10, 14, 22, 0.45)'}
            stroke={isLightAdaptive ? pal.wellStroke : 'rgba(255, 23, 68, 0.20)'}
            strokeWidth="1"
            strokeDasharray="4 4"
          />
        )}

        {/* ── 61-KEY MECHANICAL KEYCAPS ── */}
        {isVisible &&
          CALIBRATED_KEYS.map((k) => {
            const isHighlighted = initialHighlightedSet.has(k.id);
            const c = getKeyVisualColors(k, false, surfaceVariant, pal, gradIds);

            if (isLightAdaptive) {
              const dishX = k.x + 3.2;
              const dishY = k.y + 0.3;
              const dishW = k.w - 6.4;
              const dishH = k.h - 9.3;
              const dishCenterY = dishY + dishH / 2;
              const skirtX = k.x - 0.4;
              const skirtY = k.y + 1.0;
              const skirtW = k.w + 0.8;
              const skirtH = k.h + 2.8;

              return (
                <g
                  key={k.id}
                  ref={(el) => {
                    if (el) keyGroupRefs.current[k.id] = el;
                    else delete keyGroupRefs.current[k.id];
                  }}
                  data-key-group="true"
                  className={isHighlighted ? 'select-none kg-key-target' : 'select-none'}
                >
                  {/* Soft Physical Drop Shadow Below Keycap on Switch Plate */}
                  <rect
                    x={k.x + 0.8}
                    y={k.y + 4.8}
                    width={k.w}
                    height={k.h + 1.4}
                    rx="6.5"
                    ry="6.5"
                    fill={pal.keyContactShadow}
                  />

                  {/* Tall 3D Extruded Mechanical Keycap Skirt & Sidewalls */}
                  <rect
                    className="kg-skirt"
                    x={skirtX}
                    y={skirtY}
                    width={skirtW}
                    height={skirtH}
                    rx="6.5"
                    ry="6.5"
                    fill={c.skirtFill}
                  />

                  {/* Subtle Angled Left-Wall Specular & Right-Wall Shadow for Sculpted Profile */}
                  <path
                    d={`M ${skirtX + 1.5} ${skirtY + skirtH - 5} L ${dishX + 1} ${dishY + dishH - 2} L ${dishX + 1} ${dishY + 4} L ${skirtX + 1.5} ${skirtY + 5} Z`}
                    fill={pal.skirtSideHighlight || 'rgba(255, 255, 255, 0.34)'}
                  />
                  <path
                    d={`M ${skirtX + skirtW - 1.5} ${skirtY + skirtH - 5} L ${dishX + dishW - 1} ${dishY + dishH - 2} L ${dishX + dishW - 1} ${dishY + 4} L ${skirtX + skirtW - 1.5} ${skirtY + 5} Z`}
                    fill={pal.skirtSideShade || 'rgba(36, 28, 84, 0.10)'}
                  />

                  {/* Raised Sculpted Keycap Top Dish Surface */}
                  <rect
                    className="kg-dish"
                    x={dishX}
                    y={dishY}
                    width={dishW}
                    height={dishH}
                    rx="5.2"
                    ry="5.2"
                    fill={c.dishFill}
                    stroke={c.dishStroke}
                    strokeWidth={c.strokeWidth}
                  />

                  {/* Specular Top Rim & Lower Concave Cushion Highlight */}
                  <line
                    className="kg-rim"
                    x1={dishX + 3.5}
                    y1={dishY + 1.4}
                    x2={dishX + dishW - 3.5}
                    y2={dishY + 1.4}
                    stroke={c.rimStroke}
                    strokeWidth="0.9"
                    strokeLinecap="round"
                  />
                  <line
                    x1={dishX + 4}
                    y1={dishY + dishH - 1.8}
                    x2={dishX + dishW - 4}
                    y2={dishY + dishH - 1.8}
                    stroke="rgba(255, 255, 255, 0.52)"
                    strokeWidth="0.8"
                    strokeLinecap="round"
                  />

                  {/* Crisp Legends Centered cleanly on Raised Keycap Top */}
                  {k.top && k.bot ? (
                    <g textAnchor="middle" className="select-none pointer-events-none">
                      <text
                        className="kg-top-text"
                        x={k.cx}
                        y={dishY + 12.2}
                        fill={c.secondaryColor}
                        fontSize="9.2"
                        fontFamily="Inter, ui-monospace, monospace"
                        fontWeight="700"
                      >
                        {k.top}
                      </text>
                      <text
                        className="kg-main-text"
                        x={k.cx}
                        y={dishY + 26.8}
                        fill={c.textColor}
                        fontSize="12.2"
                        fontFamily="Inter, ui-monospace, monospace"
                        fontWeight={c.fontWeight}
                      >
                        {k.bot}
                      </text>
                    </g>
                  ) : k.id === 'space' ? (
                    <g className="select-none pointer-events-none">
                      <line
                        className="kg-space-line"
                        x1={k.cx - 24}
                        y1={dishCenterY}
                        x2={k.cx + 24}
                        y2={dishCenterY}
                        stroke={c.spaceStroke}
                        strokeWidth="1.2"
                        strokeLinecap="round"
                      />
                    </g>
                  ) : (
                    <g textAnchor="middle" className="select-none pointer-events-none">
                      <text
                        className="kg-main-text"
                        x={k.cx}
                        y={dishCenterY + (k.isSpecial ? 4 : 4.6)}
                        fill={c.textColor}
                        fontSize={k.u >= 2.0 ? '11.5' : k.isSpecial ? '10.8' : '13.2'}
                        fontFamily="Inter, ui-monospace, monospace"
                        fontWeight={c.fontWeight}
                      >
                        {k.label || k.id.toUpperCase()}
                      </text>
                    </g>
                  )}

                  {/* Tactile Homing Bars on 'F' and 'J' Raised Dishes */}
                  {k.hasBump && (
                    <g>
                      <rect
                        className="kg-bump-dark"
                        x={k.cx - 6.5}
                        y={dishY + dishH - 6.6}
                        width="13"
                        height="2.1"
                        rx="1.05"
                        fill={c.bumpDarkFill}
                      />
                      <rect
                        className="kg-bump-light"
                        x={k.cx - 6.5}
                        y={dishY + dishH - 7.3}
                        width="13"
                        height="1.9"
                        rx="0.95"
                        fill={c.bumpLightFill}
                      />
                    </g>
                  )}
                </g>
              );
            }

            return (
              <g
                key={k.id}
                ref={(el) => {
                  if (el) keyGroupRefs.current[k.id] = el;
                  else delete keyGroupRefs.current[k.id];
                }}
                data-key-group="true"
                className={isHighlighted ? 'select-none kg-key-target' : 'select-none'}
              >
                {/* Crisp Lightweight Vector Contact Shadow (Zero SVG feDropShadow Blur Cost) */}
                <rect
                  x={k.x + 0.5}
                  y={k.y + 4.2}
                  width={k.w - 1}
                  height={k.h}
                  rx="4.5"
                  ry="4.5"
                  fill={isLightAdaptive ? pal.keyContactShadow : 'rgba(4, 7, 13, 0.48)'}
                />

                {/* 3D Extruded Keycap Skirt (Side Walls) */}
                <rect
                  className="kg-skirt"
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
                  className="kg-dish"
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
                  className="kg-rim"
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
                      className="kg-top-text"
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
                      className="kg-main-text"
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
                      className="kg-space-line"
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
                      className="kg-main-text"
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
                      className="kg-bump-dark"
                      x={k.cx - 7}
                      y={k.y + k.h - 8.0}
                      width="14"
                      height="2.2"
                      rx="1.1"
                      fill={c.bumpDarkFill}
                    />
                    <rect
                      className="kg-bump-light"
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
            reducedMotion={reducedMotion}
            onBridgeReady={handleHand3dBridge}
          />
        </Suspense>
      )}
    </div>
  );
});

export default KeyboardGuide;
