import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import {
  createHandRigMesh,
  createHandAnimationController,
} from '../../utils/hand3dRig.js';

// Reference 60Hz target interval kept for Phase 4 baseline documentation; adaptive pacing uses this
// for ultra-high-refresh displays (>=170Hz) while never skipping frames on ~60Hz-75Hz displays.
export const HAND_FRAME_INTERVAL_MS = 16.0;
export const HAND_HIGH_REFRESH_CUTOFF_MS = 12.5;
export const HAND_ULTRA_HIGH_REFRESH_CUTOFF_MS = 5.5;
export const HAND_RAF_SAMPLE_MIN_MS = 2.0;
export const HAND_RAF_SAMPLE_MAX_MS = 45.0;
export const HAND_MIN_REDRAW_MS = 4.0;

export function createHandFramePacer() {
  return {
    rafPeriodMs: null,
    sampleCount: 0,
    lastRafTime: 0,
    lastRenderTime: 0,
    nextRenderDue: 0,
  };
}

export function resetHandFramePacer(pacer, { resetPeriod = false } = {}) {
  if (!pacer) return;
  pacer.lastRafTime = 0;
  pacer.lastRenderTime = 0;
  pacer.nextRenderDue = 0;
  if (resetPeriod) {
    pacer.rafPeriodMs = null;
    pacer.sampleCount = 0;
  }
}

/**
 * Determine whether the current animationFrame tick should render the 3D hand rig.
 * - Learns rolling rAF cadence while discarding invalid (<2ms) or idle/background (>45ms) gaps.
 * - Never drops vsyncs on ~60Hz-75Hz displays even under +/-2ms DWM timestamp jitter.
 * - Uses phase-preserving accumulator scheduling on high-refresh displays (>80Hz) so
 *   120Hz renders smoothly at ~60 FPS and 144Hz locks cleanly to a 1:2 divisor (~72 FPS)
 *   instead of quantizing down to ~48 FPS or resetting phase on skipped frames.
 */
export function stepHandFramePacing(pacer, frameNow) {
  if (!Number.isFinite(frameNow)) return true;

  const prevRaf = pacer.lastRafTime;
  pacer.lastRafTime = frameNow;

  if (prevRaf > 0) {
    const dt = frameNow - prevRaf;
    if (dt >= HAND_RAF_SAMPLE_MIN_MS && dt <= HAND_RAF_SAMPLE_MAX_MS) {
      pacer.rafPeriodMs = pacer.rafPeriodMs === null ? dt : (pacer.rafPeriodMs * 0.75 + dt * 0.25);
      pacer.sampleCount += 1;
    } else if (dt > HAND_RAF_SAMPLE_MAX_MS) {
      // Re-anchor phase cleanly after a long pause without losing learned display cadence
      pacer.lastRenderTime = 0;
      pacer.nextRenderDue = 0;
    }
  }

  // First tick of burst or after an idle gap renders immediately
  if (pacer.lastRenderTime === 0 || (frameNow - pacer.lastRenderTime) >= HAND_RAF_SAMPLE_MAX_MS) {
    pacer.lastRenderTime = frameNow;
    pacer.nextRenderDue = 0;
    return true;
  }

  const period = pacer.rafPeriodMs;
  const isHighRefresh = period !== null && pacer.sampleCount >= 1 && period < HAND_HIGH_REFRESH_CUTOFF_MS;

  if (!isHighRefresh) {
    // 60Hz-75Hz display: render every vsync (guard only against sub-4ms spurious double callbacks)
    if (frameNow - pacer.lastRenderTime < HAND_MIN_REDRAW_MS) {
      return false;
    }
    pacer.lastRenderTime = frameNow;
    pacer.nextRenderDue = 0;
    return true;
  }

  // High-refresh display: lock to an integer vsync divisor (~60 FPS on 120Hz/240Hz, ~72 FPS on 144Hz)
  // using the midpoint between (divisor - 1) and divisor vsync periods so normal jitter never skips
  // a target frame or emits back-to-back renders, and never resetting lastRenderTime on skipped ticks.
  const vsyncDivisor = period < HAND_ULTRA_HIGH_REFRESH_CUTOFF_MS
    ? Math.max(2, Math.round(HAND_FRAME_INTERVAL_MS / period))
    : 2;
  const thresholdMs = (vsyncDivisor - 0.45) * period;

  if (frameNow - pacer.lastRenderTime < thresholdMs) {
    return false;
  }

  pacer.lastRenderTime = frameNow;
  pacer.nextRenderDue = frameNow + period * vsyncDivisor;
  return true;
}

let cachedHandReducedMotionMedia = null;
let cachedHandReducedMotionMatch = null;

