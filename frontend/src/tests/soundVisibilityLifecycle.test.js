import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');
const keyboardAudioPath = path.join(srcRoot, 'utils/keyboardAudio.js').replace(/\\/g, '/');

function createAudioSpyTracker({
  suspendReject = false,
  resumeReject = false,
  deferSuspend = false,
  deferResume = false,
  initialCtxState = 'running',
} = {}) {
  const tracker = {
    contextsCreated: 0,
    suspendCalls: 0,
    resumeCalls: 0,
    gainNodes: 0,
    oscNodes: 0,
    biquadNodes: 0,
    bufferSourceNodes: 0,
    compressorNodes: 0,
    buffersCreated: 0,
    contexts: [],
    pendingSuspends: [],
    pendingResumes: [],
    resetCounters() {
      this.suspendCalls = 0;
      this.resumeCalls = 0;
      this.gainNodes = 0;
      this.oscNodes = 0;
      this.biquadNodes = 0;
      this.bufferSourceNodes = 0;
      this.compressorNodes = 0;
      this.buffersCreated = 0;
    },
    get totalNodes() {
      return this.gainNodes + this.oscNodes + this.biquadNodes + this.bufferSourceNodes + this.compressorNodes + this.buffersCreated;
    },
  };

  class MockAudioParam {
    constructor() { this.value = 0; }
    setValueAtTime(v) { this.value = v; }
    linearRampToValueAtTime(v) { this.value = v; }
    exponentialRampToValueAtTime(v) { this.value = v; }
  }

  class MockAudioContext {
    constructor() {
      tracker.contextsCreated += 1;
      this.state = initialCtxState;
      this.currentTime = 1.0;
      this.sampleRate = 48000;
      this.destination = {};
      tracker.contexts.push(this);
    }
    suspend() {
      tracker.suspendCalls += 1;
      if (suspendReject) {
        return Promise.reject(new Error('mock suspend failed'));
      }
      if (deferSuspend) {
        return new Promise((resolve) => {
          tracker.pendingSuspends.push(() => {
            if (this.state !== 'closed') this.state = 'suspended';
            resolve();
          });
        });
      }
      if (this.state !== 'closed') this.state = 'suspended';
      return Promise.resolve();
    }
    resume() {
      tracker.resumeCalls += 1;
      if (resumeReject) {
        return Promise.reject(new Error('mock resume blocked'));
      }
      if (deferResume) {
        return new Promise((resolve) => {
          tracker.pendingResumes.push(() => {
            if (this.state !== 'closed') this.state = 'running';
            resolve();
          });
        });
      }
      if (this.state !== 'closed') this.state = 'running';
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    createGain() {
      tracker.gainNodes += 1;
      return { gain: new MockAudioParam(), connect: () => {}, disconnect: () => {} };
    }
    createDynamicsCompressor() {
      tracker.compressorNodes += 1;
      return { threshold: new MockAudioParam(), knee: new MockAudioParam(), ratio: new MockAudioParam(), attack: new MockAudioParam(), release: new MockAudioParam(), connect: () => {} };
    }
    createOscillator() {
      tracker.oscNodes += 1;
      return { type: 'sine', frequency: new MockAudioParam(), connect: () => {}, start: () => {}, stop: () => {} };
    }
    createBiquadFilter() {
      tracker.biquadNodes += 1;
      return { type: 'bandpass', frequency: new MockAudioParam(), Q: new MockAudioParam(), connect: () => {} };
    }
    createBufferSource() {
      tracker.bufferSourceNodes += 1;
      return { buffer: null, connect: () => {}, start: () => {}, stop: () => {} };
    }
    createBuffer(_ch, len, sr) {
      tracker.buffersCreated += 1;
      return { sampleRate: sr, getChannelData: () => new Float32Array(len) };
    }
  }

  return { tracker, MockAudioContext };
}

function createDomEnvironment(MockAudioContext, { includeVisibilityApi = true, hasUserActivationApi = false, hasBeenActive = false } = {}) {
  const storage = new Map();
  const winListeners = new Map();
  const docListeners = new Map();

  class DomNode {
    constructor(nodeType, nodeName) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.parentNode = null;
      this.childNodes = [];
      this.ownerDocument = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] || null : null;
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const item of [...child.childNodes]) this.appendChild(item);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.nodeType === 11) {
        for (const item of [...child.childNodes]) this.insertBefore(item, ref);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(ref);
      if (idx === -1) return this.appendChild(child);
      child.parentNode = this;
      this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  class DomElement extends DomNode {
    constructor(tagName) {
      super(1, String(tagName).toUpperCase());
      this.tagName = this.nodeName;
      this.attributes = new Map();
      this.style = { setProperty: () => {}, removeProperty: () => {} };
      this.listeners = new Map();
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  }

  class DomText extends DomNode { constructor(val) { super(3, '#text'); this.nodeValue = String(val); } }
  class DomComment extends DomNode { constructor(val) { super(8, '#comment'); this.nodeValue = String(val); } }
  class DomFragment extends DomNode { constructor() { super(11, '#document-fragment'); } }

  const rootEl = new DomElement('div');
  rootEl.setAttribute('id', 'root');
  const docEl = new DomElement('html');
  const headEl = new DomElement('head');
  const bodyEl = new DomElement('body');
  bodyEl.appendChild(rootEl);
  docEl.appendChild(headEl);
  docEl.appendChild(bodyEl);

  let hiddenFlag = false;
  let visibilityStateVal = 'visible';

  const document = {
    nodeType: 9,
    documentElement: docEl,
    head: headEl,
    body: bodyEl,
    activeElement: bodyEl,
    createElement: (t) => { const el = new DomElement(t); el.ownerDocument = document; return el; },
    createElementNS: (_ns, t) => { const el = new DomElement(t); el.ownerDocument = document; return el; },
    createTextNode: (v) => { const n = new DomText(v); n.ownerDocument = document; return n; },
    createComment: (v) => { const n = new DomComment(v); n.ownerDocument = document; return n; },
    createDocumentFragment: () => { const n = new DomFragment(); n.ownerDocument = document; return n; },
    getElementById: (id) => (id === 'root' ? rootEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  if (includeVisibilityApi) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenFlag });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibilityStateVal });
    document.addEventListener = (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t).add(fn);
    };
    document.removeEventListener = (t, fn) => docListeners.get(t)?.delete(fn);
    document.dispatchEvent = (e) => {
      const set = docListeners.get(e?.type);
      if (set) for (const fn of [...set]) fn(e);
      return true;
    };
  }

  docEl.ownerDocument = document;
  bodyEl.ownerDocument = document;
  rootEl.ownerDocument = document;

  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); },
    clear: () => { storage.clear(); },
  };

  class MockEvent { constructor(type) { this.type = type; } }
  class MockCustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  class MockStorageEvent {
    constructor(type, init = {}) { this.type = type; this.key = init.key ?? null; this.newValue = init.newValue ?? null; }
  }

  const activeTimeouts = new Set();
  const activeChannels = [];
  class TrackedMessageChannel extends MessageChannel {
    constructor() { super(); activeChannels.push(this); }
  }

  let simNow = 1000;
  const navigatorObj = { language: 'en-US' };
  if (hasUserActivationApi) {
    navigatorObj.userActivation = { hasBeenActive };
  }

  const windowObj = {
    document,
    localStorage,
    location: { pathname: '/', search: '', origin: 'http://127.0.0.1:5173', hostname: '127.0.0.1' },
    navigator: navigatorObj,
    performance: { now: () => { simNow += 25; return simNow; } },
    console,
    AudioContext: MockAudioContext,
    Event: MockEvent,
    CustomEvent: MockCustomEvent,
    StorageEvent: MockStorageEvent,
    Node: DomNode,
    Element: DomElement,
    HTMLElement: DomElement,
    HTMLInputElement: DomElement,
    HTMLIFrameElement: class HTMLIFrameElement extends DomElement {},
    Document: Object,
    queueMicrotask,
    setTimeout: (...args) => { const id = setTimeout(...args); activeTimeouts.add(id); return id; },
    clearTimeout: (id) => { activeTimeouts.delete(id); clearTimeout(id); },
    MessageChannel: TrackedMessageChannel,
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => winListeners.get(t)?.delete(fn),
    dispatchEvent: (e) => {
      const set = winListeners.get(e?.type);
      if (set) for (const fn of [...set]) fn(e);
      return true;
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  };

  const setVisibility = (hidden) => {
    hiddenFlag = Boolean(hidden);
    visibilityStateVal = hiddenFlag ? 'hidden' : 'visible';
    if (navigatorObj.userActivation && hiddenFlag === false) {
      // preserve current hasBeenActive unless test flips it
    }
    if (typeof document.dispatchEvent === 'function') {
      document.dispatchEvent(new MockEvent('visibilitychange'));
    }
  };

  const cleanup = () => {
    winListeners.clear();
    docListeners.clear();
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    for (const ch of activeChannels) {
      try { ch.port1.close(); } catch {}
      try { ch.port2.close(); } catch {}
    }
    activeChannels.length = 0;
  };

  return { windowObj, localStorage, navigatorObj, setVisibility, docListeners, winListeners, cleanup };
}

