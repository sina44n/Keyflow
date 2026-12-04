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
      this.classes = new Set();
      this.id = '';
      this.dir = 'ltr';
      this.lang = 'en';
      this.classList = {
        add: (...names) => names.forEach((n) => this.classes.add(n)),
        remove: (...names) => names.forEach((n) => this.classes.delete(n)),
        contains: (name) => this.classes.has(name),
        toggle: (name, force) => {
          if (force === undefined) {
            if (this.classes.has(name)) this.classes.delete(name);
            else this.classes.add(name);
          } else if (force) this.classes.add(name);
          else this.classes.delete(name);
        },
      };
    }
    set className(val) {
      this.classes = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }
    get className() {
      return [...this.classes].join(' ');
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
    }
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
    set textContent(v) {
      this.childNodes = v ? [new DomText(String(v))] : [];
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent ?? c.nodeValue ?? '').join('');
    }
  }

  class DomText extends DomNode {
    constructor(val) {
      super(3, '#text');
      this.nodeValue = String(val);
    }
    get data() { return this.nodeValue; }
    set data(v) { this.nodeValue = String(v); }
    get textContent() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v); }
  }

  class DomComment extends DomNode {
    constructor(val) {
      super(8, '#comment');
      this.nodeValue = String(val);
    }
  }

  class DomFragment extends DomNode {
    constructor() { super(11, '#document-fragment'); }
  }

  const rootEl = new DomElement('div');
  rootEl.id = 'root';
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
    dispatchEvent: (e) => {
      const set = docListeners.get(e?.type);
      if (set) for (const fn of [...set]) fn(e);
      return true;
    },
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

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  class MockEvent {
    constructor(type) {
      this.type = type;
    }
  }

  const activeIntervals = new Set();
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
    CustomEvent: MockCustomEvent,
    Event: MockEvent,
    Node: DomNode,
    Element: DomElement,
    HTMLElement: DomElement,
    HTMLInputElement: DomElement,
    HTMLIFrameElement: class HTMLIFrameElement extends DomElement {},
    Document: Object,
    Intl,
    console,
    setTimeout: (...args) => {
      const id = setTimeout(...args);
      activeTimeouts.add(id);
      return id;
    },
    clearTimeout: (id) => {
      activeTimeouts.delete(id);
      clearTimeout(id);
    },
    setInterval: (...args) => {
      const id = setInterval(...args);
      activeIntervals.add(id);
      return id;
    },
    clearInterval: (id) => {
      activeIntervals.delete(id);
      clearInterval(id);
    },
    queueMicrotask,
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

  const cleanupTimers = () => {
    for (const id of activeIntervals) clearInterval(id);
    activeIntervals.clear();
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    for (const ch of activeChannels) {
      try { ch.port1.close(); } catch {}
      try { ch.port2.close(); } catch {}
    }
    activeChannels.length = 0;
  };

  return { windowObj, document, bodyEl, docEl, localStorage, cleanupTimers };
}

