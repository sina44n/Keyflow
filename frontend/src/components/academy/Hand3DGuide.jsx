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
  const lastSizeRef = useRef({ width: 0, height: 0 });

  // Initialize Three.js WebGL Scene after first UI paint to avoid blocking initial navigation
  useEffect(() => {
    if (!isVisible || webGLFailed) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    let isDisposed = false;
    let teardownScene = null;

    const initRafId = requestAnimationFrame(() => {
      if (isDisposed) return;

      let renderer;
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
        setWebGLFailed(true);
        return;
      }

      isContextLostRef.current = false;
      hadActiveOnContextLossRef.current = false;
      resetHandFramePacer(framePacerRef.current, { resetPeriod: true });

      const stopLoop = () => {
        if (animFrameRef.current) {
          cancelAnimationFrame(animFrameRef.current);
          animFrameRef.current = null;
        }
        isLoopRunningRef.current = false;
      };

      const renderCurrentScene = () => {
        const currentRenderer = rendererRef.current;
        const currentScene = sceneRef.current;
        const currentCamera = cameraRef.current;
        if (
          isDisposed ||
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

      const handleContextLost = (event) => {
        event.preventDefault();
        isContextLostRef.current = true;
        hadActiveOnContextLossRef.current = Boolean(
          controllerRef.current && controllerRef.current.getActiveCount() > 0
        );
        stopLoop();
        resetHandFramePacer(framePacerRef.current, { resetPeriod: false });
      };

      const handleContextRestored = () => {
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
      const camera = new THREE.OrthographicCamera(-450, 450, 175, -175, 0.1, 2000);
      camera.position.set(0, 0, 500);
      camera.lookAt(0, 0, 0);
      cameraRef.current = camera;

      const scene = new THREE.Scene();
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

      // Create authentic 3D Volumetric SkinnedMesh with 32-bone skeletal hierarchy
      const rig = createHandRigMesh();
      const handMesh = rig.skinnedMesh;
      const skeleton = rig.skeleton;
      const animController = createHandAnimationController(rig.boneMap);
      controllerRef.current = animController;
      if (typeof window !== 'undefined') {
        window.__KEYFLOW_HAND_CONTROLLER__ = animController;
      }

      scene.add(handMesh);

      // Measure size BEFORE initial render so frame 0 renders at exact canvas size
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        lastSizeRef.current = { width: rect.width, height: rect.height };
        renderer.setSize(rect.width, rect.height, false);
      }

      // Load high-resolution photorealistic hands texture with accurate color space
      const textureLoader = new THREE.TextureLoader();
      textureLoader.load(
        '/realistic_hands_both.png',
        (texture) => {
          if (isDisposed || !handMesh || !handMesh.material) {
            texture.dispose();
            return;
          }
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.generateMipmaps = false;
          texture.minFilter = THREE.LinearFilter;
          handMesh.material.map = texture;
          handMesh.material.opacity = 0.98;
          handMesh.material.needsUpdate = true;
          renderCurrentScene();
        }
      );

      // Initial static render at resting posture
      renderCurrentScene();

      // Render loop trigger function (event-driven, adaptive vsync pacing)
      function startLoopIfNeeded() {
        if (isDisposed || isContextLostRef.current || isLoopRunningRef.current || document.hidden) return;
        isLoopRunningRef.current = true;
        resetHandFramePacer(framePacerRef.current, { resetPeriod: false });

        function loop(frameNow = performance.now()) {
          const ctrl = controllerRef.current;
          if (
            isDisposed ||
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
      }

      const handleVisibilityChange = () => {
        if (document.hidden) {
          stopLoop();
          resetHandFramePacer(framePacerRef.current, { resetPeriod: true });
        } else {
          resetHandFramePacer(framePacerRef.current, { resetPeriod: true });
          if (!isContextLostRef.current && controllerRef.current && controllerRef.current.getActiveCount() > 0) {
            startLoopIfNeeded();
          }
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      // Expose controlled loop & static render hooks to outer scope via renderer ref
      rendererRef.current._startLoop = startLoopIfNeeded;
      rendererRef.current._renderStatic = renderCurrentScene;

      // Handle responsive container resizing without redundant re-renders
      const resizeObserver = new ResizeObserver((entries) => {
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
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        canvas.removeEventListener('webglcontextlost', handleContextLost, false);
        canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
        stopLoop();
        resizeObserver.disconnect();
        isContextLostRef.current = false;
        hadActiveOnContextLossRef.current = false;
        resetHandFramePacer(framePacerRef.current, { resetPeriod: true });
        if (rendererRef.current) {
          rendererRef.current._startLoop = null;
          rendererRef.current._renderStatic = null;
        }

        if (handMesh) {
          scene.remove(handMesh);
          if (handMesh.geometry) handMesh.geometry.dispose();
          if (handMesh.material) {
            if (handMesh.material.map) handMesh.material.map.dispose();
            handMesh.material.dispose();
          }
        }
        if (skeleton) {
          skeleton.dispose();
        }
        renderer.dispose();
        controllerRef.current = null;
        if (typeof window !== 'undefined' && window.__KEYFLOW_HAND_CONTROLLER__ === animController) {
          window.__KEYFLOW_HAND_CONTROLLER__ = null;
        }
        rendererRef.current = null;
        sceneRef.current = null;
        cameraRef.current = null;
        lastSizeRef.current = { width: 0, height: 0 };
      };
    });

    return () => {
      isDisposed = true;
      cancelAnimationFrame(initRafId);
      if (teardownScene) {
        teardownScene();
      }
    };
  }, [isVisible, webGLFailed]);

  const triggerStroke = useCallback(
    (stroke) => {
      if (!controllerRef.current) return;
      if (!stroke) {
        hadActiveOnContextLossRef.current = false;
        controllerRef.current.resetAll();
        rendererRef.current?._renderStatic?.();
        return;
      }
      if (!isVisible) return;
      if (isReducedMotionPreferred()) return;
      controllerRef.current.triggerKeystroke(stroke, { spaceThumb: spaceThumbRef.current });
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
  }, [spaceThumb]);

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