const CLERK_MOCK_SOURCE = `
import React from 'react';
const st = globalThis.__MOCK_CLERK__ = {
  isLoaded: true, isSignedIn: false, user: null, isSignInLoaded: true, isSignUpLoaded: true,
  loaded: true, client: { signIn: null, signUp: null },
  singleton: { loaded: true, status: 'ready', client: { signIn: null, signUp: null }, session: null, user: null, openSignIn: () => {}, openSignUp: () => {}, signOut: async () => { st.emit({ isSignedIn: false, user: null }); }, addListener: () => () => {} },
  listeners: new Set(),
  emit(patch) { Object.assign(st, patch); for (const fn of [...st.listeners]) fn(); },
};
function useSub() {
  const [, bump] = React.useReducer((x) => x + 1, 0);
  React.useEffect(() => { st.listeners.add(bump); return () => st.listeners.delete(bump); }, []);
  return st;
}
export function useAuth() { const s = useSub(); return { isLoaded: s.isLoaded, isSignedIn: s.isSignedIn, getToken: async () => (s.isSignedIn ? ('tok_' + (s.user?.id || '1')) : null) }; }
export function useUser() { const s = useSub(); return { isLoaded: s.isLoaded, isSignedIn: s.isSignedIn, user: s.user }; }
export function useClerk() { useSub(); return st.singleton; }
export function useSignIn() { const s = useSub(); return { isLoaded: s.isSignInLoaded, signIn: s.client.signIn }; }
export function useSignUp() { const s = useSub(); return { isLoaded: s.isSignUpLoaded, signUp: s.client.signUp }; }
`;

