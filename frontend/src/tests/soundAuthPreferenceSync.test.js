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

function createDomEnvironment() {
  const storage = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const dispatchedSoundEvents = [];
  const dispatchedSettingsUpdatedEvents = [];
  const audioTracker = {
    contextsCreated: 0,
    contexts: [],
    masterGainValues: [],
    totalSynthesisNodes: 0,
    oscNodes: 0,
    bufferSourceNodes: 0,
    resetCounters() {
      this.totalSynthesisNodes = 0;
      this.oscNodes = 0;
      this.bufferSourceNodes = 0;
      this.masterGainValues = [];
    },
  };

  class MockAudioParam {
    constructor(initial = 0, isMaster = false) {
      this.value = initial;
      this.isMaster = isMaster;
    }
    setValueAtTime(v) {
      this.value = v;
      if (this.isMaster) audioTracker.masterGainValues.push(v);
    }
    linearRampToValueAtTime(v) { this.value = v; }
    exponentialRampToValueAtTime(v) { this.value = v; }
  }

  class MockAudioContext {
    constructor() {
      audioTracker.contextsCreated += 1;
      audioTracker.contexts.push(this);
      this.state = 'running';
      this.currentTime = 0.05;
      this.sampleRate = 44100;
      this.destination = { kind: 'destination' };
      this._gainCount = 0;
    }
    resume() {
      if (this.state !== 'closed') this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      if (this.state !== 'closed') this.state = 'suspended';
      return Promise.resolve();
    }
    createGain() {
      this._gainCount += 1;
      const isMaster = this._gainCount === 1;
      audioTracker.totalSynthesisNodes += isMaster ? 0 : 1;
      return { gain: new MockAudioParam(0.75, isMaster), connect() {}, disconnect() {} };
    }
    createDynamicsCompressor() {
      return {
        threshold: new MockAudioParam(),
        knee: new MockAudioParam(),
        ratio: new MockAudioParam(),
        attack: new MockAudioParam(),
        release: new MockAudioParam(),
        connect() {},
      };
    }
    createOscillator() {
      audioTracker.totalSynthesisNodes += 1;
      audioTracker.oscNodes += 1;
      return { type: 'sine', frequency: new MockAudioParam(), connect() {}, start() {}, stop() {} };
    }
    createBiquadFilter() {
      audioTracker.totalSynthesisNodes += 1;
      return { type: 'lowpass', frequency: new MockAudioParam(), Q: new MockAudioParam(), connect() {} };
    }
    createBuffer(c, len, sr) {
      const ch = new Float32Array(len);
      return { numberOfChannels: c, length: len, sampleRate: sr, getChannelData: () => ch };
    }
    createBufferSource() {
      audioTracker.totalSynthesisNodes += 1;
      audioTracker.bufferSourceNodes += 1;
      return { buffer: null, connect() {}, start() {}, stop() {} };
    }
  }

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
    dispatchEvent(evt) {
      const set = this.listeners.get(evt?.type);
      if (set) for (const fn of [...set]) fn(evt);
      return true;
    }
  }

  class DomText extends DomNode {
    constructor(val) { super(3, '#text'); this.nodeValue = String(val); }
  }
  class DomComment extends DomNode {
    constructor(val) { super(8, '#comment'); this.nodeValue = String(val); }
  }
  class DomFragment extends DomNode {
    constructor() { super(11, '#document-fragment'); }
  }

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

  class MockEvent {
    constructor(type) { this.type = type; }
  }
  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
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
    constructor() {
      super();
      activeChannels.push(this);
    }
  }

  const windowObj = {
    document,
    localStorage,
    location: { pathname: '/', search: '', origin: 'http://127.0.0.1:5173', hostname: '127.0.0.1' },
    navigator: { language: 'en-US' },
    performance,
    console,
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
    setTimeout: (...args) => {
      const id = setTimeout(...args);
      activeTimeouts.add(id);
      return id;
    },
    clearTimeout: (id) => {
      activeTimeouts.delete(id);
      clearTimeout(id);
    },
    MessageChannel: TrackedMessageChannel,
    AudioContext: MockAudioContext,
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => winListeners.get(t)?.delete(fn),
    dispatchEvent: (e) => {
      if (e?.type === 'keyflow-sound-sync') {
        dispatchedSoundEvents.push({ ...e.detail });
      }
      if (e?.type === 'keyflow-sound-settings-updated') {
        dispatchedSettingsUpdatedEvents.push({ ...e.detail });
      }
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

  return { windowObj, localStorage, dispatchedSoundEvents, dispatchedSettingsUpdatedEvents, audioTracker, cleanup };
}

const CLERK_MOCK_SOURCE = `
import React from 'react';
const clerkSingleton = {
  loaded: true,
  status: 'ready',
  client: { signIn: null, signUp: null },
  session: null,
  user: null,
  openSignIn: () => {},
  openSignUp: () => {},
  signOut: async () => { st.emit({ isSignedIn: false, user: null }); },
  addListener: () => () => {},
};
const st = globalThis.__MOCK_CLERK__ = {
  isLoaded: true,
  isSignedIn: false,
  user: null,
  isSignInLoaded: true,
  isSignUpLoaded: true,
  loaded: true,
  client: { signIn: null, signUp: null },
  singleton: clerkSingleton,
  listeners: new Set(),
  emit(patch) {
    Object.assign(st, patch);
    clerkSingleton.session = st.isSignedIn ? { id: 'sess_' + (st.user?.id || '1') } : null;
    clerkSingleton.user = st.user;
    for (const fn of [...st.listeners]) fn();
  },
};
function useSub() {
  const [, bump] = React.useReducer((x) => x + 1, 0);
  React.useEffect(() => {
    st.listeners.add(bump);
    return () => st.listeners.delete(bump);
  }, []);
  return st;
}
export function useAuth() {
  const s = useSub();
  return {
    isLoaded: s.isLoaded,
    isSignedIn: s.isSignedIn,
    getToken: async () => (s.isSignedIn ? ('tok_' + (s.user?.id || '1')) : null),
  };
}
export function useUser() {
  const s = useSub();
  return { isLoaded: s.isLoaded, isSignedIn: s.isSignedIn, user: s.user };
}
export function useClerk() {
  useSub();
  return st.singleton;
}
export function useSignIn() {
  const s = useSub();
  return { isLoaded: s.isSignInLoaded, signIn: s.client.signIn };
}
export function useSignUp() {
  const s = useSub();
  return { isLoaded: s.isSignUpLoaded, signUp: s.client.signUp };
}
`;

const API_MOCK_SOURCE = `
let storedToken = null;
let tokenGetter = null;
const apiState = globalThis.__API_MOCK__ = {
  users: {},
  meUser: null,
  loginUser: null,
};

export function registerTokenGetter(fn) { tokenGetter = fn; }
export function getTokenGetter() { return tokenGetter; }
export function setStoredToken(t) { storedToken = t; }
export function clearStoredToken() { storedToken = null; }
export function getStoredToken() { return storedToken; }

export const authAPI = {
  clerkSync: async ({ clerk_id }) => {
    const u = apiState.users[clerk_id] || { id: 99, username: 'default', email: 'd@example.com', clerk_id, preferences: {} };
    return { data: { user: { ...u, preferences: u.preferences ? { ...u.preferences } : {} }, access: 'jwt_' + u.id } };
  },
  me: async () => ({ data: apiState.meUser }),
  login: async () => ({ data: { token: 'knox_tok', user: apiState.loginUser } }),
  register: async () => ({ data: { token: 'knox_tok', user: apiState.loginUser } }),
  googleLogin: async () => ({ data: { token: 'knox_tok', user: apiState.loginUser } }),
  logout: async () => ({ data: { ok: true } }),
};
export const profileAPI = { updatePreferences: async () => ({ data: {} }) };
export const lessonsAPI = {
  getProgressSummary: async () => ({ data: { lessons: {}, stageProgress: {}, unlockedStages: [1] } }),
  recordProgress: async () => ({ data: {} }),
};
export const gamesAPI = { getRecords: async () => ({ data: null }), recordSession: async () => ({ data: {} }) };
export const practiceAPI = { getHistory: async () => ({ data: { results: [] } }), recordSession: async () => ({ data: {} }) };
export default {};
`;

const ENTRY_SOURCE = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '${path.join(srcRoot, 'context/AuthContext.jsx').replace(/\\/g, '/')}';
import { SoundProvider, useKeyboardSound } from '${path.join(srcRoot, 'context/SoundContext.jsx').replace(/\\/g, '/')}';
import * as keyboardAudio from '${path.join(srcRoot, 'utils/keyboardAudio.js').replace(/\\/g, '/')}';

globalThis.__AUDIO_API__ = keyboardAudio;

const obs = globalThis.__OBS__ = {
  auth: null,
  sound: null,
};

function Probe() {
  const auth = useAuth();
  const sound = useKeyboardSound();
  obs.auth = {
    isAuthenticated: auth.isAuthenticated,
    isLoading: auth.isLoading,
    isAuthReady: auth.isAuthReady,
    userId: auth.user?.id ?? null,
    logout: auth.logout,
    login: auth.login,
  };
  obs.sound = {
    soundEnabled: sound.soundEnabled,
    soundProfile: sound.soundProfile,
    volume: sound.volume,
    isAudible: sound.isAudible,
    playClick: sound.playClick,
    toggleSound: sound.toggleSound,
    setSoundEnabled: sound.setSoundEnabled,
    setVolume: sound.setVolume,
  };
  return React.createElement('div', { 'data-uid': String(auth.user?.id ?? 'guest') });
}

let root = null;
globalThis.__MOUNT__ = ({ isClerkConfigured = true } = {}) => {
  const el = document.getElementById('root');
  if (root) root.unmount();
  root = createRoot(el);
  root.render(
    React.createElement(
      AuthProvider,
      { isClerkConfigured },
      React.createElement(SoundProvider, null, React.createElement(Probe))
    )
  );
};
globalThis.__UNMOUNT__ = () => {
  if (root) {
    root.unmount();
    root = null;
  }
};
`;

async function createAuthSoundHarness() {
  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'phase5-4-2-auth-sound-mocks',
        resolveId(id, importer) {
          if (id === 'virtual:entry.js') return id;
          if (id === '@clerk/react') return 'virtual:clerk.js';
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id === 'axios' || id.includes('/utils/api') || id.endsWith('/api') || id.endsWith('/api.js')) {
            return 'virtual:api.js';
          }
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

  const dom = createDomEnvironment();
  const sandbox = {
    ...dom.windowObj,
    module: { exports: {} },
    exports: {},
    require: () => { throw new Error('unexpected require in test VM'); },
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

  return { sandbox, dom, settle, dispose };
}

describe('Phase 5.4.2: AuthContext Sound Preference Synchronization', () => {
  it('Case A: dispatches keyflow-sound-sync and disables sound when sound_enabled is false without sound_profile', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.sandbox.__API_MOCK__.users.clerk_a = {
        id: 101,
        clerk_id: 'clerk_a',
        username: 'silentuser',
        preferences: { sound_enabled: false },
      };
      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_a' } });
      await h.settle(40);

      assert.equal(h.dom.dispatchedSoundEvents.length, 1);
      assert.deepEqual(h.dom.dispatchedSoundEvents[0], { enabled: false });
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, false);
      assert.equal(h.sandbox.__OBS__.sound.isAudible, false);
      assert.equal(h.sandbox.__OBS__.sound.soundProfile, 'mechanical-blue');
      assert.equal(h.sandbox.__OBS__.sound.volume, 0.75);
    } finally {
      await h.dispose();
    }
  });

  it('Case B: dispatches and applies volume when sound_volume is provided without sound_profile', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.sandbox.__API_MOCK__.users.clerk_b = {
        id: 102,
        clerk_id: 'clerk_b',
        username: 'voluser',
        preferences: { sound_volume: 0.4 },
      };
      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_b' } });
      await h.settle(40);

      assert.equal(h.dom.dispatchedSoundEvents.length, 1);
      assert.deepEqual(h.dom.dispatchedSoundEvents[0], { volume: 0.4 });
      assert.equal(h.sandbox.__OBS__.sound.volume, 0.4);
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, true);
      assert.equal(h.sandbox.__OBS__.sound.soundProfile, 'mechanical-blue');
    } finally {
      await h.dispose();
    }
  });

  it('Case C: treats explicit sound_volume: 0 as a valid preference instead of missing', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.sandbox.__API_MOCK__.users.clerk_zero = {
        id: 103,
        clerk_id: 'clerk_zero',
        username: 'zerovol',
        preferences: { sound_volume: 0 },
      };
      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_zero' } });
      await h.settle(40);

      assert.equal(h.dom.dispatchedSoundEvents.length, 1);
      assert.deepEqual(h.dom.dispatchedSoundEvents[0], { volume: 0 });
      assert.equal(h.sandbox.__OBS__.sound.volume, 0);
    } finally {
      await h.dispose();
    }
  });

  it('Case D: preserves existing behavior when only sound_profile is provided', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.sandbox.__API_MOCK__.users.clerk_prof = {
        id: 104,
        clerk_id: 'clerk_prof',
        username: 'profuser',
        preferences: { sound_profile: 'creamy-thock' },
      };
      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_prof' } });
      await h.settle(40);

      assert.equal(h.dom.dispatchedSoundEvents.length, 1);
      assert.deepEqual(h.dom.dispatchedSoundEvents[0], { profile: 'creamy-thock' });
      assert.equal(h.sandbox.__OBS__.sound.soundProfile, 'creamy-thock');
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, true);
    } finally {
      await h.dispose();
    }
  });

  it('Case E: dispatches zero sound sync events and preserves default settings when all sound preferences are absent', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.sandbox.__API_MOCK__.users.clerk_none = {
        id: 105,
        clerk_id: 'clerk_none',
        username: 'noprefs',
        preferences: { theme_preset: 'cyberpunk', sound_profile: '', sound_enabled: null, sound_volume: null },
      };
      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'clerk_none' } });
      await h.settle(40);

      assert.equal(h.dom.dispatchedSoundEvents.length, 0);
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, true);
      assert.equal(h.sandbox.__OBS__.sound.soundProfile, 'mechanical-blue');
      assert.equal(h.sandbox.__OBS__.sound.volume, 0.75);
    } finally {
      await h.dispose();
    }
  });

  it('Case F: switching from Account A (sound disabled) to Account B replaces all saved sound preferences', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.sandbox.__API_MOCK__.users.acct_A = {
        id: 201,
        clerk_id: 'acct_A',
        username: 'userA',
        preferences: { sound_enabled: false },
      };
      h.sandbox.__API_MOCK__.users.acct_B = {
        id: 202,
        clerk_id: 'acct_B',
        username: 'userB',
        preferences: { sound_profile: 'topre-electro', sound_enabled: true, sound_volume: 0.65 },
      };

      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      // Login Account A (sound disabled, no profile)
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'acct_A' } });
      await h.settle(40);
      assert.equal(h.sandbox.__OBS__.auth.userId, 201);
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, false);
      assert.equal(h.sandbox.__OBS__.sound.isAudible, false);

      // Logout and switch to Account B
      await h.sandbox.__OBS__.auth.logout();
      await h.settle(25);
      assert.equal(h.sandbox.__OBS__.auth.isAuthenticated, false);

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'acct_B' } });
      await h.settle(40);
      assert.equal(h.sandbox.__OBS__.auth.userId, 202);
      assert.equal(h.sandbox.__OBS__.sound.soundProfile, 'topre-electro');
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, true);
      assert.equal(h.sandbox.__OBS__.sound.isAudible, true);
      assert.equal(h.sandbox.__OBS__.sound.volume, 0.65);
    } finally {
      await h.dispose();
    }
  });

  it('Case G: preserves fallback login/logout auth flow alongside sound preference sync', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.sandbox.__API_MOCK__.loginUser = {
        id: 301,
        username: 'fallback_user',
        preferences: { sound_enabled: false, sound_volume: 0.25 },
      };
      h.sandbox.__MOUNT__({ isClerkConfigured: false });
      await h.settle();

      assert.equal(h.sandbox.__OBS__.auth.isAuthenticated, false);
      assert.equal(h.sandbox.__OBS__.auth.isAuthReady, true);

      await h.sandbox.__OBS__.auth.login({ email: 'fb@example.com', password: 'pw' });
      await h.settle(30);

      assert.equal(h.sandbox.__OBS__.auth.isAuthenticated, true);
      assert.equal(h.sandbox.__OBS__.auth.userId, 301);
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, false);
      assert.equal(h.sandbox.__OBS__.sound.volume, 0.25);

      await h.sandbox.__OBS__.auth.logout();
      await h.settle(25);
      assert.equal(h.sandbox.__OBS__.auth.isAuthenticated, false);
      assert.equal(h.sandbox.__OBS__.auth.userId, null);
    } finally {
      await h.dispose();
    }
  });

  it('Case H: persists Account B sound_enabled: true & sound_volume: 0.85 into localStorage/keyboardAudio after Account A muted session without extra broadcasts', async () => {
    const h = await createAuthSoundHarness();
    try {
      // Prior Account A persisted muted & volume 0 in localStorage
      h.dom.localStorage.setItem(
        'keyflow_keyboard_sound_settings_v1',
        JSON.stringify({ enabled: false, profile: 'mechanical-blue', volume: 0 })
      );
      h.sandbox.__API_MOCK__.users.acct_b_enabled = {
        id: 210,
        clerk_id: 'acct_b_enabled',
        username: 'acctB',
        preferences: { sound_enabled: true, sound_profile: 'topre-electro', sound_volume: 0.85 },
      };

      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, false);
      assert.equal(h.sandbox.__OBS__.sound.volume, 0);

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'acct_b_enabled' } });
      await h.settle(40);

      // 1-3: React state, localStorage, and keyboardAudio cache all synchronize to Account B
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, true);
      assert.equal(h.sandbox.__OBS__.sound.soundProfile, 'topre-electro');
      assert.equal(h.sandbox.__OBS__.sound.volume, 0.85);
      assert.equal(h.sandbox.__OBS__.sound.isAudible, true);
      assert.deepEqual(
        { ...JSON.parse(h.dom.localStorage.getItem('keyflow_keyboard_sound_settings_v1')) },
        { enabled: true, profile: 'topre-electro', volume: 0.85 }
      );
      assert.deepEqual({ ...h.sandbox.__AUDIO_API__.getSoundSettings() }, {
        enabled: true,
        profile: 'topre-electro',
        volume: 0.85,
      });

      // 4: Zero extra keyflow-sound-settings-updated broadcasts emitted during auth sync
      assert.equal(h.dom.dispatchedSettingsUpdatedEvents.length, 0);

      // 5-6: Typing allocates AudioContext & synthesis nodes normally at volume 0.85
      h.sandbox.__OBS__.sound.playClick(false);
      assert.equal(h.dom.audioTracker.contextsCreated, 1);
      assert.ok(h.dom.audioTracker.totalSynthesisNodes > 0, 'Typing after auth sync must synthesize audio nodes');
      assert.ok(h.dom.audioTracker.masterGainValues.includes(0.85), 'Master gain must reflect synced volume 0.85');

      // 7: toggleSound reads up-to-date Account B state (toggles true -> false cleanly)
      h.sandbox.__OBS__.sound.toggleSound();
      await h.settle();
      assert.equal(h.sandbox.__OBS__.sound.soundEnabled, false);
      assert.equal(h.sandbox.__AUDIO_API__.getSoundSettings().enabled, false);
    } finally {
      await h.dispose();
    }
  });

  it('Case I: preserves omitted preference fields during partial sync and resets cleanly across Account A -> logout -> Account B', async () => {
    const h = await createAuthSoundHarness();
    try {
      h.dom.localStorage.setItem(
        'keyflow_keyboard_sound_settings_v1',
        JSON.stringify({ enabled: true, profile: 'holy-panda', volume: 0.55 })
      );
      h.sandbox.__API_MOCK__.users.partial_disabled = {
        id: 211,
        clerk_id: 'partial_disabled',
        username: 'partialA',
        preferences: { sound_enabled: false },
      };
      h.sandbox.__API_MOCK__.users.partial_enabled = {
        id: 212,
        clerk_id: 'partial_enabled',
        username: 'partialB',
        preferences: { sound_enabled: true },
      };

      h.sandbox.__MOUNT__({ isClerkConfigured: true });
      await h.settle();

      // Account A only overrides sound_enabled: false -> profile & volume preserved cleanly
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'partial_disabled' } });
      await h.settle(40);
      assert.deepEqual({ ...h.sandbox.__AUDIO_API__.getSoundSettings() }, {
        enabled: false,
        profile: 'holy-panda',
        volume: 0.55,
      });
      assert.equal(h.sandbox.__AUDIO_API__.warmAudioEngine(), null, 'warmAudioEngine must respect synced disabled state');
      assert.equal(h.dom.audioTracker.contextsCreated, 0);

      // Logout and sign in Account B with partial sound_enabled: true
      await h.sandbox.__OBS__.auth.logout();
      await h.settle(25);
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'partial_enabled' } });
      await h.settle(40);
      assert.deepEqual({ ...h.sandbox.__AUDIO_API__.getSoundSettings() }, {
        enabled: true,
        profile: 'holy-panda',
        volume: 0.55,
      });
      h.sandbox.__OBS__.sound.playClick(false);
      assert.equal(h.dom.audioTracker.contextsCreated, 1);
      assert.ok(h.dom.audioTracker.totalSynthesisNodes > 0);
    } finally {
      await h.dispose();
    }
  });
});
