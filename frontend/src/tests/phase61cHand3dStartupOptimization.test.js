import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithOxc } from 'vite';

import { getGuidePreferences, saveGuidePreferences } from '../utils/lessonProgress.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const hand3dPath = path.join(srcRoot, 'components/academy/Hand3DGuide.jsx');
const hand3dSource = fs.readFileSync(hand3dPath, 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Compiles Hand3DGuide.jsx with fine-grained async control over fetch, blob,
 * createImageBitmap, Image fallback, WebGLRenderer, compileAsync, rIC, and timers.
 */
async function createHand3dTestHarness({
  hasCreateImageBitmap = true,
  hasRequestIdleCallback = true,
  initialHidden = false,
  reducedMotion = false,
  canvasWidth = 820,
  canvasHeight = 320,
} = {}) {
  const transformed = await transformWithOxc(hand3dSource, 'Hand3DGuide.jsx', { lang: 'jsx' });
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

  const stats = {
    fetchCalls: 0,
    fetchAborted: 0,
    bitmapCalls: 0,
    bitmapClosed: 0,
    imageDecodeCalls: 0,
    revokedUrls: 0,
    rendererConstructed: 0,
    rigConstructed: 0,
    textureConstructed: 0,
    textureDisposed: 0,
    compileAsyncCalls: 0,
    compileAsyncHadMapCount: 0,
    renderCalls: 0,
    renderWithMapCount: 0,
    renderWithoutMapCount: 0,
    renderedTextures: [],
    orderLog: [],
    setStateCalls: 0,
    rendererDisposed: 0,
  };

  let fetchImpl = async (_url, { signal } = {}) => {
    stats.fetchCalls += 1;
    if (signal?.aborted) {
      stats.fetchAborted += 1;
      const e = new Error('Aborted');
      e.name = 'AbortError';
      throw e;
    }
    return {
      ok: true,
      status: 200,
      blob: async () => ({ size: 947292, type: 'image/png' }),
    };
  };

  let createBitmapImpl = hasCreateImageBitmap
    ? async (_blob, options) => {
        stats.bitmapCalls += 1;
        return {
          width: 1500,
          height: 728,
          options,
          closed: false,
          close() {
            if (!this.closed) {
              this.closed = true;
              this.width = 0;
              this.height = 0;
              stats.bitmapClosed += 1;
            }
          },
        };
      }
    : undefined;

  class MockImage {
    constructor() {
      this.decoding = 'auto';
      this.complete = false;
      this.naturalWidth = 0;
      this.onload = null;
      this.onerror = null;
      this._src = '';
    }
    set src(val) {
      this._src = val;
    }
    get src() {
      return this._src;
    }
    async decode() {
      stats.imageDecodeCalls += 1;
      this.complete = true;
      this.naturalWidth = 1500;
      return undefined;
    }
  }

  let imageCtor = MockImage;
  const mockUrl = {
    _seq: 1,
    createObjectURL: () => `blob:mock-${mockUrl._seq++}`,
    revokeObjectURL: () => {
      stats.revokedUrls += 1;
    },
  };

  const listeners = { document: new Map(), canvas: new Map() };
  const rafQueue = new Map();
  const timerQueue = new Map();
  const idleQueue = new Map();
  let rafSeq = 1;
  let timerSeq = 1;
  let idleSeq = 1;
  let nowMs = 1000;
  let contextLost = false;
  let activeCount = 0;

  const mockSetTimeout = (fn, delayMs = 0) => {
    const id = timerSeq++;
    timerQueue.set(id, { fn, due: nowMs + Math.max(0, Number(delayMs) || 0) });
    return { id, [Symbol.toPrimitive]: () => id, unref: () => {} };
  };
  const mockClearTimeout = (handle) => {
    const id = typeof handle === 'object' && handle !== null ? handle.id : handle;
    timerQueue.delete(id);
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevResizeObserver = globalThis.ResizeObserver;
  const prevPerf = globalThis.performance;
  const prevImage = globalThis.Image;
  const prevURL = globalThis.URL;

  const mockDocument = {
    hidden: initialHidden,
    addEventListener: (evt, fn) => {
      if (!listeners.document.has(evt)) listeners.document.set(evt, new Set());
      listeners.document.get(evt).add(fn);
    },
    removeEventListener: (evt, fn) => listeners.document.get(evt)?.delete(fn),
  };

  const mockWindow = {
    devicePixelRatio: 1.5,
    matchMedia: () => ({
      matches: reducedMotion,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
  if (hasRequestIdleCallback) {
    mockWindow.requestIdleCallback = (cb) => {
      const id = idleSeq++;
      idleQueue.set(id, cb);
      return id;
    };
    mockWindow.cancelIdleCallback = (id) => {
      idleQueue.delete(id);
    };
  }

  const mockCanvas = {
    addEventListener: (evt, fn) => {
      if (!listeners.canvas.has(evt)) listeners.canvas.set(evt, new Set());
      listeners.canvas.get(evt).add(fn);
    },
    removeEventListener: (evt, fn) => listeners.canvas.get(evt)?.delete(fn),
  };

  globalThis.window = mockWindow;
  globalThis.document = mockDocument;
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.requestAnimationFrame = (cb) => {
    const id = rafSeq++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => rafQueue.delete(id);
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.performance = { now: () => nowMs };
  globalThis.Image = function ProxyImage() {
    return new imageCtor();
  };
  globalThis.URL = mockUrl;

  let currentSceneRef = null;
  const THREEStub = {
    SRGBColorSpace: 'srgb',
    LinearFilter: 1006,
    WebGLRenderer: class {
      constructor() {
        stats.rendererConstructed += 1;
        stats.orderLog.push('renderer:init');
        this.debug = { checkShaderErrors: true };
      }
      setPixelRatio() {}
      setSize() {}
      getContext() {
        return { isContextLost: () => contextLost };
      }
      async compileAsync(scene) {
        stats.compileAsyncCalls += 1;
        const mesh = scene?.children?.find((c) => c?.material);
        const hasMap = Boolean(mesh?.material?.map);
        if (hasMap) stats.compileAsyncHadMapCount += 1;
        stats.orderLog.push(hasMap ? 'compileAsync:textured' : 'compileAsync:untextured');
      }
      render(scene) {
        stats.renderCalls += 1;
        const mesh = scene?.children?.find((c) => c?.material);
        const tex = mesh?.material?.map || null;
        if (tex) {
          stats.renderWithMapCount += 1;
          stats.renderedTextures.push(tex);
          stats.orderLog.push('render:textured');
        } else {
          stats.renderWithoutMapCount += 1;
          stats.orderLog.push('render:untextured');
        }
      }
      dispose() {
        stats.rendererDisposed += 1;
      }
    },
    OrthographicCamera: class {
      constructor() {
        this.position = { set() {} };
      }
      lookAt() {}
    },
    Scene: class {
      constructor() {
        this.children = [];
        currentSceneRef = this;
      }
      add(obj) {
        this.children.push(obj);
      }
      remove(obj) {
        this.children = this.children.filter((x) => x !== obj);
      }
    },
    DirectionalLight: class {
      constructor() {
        this.position = { set() {} };
      }
    },
    AmbientLight: class {},
    Texture: class {
      constructor(image) {
        stats.textureConstructed += 1;
        this.image = image;
        this.colorSpace = null;
        this.generateMipmaps = true;
        this.minFilter = null;
        this.premultiplyAlpha = true;
        this.flipY = true;
        this.needsUpdate = false;
      }
      dispose() {
        stats.textureDisposed += 1;
      }
    },
  };

  const createHandRigMesh = () => {
    stats.rigConstructed += 1;
    stats.orderLog.push('rig:build');
    return {
      skinnedMesh: {
        geometry: { dispose() {} },
        material: {
          map: null,
          opacity: 1,
          needsUpdate: false,
          dispose() {},
        },
      },
      skeleton: { dispose() {} },
      boneMap: {},
    };
  };

  const createHandAnimationController = () => ({
    triggerKeystroke: () => {
      activeCount = 1;
    },
    update: () => activeCount > 0,
    resetAll: () => {
      activeCount = 0;
    },
    getActiveCount: () => activeCount,
  });

  // Evaluate Hand3DGuide module ONCE per harness so shared module-scoped cache mirrors production ES modules,
  // while routing React hook slots per mounted component instance.
  let activeSlot = null;
  const ReactStub = { memo: (fn) => fn };
  const useState = (init) => activeSlot.useState(init);
  const useRef = (init) => activeSlot.useRef(init);
  const useCallback = (fn) => fn;
  const useEffect = (fn) => activeSlot.pendingEffects.push(fn);
  const useLayoutEffect = (fn) => activeSlot.pendingEffects.push(fn);
  const jsx = () => ({});

  const factory = new Function(
    'React',
    'useEffect',
    'useLayoutEffect',
    'useRef',
    'useState',
    'useCallback',
    '_jsx',
    '_jsxs',
    'THREE',
    'createHandRigMesh',
    'createHandAnimationController',
    '__mockImportMeta',
    'setTimeout',
    'clearTimeout',
    'fetch',
    'createImageBitmap',
    `${stripped}\nreturn {
      Hand3DGuide,
      HAND_TEXTURE_URL,
      HAND_STARTUP_INITIAL_DELAY_MS,
      HAND_STARTUP_TYPING_QUIET_MS,
      HAND_STARTUP_MAX_DEFERRAL_MS,
      acquireHandTextureSource,
      getHandTextureCacheStats,
      releaseIdleHandTextureCache,
      clearHandTextureCacheForTests,
    };`
  );

  const sharedMod = factory(
    ReactStub,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    useCallback,
    jsx,
    jsx,
    THREEStub,
    createHandRigMesh,
    createHandAnimationController,
    { env: { PROD: true } },
    mockSetTimeout,
    mockClearTimeout,
    (...args) => fetchImpl(...args),
    hasCreateImageBitmap
      ? (...args) => createBitmapImpl(...args)
      : undefined
  );

  function createInstanceRunner() {
    const stateValues = [];
    const refs = [];
    const pendingEffects = [];
    const cleanups = [];
    let stateCursor = 0;
    let refCursor = 0;
    let bridge = null;

    const slot = {
      pendingEffects,
      useState(init) {
        const idx = stateCursor++;
        if (!(idx in stateValues)) stateValues[idx] = typeof init === 'function' ? init() : init;
        return [
          stateValues[idx],
          (v) => {
            stats.setStateCalls += 1;
            stateValues[idx] = typeof v === 'function' ? v(stateValues[idx]) : v;
          },
        ];
      },
      useRef(init) {
        const idx = refCursor++;
        if (!(idx in refs)) refs[idx] = { current: init };
        return refs[idx];
      },
    };

    return {
      mod: sharedMod,
      mount(props = {}) {
        stateCursor = 0;
        refCursor = 0;
        pendingEffects.length = 0;
        activeSlot = slot;
        sharedMod.Hand3DGuide({
          _targetChar: 'f',
          lastKeystroke: undefined,
          isVisible: true,
          spaceThumb: 'right-thumb',
          onBridgeReady: (api) => {
            bridge = api;
          },
          ...props,
        });
        activeSlot = null;
        refs[0].current = {
          getBoundingClientRect: () => ({ width: canvasWidth, height: canvasHeight }),
        };
        refs[1].current = mockCanvas;
        while (pendingEffects.length > 0) {
          const fn = pendingEffects.shift();
          const c = fn();
          if (typeof c === 'function') cleanups.push(c);
        }
      },
      unmount() {
        while (cleanups.length > 0) cleanups.pop()();
      },
      getBridge: () => bridge,
    };
  }

  const primary = createInstanceRunner();

  async function flushMicrotasks(n = 8) {
    for (let i = 0; i < n; i++) await Promise.resolve();
  }

  async function advanceTime(ms) {
    const target = nowMs + ms;
    await flushMicrotasks();
    while (true) {
      let nextDueTimer = null;
      for (const [id, entry] of timerQueue.entries()) {
        if (entry.due <= target && (!nextDueTimer || entry.due < nextDueTimer.due)) {
          nextDueTimer = { id, ...entry };
        }
      }
      if (nextDueTimer) {
        timerQueue.delete(nextDueTimer.id);
        nowMs = Math.max(nowMs, nextDueTimer.due);
        nextDueTimer.fn();
        await flushMicrotasks();
        continue;
      }
      if (idleQueue.size > 0) {
        const idles = Array.from(idleQueue.entries());
        idleQueue.clear();
        for (const [, cb] of idles) cb({ didTimeout: false, timeRemaining: () => 50 });
        await flushMicrotasks();
        continue;
      }
      break;
    }
    nowMs = Math.max(nowMs, target);
  }

  async function flushAll() {
    for (let i = 0; i < 40; i++) {
      await flushMicrotasks();
      if (idleQueue.size > 0) {
        const idles = Array.from(idleQueue.entries());
        idleQueue.clear();
        for (const [, cb] of idles) cb({ didTimeout: false, timeRemaining: () => 50 });
        continue;
      }
      if (timerQueue.size > 0) {
        const sorted = Array.from(timerQueue.entries()).sort((a, b) => a[1].due - b[1].due);
        const [id, entry] = sorted[0];
        timerQueue.delete(id);
        if (entry.due > nowMs) nowMs = entry.due;
        entry.fn();
        continue;
      }
      break;
    }
    await flushMicrotasks();
  }

  return {
    mod: primary.mod,
    createInstanceRunner,
    mount: (p) => primary.mount(p),
    unmount: () => primary.unmount(),
    getBridge: () => primary.getBridge(),
    stats,
    getScene: () => currentSceneRef,
    getNow: () => nowMs,
    getPendingTimerCount: () => timerQueue.size + idleQueue.size,
    setFetchImpl: (fn) => {
      fetchImpl = fn;
    },
    setCreateBitmapImpl: (fn) => {
      createBitmapImpl = fn;
    },
    setImageCtor: (ctor) => {
      imageCtor = ctor;
    },
    setActiveCount: (n) => {
      activeCount = n;
    },
    setHidden: (h) => {
      mockDocument.hidden = h;
      for (const fn of listeners.document.get('visibilitychange') || []) fn({});
    },
    loseContext: () => {
      contextLost = true;
      for (const fn of listeners.canvas.get('webglcontextlost') || []) fn({ preventDefault() {} });
    },
    restoreContext: () => {
      contextLost = false;
      for (const fn of listeners.canvas.get('webglcontextrestored') || []) fn({});
    },
    advanceTime,
    flushAll,
    flushRaf: (dt = 16.7) => {
      nowMs += dt;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(nowMs);
    },
    cleanup: () => {
      primary.mod.clearHandTextureCacheForTests();
      timerQueue.clear();
      idleQueue.clear();
      rafQueue.clear();
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.localStorage = prevLocalStorage;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
      globalThis.ResizeObserver = prevResizeObserver;
      globalThis.performance = prevPerf;
      globalThis.Image = prevImage;
      globalThis.URL = prevURL;
    },
  };
}

describe('Phase 6.1c: Hand3DGuide Async Decode, Ref-Counted Cache & Typing-Isolated Startup', () => {
  describe('1. Texture Pipeline & Fallback Coverage', () => {
    it('decodes via fetch + createImageBitmap with flipY:false, SRGBColorSpace, LinearFilter, and zero mipmaps', async () => {
      const h = await createHand3dTestHarness();
      try {
        h.mount();
        await h.flushAll();

        assert.equal(h.stats.fetchCalls, 1);
        assert.equal(h.stats.bitmapCalls, 1);
        assert.equal(h.stats.imageDecodeCalls, 0);
        assert.equal(h.stats.renderedTextures.length, 1);

        const tex = h.stats.renderedTextures[0];
        assert.equal(tex.flipY, false, 'ImageBitmap path leaves WebGL UNPACK_FLIP_Y off');
        assert.equal(tex.premultiplyAlpha, false);
        assert.equal(tex.colorSpace, 'srgb');
        assert.equal(tex.generateMipmaps, false);
        assert.equal(tex.minFilter, 1006);
        assert.equal(h.stats.bitmapClosed, 0, 'Active bitmap must stay open while mounted');
      } finally {
        h.unmount();
        h.cleanup();
      }
    });

    it('falls back to Image + async img.decode() when createImageBitmap is unavailable and sets flipY:true', async () => {
      const h = await createHand3dTestHarness({ hasCreateImageBitmap: false });
      try {
        h.mount();
        await h.flushAll();

        assert.equal(h.stats.fetchCalls, 1);
        assert.equal(h.stats.bitmapCalls, 0);
        assert.equal(h.stats.imageDecodeCalls, 1);
        assert.equal(h.stats.revokedUrls, 1, 'ObjectURL must be revoked after decode');
        assert.equal(h.stats.renderedTextures.length, 1);
        assert.equal(h.stats.renderedTextures[0].flipY, true, 'HTMLImageElement fallback must preserve Three.js flipY');
      } finally {
        h.unmount();
        h.cleanup();
      }
    });

    it('recovers cleanly on fetch failure, blob failure, and decode rejection without poisoning cache', async () => {
      const h = await createHand3dTestHarness();
      try {
        // 1. Fetch HTTP 500 failure
        h.setFetchImpl(async () => ({ ok: false, status: 500 }));
        await assert.rejects(() => h.mod.acquireHandTextureSource('/t.png'), /500/);
        assert.equal(h.mod.getHandTextureCacheStats().status, 'idle');

        // 2. Blob conversion failure
        h.setFetchImpl(async () => ({
          ok: true,
          status: 200,
          blob: async () => { throw new Error('blob read failed'); },
        }));
        await assert.rejects(() => h.mod.acquireHandTextureSource('/t.png'), /blob read failed/);
        assert.equal(h.mod.getHandTextureCacheStats().status, 'idle');

        // 3. createImageBitmap decode rejection
        h.setFetchImpl(async () => ({
          ok: true,
          status: 200,
          blob: async () => ({ size: 12 }),
        }));
        h.setCreateBitmapImpl(async () => { throw new Error('corrupt png'); });
        await assert.rejects(() => h.mod.acquireHandTextureSource('/t.png'), /corrupt png/);
        assert.equal(h.mod.getHandTextureCacheStats().status, 'idle');

        // 4. Retry succeeds cleanly after transient failures
        h.setCreateBitmapImpl(async () => ({
          width: 1500,
          height: 728,
          close() { h.stats.bitmapClosed += 1; this.width = 0; },
        }));
        const lease = await h.mod.acquireHandTextureSource('/t.png');
        assert.equal(lease.isBitmap, true);
        assert.equal(h.mod.getHandTextureCacheStats().refCount, 1);
        lease.release();
      } finally {
        h.cleanup();
      }
    });

    it('rejects fallback cleanly on Image decode/onerror rejection and revokes ObjectURL', async () => {
      const h = await createHand3dTestHarness({ hasCreateImageBitmap: false });
      try {
        class BrokenImage {
          async decode() { throw new Error('bad image bytes'); }
          set src(_v) {
            queueMicrotask(() => this.onerror?.());
          }
        }
        h.setImageCtor(BrokenImage);
        await assert.rejects(
          () => h.mod.acquireHandTextureSource('/broken.png'),
          /Failed to decode|Failed to load/
        );
        assert.equal(h.stats.revokedUrls, 1);
        assert.equal(h.mod.getHandTextureCacheStats().status, 'idle');
      } finally {
        h.cleanup();
      }
    });
  });

  describe('2. Cancellation, Late Completion, Ref-Counted Ownership & Cache Reuse', () => {
    it('aborts underlying fetch when sole consumer unmounts during fetch', async () => {
      const h = await createHand3dTestHarness();
      try {
        let seenSignal = null;
        const gate = deferred();
        h.setFetchImpl((_url, { signal }) => {
          h.stats.fetchCalls += 1;
          seenSignal = signal;
          return gate.promise;
        });

        const ac = new AbortController();
        const req = h.mod.acquireHandTextureSource('/realistic_hands_both.png', { signal: ac.signal });
        assert.equal(seenSignal.aborted, false);

        ac.abort();
        assert.equal(seenSignal.aborted, true, 'Sole waiter abort must abort underlying fetch');
        await assert.rejects(() => req, (e) => e.name === 'AbortError');
        assert.equal(h.mod.getHandTextureCacheStats().status, 'idle');
      } finally {
        h.cleanup();
      }
    });

    it('closes orphaned ImageBitmap if createImageBitmap settles after all consumers disposed', async () => {
      const h = await createHand3dTestHarness();
      try {
        const decodeGate = deferred();
        h.setCreateBitmapImpl(() => {
          h.stats.bitmapCalls += 1;
          return decodeGate.promise;
        });

        const ac = new AbortController();
        const req = h.mod.acquireHandTextureSource('/realistic_hands_both.png', { signal: ac.signal });
        await Promise.resolve();
        await Promise.resolve();

        // Caller unmounts while createImageBitmap is pending
        ac.abort();
        await assert.rejects(() => req, (e) => e.name === 'AbortError');

        // Late decoded ImageBitmap arrives after disposal
        let lateClosed = false;
        decodeGate.resolve({
          width: 1500,
          height: 728,
          close() {
            lateClosed = true;
            this.width = 0;
            h.stats.bitmapClosed += 1;
          },
        });
        await h.flushAll();

        assert.equal(lateClosed, true, 'Orphaned late ImageBitmap must be closed immediately');
        assert.equal(h.mod.getHandTextureCacheStats().hasSource, false);
        assert.equal(h.mod.getHandTextureCacheStats().status, 'idle');
      } finally {
        h.cleanup();
      }
    });

    it('keeps shared ImageBitmap alive while any active consumer holds a lease and closes only when unused', async () => {
      const h = await createHand3dTestHarness();
      try {
        const instA = h.createInstanceRunner();
        const instB = h.createInstanceRunner();

        instA.mount();
        instB.mount();
        await h.flushAll();

        assert.equal(h.stats.fetchCalls, 1, 'Shared cache must deduplicate fetch');
        assert.equal(h.stats.bitmapCalls, 1, 'Shared cache must decode bitmap once');
        assert.equal(h.stats.textureConstructed, 2, 'Each renderer owns its own GPU THREE.Texture');
        assert.equal(h.mod.getHandTextureCacheStats().refCount, 2);

        // Unmount consumer A -> disposes A texture ONLY; shared bitmap remains open for B
        instA.unmount();
        assert.equal(h.stats.textureDisposed, 1);
        assert.equal(h.stats.bitmapClosed, 0, 'Must NOT close shared bitmap while consumer B is active');
        assert.equal(h.mod.getHandTextureCacheStats().refCount, 1);

        // Unmount consumer B -> disposes B texture, keeps warm cache until idle release
        instB.unmount();
        assert.equal(h.stats.textureDisposed, 2);
        assert.equal(h.mod.getHandTextureCacheStats().refCount, 0);
        assert.equal(h.stats.bitmapClosed, 0, 'Warm cache stays ready for immediate OFF -> ON remount');

        // Advance past idle eviction TTL -> closes bitmap when refCount === 0
        await h.advanceTime(65000);
        assert.equal(h.stats.bitmapClosed, 1, 'Idle eviction must close unused ImageBitmap');
        assert.equal(h.mod.getHandTextureCacheStats().status, 'idle');
      } finally {
        h.cleanup();
      }
    });

    it('reuses cached decoded source across OFF -> ON remount without re-fetching or re-decoding PNG', async () => {
      const h = await createHand3dTestHarness();
      try {
        h.mount();
        await h.flushAll();
        assert.equal(h.stats.fetchCalls, 1);
        assert.equal(h.stats.bitmapCalls, 1);
        assert.equal(h.stats.renderCalls, 1);

        // Toggle OFF
        h.unmount();
        assert.equal(h.stats.textureDisposed, 1);
        assert.equal(h.stats.rendererDisposed, 1);

        // Toggle ON soon after -> warm remount hits cache cleanly with zero fetch/decode
        h.mount();
        await h.flushAll();
        assert.equal(h.stats.fetchCalls, 1, 'Warm remount must NOT re-download PNG');
        assert.equal(h.stats.bitmapCalls, 1, 'Warm remount must NOT re-decode PNG');
        assert.equal(h.stats.textureConstructed, 2, 'Creates fresh per-renderer THREE.Texture on remount');
        assert.equal(h.stats.renderCalls, 2);
      } finally {
        h.unmount();
        h.cleanup();
      }
    });
  });

  describe('3. Shader Compilation Path & Typing-Isolated Startup', () => {
    it('never renders untextured mesh: attaches texture, awaits compileAsync, then renders once', async () => {
      const h = await createHand3dTestHarness();
      try {
        const fetchGate = deferred();
        h.setFetchImpl(async () => {
          h.stats.fetchCalls += 1;
          return fetchGate.promise;
        });

        h.mount();
        // Run initial settle -> Stage 0 & Stage 1 finish while fetch is still pending
        await h.advanceTime(250);
        assert.equal(h.stats.rendererConstructed, 1);
        assert.equal(h.stats.rigConstructed, 1);
        assert.equal(h.stats.renderCalls, 0, 'Must NOT render untextured frame before texture arrives');
        assert.equal(h.stats.renderWithoutMapCount, 0);

        // Trigger a keystroke before texture arrives -> must still NOT trigger untextured draw
        h.getBridge().triggerKeystroke('f');
        h.flushRaf(16.7);
        assert.equal(h.stats.renderWithoutMapCount, 0, 'Keystroke during fetch must not compile untextured shader');

        // Now resolve texture -> compileAsync with map -> first textured render
        fetchGate.resolve({
          ok: true,
          status: 200,
          blob: async () => ({ size: 100 }),
        });
        await h.flushAll();

        assert.equal(h.stats.renderWithoutMapCount, 0);
        assert.equal(h.stats.compileAsyncCalls, 1);
        assert.equal(h.stats.compileAsyncHadMapCount, 1, 'compileAsync must run with map already attached');
        assert.ok(h.stats.renderWithMapCount >= 1);
        assert.deepEqual(h.stats.orderLog.slice(0, 4), [
          'renderer:init',
          'rig:build',
          'compileAsync:textured',
          'render:textured',
        ]);
      } finally {
        h.unmount();
        h.cleanup();
      }
    });

    it('defers WebGL startup away from immediate typing burst without state updates and appears automatically once quiet', async () => {
      const h = await createHand3dTestHarness();
      try {
        h.mount();
        assert.equal(h.stats.rendererConstructed, 0, 'Should not create WebGL synchronously on mount');

        // User starts typing immediately and types 12 keys at 60ms spacing (burst active!)
        for (let i = 0; i < 12; i++) {
          h.getBridge().triggerKeystroke('a');
          await h.advanceTime(60);
        }
        assert.equal(h.stats.rendererConstructed, 0, 'Must defer heavy WebGL startup during active typing burst');
        assert.equal(h.stats.setStateCalls, 0, 'Keystrokes & scheduler must trigger ZERO React state updates');

        // Pause typing briefly -> staged startup runs automatically without page refresh
        await h.flushAll();
        assert.equal(h.stats.rendererConstructed, 1, 'Hands initialize automatically once typing pauses');
        assert.equal(h.stats.renderWithMapCount, 1);
        assert.equal(h.stats.setStateCalls, 0);
      } finally {
        h.unmount();
        h.cleanup();
      }
    });

    it('bounds startup deferral under continuous non-stop typing so Hand Guide still becomes available', async () => {
      const h = await createHand3dTestHarness();
      try {
        h.mount();
        // Sustain uninterrupted keystrokes past HAND_STARTUP_MAX_DEFERRAL_MS (3200ms)
        for (let i = 0; i < 62; i++) {
          h.getBridge().triggerKeystroke('j');
          await h.advanceTime(60);
        }
        await h.flushAll();
        assert.equal(h.stats.rendererConstructed, 1, 'Bounded maxWait prevents permanent starvation');
        assert.ok(h.stats.renderWithMapCount >= 1);
      } finally {
        h.unmount();
        h.cleanup();
      }
    });

    it('re-decodes cleanly if cached ImageBitmap was externally closed (width === 0)', async () => {
      const h = await createHand3dTestHarness();
      try {
        const lease1 = await h.mod.acquireHandTextureSource('/realistic_hands_both.png');
        const leakedRef = lease1.source;
        lease1.release();
        // Simulate external bitmap closure while idle
        leakedRef.close();

        const lease2 = await h.mod.acquireHandTextureSource('/realistic_hands_both.png');
        assert.notEqual(lease2.source, leakedRef);
        assert.equal(lease2.source.width, 1500);
        assert.equal(h.stats.bitmapCalls, 2);
        lease2.release();
      } finally {
        h.cleanup();
      }
    });

    it('completes initialization reliably in browsers lacking requestIdleCallback', async () => {
      const h = await createHand3dTestHarness({ hasRequestIdleCallback: false });
      try {
        h.mount();
        await h.flushAll();
        assert.equal(h.stats.rendererConstructed, 1);
        assert.equal(h.stats.renderWithMapCount, 1);
      } finally {
        h.unmount();
        h.cleanup();
      }
    });

    it('defers initialization when mounted while tab is hidden and starts once tab becomes visible', async () => {
      const h = await createHand3dTestHarness({ initialHidden: true });
      try {
        h.mount();
        await h.advanceTime(500);
        assert.equal(h.stats.rendererConstructed, 0, 'Hidden tab must not initialize WebGL eagerly');

        h.setHidden(false);
        await h.flushAll();
        assert.equal(h.stats.rendererConstructed, 1);
        assert.equal(h.stats.renderWithMapCount, 1);
      } finally {
        h.unmount();
        h.cleanup();
      }
    });
  });

  describe('4. WebGL Context Loss, StrictMode Double-Mount & Rapid Toggles', () => {
    it('reuses decoded ImageBitmap across WebGL context loss and restoration without re-fetching PNG', async () => {
      const h = await createHand3dTestHarness();
      try {
        h.mount();
        await h.flushAll();
        assert.equal(h.stats.fetchCalls, 1);
        assert.equal(h.stats.bitmapCalls, 1);

        h.loseContext();
        h.restoreContext();
        assert.equal(h.stats.fetchCalls, 1, 'Context restore must NOT re-fetch PNG');
        assert.equal(h.stats.bitmapCalls, 1, 'Context restore must NOT re-decode PNG');
        assert.equal(h.stats.renderWithMapCount, 2, 'Context restore renders textured scene cleanly');
      } finally {
        h.unmount();
        h.cleanup();
      }
    });

    it('handles React StrictMode double-mount and rapid Hands OFF/ON toggles without leaks or extra decodes', async () => {
      const h = await createHand3dTestHarness();
      try {
        // React StrictMode simulated mount -> immediate unmount -> remount
        h.mount();
        h.unmount();
        h.mount();
        await h.flushAll();

        assert.equal(h.stats.fetchCalls, 1, 'StrictMode canceled mount must not double-fetch');
        assert.equal(h.stats.bitmapCalls, 1);
        assert.equal(h.stats.rendererConstructed, 1);

        // Rapid toggle cycles
        for (let i = 0; i < 4; i++) {
          h.unmount();
          h.mount();
        }
        await h.flushAll();

        assert.equal(h.stats.fetchCalls, 1, 'Repeated rapid toggles reuse warm decoded cache');
        assert.equal(h.stats.bitmapCalls, 1);
        assert.equal(h.stats.textureDisposed, h.stats.textureConstructed - 1);

        h.unmount();
        assert.equal(h.stats.textureDisposed, h.stats.textureConstructed, 'Every GPU texture disposed');
        assert.equal(h.stats.rendererDisposed, h.stats.rendererConstructed, 'Every renderer disposed');
        assert.equal(h.mod.getHandTextureCacheStats().refCount, 0);
      } finally {
        h.cleanup();
      }
    });
  });

  describe('5. Preference Defaults & KeyboardGuide Integration Integrity', () => {
    it('preserves handGuide:true and keyboardGuide:true as unmodified defaults and respects saved preferences', () => {
      const prevStorage = globalThis.localStorage;
      const store = new Map();
      globalThis.localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
      };
      try {
        const defaults = getGuidePreferences();
        assert.equal(defaults.keyboardGuide, true);
        assert.equal(defaults.handGuide, true);

        saveGuidePreferences(true, false);
        const updated = getGuidePreferences();
        assert.equal(updated.keyboardGuide, true);
        assert.equal(updated.handGuide, false);
      } finally {
        globalThis.localStorage = prevStorage;
      }
    });

    it('preserves independent KeyboardGuide and reduced-motion behavior cleanly', async () => {
      const kgSrc = fs.readFileSync(path.join(srcRoot, 'components/academy/KeyboardGuide.jsx'), 'utf8');
      assert.ok(kgSrc.includes("const Hand3DGuide = lazy(() => import('./Hand3DGuide'));"));
      assert.ok(kgSrc.includes('{handGuideVisible && ('));

      const h = await createHand3dTestHarness({ reducedMotion: true });
      try {
        h.mount();
        await h.flushAll();
        assert.equal(h.stats.renderWithMapCount, 1, 'Static textured hands still render under reduced-motion');
        h.getBridge().triggerKeystroke('f');
        h.flushRaf(16.7);
        assert.equal(h.stats.renderWithMapCount, 1, 'Reduced-motion skips animated keystroke redraws');
      } finally {
        h.unmount();
        h.cleanup();
      }
    });
  });
});