function isReducedMotionPreferred() {
  if (typeof window !== 'undefined' && window.matchMedia) {
    if (!cachedHandReducedMotionMedia) {
      cachedHandReducedMotionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
      cachedHandReducedMotionMatch = Boolean(cachedHandReducedMotionMedia.matches);
      const handleRmChange = (e) => {
        cachedHandReducedMotionMatch = Boolean(e.matches);
      };
      if (typeof cachedHandReducedMotionMedia.addEventListener === 'function') {
        cachedHandReducedMotionMedia.addEventListener('change', handleRmChange);
      } else if (typeof cachedHandReducedMotionMedia.addListener === 'function') {
        cachedHandReducedMotionMedia.addListener(handleRmChange);
      }
    }
    if (cachedHandReducedMotionMatch) {
      return true;
    }
  }
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('keyflow_reduced_motion') === 'true';
  } catch {
    return false;
  }
}

export const HAND_TEXTURE_URL = '/realistic_hands_both.png';
export const HAND_TEXTURE_IDLE_EVICT_MS = 60000;
export const HAND_STARTUP_INITIAL_DELAY_MS = 64;
export const HAND_STARTUP_IDLE_TIMEOUT_MS = 180;
export const HAND_STARTUP_TYPING_QUIET_MS = 160;
export const HAND_STARTUP_MAX_DEFERRAL_MS = 3200;

function createAbortError() {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function closeSourceIfBitmap(source, isBitmap) {
  if (isBitmap && source && typeof source.close === 'function') {
    try {
      source.close();
    } catch {
      // Ignore already-closed bitmap errors
    }
  }
}

function isDecodedSourceUsable(source, isBitmap) {
  if (!source) return false;
  if (isBitmap) {
    // Closed ImageBitmap instances report width === 0 && height === 0 per HTML spec
    return Number(source.width || 0) > 0 && Number(source.height || 0) > 0;
  }
  return Boolean(source.complete === undefined || (source.naturalWidth ?? source.width ?? 1) > 0);
}

/**
 * Fallback decoder for environments lacking createImageBitmap():
 * fetches or reads from Blob URL and awaits img.decode() before GPU upload.
 */
async function decodeWithImageFallback(blob, url, signal, hooks = {}) {
  const ImageCtor = hooks.Image || (typeof Image !== 'undefined' ? Image : null);
  const urlApi = hooks.URL || (typeof URL !== 'undefined' ? URL : null);
  if (!ImageCtor) {
    throw new Error('Image constructor is unavailable');
  }
  if (signal?.aborted) {
    throw createAbortError();
  }

  let objectUrl = null;
  const img = new ImageCtor();
  img.decoding = 'async';

  const cleanupUrl = () => {
    if (objectUrl && urlApi && typeof urlApi.revokeObjectURL === 'function') {
      try {
        urlApi.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors
      }
      objectUrl = null;
    }
  };

  try {
    if (blob && urlApi && typeof urlApi.createObjectURL === 'function') {
      objectUrl = urlApi.createObjectURL(blob);
    }
    const srcUrl = objectUrl || url;

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
        fn(val);
      };
      const onAbort = () => {
        try {
          img.src = '';
        } catch {
          // Ignore image abort errors
        }
        finish(reject, createAbortError());
      };

      if (signal && typeof signal.addEventListener === 'function') {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      img.onload = () => finish(resolve);
      img.onerror = () => finish(reject, new Error('Failed to load fallback hand texture image'));
      img.src = srcUrl;

      if (typeof img.decode === 'function') {
        img.decode().then(
          () => finish(resolve),
          () => {
            // Let onload/onerror settle if decode fails synchronously before load finishes
            if (img.complete && !(img.naturalWidth > 0)) {
              finish(reject, new Error('Failed to decode fallback hand texture image'));
            }
          }
        );
      }
    });

    if (signal?.aborted) {
      throw createAbortError();
    }
    return { source: img, isBitmap: false };
  } finally {
    cleanupUrl();
  }
}

async function fetchAndDecodeHandSource(url, signal, hooks = {}) {
  const fetchFn = hooks.fetch || (typeof fetch !== 'undefined' ? fetch : null);
  const hasCreateImageBitmap = Object.prototype.hasOwnProperty.call(hooks, 'createImageBitmap')
    ? Boolean(hooks.createImageBitmap)
    : typeof createImageBitmap === 'function';
  const createBitmapFn = hasCreateImageBitmap
    ? (hooks.createImageBitmap || createImageBitmap)
    : null;

  if (signal?.aborted) {
    throw createAbortError();
  }
  if (typeof fetchFn !== 'function') {
    return decodeWithImageFallback(null, url, signal, hooks);
  }

  const response = await fetchFn(url, { signal });
  if (!response || !response.ok) {
    throw new Error(`Failed to fetch hand texture (${response?.status ?? 'network error'})`);
  }
  if (signal?.aborted) {
    throw createAbortError();
  }

  const blob = await response.blob();
  if (signal?.aborted) {
    throw createAbortError();
  }

  if (typeof createBitmapFn === 'function') {
    const bitmap = await createBitmapFn(blob, {
      imageOrientation: 'flipY',
      premultiplyAlpha: 'none',
    });
    if (signal?.aborted) {
      closeSourceIfBitmap(bitmap, true);
      throw createAbortError();
    }
    return { source: bitmap, isBitmap: true };
  }

  return decodeWithImageFallback(blob, url, signal, hooks);
}

