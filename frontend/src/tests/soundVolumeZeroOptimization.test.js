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

function createAudioSpyTracker() {
  const tracker = {
    contextsCreated: 0,
    resumeCalls: 0,
    suspendCalls: 0,
    gainNodes: 0,
    oscNodes: 0,
    biquadNodes: 0,
    bufferSourceNodes: 0,
    compressorNodes: 0,
    buffersCreated: 0,
    lastMasterGainValue: null,
    contexts: [],
    resetCounters() {
      this.contextsCreated = 0;
      this.resumeCalls = 0;
      this.suspendCalls = 0;
      this.gainNodes = 0;
      this.oscNodes = 0;
      this.biquadNodes = 0;
      this.bufferSourceNodes = 0;
      this.compressorNodes = 0;
      this.buffersCreated = 0;
    },
    get totalSynthesisNodes() {
      return this.gainNodes + this.oscNodes + this.biquadNodes + this.bufferSourceNodes + this.compressorNodes + this.buffersCreated;
    },
  };

  class MockAudioParam {
    constructor(onChange = null) {
      this.value = 0;
      this._onChange = onChange;
    }
    setValueAtTime(v) {
      this.value = v;
      if (this._onChange) this._onChange(v);
    }
    linearRampToValueAtTime(v) {
      this.value = v;
    }
    exponentialRampToValueAtTime(v) {
      this.value = v;
    }
  }

  class MockAudioContext {
    constructor() {
      tracker.contextsCreated += 1;
      this.state = 'running';
      this.currentTime = 1.0;
      this.sampleRate = 48000;
      this.destination = { _isDestination: true };
      tracker.contexts.push(this);
    }
    resume() {
      tracker.resumeCalls += 1;
      this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      tracker.suspendCalls += 1;
      this.state = 'suspended';
      return Promise.resolve();
    }
    createGain() {
      tracker.gainNodes += 1;
      const isMasterCandidate = tracker.gainNodes === 1;
      return {
        gain: new MockAudioParam((v) => {
          if (isMasterCandidate) tracker.lastMasterGainValue = v;
        }),
        connect: () => {},
        disconnect: () => {},
      };
    }
    createDynamicsCompressor() {
      tracker.compressorNodes += 1;
      return {
        threshold: new MockAudioParam(),
        knee: new MockAudioParam(),
        ratio: new MockAudioParam(),
        attack: new MockAudioParam(),
        release: new MockAudioParam(),
        connect: () => {},
      };
    }
    createOscillator() {
      tracker.oscNodes += 1;
      return {
        type: 'sine',
        frequency: new MockAudioParam(),
        connect: () => {},
        start: () => {},
        stop: () => {},
      };
    }
    createBiquadFilter() {
      tracker.biquadNodes += 1;
      return {
        type: 'bandpass',
        frequency: new MockAudioParam(),
        Q: new MockAudioParam(),
        connect: () => {},
      };
    }
    createBufferSource() {
      tracker.bufferSourceNodes += 1;
      return {
        buffer: null,
        connect: () => {},
        start: () => {},
        stop: () => {},
      };
    }
    createBuffer(_ch, len, sr) {
      tracker.buffersCreated += 1;
      const data = new Float32Array(len);
      return { sampleRate: sr, getChannelData: () => data };
    }
  }

  return { tracker, MockAudioContext };
}