const CLERK_MOCK_SOURCE = `
import React from 'react';
const clerkSingleton = {
  loaded: false,
  status: 'loading',
  client: { signIn: null, signUp: null },
  session: null,
  user: null,
  openSignInCount: 0,
  openSignUpCount: 0,
  signOutCount: 0,
  oauthCalls: [],
  openSignIn: () => { clerkSingleton.openSignInCount += 1; },
  openSignUp: () => { clerkSingleton.openSignUpCount += 1; },
  signOut: async () => {
    clerkSingleton.signOutCount += 1;
    st.emit({ isSignedIn: false, user: null });
  },
  addListener: () => () => {},
};
const st = globalThis.__MOCK_CLERK__ = {
  isLoaded: false,
  isSignedIn: false,
  user: null,
  isSignInLoaded: false,
  isSignUpLoaded: false,
  loaded: false,
  client: { signIn: null, signUp: null },
  getTokenImpl: null,
  getTokenFn: async () => {
    if (st.getTokenImpl) return await st.getTokenImpl(st);
    return st.isSignedIn ? ('jwt_' + (st.user?.id || 'user')) : null;
  },
  singleton: clerkSingleton,
  listeners: new Set(),
  emit(patch) {
    Object.assign(st, patch);
    clerkSingleton.loaded = st.loaded;
    clerkSingleton.status = st.loaded ? 'ready' : 'loading';
    clerkSingleton.client = st.client;
    clerkSingleton.session = st.isSignedIn ? { id: 'sess_' + (st.user?.id || '1') } : null;
    clerkSingleton.user = st.user;
    for (const fn of [...st.listeners]) fn();
  },
  rotateGetToken() {
    st.getTokenFn = async () => {
      if (st.getTokenImpl) return await st.getTokenImpl(st);
      return st.isSignedIn ? ('jwt_rot_' + (st.user?.id || 'user')) : null;
    };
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
  return { isLoaded: s.isLoaded, isSignedIn: s.isSignedIn, getToken: s.getTokenFn };
}
export function useUser() {
  const s = useSub();
  return { user: s.user, isLoaded: s.isLoaded, isSignedIn: s.isSignedIn };
}
export function useClerk() {
  useSub();
  return clerkSingleton;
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
let dynamicTokenGetter = null;
const apiState = globalThis.__MOCK_API__ = {
  users: {
    user_A: { id: 14, username: 'alice', email: 'alice@example.com', is_owner: false, preferences: { language: 'en' } },
    user_B: { id: 15, username: 'bob', email: 'bob@example.com', is_owner: true, preferences: { language: 'fr' } },
  },
  configResponse: {
    maintenance_mode: false,
    maintenance_message: 'Scheduled maintenance',
    competition_enabled: true,
    custom_text_enabled: true,
    default_duration: 60,
    allowed_durations: [15, 30, 60, 120, 300],
  },
  announcementsResponse: [],
  preferenceUpdates: [],
  dismissedIds: [],
  clerkSyncCalls: 0,
  syncResolver: null,
  getTokenViaRegisteredGetter: () => (dynamicTokenGetter ? dynamicTokenGetter() : null),
};
export const registerTokenGetter = (fn) => { dynamicTokenGetter = fn; };
export const getStoredToken = () => localStorage.getItem('keyflow_auth_token');
export const setStoredToken = (tok) => localStorage.setItem('keyflow_auth_token', tok);
export const clearStoredToken = () => localStorage.removeItem('keyflow_auth_token');
export const authAPI = {
  clerkSync: async () => {
    apiState.clerkSyncCalls += 1;
    if (apiState.syncResolver) {
      return await apiState.syncResolver();
    }
    const cid = globalThis.__MOCK_CLERK__?.user?.id;
    const u = apiState.users[cid] || apiState.users.user_A;
    return { data: { user: { ...u, preferences: { ...u.preferences } }, access: 'drf_' + u.id } };
  },
  me: async () => {
    const cid = globalThis.__MOCK_CLERK__?.user?.id;
    const u = apiState.users[cid] || apiState.users.user_A;
    return { data: { ...u, preferences: { ...u.preferences } } };
  },
  login: async ({ email }) => ({
    data: { token: 'knox_login_tok', user: { id: 21, username: email.split('@')[0], email, preferences: { language: 'es' } } },
  }),
  register: async ({ username, email }) => ({
    data: { token: 'knox_reg_tok', user: { id: 22, username: username || 'newuser', email, preferences: { language: 'en' } } },
  }),
  googleLogin: async () => ({
    data: { token: 'knox_google_tok', user: { id: 23, username: 'guser', email: 'g@example.com', preferences: { language: 'de' } } },
  }),
  logout: async () => ({ data: { ok: true } }),
};
export const profileAPI = {
  updatePreferences: async (payload) => {
    apiState.preferenceUpdates.push(payload);
    return { data: payload };
  },
  getPreferences: async () => ({ data: {} }),
};
export const platformAPI = {
  getConfig: async () => ({ data: { ...apiState.configResponse } }),
};
export const announcementsAPI = {
  getActive: async () => ({ data: { announcements: apiState.announcementsResponse.map((a) => ({ ...a })) } }),
  dismiss: async (id) => { apiState.dismissedIds.push(id); return { data: { ok: true } }; },
};
export const lessonsAPI = {
  getProgressSummary: async () => ({ data: { lessons: {}, stageProgress: {}, unlockedStages: [1] } }),
  recordProgress: async () => ({ data: {} }),
};
export const gamesAPI = {
  getRecords: async () => ({ data: null }),
  recordSession: async () => ({ data: {} }),
};
export const practiceAPI = {
  getHistory: async () => ({ data: { results: [] } }),
  recordSession: async () => ({ data: {} }),
};
export default { get: async () => ({ data: {} }), post: async () => ({ data: {} }) };
`;