const API_MOCK_SOURCE = `
let storedToken = null;
const apiState = globalThis.__API_MOCK__ = { users: {} };
export function registerTokenGetter() {}
export function getTokenGetter() { return null; }
export function setStoredToken(t) { storedToken = t; }
export function clearStoredToken() { storedToken = null; }
export function getStoredToken() { return storedToken; }
export const authAPI = {
  clerkSync: async ({ clerk_id }) => ({ data: { user: apiState.users[clerk_id] || { id: 99, clerk_id, preferences: {} }, access: 'jwt' } }),
  me: async () => ({ data: null }),
  logout: async () => ({ data: { ok: true } }),
};
export const profileAPI = { updatePreferences: async () => ({ data: {} }) };
export const lessonsAPI = { getProgressSummary: async () => ({ data: { lessons: {}, stageProgress: {}, unlockedStages: [1] } }), recordProgress: async () => ({ data: {} }) };
export const gamesAPI = { getRecords: async () => ({ data: null }), recordSession: async () => ({ data: {} }) };
export const practiceAPI = { getHistory: async () => ({ data: { results: [] } }), recordSession: async () => ({ data: {} }) };
export default {};
`;

const ENTRY_SOURCE = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from '${path.join(srcRoot, 'context/AuthContext.jsx').replace(/\\/g, '/')}';
import { SoundProvider, useKeyboardSound } from '${path.join(srcRoot, 'context/SoundContext.jsx').replace(/\\/g, '/')}';
import * as audioApi from '${keyboardAudioPath}';