// Single-entry module-scoped source cache (bounded strictly to 1 decoded asset = ~4.17MB max).
// Source ownership (ImageBitmap/HTMLImageElement) is separated from per-renderer THREE.Texture instances.
const handTextureSourceCache = {
  url: null,
  status: 'idle', // 'idle' | 'loading' | 'ready'
  source: null,
  isBitmap: false,
  refCount: 0,
  waiters: new Set(),
  abortController: null,
  idleTimerId: null,
};

function clearIdleEvictTimer() {
  if (handTextureSourceCache.idleTimerId !== null) {
    clearTimeout(handTextureSourceCache.idleTimerId);
    handTextureSourceCache.idleTimerId = null;
  }
}

function scheduleIdleEviction() {
  clearIdleEvictTimer();
  if (handTextureSourceCache.refCount > 0 || handTextureSourceCache.status !== 'ready') {
    return;
  }
  const timer = setTimeout(() => {
    handTextureSourceCache.idleTimerId = null;
    if (handTextureSourceCache.refCount === 0 && handTextureSourceCache.status === 'ready') {
      closeSourceIfBitmap(handTextureSourceCache.source, handTextureSourceCache.isBitmap);
      handTextureSourceCache.url = null;
      handTextureSourceCache.status = 'idle';
      handTextureSourceCache.source = null;
      handTextureSourceCache.isBitmap = false;
    }
  }, HAND_TEXTURE_IDLE_EVICT_MS);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  handTextureSourceCache.idleTimerId = timer;
}

function evictCachedSourceIfUnused() {
  clearIdleEvictTimer();
  if (handTextureSourceCache.refCount === 0) {
    closeSourceIfBitmap(handTextureSourceCache.source, handTextureSourceCache.isBitmap);
    handTextureSourceCache.url = null;
    handTextureSourceCache.status = 'idle';
    handTextureSourceCache.source = null;
    handTextureSourceCache.isBitmap = false;
  }
}

function createSourceLease(entryUrl, entrySource, entryIsBitmap) {
  let released = false;
  return {
    source: entrySource,
    isBitmap: entryIsBitmap,
    release: () => {
      if (released) return;
      released = true;
      if (
        handTextureSourceCache.source === entrySource &&
        handTextureSourceCache.url === entryUrl
      ) {
        handTextureSourceCache.refCount = Math.max(0, handTextureSourceCache.refCount - 1);
        if (handTextureSourceCache.refCount === 0) {
          scheduleIdleEviction();
        }
      } else {
        // Entry was superseded/evicted while this consumer held a detached lease
        closeSourceIfBitmap(entrySource, entryIsBitmap);
      }
    },
  };
}

/**
 * Acquires a reference-counted decoded hand image source (ImageBitmap when supported).
 * Deduplicates concurrent requests (StrictMode / rapid toggles), aborts orphaned fetches,
 * closes orphaned late ImageBitmaps, and avoids closing active shared bitmaps.
 */