const ENTRY_SOURCE = `
import React, { memo } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '${path.join(srcRoot, 'context/AuthContext.jsx').replace(/\\/g, '/')}';
import { I18nProvider, useI18n } from '${path.join(srcRoot, 'i18n/I18nContext.jsx').replace(/\\/g, '/')}';
import { PlatformConfigProvider, usePlatformConfig } from '${path.join(srcRoot, 'context/PlatformConfigContext.jsx').replace(/\\/g, '/')}';
import { setLessonProgressUser, getCurrentUserId } from '${path.join(srcRoot, 'utils/lessonProgress.js').replace(/\\/g, '/')}';
import { setArcadeStorageUser } from '${path.join(srcRoot, 'utils/arcadeStorage.js').replace(/\\/g, '/')}';

const obs = globalThis.__OBS__ = {
  i18nValues: [],
  i18nRenders: 0,
  i18nConsumerRenders: 0,
  configValues: [],
  configStates: [],
  announcementsStates: [],
  platformConsumerRenders: 0,
  authValues: [],
  authSnapshots: [],
  authConsumerRenders: 0,
  latestI18n: null,
  latestPlatform: null,
  latestAuth: null,
};

const PureI18nConsumer = memo(function PureI18nConsumer() {
  const ctx = useI18n();
  obs.i18nConsumerRenders += 1;
  obs.i18nValues.push(ctx);
  obs.latestI18n = ctx;
  return React.createElement('div', { 'data-lang': ctx.language, 'data-rtl': String(ctx.isRTL) }, ctx.t('nav.workstation'));
});

const PlatformConsumer = memo(function PlatformConsumer() {
  const ctx = usePlatformConfig();
  obs.platformConsumerRenders += 1;
  obs.configValues.push(ctx);
  obs.configStates.push(ctx.config);
  obs.announcementsStates.push(ctx.activeAnnouncements);
  obs.latestPlatform = ctx;
  return React.createElement('div', { 'data-maint': String(ctx.isMaintenanceMode) }, String(ctx.activeAnnouncements.length));
});

const AuthConsumer = memo(function AuthConsumer() {
  const ctx = useAuth();
  obs.authConsumerRenders += 1;
  obs.authValues.push(ctx);
  obs.authSnapshots.push({
    userId: ctx.user?.id ?? null,
    isAuthenticated: ctx.isAuthenticated,
    isLoading: ctx.isLoading,
    isSyncing: ctx.isSyncing,
    isLoaded: ctx.isLoaded,
    isAuthReady: ctx.isAuthReady,
    isClerkConfigured: ctx.isClerkConfigured,
  });
  obs.latestAuth = ctx;
  return React.createElement('div', { 'data-auth': String(ctx.isAuthenticated), 'data-uid': String(ctx.user?.id ?? 'guest') });
});

let root = null;
globalThis.__MOUNT_REAL_APP__ = ({ isClerkConfigured = true } = {}) => {
  const el = document.getElementById('root');
  if (root) root.unmount();
  root = createRoot(el);
  root.render(
    React.createElement(
      AuthProvider,
      { isClerkConfigured },
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          PlatformConfigProvider,
          null,
          React.createElement(AuthConsumer),
          React.createElement(PureI18nConsumer),
          React.createElement(PlatformConsumer)
        )
      )
    )
  );
};
globalThis.__UNMOUNT_REAL_APP__ = () => {
  if (root) {
    root.unmount();
    root = null;
  }
};
globalThis.__GET_PROGRESS_USER__ = () => getCurrentUserId();
globalThis.__RESET_STORAGE_USERS__ = () => {
  setLessonProgressUser(null);
  setArcadeStorageUser(null);
};
`;