globalThis.__AUDIO_API__ = audioApi;
globalThis.__SOUND_OBS__ = { latest: null };

function SoundProbe() {
  const sound = useKeyboardSound();
  globalThis.__SOUND_OBS__.latest = sound;
  return React.createElement('div', { 'data-profile': sound.soundProfile });
}

let root = null;
globalThis.__MOUNT__ = () => {
  const el = document.getElementById('root');
  if (root) root.unmount();
  root = createRoot(el);
  root.render(
    React.createElement(
      AuthProvider,
      { isClerkConfigured: true },
      React.createElement(SoundProvider, null, React.createElement(SoundProbe))
    )
  );
};
globalThis.__UNMOUNT__ = () => { if (root) { root.unmount(); root = null; } };
`;

async function createVisibilityHarness({
  initialStorage = null,
  audioOpts = {},
  domOpts = {},
  mountReact = false,
} = {}) {
  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'phase5-4-4-visibility-mocks',
        resolveId(id, importer) {
          if (id === 'virtual:entry.js') return id;
          if (id === '@clerk/react') return 'virtual:clerk.js';
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id === 'axios' || id.includes('/utils/api') || id.endsWith('/api') || id.endsWith('/api.js')) return 'virtual:api.js';
          if (id.startsWith('.') && importer && !importer.startsWith('virtual:')) {
            const base = path.resolve(path.dirname(importer), id);
            for (const ext of ['', '.js', '.jsx']) {
              if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext;
            }
          }
          return null;
        },
        load(id) {
          if (id === 'virtual:entry.js') return ENTRY_SOURCE;
          if (id === 'virtual:clerk.js') return CLERK_MOCK_SOURCE;
          if (id === 'virtual:api.js') return API_MOCK_SOURCE;
          return null;
        },
      },
    ],
  });

  const generated = await bundle.generate({ format: 'cjs' });
  await bundle.close();

  const { tracker, MockAudioContext } = createAudioSpyTracker(audioOpts);
  const dom = createDomEnvironment(MockAudioContext, domOpts);
  if (initialStorage !== null) {
    dom.localStorage.setItem('keyflow_keyboard_sound_settings_v1', JSON.stringify(initialStorage));
  }

  const sandbox = {
    ...dom.windowObj,
    module: { exports: {} },
    exports: {},
    require: () => { throw new Error('unexpected require'); },
    process,
    Buffer,
    URL,
    TextEncoder,
    TextDecoder,
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInContext(generated.output[0].code, sandbox);

  if (mountReact) {
    sandbox.__MOUNT__();
    await new Promise((r) => setTimeout(r, 30));
  }

  const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  const dispose = async () => {
    try {
      sandbox.__UNMOUNT__();
      await settle(15);
    } finally {
      dom.cleanup();
    }
  };

  return { sandbox, dom, tracker, settle, dispose };
}

describe('Phase 5.4.4: AudioContext Visibility Lifecycle Optimization', () => {
  it('1 & 5. Hidden document suspends an existing running AudioContext once without duplicate suspend calls', async () => {
    const h = await createVisibilityHarness({ initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 } });
    try {
      h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
      assert.equal(h.tracker.contextsCreated, 1);
      assert.equal(h.tracker.contexts[0].state, 'running');

      h.dom.setVisibility(true);
      await h.settle();
      // Repeated hidden events must not issue duplicate suspend() calls
      h.dom.setVisibility(true);
      h.dom.setVisibility(true);
      await h.settle();

      assert.equal(h.tracker.suspendCalls, 1);
      assert.equal(h.tracker.contexts[0].state, 'suspended');
    } finally {
      await h.dispose();
    }
  });

  it('2 & 3. Hidden and visible events never create an AudioContext by themselves', async () => {
    const h = await createVisibilityHarness({ initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 } });
    try {
      assert.equal(h.tracker.contextsCreated, 0);

      h.dom.setVisibility(true);
      await h.settle();
      assert.equal(h.tracker.contextsCreated, 0);
      assert.equal(h.tracker.suspendCalls, 0);

      // Even calling warmAudioEngine() while hidden must not allocate AudioContext
      assert.equal(h.sandbox.__AUDIO_API__.warmAudioEngine(), null);
      assert.equal(h.tracker.contextsCreated, 0);

      h.dom.setVisibility(false);
      await h.settle();
      h.dom.setVisibility(false);
      await h.settle();
      assert.equal(h.tracker.contextsCreated, 0);
      assert.equal(h.tracker.resumeCalls, 0);
    } finally {
      await h.dispose();
    }
  });

  it('4 & 6. Returning visible respects autoplay restrictions (no auto-resume without prior gesture) and lets next user gesture resume without duplicates', async () => {
    const h = await createVisibilityHarness({
      initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      domOpts: { hasUserActivationApi: true, hasBeenActive: false },
    });
    try {
      // AudioContext created programmatically without gesture event
      h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
      assert.equal(h.tracker.contexts[0].state, 'running');

      h.dom.setVisibility(true);
      await h.settle();
      assert.equal(h.tracker.suspendCalls, 1);
      assert.equal(h.tracker.contexts[0].state, 'suspended');

      // Returning visible without prior user gesture must not violate autoplay
      h.dom.setVisibility(false);
      h.dom.setVisibility(false);
      await h.settle();
      assert.equal(h.tracker.resumeCalls, 0);
      assert.equal(h.tracker.contexts[0].state, 'suspended');

      // Next valid user gesture resumes AudioContext once
      h.dom.navigatorObj.userActivation.hasBeenActive = true;
      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      await h.settle();
      assert.equal(h.tracker.resumeCalls, 1);
      assert.equal(h.tracker.contexts[0].state, 'running');

      // Repeated visible + hide + repeated visible when already gesture-unlocked resumes at most once per visible transition
      h.dom.setVisibility(true);
      await h.settle();
      assert.equal(h.tracker.suspendCalls, 2);
      assert.equal(h.tracker.contexts[0].state, 'suspended');

      h.dom.setVisibility(false);
      h.dom.setVisibility(false);
      h.dom.setVisibility(false);
      await h.settle();
      assert.equal(h.tracker.resumeCalls, 2);
      assert.equal(h.tracker.contexts[0].state, 'running');
    } finally {
      await h.dispose();
    }
  });

  it('7. An AudioContext already suspended before hiding does not trigger redundant suspend or unpermitted auto-resume', async () => {
    const h = await createVisibilityHarness({
      initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      audioOpts: { initialCtxState: 'suspended' },
    });
    try {
      // Simulate context sitting in suspended state
      h.sandbox.__AUDIO_API__.getAudioContext();
      await h.settle();
      h.tracker.contexts[0].state = 'suspended';
      h.tracker.resetCounters();

      h.dom.setVisibility(true);
      await h.settle();
      assert.equal(h.tracker.suspendCalls, 0);
      assert.equal(h.tracker.contexts[0].state, 'suspended');

      h.dom.setVisibility(false);
      await h.settle();
      assert.equal(h.tracker.resumeCalls, 0);

      // Valid user interaction unlocks it cleanly
      h.sandbox.dispatchEvent(new h.sandbox.Event('keydown'));
      await h.settle();
      assert.equal(h.tracker.resumeCalls, 1);
      assert.equal(h.tracker.contexts[0].state, 'running');
    } finally {
      await h.dispose();
    }
  });

  it('8. A closed AudioContext never crashes visibility handlers and safely re-initializes on subsequent playback', async () => {
    const h = await createVisibilityHarness({ initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 } });
    try {
      h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
      assert.equal(h.tracker.contextsCreated, 1);

      await h.tracker.contexts[0].close();
      assert.equal(h.tracker.contexts[0].state, 'closed');

      assert.doesNotThrow(() => {
        h.dom.setVisibility(true);
        h.dom.setVisibility(false);
        h.sandbox.__AUDIO_API__.updateMasterVolume(0.5);
      });
      await h.settle();
      assert.equal(h.tracker.suspendCalls, 0);
      assert.equal(h.tracker.resumeCalls, 0);

      // Next playback creates a clean replacement AudioContext
      h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
      assert.equal(h.tracker.contextsCreated, 2);
      assert.equal(h.tracker.contexts[1].state, 'running');
    } finally {
      await h.dispose();
    }
  });

  it('9. Missing visibility APIs do not crash initialization or audio playback', async () => {
    const h = await createVisibilityHarness({
      initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      domOpts: { includeVisibilityApi: false },
    });
    try {
      assert.doesNotThrow(() => {
        h.sandbox.__AUDIO_API__.warmAudioEngine();
        h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
      });
      assert.equal(h.tracker.contextsCreated, 1);
      assert.ok(h.tracker.totalNodes > 0);
    } finally {
      await h.dispose();
    }
  });

  it('10. Rejected suspend() and resume() promises are caught internally without unhandled rejections', async () => {
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const h = await createVisibilityHarness({
      initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      audioOpts: { suspendReject: true, resumeReject: true },
    });
    try {
      h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
      h.dom.setVisibility(true);
      await h.settle();
      h.dom.setVisibility(false);
      await h.settle();
      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      await h.settle();

      assert.equal(unhandled.length, 0, 'Must never emit unhandledRejection on suspend/resume failures');
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await h.dispose();
    }
  });

  it('Stale async suspend/resume operations across rapid visibility flips do not leave inconsistent state', async () => {
    const h = await createVisibilityHarness({
      initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      audioOpts: { deferSuspend: true, deferResume: true },
    });
    try {
      // User clicks to unlock & run audio
      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      await h.settle();
      assert.equal(h.tracker.contexts[0].state, 'running');

      // Flip hidden (async suspend in-flight), then rapidly return visible before suspend resolves
      h.dom.setVisibility(true);
      assert.equal(h.tracker.suspendCalls, 1);
      h.dom.setVisibility(false);

      // Now stale suspend settles -> lifecycle recognizes epoch moved back to visible and schedules resume
      while (h.tracker.pendingSuspends.length) h.tracker.pendingSuspends.shift()();
      await h.settle();
      assert.equal(h.tracker.resumeCalls, 1);

      // Rapidly flip hidden again while resume is still pending -> once resume settles, lifecycle suspends cleanly
      h.dom.setVisibility(true);
      while (h.tracker.pendingResumes.length) h.tracker.pendingResumes.shift()();
      await h.settle();
      while (h.tracker.pendingSuspends.length) h.tracker.pendingSuspends.shift()();
      await h.settle();

      assert.equal(h.tracker.contexts[0].state, 'suspended');
    } finally {
      await h.dispose();
    }
  });

  it('11 & 12. Volume 0 and enabled: false still allocate 0 AudioContexts and 0 nodes across hidden/visible cycles', async () => {
    for (const cfg of [
      { enabled: true, profile: 'mechanical-blue', volume: 0 },
      { enabled: false, profile: 'mechanical-blue', volume: 0.75 },
    ]) {
      const h = await createVisibilityHarness({ initialStorage: cfg, mountReact: true });
      try {
        h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
        h.dom.setVisibility(true);
        await h.settle();
        h.dom.setVisibility(false);
        await h.settle();
        h.sandbox.dispatchEvent(new h.sandbox.Event('keydown'));
        h.sandbox.__SOUND_OBS__.latest.playClick(false);
        h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);

        assert.equal(h.tracker.contextsCreated, 0);
        assert.equal(h.tracker.suspendCalls, 0);
        assert.equal(h.tracker.resumeCalls, 0);
        assert.equal(h.tracker.totalNodes, 0);
      } finally {
        await h.dispose();
      }
    }
  });

  it('13, 14 & 15. All 20 profiles, cross-tab sync, and AuthContext sync continue working after returning from hidden tab', async () => {
    const h = await createVisibilityHarness({
      initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      mountReact: true,
    });
    try {
      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      await h.settle();
      assert.equal(h.tracker.contextsCreated, 1);

      // Hide and return visible + gesture
      h.dom.setVisibility(true);
      await h.settle();
      assert.equal(h.tracker.contexts[0].state, 'suspended');

      h.dom.setVisibility(false);
      await h.settle();
      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      await h.settle();
      assert.equal(h.tracker.contexts[0].state, 'running');

      // All 20 profiles work cleanly after visibility cycle
      for (let i = 0; i < h.sandbox.__AUDIO_API__.SOUND_PROFILES.length; i++) {
        const p = h.sandbox.__AUDIO_API__.SOUND_PROFILES[i];
        if (i === 10) await h.settle(140);
        h.tracker.resetCounters();
        h.sandbox.__AUDIO_API__.playKeySound(p.id, false, false);
        if (p.id === 'silent-office') {
          assert.equal(h.tracker.totalNodes, 0);
        } else {
          assert.ok(h.tracker.oscNodes + h.tracker.bufferSourceNodes > 0, `Expected ${p.id} to synthesize after visible return`);
        }
      }

      // Cross-tab storage sync preserves update after visibility cycle
      const payload = JSON.stringify({ enabled: true, profile: 'holy-panda', volume: 0.45 });
      h.dom.localStorage.setItem('keyflow_keyboard_sound_settings_v1', payload);
      h.sandbox.dispatchEvent(new h.sandbox.StorageEvent('storage', { key: 'keyflow_keyboard_sound_settings_v1', newValue: payload }));
      await h.settle();
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'holy-panda');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.45);

      // AuthContext sound sync works after visibility cycle
      h.sandbox.__API_MOCK__.users.clerk_vis = {
        id: 707,
        clerk_id: 'clerk_vis',
        preferences: { sound_enabled: true, sound_profile: 'topre-electro', sound_volume: 0.6 },
      };
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_vis' } });
      await h.settle(40);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'topre-electro');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.6);
    } finally {
      await h.dispose();
    }
  });

  it('Pre-gesture idle warmAudioEngine skips unauthorized resume, and real user gesture supersedes any pending pre-gesture resume promise', async () => {
    const h = await createVisibilityHarness({
      initialStorage: { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      domOpts: { hasUserActivationApi: true, hasBeenActive: false },
      audioOpts: { initialCtxState: 'suspended', deferResume: true },
    });
    try {
      const warmed = h.sandbox.__AUDIO_API__.warmAudioEngine();
      assert.ok(warmed, 'warmAudioEngine should still pre-allocate AudioContext pre-gesture');
      assert.equal(h.tracker.resumeCalls, 0, 'Pre-gesture idle warmup must not trigger autoplay resume()');

      // Even if a pre-gesture direct getAudioContext() initiated a pending resume(), a real user gesture still resumes
      h.sandbox.__AUDIO_API__.getAudioContext();
      assert.equal(h.tracker.resumeCalls, 1);
      assert.equal(h.tracker.pendingResumes.length, 1);

      h.dom.navigatorObj.userActivation.hasBeenActive = true;
      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      assert.equal(h.tracker.resumeCalls, 2, 'Real user gesture must not be blocked by pending pre-gesture resume');
      while (h.tracker.pendingResumes.length) h.tracker.pendingResumes.shift()();
      await h.settle();
      assert.equal(h.tracker.contexts[0].state, 'running');
    } finally {
      await h.dispose();
    }
  });
});
