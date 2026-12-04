import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithOxc } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const hand3dPath = path.resolve(__dirname, '../components/academy/Hand3DGuide.jsx');
const hand3dSource = fs.readFileSync(hand3dPath, 'utf8');

/**
 * Compile and instantiate Hand3DGuide.jsx in-memory with deterministic React/WebGL/DOM mocks
 * so unit tests execute the exact production component and pacing logic directly.
 */
async function loadHand3dModuleWithEnv({
  initialHidden = false,
  reducedMotionMedia = false,
  reducedMotionStorage = false,
  canvasWidth = 820,
  canvasHeight = 320,
} = {}) {
  const transformed = await transformWithOxc(hand3dSource, 'Hand3DGuide.jsx', { lang: 'jsx' });

  // Strip static ES imports and rebind to local harness dependencies
  const stripped = transformed.code
    .replace(/^import\s+\{[^}]*\}\s+from\s+['"]react\/jsx-runtime['"];?\r?\n?/m, '')
    .replace(/^import\s+React,\s*\{[^}]*\}\s+from\s+['"]react['"];?\r?\n?/m, '')
    .replace(/^import\s+\*\s+as\s+THREE\s+from\s+['"]three['"];?\r?\n?/m, '')
    .replace(/^import\s+\{[^}]*\}\s+from\s+['"]\.\.\/\.\.\/utils\/hand3dRig\.js['"];?\r?\n?/m, '')
    .replace(/\btypeof\s+import\.meta\b/g, 'typeof __mockImportMeta')
    .replace(/\bimport\.meta\b/g, '__mockImportMeta')
    .replace(/export\s+const\s+/g, 'const ')
    .replace(/export\s+function\s+/g, 'function ')
    .replace(/export\s+default\s+Hand3DGuide\s*;?/g, '');

  const listeners = { document: new Map(), canvas: new Map() };
  const rafQueue = new Map();
  const timerQueue = new Map();
  const idleQueue = new Map();
  let rafSeq = 1;
  let timerSeq = 1;
  let idleSeq = 1;
  let nowMs = 1000;
  let renderCount = 0;
  let contextLost = false;
  let activeCount = 0;
  let triggerCount = 0;
  let resetCount = 0;
  let disposedResources = [];
  let resizeCallbacks = [];
  let bridgeApi = null;
  const effectCleanups = [];
  const stateValues = [];
  let stateCursor = 0;
  const refs = [];
  let refCursor = 0;

  const mockSetTimeout = (fn, delayMs = 0) => {
    const id = timerSeq++;
    const due = nowMs + Math.max(0, Number(delayMs) || 0);
    timerQueue.set(id, { fn, due });
    return { id, [Symbol.toPrimitive]: () => id, unref: () => {} };
  };
  const mockClearTimeout = (handle) => {
    const id = typeof handle === 'object' && handle !== null ? handle.id : handle;
    timerQueue.delete(id);
  };
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    blob: async () => ({ size: 1024, type: 'image/png' }),
  });
  const mockCreateImageBitmap = async () => ({
    width: 1500,
    height: 728,
    close() {
      this.width = 0;
      this.height = 0;
      disposedResources.push('bitmap');
    },
  });

  const canvasListeners = listeners.canvas;
  const mockCanvas = {
    addEventListener: (evt, fn) => {
      if (!canvasListeners.has(evt)) canvasListeners.set(evt, new Set());
      canvasListeners.get(evt).add(fn);
    },
    removeEventListener: (evt, fn) => canvasListeners.get(evt)?.delete(fn),
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevResizeObserver = globalThis.ResizeObserver;
  const prevPerf = globalThis.performance;

  const docListeners = listeners.document;
  const mediaListeners = new Set();
  let currentReducedMotion = reducedMotionMedia;

  const mockDocument = {
    hidden: initialHidden,
    addEventListener: (evt, fn) => {
      if (!docListeners.has(evt)) docListeners.set(evt, new Set());
      docListeners.get(evt).add(fn);
    },
    removeEventListener: (evt, fn) => docListeners.get(evt)?.delete(fn),
  };

  const mockWindow = {
    devicePixelRatio: 1,
    requestIdleCallback: (cb) => {
      const id = idleSeq++;
      idleQueue.set(id, cb);
      return id;
    },
    cancelIdleCallback: (id) => {
      idleQueue.delete(id);
    },
    matchMedia: () => ({
      get matches() { return currentReducedMotion; },
      addEventListener: (_e, fn) => mediaListeners.add(fn),
      removeEventListener: (_e, fn) => mediaListeners.delete(fn),
    }),
  };

  const storageMap = new Map();
  if (reducedMotionStorage) storageMap.set('keyflow_reduced_motion', 'true');

  globalThis.window = mockWindow;
  globalThis.document = mockDocument;
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
  };
  globalThis.requestAnimationFrame = (cb) => {
    const id = rafSeq++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };
  globalThis.ResizeObserver = class MockResizeObserver {
    constructor(cb) { resizeCallbacks.push(cb); }
    observe() {}
    disconnect() { disposedResources.push('ResizeObserver'); }
  };
  globalThis.performance = { now: () => nowMs };

  const ReactStub = {
    memo: (fn) => fn,
  };
  const useState = (init) => {
    const idx = stateCursor++;
    if (!(idx in stateValues)) stateValues[idx] = typeof init === 'function' ? init() : init;
    return [stateValues[idx], (v) => { stateValues[idx] = typeof v === 'function' ? v(stateValues[idx]) : v; }];
  };
  const useRef = (init) => {
    const idx = refCursor++;
    if (!(idx in refs)) refs[idx] = { current: init };
    return refs[idx];
  };
  const useCallback = (fn) => fn;
  const pendingEffects = [];
  const useEffect = (fn) => pendingEffects.push(fn);
  const useLayoutEffect = (fn) => pendingEffects.push(fn);
  const jsx = () => ({});

  const glContext = { isContextLost: () => contextLost };
  const THREEStub = {
    SRGBColorSpace: 'srgb',
    LinearFilter: 1006,
    WebGLRenderer: class {
      constructor() {
        this.debug = { checkShaderErrors: true };
      }
      setPixelRatio() {}
      setSize() {}
      getContext() { return glContext; }
      async compileAsync() {}
      render() {
        if (contextLost) throw new Error('Should never render while WebGL context is lost');
        renderCount += 1;
      }
      dispose() { disposedResources.push('renderer'); }
    },
    OrthographicCamera: class {
      constructor() { this.position = { set() {} }; }
      lookAt() {}
    },
    Scene: class {
      add() {}
      remove() {}
    },
    DirectionalLight: class { constructor() { this.position = { set() {} }; } },
    AmbientLight: class {},
    Texture: class {
      constructor(image) {
        this.image = image;
        this.colorSpace = null;
        this.generateMipmaps = true;
        this.minFilter = null;
        this.premultiplyAlpha = true;
        this.flipY = true;
        this.needsUpdate = false;
      }
      dispose() {
        disposedResources.push('texture');
      }
    },
  };

  const createHandRigMesh = () => ({
    skinnedMesh: {
      geometry: { dispose: () => disposedResources.push('geometry') },
      material: {
        map: null,
        opacity: 1,
        needsUpdate: false,
        dispose: () => disposedResources.push('material'),
      },
    },
    skeleton: { dispose: () => disposedResources.push('skeleton') },
    boneMap: {},
  });

  const createHandAnimationController = () => ({
    triggerKeystroke: () => {
      triggerCount += 1;
      activeCount = 1;
    },
    update: () => activeCount > 0,
    resetAll: () => { activeCount = 0; resetCount += 1; },
    getActiveCount: () => activeCount,
  });

  const factory = new Function(
    'React', 'useEffect', 'useLayoutEffect', 'useRef', 'useState', 'useCallback', '_jsx', '_jsxs',
    'THREE', 'createHandRigMesh', 'createHandAnimationController', '__mockImportMeta',
    'setTimeout', 'clearTimeout', 'fetch', 'createImageBitmap',
    `${stripped}\nreturn { Hand3DGuide, createHandFramePacer, resetHandFramePacer, stepHandFramePacing, HAND_FRAME_INTERVAL_MS, clearHandTextureCacheForTests };`
  );

  const mod = factory(
    ReactStub, useEffect, useLayoutEffect, useRef, useState, useCallback, jsx, jsx,
    THREEStub, createHandRigMesh, createHandAnimationController, { env: { PROD: true } },
    mockSetTimeout, mockClearTimeout, mockFetch, mockCreateImageBitmap
  );

  function mount(props = {}) {
    stateCursor = 0;
    refCursor = 0;
    pendingEffects.length = 0;
    mod.Hand3DGuide({
      _targetChar: 'f',
      lastKeystroke: undefined,
      isVisible: true,
      spaceThumb: 'right-thumb',
      onBridgeReady: (api) => { bridgeApi = api; },
      ...props,
    });
    // Wire container & canvas refs (first two refs created in Hand3DGuide)
    refs[0].current = {
      getBoundingClientRect: () => ({ width: canvasWidth, height: canvasHeight }),
    };
    refs[1].current = mockCanvas;

    while (pendingEffects.length > 0) {
      const fn = pendingEffects.shift();
      const cleanup = fn();
      if (typeof cleanup === 'function') effectCleanups.push(cleanup);
    }
  }

  async function flushMicrotasks(turns = 8) {
    for (let i = 0; i < turns; i++) {
      await Promise.resolve();
    }
  }

  async function flushStartup(maxSteps = 40) {
    await flushMicrotasks();
    for (let step = 0; step < maxSteps; step++) {
      if (idleQueue.size > 0) {
        const entries = Array.from(idleQueue.entries());
        idleQueue.clear();
        for (const [, cb] of entries) cb({ didTimeout: false, timeRemaining: () => 50 });
        await flushMicrotasks();
        continue;
      }
      if (timerQueue.size > 0) {
        const sorted = Array.from(timerQueue.entries()).sort((a, b) => a[1].due - b[1].due);
        const [id, entry] = sorted[0];
        timerQueue.delete(id);
        if (entry.due > nowMs) nowMs = entry.due;
        entry.fn();
        await flushMicrotasks();
        continue;
      }
      await flushMicrotasks(4);
      if (idleQueue.size === 0 && timerQueue.size === 0) {
        break;
      }
    }
  }

  function flushRaf(stepMs = 16.6667) {
    nowMs += stepMs;
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) cb(nowMs);
  }

  function restoreGlobals() {
    timerQueue.clear();
    idleQueue.clear();
    mod.clearHandTextureCacheForTests?.();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
    globalThis.ResizeObserver = prevResizeObserver;
    globalThis.performance = prevPerf;
  }

  return {
    mod,
    mount,
    flushStartup,
    flushRaf,
    getNow: () => nowMs,
    getBridge: () => bridgeApi,
    getStats: () => ({
      renderCount,
      pendingRafCount: rafQueue.size,
      activeCount,
      triggerCount,
      resetCount,
      contextLost,
      disposedResources: [...disposedResources],
      docListenerCount: Array.from(docListeners.values()).reduce((s, set) => s + set.size, 0),
      canvasListenerCount: Array.from(canvasListeners.values()).reduce((s, set) => s + set.size, 0),
    }),
    setActiveCount: (n) => { activeCount = n; },
    triggerResize: (w, h) => {
      for (const cb of resizeCallbacks) cb([{ contentRect: { width: w, height: h } }]);
    },
    loseContext: () => {
      contextLost = true;
      let prevented = false;
      const evt = { preventDefault: () => { prevented = true; } };
      for (const fn of canvasListeners.get('webglcontextlost') || []) fn(evt);
      return prevented;
    },
    restoreContext: () => {
      contextLost = false;
      for (const fn of canvasListeners.get('webglcontextrestored') || []) fn({});
    },
    setHidden: (hidden) => {
      mockDocument.hidden = hidden;
      for (const fn of docListeners.get('visibilitychange') || []) fn({});
    },
    setReducedMotionMedia: (val) => {
      currentReducedMotion = val;
      for (const fn of mediaListeners) fn({ matches: val });
    },
    setReducedMotionStorage: (val) => {
      storageMap.set('keyflow_reduced_motion', val ? 'true' : 'false');
    },
    unmount: () => {
      while (effectCleanups.length > 0) {
        effectCleanups.pop()();
      }
      restoreGlobals();
    },
    restoreGlobals,
  };
}

describe('Phase 5.2: Hand3DGuide Adaptive Frame Pacing & WebGL Lifecycle Recovery', () => {
  describe('1. Adaptive Frame Pacing Math', () => {
    it('preserves HAND_FRAME_INTERVAL_MS identifier compatibility', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        assert.strictEqual(env.mod.HAND_FRAME_INTERVAL_MS, 16.0);
      } finally {
        env.restoreGlobals();
      }
    });

    it('renders every vsync on 60Hz displays even with +/-1.5ms jitter (never drops to 30 FPS)', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        const { createHandFramePacer, stepHandFramePacing } = env.mod;
        const pacer = createHandFramePacer();
        const deltas = [-1.5, 1.5, -1.4, 1.4, -1.2, 1.2, -1.5, 1.5];
        let t = 1000;
        let rendered = 0;
        const total = 60;

        for (let i = 0; i < total; i++) {
          t += 16.6667 + deltas[i % deltas.length];
          if (stepHandFramePacing(pacer, t)) rendered += 1;
        }

        assert.strictEqual(rendered, total, '60Hz display must render every frame under +/-1.5ms jitter');
      } finally {
        env.restoreGlobals();
      }
    });

    it('paces 120Hz displays with +/-0.6ms jitter smoothly at ~60 FPS without phase reset', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        const { createHandFramePacer, stepHandFramePacing } = env.mod;
        const pacer = createHandFramePacer();
        const jitter = [-0.6, 0.6, -0.5, 0.5];
        let t = 1000;
        const renderedTimes = [];

        for (let i = 0; i < 120; i++) {
          t += 8.3333 + jitter[i % jitter.length];
          if (stepHandFramePacing(pacer, t)) renderedTimes.push(t);
        }

        assert.ok(
          renderedTimes.length >= 58 && renderedTimes.length <= 62,
          `Expected ~60 rendered frames in 1s of 120Hz, got ${renderedTimes.length}`
        );
        for (let i = 1; i < renderedTimes.length; i++) {
          const dt = renderedTimes[i] - renderedTimes[i - 1];
          assert.ok(dt >= 15.0 && dt <= 18.5, `120Hz render gap drifted out of bounds: ${dt}`);
        }
      } finally {
        env.restoreGlobals();
      }
    });

    it('paces 144Hz native timing cleanly at ~72 FPS (avoids 48 FPS quantization)', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        const { createHandFramePacer, stepHandFramePacing } = env.mod;
        const pacer = createHandFramePacer();
        const jitter = [-0.4, 0.4, -0.3, 0.3];
        let t = 1000;
        const renderedTimes = [];

        for (let i = 0; i < 144; i++) {
          t += 6.9444 + jitter[i % jitter.length];
          if (stepHandFramePacing(pacer, t)) renderedTimes.push(t);
        }

        assert.ok(
          renderedTimes.length >= 70 && renderedTimes.length <= 74,
          `Expected ~72 rendered frames in 1s of 144Hz, got ${renderedTimes.length}`
        );
        for (let i = 1; i < renderedTimes.length; i++) {
          const dt = renderedTimes[i] - renderedTimes[i - 1];
          assert.ok(dt >= 12.8 && dt <= 15.2, `144Hz interval quantized unexpectedly: ${dt}`);
        }
      } finally {
        env.restoreGlobals();
      }
    });

    it('ignores sub-2ms duplicate callbacks, handles irregular intervals, and recovers after long idle gaps', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        const { createHandFramePacer, resetHandFramePacer, stepHandFramePacing } = env.mod;
        const pacer = createHandFramePacer();
        let t = 1000;

        // Feed 144Hz cadence
        assert.strictEqual(stepHandFramePacing(pacer, t), true);
        t += 6.94;
        assert.strictEqual(stepHandFramePacing(pacer, t), false);
        // Sub-2ms duplicate callback must be ignored for period learning and skipped
        assert.strictEqual(stepHandFramePacing(pacer, t + 0.5), false);
        assert.ok(pacer.rafPeriodMs >= 6.5 && pacer.rafPeriodMs <= 7.5);

        t += 6.94;
        assert.strictEqual(stepHandFramePacing(pacer, t), true);

        // Long idle gap (500ms) must NOT corrupt rafPeriodMs and renders immediately on wake
        const beforePeriod = pacer.rafPeriodMs;
        t += 500;
        assert.strictEqual(stepHandFramePacing(pacer, t), true);
        assert.strictEqual(pacer.rafPeriodMs, beforePeriod);

        // Background -> foreground full period reset re-detects 60Hz cleanly
        resetHandFramePacer(pacer, { resetPeriod: true });
        assert.strictEqual(pacer.rafPeriodMs, null);
        t += 16.6;
        assert.strictEqual(stepHandFramePacing(pacer, t), true);
        t += 16.6;
        assert.strictEqual(stepHandFramePacing(pacer, t), true);
      } finally {
        env.restoreGlobals();
      }
    });
  });

  describe('2. WebGL Context Recovery, Visibility, Reduced Motion & Lifecycle', () => {
    it('prevents rendering while WebGL context is lost and resumes active animation across repeated loss/restore cycles', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        env.mount();
        // Complete staged startup & initial textured render
        await env.flushStartup();
        const initialRenders = env.getStats().renderCount;
        assert.strictEqual(initialRenders, 1, 'Initial static render must occur exactly once after mount and texture bind');

        // Start active stroke -> starts single rAF loop
        env.getBridge().triggerKeystroke('f');
        assert.strictEqual(env.getStats().pendingRafCount, 1);
        env.flushRaf(6.94);
        assert.strictEqual(env.getStats().renderCount, initialRenders + 1);

        // Cycle 1: Lose WebGL context mid-stroke
        const prevented = env.loseContext();
        assert.strictEqual(prevented, true, 'webglcontextlost must call preventDefault()');
        assert.strictEqual(env.getStats().pendingRafCount, 0, 'rAF loop must stop immediately on context loss');

        // Calls while lost must NOT throw or touch WebGL render(); explicit reset() clears stale active flag
        const rendersWhileLostBefore = env.getStats().renderCount;
        env.getBridge().triggerKeystroke('j');
        env.getBridge().reset();
        env.triggerResize(900, 360);
        assert.strictEqual(env.getStats().renderCount, rendersWhileLostBefore);
        assert.strictEqual(env.getStats().pendingRafCount, 0);

        // Restoring after an explicit reset renders 1 static frame cleanly without starting a continuous loop
        env.restoreContext();
        assert.strictEqual(env.getStats().renderCount, rendersWhileLostBefore + 1);
        assert.strictEqual(env.getStats().pendingRafCount, 0);

        // Cycle 2: Trigger keystroke -> loseContext while activeCount === 1 -> restore while active!
        env.getBridge().triggerKeystroke('d');
        env.flushRaf(6.94);
        env.loseContext();
        // Press another key while lost -> remains queued, loop stays paused
        env.getBridge().triggerKeystroke('k');
        assert.strictEqual(env.getStats().pendingRafCount, 0);

        const rendersBeforeRestore2 = env.getStats().renderCount;
        env.restoreContext();
        assert.strictEqual(env.getStats().pendingRafCount, 1, 'Cycle 2 restore must resume queued active stroke loop');
        env.flushRaf(6.94);
        assert.ok(env.getStats().renderCount > rendersBeforeRestore2, 'Cycle 2 resumed loop renders restored frame');

        // Complete stroke across paced 2x-vsync interval (144Hz settles on next unskipped tick)
        env.setActiveCount(0);
        env.flushRaf(6.94);
        if (env.getStats().pendingRafCount > 0) {
          env.flushRaf(6.94);
        }
        assert.strictEqual(env.getStats().pendingRafCount, 0);

        env.loseContext();
        const rendersIdleLost = env.getStats().renderCount;
        env.restoreContext();
        assert.strictEqual(env.getStats().renderCount, rendersIdleLost + 1, 'Idle restore draws one static frame');
        assert.strictEqual(env.getStats().pendingRafCount, 0, 'Idle restore must not start unnecessary loop');
      } finally {
        env.unmount();
      }
    });

    it('avoids duplicate rAF loops under rapid typing bursts', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        env.mount();
        await env.flushStartup();

        for (const ch of ['a', 's', 'd', 'f', 'j', 'k']) {
          env.getBridge().triggerKeystroke(ch);
        }
        assert.strictEqual(env.getStats().pendingRafCount, 1, 'Rapid typing must reuse a single active rAF loop');
      } finally {
        env.unmount();
      }
    });

    it('halts draws when hidden and resumes safely when visible without idle churn', async () => {
      const env = await loadHand3dModuleWithEnv();
      try {
        env.mount();
        await env.flushStartup();

        env.getBridge().triggerKeystroke('f');
        const beforeHideRenders = env.getStats().renderCount;
        env.setHidden(true);
        assert.strictEqual(env.getStats().pendingRafCount, 0);
        assert.strictEqual(env.getStats().renderCount, beforeHideRenders);

        // Foreground restore while stroke active resumes loop cleanly
        env.setHidden(false);
        assert.strictEqual(env.getStats().pendingRafCount, 1);
        env.setActiveCount(0);
        env.flushRaf(16.7);
        assert.strictEqual(env.getStats().pendingRafCount, 0);

        // Hide and restore while idle must not start any continuous loop
        env.setHidden(true);
        env.setHidden(false);
        assert.strictEqual(env.getStats().pendingRafCount, 0);
      } finally {
        env.unmount();
      }
    });

    it('skips typing animation draws cleanly when reduced motion is enabled', async () => {
      const env = await loadHand3dModuleWithEnv({ reducedMotionMedia: true });
      try {
        env.mount();
        await env.flushStartup();
        const staticRenders = env.getStats().renderCount;

        env.getBridge().triggerKeystroke('f');
        env.getBridge().triggerKeystroke('j');
        assert.strictEqual(env.getStats().triggerCount, 0);
        assert.strictEqual(env.getStats().pendingRafCount, 0);
        assert.strictEqual(env.getStats().renderCount, staticRenders);

        // Dynamically toggle reduced motion off and verify animations resume
        env.setReducedMotionMedia(false);
        env.getBridge().triggerKeystroke('f');
        assert.strictEqual(env.getStats().triggerCount, 1);
        assert.strictEqual(env.getStats().pendingRafCount, 1);
      } finally {
        env.unmount();
      }
    });

    it('cleans up animation frames, ResizeObserver, WebGL resources, and event listeners on unmount', async () => {
      const env = await loadHand3dModuleWithEnv();
      env.mount();
      await env.flushStartup();
      env.getBridge().triggerKeystroke('f');
      assert.strictEqual(env.getStats().pendingRafCount, 1);
      assert.ok(env.getStats().docListenerCount >= 1);
      assert.strictEqual(env.getStats().canvasListenerCount, 2);

      env.unmount();
      const postUnmount = env.getStats();
      assert.strictEqual(postUnmount.pendingRafCount, 0);
      assert.strictEqual(postUnmount.docListenerCount, 0);
      assert.strictEqual(postUnmount.canvasListenerCount, 0);
      for (const expected of ['ResizeObserver', 'geometry', 'material', 'texture', 'skeleton', 'renderer']) {
        assert.ok(postUnmount.disposedResources.includes(expected), `Missing disposal for ${expected}`);
      }
    });
  });
});