function createDomEnvironment(MockAudioContext) {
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
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => docListeners.get(t)?.delete(fn),
  };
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
    constructor(type, init = {}) {
      this.type = type;
      this.key = init.key ?? null;
      this.newValue = init.newValue ?? null;
    }
  }

  const activeTimeouts = new Set();
  const activeChannels = [];
  class TrackedMessageChannel extends MessageChannel {
    constructor() { super(); activeChannels.push(this); }
  }

  let simNow = 1000;
  const mockPerf = { now: () => { simNow += 25; return simNow; } };

  const windowObj = {
    document,
    localStorage,
    location: { pathname: '/', search: '', origin: 'http://127.0.0.1:5173', hostname: '127.0.0.1' },
    navigator: { language: 'en-US' },
    performance: mockPerf,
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

  const cleanup = () => {
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    for (const ch of activeChannels) {
      try { ch.port1.close(); } catch {}
      try { ch.port2.close(); } catch {}
    }
    activeChannels.length = 0;
  };

  return { windowObj, localStorage, cleanup };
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
import { AuthProvider, useAuth } from '${path.join(srcRoot, 'context/AuthContext.jsx').replace(/\\/g, '/')}';
import { SoundProvider, useKeyboardSound } from '${path.join(srcRoot, 'context/SoundContext.jsx').replace(/\\/g, '/')}';
import * as audioApi from '${keyboardAudioPath}';

globalThis.__AUDIO_API__ = audioApi;
globalThis.__SOUND_OBS__ = { latest: null };

function SoundProbe() {
  const auth = useAuth();
  const sound = useKeyboardSound();
  globalThis.__SOUND_OBS__.latest = sound;
  globalThis.__SOUND_OBS__.userId = auth.user?.id ?? null;
  return React.createElement('div', { 'data-vol': String(sound.volume) });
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

async function createIsolatedHarness(initialStorage = null) {
  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'phase5-4-3-vol-zero-mocks',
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

  const { tracker, MockAudioContext } = createAudioSpyTracker();
  const dom = createDomEnvironment(MockAudioContext);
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

  const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  const dispose = async () => {
    try {
      sandbox.__UNMOUNT__();
      await settle(15);
    } finally {
      dom.cleanup();
    }
  };

  return { sandbox, tracker, settle, dispose };
}

describe('Phase 5.4.3: Volume-Zero Audio Optimization', () => {
  it('1 & 3. Volume 0 creates zero AudioContexts and zero synthesis nodes across warm, typing, and preview', async () => {
    const h = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue', volume: 0 });
    try {
      h.sandbox.__MOUNT__();
      await h.settle();

      // Pointerdown prewarm trigger + direct warmAudioEngine
      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      const warmed = h.sandbox.__AUDIO_API__.warmAudioEngine();
      assert.equal(warmed, null);

      // Simulate 40 keystrokes through SoundProvider AND direct playKeySound calls
      for (let i = 0; i < 20; i++) {
        h.sandbox.__SOUND_OBS__.latest.playClick(i % 5 === 0);
        h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', i % 4 === 0, false);
      }
      h.sandbox.__SOUND_OBS__.latest.previewSound('buckling-spring');
      h.sandbox.__AUDIO_API__.playKeySound('box-jade', false, true);

      assert.equal(h.tracker.contextsCreated, 0, 'Must create 0 AudioContexts when volume is 0');
      assert.equal(h.tracker.resumeCalls, 0, 'Must call resume() 0 times when volume is 0');
      assert.equal(h.tracker.totalSynthesisNodes, 0, 'Must allocate 0 synthesis nodes when volume is 0');
    } finally {
      await h.dispose();
    }
  });

  it('2. Volume 0 does not resume an existing suspended AudioContext unnecessarily', async () => {
    const h = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue', volume: 0.5 });
    try {
      h.sandbox.__MOUNT__();
      await h.settle();

      // First play initializes an AudioContext cleanly at nonzero volume
      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.contextsCreated, 1);
      assert.ok(h.tracker.totalSynthesisNodes > 0);

      // Suspend the existing AudioContext, lower volume to 0, and reset counters
      h.tracker.contexts[0].state = 'suspended';
      h.sandbox.__SOUND_OBS__.latest.setVolume(0);
      await h.settle();
      h.tracker.resetCounters();

      for (let i = 0; i < 10; i++) {
        h.sandbox.__SOUND_OBS__.latest.playClick(false);
        h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
        h.sandbox.__AUDIO_API__.warmAudioEngine();
      }

      assert.equal(h.tracker.contextsCreated, 0);
      assert.equal(h.tracker.resumeCalls, 0, 'Existing suspended AudioContext must not be resumed at volume 0');
      assert.equal(h.tracker.totalSynthesisNodes, 0);
    } finally {
      await h.dispose();
    }
  });

  it('4 & 5. Raising volume from 0 restores AudioContext creation, resume, and normal playback', async () => {
    const h = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue', volume: 0 });
    try {
      h.sandbox.__MOUNT__();
      await h.settle();

      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.contextsCreated, 0);
      assert.equal(h.tracker.totalSynthesisNodes, 0);

      // User raises volume > 0
      h.sandbox.__SOUND_OBS__.latest.setVolume(0.6);
      await h.settle();
      h.sandbox.__SOUND_OBS__.latest.playClick(false);

      assert.equal(h.tracker.contextsCreated, 1, 'AudioContext must be created once volume rises above 0');
      assert.ok(h.tracker.oscNodes > 0 && h.tracker.gainNodes > 0, 'Synthesis nodes must be allocated at volume > 0');
      assert.equal(h.tracker.lastMasterGainValue, 0.6);

      // Lower back to 0, suspend context, then raise to 0.35 -> resumes and plays again
      h.sandbox.__SOUND_OBS__.latest.setVolume(0);
      await h.settle();
      h.tracker.contexts[0].state = 'suspended';
      h.tracker.resetCounters();

      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.resumeCalls, 0);
      assert.equal(h.tracker.totalSynthesisNodes, 0);

      h.sandbox.__SOUND_OBS__.latest.setVolume(0.35);
      await h.settle();
      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.resumeCalls, 1);
      assert.ok(h.tracker.oscNodes > 0);
    } finally {
      await h.dispose();
    }
  });

  it('6. Sound disabled (enabled: false) still returns cleanly with 0 AudioContexts and 0 nodes even at nonzero volume', async () => {
    const h = await createIsolatedHarness({ enabled: false, profile: 'mechanical-blue', volume: 0.8 });
    try {
      h.sandbox.__MOUNT__();
      await h.settle();

      h.sandbox.dispatchEvent(new h.sandbox.Event('pointerdown'));
      assert.equal(h.sandbox.__AUDIO_API__.warmAudioEngine(), null);
      for (let i = 0; i < 15; i++) {
        h.sandbox.__SOUND_OBS__.latest.playClick(false);
        h.sandbox.__AUDIO_API__.playKeySound('mechanical-blue', false, false);
      }

      assert.equal(h.tracker.contextsCreated, 0);
      assert.equal(h.tracker.totalSynthesisNodes, 0);
    } finally {
      await h.dispose();
    }
  });

  it('7 & 8. Missing or invalid stored volume preserves default 0.75 normalization while negative clamped volume skips playback', async () => {
    // Missing volume defaults to 0.75 -> normal audio plays
    const hMissing = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue' });
    try {
      hMissing.sandbox.__MOUNT__();
      await hMissing.settle();
      assert.equal(hMissing.sandbox.__SOUND_OBS__.latest.volume, 0.75);
      hMissing.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(hMissing.tracker.contextsCreated, 1);
      assert.ok(hMissing.tracker.totalSynthesisNodes > 0);
    } finally {
      await hMissing.dispose();
    }

    // Invalid string volume "0" falls back to default 0.75 -> not treated as 0
    const hInvalidStr = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue', volume: '0' });
    try {
      hInvalidStr.sandbox.__MOUNT__();
      await hInvalidStr.settle();
      assert.equal(hInvalidStr.sandbox.__SOUND_OBS__.latest.volume, 0.75);
      hInvalidStr.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(hInvalidStr.tracker.contextsCreated, 1);
      assert.ok(hInvalidStr.tracker.oscNodes > 0);
    } finally {
      await hInvalidStr.dispose();
    }

    // Negative volume clamps to 0 -> skips audio creation cleanly
    const hNeg = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue', volume: -0.5 });
    try {
      hNeg.sandbox.__MOUNT__();
      await hNeg.settle();
      assert.equal(hNeg.sandbox.__SOUND_OBS__.latest.volume, 0);
      hNeg.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(hNeg.tracker.contextsCreated, 0);
      assert.equal(hNeg.tracker.totalSynthesisNodes, 0);
    } finally {
      await hNeg.dispose();
    }
  });

  it('9. All 20 sound profiles continue to synthesize normally with nonzero volume (silent-office silent)', async () => {
    const h = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue', volume: 0.75 });
    try {
      h.sandbox.__MOUNT__();
      await h.settle();

      for (let i = 0; i < h.sandbox.__AUDIO_API__.SOUND_PROFILES.length; i++) {
        const p = h.sandbox.__AUDIO_API__.SOUND_PROFILES[i];
        // Wait 140ms mid-sweep so activeVoiceCount (MAX_CONCURRENT_VOICES = 12) drains via 120ms cleanup timers
        if (i === 10) {
          await h.settle(140);
        }
        h.tracker.resetCounters();
        h.sandbox.__AUDIO_API__.playKeySound(p.id, false, false);
        if (p.id === 'silent-office') {
          assert.equal(h.tracker.totalSynthesisNodes, 0, 'silent-office must stay silent');
        } else {
          assert.ok(h.tracker.oscNodes + h.tracker.bufferSourceNodes > 0, `Profile ${p.id} must synthesize audio at nonzero volume`);
        }
      }
      assert.equal(h.tracker.contexts.length, 1, 'Should initialize one AudioContext and reuse it across all profiles');
    } finally {
      await h.dispose();
    }
  });

  it('10. Cross-tab StorageEvent volume updates enforce volume-0 skip and restore synthesis cleanly', async () => {
    const h = await createIsolatedHarness({ enabled: true, profile: 'mechanical-blue', volume: 0 });
    try {
      h.sandbox.__MOUNT__();
      await h.settle();
      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.contextsCreated, 0);

      // Other tab raises volume to 0.65
      const raisePayload = JSON.stringify({ enabled: true, profile: 'holy-panda', volume: 0.65 });
      h.sandbox.localStorage.setItem('keyflow_keyboard_sound_settings_v1', raisePayload);
      h.sandbox.dispatchEvent(new h.sandbox.StorageEvent('storage', { key: 'keyflow_keyboard_sound_settings_v1', newValue: raisePayload }));
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.65);
      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.contextsCreated, 1);
      assert.ok(h.tracker.totalSynthesisNodes > 0);

      // Other tab drops volume back to 0
      h.tracker.resetCounters();
      const mutePayload = JSON.stringify({ enabled: true, profile: 'holy-panda', volume: 0 });
      h.sandbox.localStorage.setItem('keyflow_keyboard_sound_settings_v1', mutePayload);
      h.sandbox.dispatchEvent(new h.sandbox.StorageEvent('storage', { key: 'keyflow_keyboard_sound_settings_v1', newValue: mutePayload }));
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0);
      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.totalSynthesisNodes, 0);
    } finally {
      await h.dispose();
    }
  });

  it('11. AuthContext-synchronized volume 0 skips audio and account switch to volume > 0 restores playback', async () => {
    const h = await createIsolatedHarness(null);
    try {
      h.sandbox.__API_MOCK__.users.clerk_zero_user = {
        id: 501,
        clerk_id: 'clerk_zero_user',
        preferences: { sound_volume: 0 },
      };
      h.sandbox.__API_MOCK__.users.clerk_loud_user = {
        id: 502,
        clerk_id: 'clerk_loud_user',
        preferences: { sound_volume: 0.85, sound_profile: 'topre-electro', sound_enabled: true },
      };

      h.sandbox.__MOUNT__();
      await h.settle();

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_zero_user' } });
      await h.settle(40);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0);

      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      h.sandbox.__SOUND_OBS__.latest.previewSound('mechanical-blue');
      assert.equal(h.tracker.contextsCreated, 0);
      assert.equal(h.tracker.totalSynthesisNodes, 0);

      // Switch to user with sound_volume: 0.85
      await h.sandbox.__MOCK_CLERK__.singleton.signOut();
      await h.settle(25);
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_loud_user' } });
      await h.settle(40);

      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.85);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'topre-electro');
      h.sandbox.__SOUND_OBS__.latest.playClick(false);
      assert.equal(h.tracker.contextsCreated, 1);
      assert.ok(h.tracker.oscNodes > 0);
    } finally {
      await h.dispose();
    }
  });
});