export function acquireHandTextureSource(url = HAND_TEXTURE_URL, options = {}) {
  const { signal, ...hooks } = options;
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  clearIdleEvictTimer();

  if (
    handTextureSourceCache.url === url &&
    handTextureSourceCache.status === 'ready' &&
    isDecodedSourceUsable(handTextureSourceCache.source, handTextureSourceCache.isBitmap)
  ) {
    handTextureSourceCache.refCount += 1;
    return Promise.resolve(
      createSourceLease(
        url,
        handTextureSourceCache.source,
        handTextureSourceCache.isBitmap
      )
    );
  }

  // Drop stale/closed source or previous URL if unused (bounded to 1 entry)
  if (handTextureSourceCache.status === 'ready') {
    if (
      handTextureSourceCache.url !== url ||
      !isDecodedSourceUsable(handTextureSourceCache.source, handTextureSourceCache.isBitmap)
    ) {
      if (handTextureSourceCache.refCount === 0) {
        evictCachedSourceIfUnused();
      } else {
        // Old consumer keeps its detached lease responsible for closing once released
        handTextureSourceCache.url = null;
        handTextureSourceCache.status = 'idle';
        handTextureSourceCache.source = null;
        handTextureSourceCache.isBitmap = false;
        handTextureSourceCache.refCount = 0;
      }
    }
  }

  return new Promise((resolve, reject) => {
    const waiter = {
      settled: false,
      signal,
      resolve,
      reject,
      cleanupAbort: null,
    };

    const detachAbort = () => {
      if (waiter.cleanupAbort) {
        waiter.cleanupAbort();
        waiter.cleanupAbort = null;
      }
    };

    const onCallerAbort = () => {
      if (waiter.settled) return;
      waiter.settled = true;
      detachAbort();
      handTextureSourceCache.waiters.delete(waiter);

      if (
        handTextureSourceCache.waiters.size === 0 &&
        handTextureSourceCache.status === 'loading'
      ) {
        const ac = handTextureSourceCache.abortController;
        handTextureSourceCache.abortController = null;
        handTextureSourceCache.status = 'idle';
        handTextureSourceCache.url = null;
        try {
          ac?.abort();
        } catch {
          // Ignore abort errors
        }
      }
      reject(createAbortError());
    };

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onCallerAbort, { once: true });
      waiter.cleanupAbort = () => signal.removeEventListener('abort', onCallerAbort);
    }

    if (
      handTextureSourceCache.status === 'loading' &&
      handTextureSourceCache.url === url
    ) {
      handTextureSourceCache.waiters.add(waiter);
      return;
    }

    // Abort superseded loading URL if any
    if (handTextureSourceCache.status === 'loading' && handTextureSourceCache.abortController) {
      const prevWaiters = Array.from(handTextureSourceCache.waiters);
      handTextureSourceCache.waiters.clear();
      const prevAc = handTextureSourceCache.abortController;
      handTextureSourceCache.abortController = null;
      try {
        prevAc.abort();
      } catch {
        // Ignore abort errors
      }
      for (const pw of prevWaiters) {
        if (!pw.settled) {
          pw.settled = true;
          pw.cleanupAbort?.();
          pw.reject(createAbortError());
        }
      }
    }

    const abortController = new AbortController();
    handTextureSourceCache.url = url;
    handTextureSourceCache.status = 'loading';
    handTextureSourceCache.abortController = abortController;
    handTextureSourceCache.waiters.add(waiter);

    fetchAndDecodeHandSource(url, abortController.signal, hooks).then(
      ({ source, isBitmap }) => {
        const isStillActiveLoad =
          handTextureSourceCache.abortController === abortController &&
          handTextureSourceCache.status === 'loading';

        if (!isStillActiveLoad) {
          // Superseded/aborted load finished late: do not touch active waiters of any newer load
          closeSourceIfBitmap(source, isBitmap);
          return;
        }

        const activeWaiters = Array.from(handTextureSourceCache.waiters).filter(
          (w) => !w.settled && !w.signal?.aborted
        );
        handTextureSourceCache.waiters.clear();
        handTextureSourceCache.abortController = null;

        if (activeWaiters.length === 0) {
          // Late completion after all consumers unmounted/disposed: close bitmap immediately
          closeSourceIfBitmap(source, isBitmap);
          handTextureSourceCache.status = 'idle';
          handTextureSourceCache.url = null;
          return;
        }

        handTextureSourceCache.status = 'ready';
        handTextureSourceCache.source = source;
        handTextureSourceCache.isBitmap = isBitmap;
        handTextureSourceCache.refCount = 0;

        for (const w of activeWaiters) {
          w.settled = true;
          w.cleanupAbort?.();
          handTextureSourceCache.refCount += 1;
          w.resolve(createSourceLease(url, source, isBitmap));
        }
      },
      (err) => {
        if (handTextureSourceCache.abortController !== abortController) {
          return;
        }
        const currentWaiters = Array.from(handTextureSourceCache.waiters);
        handTextureSourceCache.waiters.clear();
        handTextureSourceCache.abortController = null;
        handTextureSourceCache.status = 'idle';
        handTextureSourceCache.url = null;
        for (const w of currentWaiters) {
          if (!w.settled) {
            w.settled = true;
            w.cleanupAbort?.();
            w.reject(w.signal?.aborted ? createAbortError() : err);
          }
        }
      }
    );
  });
}

export function getHandTextureCacheStats() {
  return {
    url: handTextureSourceCache.url,
    status: handTextureSourceCache.status,
    hasSource: Boolean(handTextureSourceCache.source),
    isBitmap: handTextureSourceCache.isBitmap,
    refCount: handTextureSourceCache.refCount,
    waiterCount: handTextureSourceCache.waiters.size,
  };
}

export function releaseIdleHandTextureCache() {
  evictCachedSourceIfUnused();
}

export function clearHandTextureCacheForTests() {
  clearIdleEvictTimer();
  const prevAc = handTextureSourceCache.abortController;
  handTextureSourceCache.abortController = null;
  handTextureSourceCache.waiters.clear();
  try {
    prevAc?.abort();
  } catch {
    // Ignore abort errors
  }
  closeSourceIfBitmap(handTextureSourceCache.source, handTextureSourceCache.isBitmap);
  handTextureSourceCache.url = null;
  handTextureSourceCache.status = 'idle';
  handTextureSourceCache.source = null;
  handTextureSourceCache.isBitmap = false;
  handTextureSourceCache.refCount = 0;
}