async function createContextHarness() {
  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'phase5-3-test-mocks',
        resolveId(id, importer) {
          if (id === 'virtual:entry.js') return id;
          if (id === '@clerk/react') return 'virtual:clerk.js';
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id === 'axios' || id.includes('/utils/api') || id.endsWith('/api') || id.endsWith('/api.js') || id === './api') {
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
  let clockOffsetMs = 0;
  const HostDate = Date;
  class HarnessDate extends HostDate {
    constructor(...args) {
      if (args.length === 0) super(HostDate.now() + clockOffsetMs);
      else super(...args);
    }
    static now() {
      return HostDate.now() + clockOffsetMs;
    }
  }
  const sandbox = {
    ...dom.windowObj,
    Date: HarnessDate,
    module: { exports: {} },
    exports: {},
    require: () => { throw new Error('unexpected require in test VM'); },
    process,
    Buffer,
    URL,
    TextEncoder,
    TextDecoder,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInContext(generated.output[0].code, sandbox);

  const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  const advanceTime = (ms) => { clockOffsetMs += ms; };
  const resetObs = () => {
    sandbox.__OBS__.i18nValues.length = 0;
    sandbox.__OBS__.i18nConsumerRenders = 0;
    sandbox.__OBS__.configValues.length = 0;
    sandbox.__OBS__.configStates.length = 0;
    sandbox.__OBS__.announcementsStates.length = 0;
    sandbox.__OBS__.platformConsumerRenders = 0;
    sandbox.__OBS__.authValues.length = 0;
    sandbox.__OBS__.authSnapshots.length = 0;
    sandbox.__OBS__.authConsumerRenders = 0;
  };

  return { sandbox, dom, settle, advanceTime, resetObs, dispose: async () => {
    sandbox.__UNMOUNT_REAL_APP__();
    await settle(15);
    dom.cleanupTimers();
  } };
}

describe('KEYFLOW Phase 5.3 — Real Clerk & React Context Optimization Suite', () => {
  it('1. I18nContext: preserves value identity across unrelated Auth updates and syncs Account A (en) -> Sign Out -> Account B (fr) + RTL/formatters', async () => {
    const h = await createContextHarness();
    try {
      h.sandbox.__MOUNT_REAL_APP__({ isClerkConfigured: true });
      await h.settle(30);

      const initialI18nVal = h.sandbox.__OBS__.latestI18n;
      h.resetObs();

      // Unrelated Clerk readiness ticks as guest
      h.sandbox.__MOCK_CLERK__.emit({ isLoaded: true, loaded: true, isSignedIn: false, user: null });
      await h.settle(20);
      h.sandbox.__MOCK_CLERK__.emit({ isSignInLoaded: true, client: { signIn: { authenticateWithRedirect: async () => {} }, signUp: null } });
      await h.settle(20);
      h.sandbox.__MOCK_CLERK__.emit({ isSignUpLoaded: true, client: { signIn: { authenticateWithRedirect: async () => {} }, signUp: { authenticateWithRedirect: async () => {} } } });
      await h.settle(20);

      assert.equal(h.sandbox.__OBS__.i18nConsumerRenders, 0, 'Non-auth useI18n consumer must not re-render on guest Clerk readiness updates');
      assert.strictEqual(h.sandbox.__OBS__.latestI18n, initialI18nVal, 'I18nContext value reference must stay identical');

      // Account A (en) login must NOT churn I18n value when language stays 'en'
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'user_A', fullName: 'Alice' } });
      await h.settle(30);
      assert.equal(h.sandbox.__OBS__.latestAuth.user?.id, 14);
      assert.equal(h.sandbox.__OBS__.latestI18n.language, 'en');
      assert.equal(h.sandbox.__OBS__.i18nConsumerRenders, 0, 'useI18n consumers must not re-render when Account A also uses en and setLanguage is stable');

      // Explicit language switch while signed in persists via profileAPI and keeps setLanguage stable
      const stableSetLang = h.sandbox.__OBS__.latestI18n.setLanguage;
      stableSetLang('ar');
      await h.settle(20);
      assert.equal(h.sandbox.__OBS__.latestI18n.language, 'ar');
      assert.equal(h.sandbox.__OBS__.latestI18n.isRTL, true);
      assert.equal(h.sandbox.__OBS__.latestI18n.dir, 'rtl');
      assert.equal(h.dom.docEl.dir, 'rtl');
      assert.equal(h.dom.bodyEl.classList.contains('rtl-mode'), true);
      assert.equal(h.sandbox.__MOCK_API__.preferenceUpdates.at(-1)?.language, 'ar');
      assert.strictEqual(h.sandbox.__OBS__.latestI18n.setLanguage, stableSetLang);
      assert.ok(h.sandbox.__OBS__.latestI18n.formatNumber(1234).length > 0);
      assert.ok(h.sandbox.__OBS__.latestI18n.formatDate('2026-01-02T10:00:00Z').length > 0);
      assert.ok(h.sandbox.__OBS__.latestI18n.formatTime('2026-01-02T10:00:00Z').length > 0);

      // Reset to English before verifying Account A (en) -> Sign Out -> Account B (fr)
      stableSetLang('en');
      await h.settle(20);
      assert.equal(h.dom.docEl.dir, 'ltr');
      assert.equal(h.dom.bodyEl.classList.contains('rtl-mode'), false);

      // Sign Out preserves current language
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: false, user: null });
      await h.settle(30);
      assert.equal(h.sandbox.__OBS__.latestAuth.user, null);
      assert.equal(h.sandbox.__OBS__.latestI18n.language, 'en');

      // Sign in as Account B (fr) switches UI language automatically to French
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'user_B', fullName: 'Bob' } });
      await h.settle(30);
      assert.equal(h.sandbox.__OBS__.latestAuth.user?.id, 15);
      assert.equal(h.sandbox.__OBS__.latestI18n.language, 'fr');
      assert.equal(h.dom.localStorage.getItem('keyflow_user_language'), 'fr');
      assert.equal(h.sandbox.__OBS__.latestI18n.t('nav.workstation').length > 0, true, 'French translation lookup must work');
    } finally {
      await h.dispose();
    }
  });

  it('2. PlatformConfigContext: avoids state churn on identical focus/poll payloads while propagating maintenance, feature flags, and announcements', async () => {
    const h = await createContextHarness();
    try {
      h.sandbox.__MOUNT_REAL_APP__({ isClerkConfigured: true });
      await h.settle(35);

      const baselinePlatform = h.sandbox.__OBS__.latestPlatform;
      const baselineConfig = baselinePlatform.config;
      const baselineActiveAnnouncements = baselinePlatform.activeAnnouncements;
      h.resetObs();

      // Re-keyed but value-identical payload on window focus + manual refreshConfig
      const origCfg = h.sandbox.__MOCK_API__.configResponse;
      h.sandbox.__MOCK_API__.configResponse = {
        allowed_durations: [...origCfg.allowed_durations],
        default_duration: origCfg.default_duration,
        custom_text_enabled: origCfg.custom_text_enabled,
        competition_enabled: origCfg.competition_enabled,
        maintenance_message: origCfg.maintenance_message,
        maintenance_mode: origCfg.maintenance_mode,
      };
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      await h.settle(25);
      await baselinePlatform.refreshConfig();
      await h.settle(25);

      assert.equal(h.sandbox.__OBS__.platformConsumerRenders, 0, 'Identical focus/poll payloads must cause 0 PlatformConfig consumer renders');
      assert.strictEqual(h.sandbox.__OBS__.latestPlatform, baselinePlatform);
      assert.strictEqual(h.sandbox.__OBS__.latestPlatform.config, baselineConfig);
      assert.strictEqual(h.sandbox.__OBS__.latestPlatform.activeAnnouncements, baselineActiveAnnouncements);

      // Genuine maintenance mode + feature flag change propagates immediately after focus cooldown
      h.sandbox.__MOCK_API__.configResponse = {
        ...origCfg,
        maintenance_mode: true,
        custom_text_enabled: false,
      };
      h.advanceTime(61000);
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      await h.settle(25);

      assert.equal(h.sandbox.__OBS__.latestPlatform.isMaintenanceMode, true);
      assert.equal(h.sandbox.__OBS__.latestPlatform.isFeatureEnabled('custom_text_enabled'), false);

      // New announcement propagates and dismissal persists across subsequent identical polls
      h.sandbox.__MOCK_API__.announcementsResponse = [
        { id: 101, type: 'INFO', title: 'Update', message: 'Phase 5.3 live' },
        { id: 102, type: 'WARNING', title: 'Notice', message: 'Window scheduled' },
      ];
      await h.sandbox.__OBS__.latestPlatform.refreshConfig();
      await h.settle(25);
      assert.deepEqual(
        [...h.sandbox.__OBS__.latestPlatform.activeAnnouncements.map((a) => a.id)],
        [101, 102]
      );

      h.sandbox.__OBS__.latestPlatform.dismissAnnouncement(101);
      await h.settle(20);
      assert.deepEqual(
        [...h.sandbox.__OBS__.latestPlatform.activeAnnouncements.map((a) => a.id)],
        [102]
      );
      assert.deepEqual([...h.sandbox.__MOCK_API__.dismissedIds], [101]);

      h.resetObs();
      await h.sandbox.__OBS__.latestPlatform.refreshConfig();
      await h.settle(25);
      assert.equal(h.sandbox.__OBS__.platformConsumerRenders, 0, 'Repeated identical announcement poll stays memoized');
      assert.deepEqual(
        [...h.sandbox.__OBS__.latestPlatform.activeAnnouncements.map((a) => a.id)],
        [102]
      );
    } finally {
      await h.dispose();
    }
  });

  it('3. AuthContext: eliminates duplicate guest commit, keeps callbacks/value stable, gates signed-in sync, and switches accounts cleanly', async () => {
    const h = await createContextHarness();
    try {
      h.sandbox.__MOUNT_REAL_APP__({ isClerkConfigured: true });
      await h.settle(25);

      // Before Clerk loads, AuthContext must gate loading cleanly
      assert.equal(h.sandbox.__OBS__.latestAuth.isLoading, true);
      assert.equal(h.sandbox.__OBS__.latestAuth.isSyncing, true);
      const handlersBefore = {
        login: h.sandbox.__OBS__.latestAuth.login,
        register: h.sandbox.__OBS__.latestAuth.register,
        loginWithGoogle: h.sandbox.__OBS__.latestAuth.loginWithGoogle,
        logout: h.sandbox.__OBS__.latestAuth.logout,
        refreshUser: h.sandbox.__OBS__.latestAuth.refreshUser,
        getToken: h.sandbox.__OBS__.latestAuth.getToken,
      };
      h.resetObs();

      // Tick 1: Clerk loads as Guest -> must settle in exactly ONE render commit (no extra setIsSyncing commit)
      h.sandbox.__MOCK_CLERK__.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: false,
        user: null,
        isSignInLoaded: true,
        client: { signIn: { authenticateWithRedirect: async () => {} }, signUp: null },
      });
      await h.settle(25);

      assert.equal(h.sandbox.__OBS__.authConsumerRenders, 1, 'Guest readiness transition must settle in 1 single AuthContext commit');
      assert.equal(h.sandbox.__OBS__.latestAuth.isLoading, false);
      assert.equal(h.sandbox.__OBS__.latestAuth.isSyncing, false);
      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthenticated, false);
      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthReady, true);

      // Tick 2: useSignUp finishes when isAuthReady is already true + getToken reference rotates
      const valAfterGuestReady = h.sandbox.__OBS__.latestAuth;
      h.resetObs();
      h.sandbox.__MOCK_CLERK__.emit({
        isSignUpLoaded: true,
        client: {
          signIn: h.sandbox.__MOCK_CLERK__.client.signIn,
          signUp: { authenticateWithRedirect: async () => {} },
        },
      });
      h.sandbox.__MOCK_CLERK__.rotateGetToken();
      await h.settle(25);

      assert.equal(h.sandbox.__OBS__.authConsumerRenders, 0, 'Already-ready signUp / token-getter tick must not emit redundant AuthContext consumer renders');
      assert.strictEqual(h.sandbox.__OBS__.latestAuth, valAfterGuestReady);
      assert.equal(await h.sandbox.__MOCK_API__.getTokenViaRegisteredGetter(), null);

      // Synchronous pending sync gating when Clerk transitions to signed-in before async clerkSync resolves
      let resolveDeferredSync;
      h.sandbox.__MOCK_API__.syncResolver = () => new Promise((r) => { resolveDeferredSync = r; });
      h.resetObs();
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'user_A', fullName: 'Alice' } });
      await h.settle(15);

      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthenticated, false, 'Cannot mark authenticated before DRF clerkSync completes');
      assert.equal(h.sandbox.__OBS__.latestAuth.isLoading, true, 'ProtectedRoute/AdminRouteGuard must stay in loading state while sync is pending');
      assert.equal(h.sandbox.__OBS__.latestAuth.isSyncing, true);
      assert.equal(await h.sandbox.__MOCK_API__.getTokenViaRegisteredGetter(), 'jwt_rot_user_A', 'Registered token getter must see latest rotated getToken ref');

      resolveDeferredSync({ data: { user: h.sandbox.__MOCK_API__.users.user_A, access: 'drf_14' } });
      h.sandbox.__MOCK_API__.syncResolver = null;
      await h.settle(30);

      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthenticated, true);
      assert.equal(h.sandbox.__OBS__.latestAuth.isLoading, false);
      assert.equal(h.sandbox.__OBS__.latestAuth.user?.id, 14);
      assert.equal(h.dom.localStorage.getItem('keyflow_current_user_id'), '14');
      assert.equal(h.sandbox.__GET_PROGRESS_USER__(), '14');

      // Account A -> logout() -> Account B switch
      await h.sandbox.__OBS__.latestAuth.logout();
      await h.settle(30);
      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthenticated, false);
      assert.equal(h.sandbox.__OBS__.latestAuth.user, null);
      assert.equal(h.dom.localStorage.getItem('keyflow_current_user_id'), null);

      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'user_B', fullName: 'Bob' } });
      await h.settle(30);
      assert.equal(h.sandbox.__OBS__.latestAuth.user?.id, 15);
      assert.equal(h.dom.localStorage.getItem('keyflow_current_user_id'), '15');
      assert.equal(h.sandbox.__GET_PROGRESS_USER__(), '15');

      // Verify all AuthContext callbacks preserved exact referential identity across lifecycle transitions
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.login, handlersBefore.login);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.register, handlersBefore.register);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.loginWithGoogle, handlersBefore.loginWithGoogle);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.logout, handlersBefore.logout);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.refreshUser, handlersBefore.refreshUser);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.getToken, handlersBefore.getToken);

      // Edge case: signed-in user with null token settles instead of locking isLoading=true
      await h.sandbox.__OBS__.latestAuth.logout();
      await h.settle(25);
      h.sandbox.__MOCK_CLERK__.getTokenImpl = async () => null;
      h.sandbox.__MOCK_CLERK__.emit({ isSignedIn: true, user: { id: 'user_no_tok', fullName: 'NoToken' } });
      await h.settle(30);
      assert.equal(h.sandbox.__OBS__.latestAuth.isLoading, false, 'Missing Clerk token must settle isLoading instead of looping forever');
      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthenticated, false);
    } finally {
      await h.dispose();
    }
  });

  it('4. FallbackAuthBridge: preserves non-Clerk login, registration, logout, and memoized handler/value stability', async () => {
    const h = await createContextHarness();
    try {
      h.sandbox.__MOUNT_REAL_APP__({ isClerkConfigured: false });
      await h.settle(25);

      const auth0 = h.sandbox.__OBS__.latestAuth;
      assert.equal(auth0.isClerkConfigured, false);
      assert.equal(auth0.isLoading, false);
      assert.equal(auth0.isAuthenticated, false);

      const loggedUser = await auth0.login({ email: 'fallback@example.com', password: 'secret' });
      await h.settle(25);
      assert.equal(loggedUser.id, 21);
      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthenticated, true);
      assert.equal(h.sandbox.__OBS__.latestAuth.user?.id, 21);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.login, auth0.login);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.register, auth0.register);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.loginWithGoogle, auth0.loginWithGoogle);
      assert.strictEqual(h.sandbox.__OBS__.latestAuth.logout, auth0.logout);

      await h.sandbox.__OBS__.latestAuth.logout();
      await h.settle(25);
      assert.equal(h.sandbox.__OBS__.latestAuth.isAuthenticated, false);
      assert.equal(h.sandbox.__OBS__.latestAuth.user, null);
    } finally {
      await h.dispose();
    }
  });
});