/**
 * Hand3DGuide — Interactive WebGL 3D Articulated Human Hand Guidance for KEYFLOW.
 *
 * Implements real-time 3D skeletal articulation (32 bones) with natural touch-typing
 * downstroke, key reach, and damped harmonic recovery synchronized with user keystrokes.
 *
 * Features:
 * - High-fidelity texture mapping preserving authentic skin pores, fingernails, and red rim lighting
 * - Event-driven: only animates active fingers on typing, zero GPU waste when idling
 * - Damped harmonic spring physics for natural touch-typing kinematics
 * - Graceful fallback to static high-resolution asset if WebGL is unavailable
 * - Full memory cleanup on unmount or toggle off
 */
export const Hand3DGuide = React.memo(function Hand3DGuide({
  _targetChar,
  lastKeystroke,
  isVisible = true,
  spaceThumb = 'right-thumb',
  onBridgeReady = null,
  reducedMotion = undefined,
}) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const [webGLFailed, setWebGLFailed] = useState(false);

  // Controller and scene refs
  const controllerRef = useRef(null);
  const sceneRef = useRef(null);
  const rendererRef = useRef(null);
  const cameraRef = useRef(null);
  const animFrameRef = useRef(null);
  const isLoopRunningRef = useRef(false);
  const isContextLostRef = useRef(false);
  const hadActiveOnContextLossRef = useRef(false);
  const framePacerRef = useRef(createHandFramePacer());
  const spaceThumbRef = useRef(spaceThumb);
  const reducedMotionPropRef = useRef(reducedMotion);
  const lastSizeRef = useRef({ width: 0, height: 0 });
  const lastTypingActivityRef = useRef(0);
  const isTextureReadyRef = useRef(false);

  // Initialize Three.js WebGL Scene via staged typing-aware idle scheduling + off-thread decode
  useEffect(() => {
    if (!isVisible || webGLFailed) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    let isDisposed = false;
    let teardownScene = null;
    let startupTimerId = null;
    let startupIdleId = null;
    let stageIndex = 0; // 0 = renderer/scene pending, 1 = rig pending, 2 = rig ready
    let hasStartedFetch = false;
    let isTextureAttached = false;
    let isCompileInFlight = false;
    let textureLease = null;
    const fetchAbortController = new AbortController();
    const mountStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    isTextureReadyRef.current = false;

    let renderer = null;
    let scene = null;
    let camera = null;
    let handMesh = null;
    let skeleton = null;
    let animController = null;
    let resizeObserver = null;
    let handleContextLost = null;
    let handleContextRestored = null;
    let handleVisibilityChange = null;
    let stopLoop = () => {};
    let renderCurrentScene = () => false;
    let startLoopIfNeeded = () => {};

    const cancelScheduledStartup = () => {
      if (startupTimerId !== null) {
        clearTimeout(startupTimerId);
        startupTimerId = null;
      }
      if (
        startupIdleId !== null &&
        typeof window !== 'undefined' &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        try {
          window.cancelIdleCallback(startupIdleId);
        } catch {
          // Ignore cancelIdleCallback errors
        }
        startupIdleId = null;
      }
    };

    const getNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    const getTypingQuietDeferralMs = () => {
      const now = getNow();
      const lastTyped = lastTypingActivityRef.current;
      if (!lastTyped) return 0;
      const sinceTyping = now - lastTyped;
      if (sinceTyping < 0 || sinceTyping >= HAND_STARTUP_TYPING_QUIET_MS) return 0;
      if (now - mountStartMs >= HAND_STARTUP_MAX_DEFERRAL_MS) return 0;
      return Math.max(24, Math.ceil(HAND_STARTUP_TYPING_QUIET_MS - sinceTyping));
    };

    const runStageRendererAndScene = () => {
      try {
        renderer = new THREE.WebGLRenderer({
          canvas,
          alpha: true,
          antialias: true,
          powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.debug.checkShaderErrors = !(typeof import.meta !== 'undefined' && import.meta.env?.PROD);
        rendererRef.current = renderer;
      } catch {
        isDisposed = true;
        cancelScheduledStartup();
        fetchAbortController.abort();
        if (textureLease) {
          textureLease.release();
          textureLease = null;
        }
        setWebGLFailed(true);
        return;
      }

      startTextureAcquisition();

      isContextLostRef.current = false;
      hadActiveOnContextLossRef.current = false;
      resetHandFramePacer(framePacerRef.current, { resetPeriod: true });

      stopLoop = () => {
        if (animFrameRef.current) {
          cancelAnimationFrame(animFrameRef.current);
          animFrameRef.current = null;
        }
        isLoopRunningRef.current = false;
      };

      renderCurrentScene = () => {
        const currentRenderer = rendererRef.current;
        const currentScene = sceneRef.current;
        const currentCamera = cameraRef.current;
        if (
          isDisposed ||
          !isTextureReadyRef.current ||
          isContextLostRef.current ||
          document.hidden ||
          !currentRenderer ||
          !currentScene ||
          !currentCamera
        ) {
          return false;
        }
        if (currentRenderer.getContext?.()?.isContextLost?.()) {
          isContextLostRef.current = true;
          stopLoop();
          return false;
        }
        currentRenderer.render(currentScene, currentCamera);
        return true;
      };

      startLoopIfNeeded = () => {
        if (
          isDisposed ||
          !isTextureReadyRef.current ||
          isContextLostRef.current ||
          isLoopRunningRef.current ||
          document.hidden
        ) {
          return;
        }
        isLoopRunningRef.current = true;
        resetHandFramePacer(framePacerRef.current, { resetPeriod: false });

        function loop(frameNow = performance.now()) {
          const ctrl = controllerRef.current;
          if (
            isDisposed ||
            !isTextureReadyRef.current ||
            isContextLostRef.current ||
            document.hidden ||
            !ctrl ||
            !rendererRef.current ||
            !sceneRef.current ||
            !cameraRef.current
          ) {
            isLoopRunningRef.current = false;
            animFrameRef.current = null;
            return;
          }

          if (!stepHandFramePacing(framePacerRef.current, frameNow)) {
            animFrameRef.current = requestAnimationFrame(loop);
            return;
          }

          const isStillAnimating = ctrl.update(frameNow);
          if (!renderCurrentScene()) {
            isLoopRunningRef.current = false;
            animFrameRef.current = null;
            return;
          }

          if (isStillAnimating) {
            animFrameRef.current = requestAnimationFrame(loop);
          } else {
            isLoopRunningRef.current = false;
            animFrameRef.current = null;
          }
        }

        animFrameRef.current = requestAnimationFrame(loop);
      };

      handleContextLost = (event) => {
        event.preventDefault();
        isContextLostRef.current = true;
        hadActiveOnContextLossRef.current = Boolean(
          controllerRef.current && controllerRef.current.getActiveCount() > 0
        );
        stopLoop();
        resetHandFramePacer(framePacerRef.current, { resetPeriod: false });
      };

      handleContextRestored = () => {
        isContextLostRef.current = false;
        if (isDisposed || !rendererRef.current || !sceneRef.current || !cameraRef.current) {
          return;
        }

        const containerRect = containerRef.current?.getBoundingClientRect?.();
        if (containerRect && containerRect.width > 0 && containerRect.height > 0) {
          if (
            Math.abs(containerRect.width - lastSizeRef.current.width) >= 0.5 ||
            Math.abs(containerRect.height - lastSizeRef.current.height) >= 0.5
          ) {
            lastSizeRef.current = { width: containerRect.width, height: containerRect.height };
            rendererRef.current.setSize(containerRect.width, containerRect.height, false);
          }
        }

        resetHandFramePacer(framePacerRef.current, { resetPeriod: false });
        if (!isTextureReadyRef.current) {
          if (stageIndex >= 2 && textureLease && !isTextureAttached && !isCompileInFlight) {
            scheduleStartupCheck(0);
          }
          return;
        }

        const ctrl = controllerRef.current;
        const hasPendingWork = Boolean(
          ctrl && (ctrl.getActiveCount() > 0 || hadActiveOnContextLossRef.current)
        );
        hadActiveOnContextLossRef.current = false;

        if (hasPendingWork && !document.hidden) {
          startLoopIfNeeded();
        } else {
          renderCurrentScene();
        }
      };
      canvas.addEventListener('webglcontextlost', handleContextLost, false);
      canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

      // Camera matching 900x350 keyboard coordinates
      camera = new THREE.OrthographicCamera(-450, 450, 175, -175, 0.1, 2000);
      camera.position.set(0, 0, 500);
      camera.lookAt(0, 0, 0);
      cameraRef.current = camera;

      scene = new THREE.Scene();
      sceneRef.current = scene;

      // Clean studio lighting tailored for PBR human skin rendering (strictly NO RGB / NO NEON)
      const keyLight = new THREE.DirectionalLight(0xFFF6EE, 1.20);
      keyLight.position.set(70, 160, 320);
      scene.add(keyLight);

      const fillLight = new THREE.DirectionalLight(0xE2E8F0, 0.65);
      fillLight.position.set(-130, 80, 220);
      scene.add(fillLight);

      const rimLight = new THREE.DirectionalLight(0xF8FAFC, 0.35);
      rimLight.position.set(0, 260, 120);
      scene.add(rimLight);

      const ambientLight = new THREE.AmbientLight(0xF1F5F9, 0.75);
      scene.add(ambientLight);

      handleVisibilityChange = () => {
        if (document.hidden) {
          stopLoop();
          cancelScheduledStartup();
          resetHandFramePacer(framePacerRef.current, { resetPeriod: true });
        } else {
          resetHandFramePacer(framePacerRef.current, { resetPeriod: true });
          if (stageIndex < 2 || (!isTextureAttached && textureLease && !isCompileInFlight)) {
            scheduleStartupCheck(0);
          }
          if (!isContextLostRef.current && controllerRef.current && controllerRef.current.getActiveCount() > 0) {
            startLoopIfNeeded();
          }
        }
      };

      // Measure size cleanly before rig & texture render
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        lastSizeRef.current = { width: rect.width, height: rect.height };
        renderer.setSize(rect.width, rect.height, false);
      }

      rendererRef.current._startLoop = startLoopIfNeeded;
      rendererRef.current._renderStatic = renderCurrentScene;

      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (
            width > 0 &&
            height > 0 &&
            rendererRef.current &&
            !isContextLostRef.current &&
            (Math.abs(width - lastSizeRef.current.width) >= 0.5 ||
              Math.abs(height - lastSizeRef.current.height) >= 0.5)
          ) {
            lastSizeRef.current = { width, height };
            rendererRef.current.setSize(width, height, false);
            renderCurrentScene();
          }
        }
      });

      if (containerRef.current) {
        resizeObserver.observe(containerRef.current);
      }

      teardownScene = () => {
        if (handleContextLost) {
          canvas.removeEventListener('webglcontextlost', handleContextLost, false);
        }
        if (handleContextRestored) {
          canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
        }
        stopLoop();
        resizeObserver?.disconnect();
        isContextLostRef.current = false;
        hadActiveOnContextLossRef.current = false;
        resetHandFramePacer(framePacerRef.current, { resetPeriod: true });
        if (rendererRef.current) {
          rendererRef.current._startLoop = null;
          rendererRef.current._renderStatic = null;
        }

        if (handMesh) {
          scene?.remove(handMesh);
          if (handMesh.geometry) handMesh.geometry.dispose();
          if (handMesh.material) {
            if (handMesh.material.map) handMesh.material.map.dispose();
            handMesh.material.dispose();
          }
        }
        if (skeleton) {
          skeleton.dispose();
        }
        renderer?.dispose();
        controllerRef.current?.dispose?.();
        controllerRef.current = null;
        if (typeof window !== 'undefined' && window.__KEYFLOW_HAND_CONTROLLER__ === animController) {
          window.__KEYFLOW_HAND_CONTROLLER__ = null;
        }
        rendererRef.current = null;
        sceneRef.current = null;
        cameraRef.current = null;
        lastSizeRef.current = { width: 0, height: 0 };
      };

      stageIndex = 1;
      scheduleStartupCheck(0);
    };

    const runStageBuildHandRig = () => {
      if (isDisposed || !scene || !rendererRef.current) return;

      // Create authentic 3D Volumetric SkinnedMesh with 32-bone skeletal hierarchy
      const rig = createHandRigMesh();
      handMesh = rig.skinnedMesh;
      skeleton = rig.skeleton;
      animController = createHandAnimationController(rig.boneMap);
      controllerRef.current = animController;
      if (typeof window !== 'undefined') {
        window.__KEYFLOW_HAND_CONTROLLER__ = animController;
      }

      scene.add(handMesh);
      stageIndex = 2;

      if (textureLease && !isTextureAttached && !isCompileInFlight) {
        scheduleStartupCheck(0);
      }
    };

    const runStageAttachTextureAndFirstRender = async () => {
      if (
        isDisposed ||
        stageIndex < 2 ||
        !textureLease ||
        isTextureAttached ||
        isCompileInFlight ||
        !handMesh ||
        !handMesh.material ||
        !rendererRef.current
      ) {
        return;
      }

      isCompileInFlight = true;
      const texture = new THREE.Texture(textureLease.source);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.premultiplyAlpha = false;
      texture.flipY = !textureLease.isBitmap;
      texture.needsUpdate = true;

      if (isDisposed || !handMesh || !handMesh.material) {
        texture.dispose();
        isCompileInFlight = false;
        return;
      }

      handMesh.material.map = texture;
      handMesh.material.opacity = 0.98;
      handMesh.material.needsUpdate = true;
      isTextureAttached = true;

      const currentRenderer = rendererRef.current;
      if (
        currentRenderer &&
        !isContextLostRef.current &&
        typeof currentRenderer.compileAsync === 'function'
      ) {
        try {
          await currentRenderer.compileAsync(scene, camera);
        } catch {
          // Proceed safely if asynchronous shader compilation throws or loses context
        }
      }

      isCompileInFlight = false;
      if (isDisposed || !rendererRef.current || !handMesh || !handMesh.material) {
        return;
      }

      isTextureReadyRef.current = true;
      renderCurrentScene();
      const ctrl = controllerRef.current;
      if (ctrl && ctrl.getActiveCount() > 0 && !document.hidden && !isContextLostRef.current) {
        startLoopIfNeeded();
      }
    };

    const executePendingStartupStage = () => {
      if (isDisposed || document.hidden) return;
      const quietDeferral = getTypingQuietDeferralMs();
      if (quietDeferral > 0) {
        scheduleStartupCheck(quietDeferral);
        return;
      }

      if (stageIndex === 0) {
        runStageRendererAndScene();
      } else if (stageIndex === 1) {
        runStageBuildHandRig();
      } else if (stageIndex >= 2 && textureLease && !isTextureAttached && !isCompileInFlight) {
        void runStageAttachTextureAndFirstRender();
      }
    };

    function scheduleStartupCheck(delayMs = HAND_STARTUP_INITIAL_DELAY_MS) {
      if (isDisposed || document.hidden) return;
      cancelScheduledStartup();

      const enqueueIdleOrImmediate = () => {
        if (isDisposed || document.hidden) return;
        if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
          startupIdleId = window.requestIdleCallback(
            () => {
              startupIdleId = null;
              executePendingStartupStage();
            },
            { timeout: HAND_STARTUP_IDLE_TIMEOUT_MS }
          );
        } else {
          executePendingStartupStage();
        }
      };

      startupTimerId = setTimeout(() => {
        startupTimerId = null;
        enqueueIdleOrImmediate();
      }, delayMs);
    }

    function startTextureAcquisition() {
      if (isDisposed || hasStartedFetch) return;
      hasStartedFetch = true;
      acquireHandTextureSource(HAND_TEXTURE_URL, { signal: fetchAbortController.signal }).then(
        (lease) => {
          if (isDisposed) {
            lease.release();
            return;
          }
          textureLease = lease;
          if (stageIndex >= 2 && !isTextureAttached && !isCompileInFlight && !document.hidden) {
            scheduleStartupCheck(0);
          }
        },
        () => {
          // Non-fatal network/abort failure; keep typing uninterrupted without rendering untextured quad
        }
      );
    }

    // Attach visibility listener before startup runs so tabs opened hidden still initialize when revealed
    const onDocumentVisibilityChange = () => {
      if (handleVisibilityChange) {
        handleVisibilityChange();
        return;
      }
      if (document.hidden) {
        cancelScheduledStartup();
      } else if (!isDisposed) {
        scheduleStartupCheck(0);
      }
    };
    document.addEventListener('visibilitychange', onDocumentVisibilityChange);

    scheduleStartupCheck(HAND_STARTUP_INITIAL_DELAY_MS);

    return () => {
      isDisposed = true;
      isTextureReadyRef.current = false;
      document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
      cancelScheduledStartup();
      fetchAbortController.abort();
      if (teardownScene) {
        teardownScene();
      }
      if (textureLease) {
        textureLease.release();
        textureLease = null;
      }
    };
  }, [isVisible, webGLFailed]);

  const triggerStroke = useCallback(
    (stroke) => {
      if (stroke && isVisible) {
        lastTypingActivityRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
      if (!controllerRef.current) return;
      if (!stroke) {
        hadActiveOnContextLossRef.current = false;
        controllerRef.current.resetAll();
        rendererRef.current?._renderStatic?.();
        return;
      }
      if (!isVisible) return;
      const prefersReduced =
        typeof reducedMotionPropRef.current === 'boolean'
          ? reducedMotionPropRef.current
          : isReducedMotionPreferred();
      if (prefersReduced) return;
      controllerRef.current.triggerKeystroke(stroke, {
        spaceThumb: spaceThumbRef.current,
        reducedMotion: prefersReduced,
      });
      if (!isContextLostRef.current && rendererRef.current?._startLoop && controllerRef.current.getActiveCount() > 0) {
        rendererRef.current._startLoop();
      }
    },
    [isVisible]
  );

  const reset = useCallback(() => {
    if (!controllerRef.current) return;
    hadActiveOnContextLossRef.current = false;
    controllerRef.current.resetAll();
    rendererRef.current?._renderStatic?.();
  }, []);

  useLayoutEffect(() => {
    spaceThumbRef.current = spaceThumb;
    reducedMotionPropRef.current = reducedMotion;
  }, [spaceThumb, reducedMotion]);

  useEffect(() => {
    if (reducedMotion === true && controllerRef.current) {
      controllerRef.current.resetAll();
      rendererRef.current?._renderStatic?.();
    }
  }, [reducedMotion]);

  useLayoutEffect(() => {
    if (!onBridgeReady) return undefined;
    onBridgeReady({ triggerKeystroke: triggerStroke, reset });
    return () => {
      onBridgeReady(null);
    };
  }, [onBridgeReady, triggerStroke, reset]);

  // Declarative prop compatibility when driven without imperative bridge
  useEffect(() => {
    if (lastKeystroke === null) {
      reset();
      return;
    }
    if (lastKeystroke) {
      triggerStroke(lastKeystroke);
    }
  }, [lastKeystroke, triggerStroke, reset]);

  if (!isVisible) return null;

  // Graceful fallback if canvas/WebGL unsupported
  if (webGLFailed) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 w-full h-full pointer-events-none select-none overflow-visible z-10"
      aria-hidden="true"
    >
      <canvas
        ref={canvasRef}
        className="w-full h-full block pointer-events-none"
        style={{
          maskImage: 'linear-gradient(to bottom, black 0%, black 72%, rgba(0,0,0,0.7) 86%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to bottom, black 0%, black 72%, rgba(0,0,0,0.7) 86%, transparent 100%)',
        }}
      />
    </div>
  );
});

export default Hand3DGuide;
