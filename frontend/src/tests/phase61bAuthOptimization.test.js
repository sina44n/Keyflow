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
  const dispatchedEvents = [];
  const activeIntervals = new Set();
  const activeTimeouts = new Set();
  const activeChannels = [];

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
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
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
    }
    set className(val) { this.classes = new Set(String(val || '').split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classes].join(' '); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'id') this.id = String(v); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    get innerText() { return this.childNodes.map((c) => c.innerText ?? c.nodeValue ?? '').join(' '); }
    set textContent(v) { this.childNodes = v ? [new DomText(String(v))] : []; }
    get textContent() { return this.childNodes.map((c) => c.textContent ?? c.nodeValue ?? '').join(''); }
  }

  class DomText extends DomNode {
    constructor(val) { super(3, '#text'); this.nodeValue = String(val); }
    get innerText() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v); }
    get textContent() { return this.nodeValue; }
  }

  const rootEl = new DomElement('div');
  rootEl.id = 'root';
  const bodyEl = new DomElement('body');
  bodyEl.appendChild(rootEl);

  const document = {
    nodeType: 9,
    documentElement: new DomElement('html'),
    body: bodyEl,
    activeElement: bodyEl,
    visibilityState: 'visible',
    createElement: (t) => Object.assign(new DomElement(t), { ownerDocument: document }),
    createElementNS: (_ns, t) => Object.assign(new DomElement(t), { ownerDocument: document }),
    createTextNode: (v) => Object.assign(new DomText(v), { ownerDocument: document }),
    createComment: () => Object.assign(new DomNode(8, '#comment'), { ownerDocument: document }),
    createDocumentFragment: () => Object.assign(new DomNode(11, '#document-fragment'), { ownerDocument: document }),
    getElementById: (id) => (id === 'root' ? rootEl : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  rootEl.ownerDocument = document;
  bodyEl.ownerDocument = document;

  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); },
    clear: () => { storage.clear(); },
  };

  class MockEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  class TrackedMessageChannel extends MessageChannel {
    constructor() {
      super();
      activeChannels.push(this);
    }
  }

  const windowObj = {
    document,
    localStorage,
    CustomEvent: MockEvent,
    Event: MockEvent,
    Node: DomNode,
    Element: DomElement,
    HTMLElement: DomElement,
    HTMLInputElement: DomElement,
    HTMLIFrameElement: class HTMLIFrameElement extends DomElement {},
    Document: Object,
    Intl,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    location: { pathname: '/', search: '', origin: 'http://127.0.0.1:5173', hostname: '127.0.0.1' },
    navigator: { language: 'en-US' },
    performance,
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
      dispatchedEvents.push(e);
      const set = winListeners.get(e?.type);
      if (set) for (const fn of [...set]) fn(e);
      return true;
    },
  };

  const cleanup = () => {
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

  return { windowObj, document, localStorage, dispatchedEvents, rootEl, cleanup };
}

async function createPhase61bHarness() {
  const MOCK_CLERK = `
    import React from 'react';
    const statusListeners = new Set();
    const st = globalThis.__MOCK_CLERK__ = {
      isLoaded: false,
      isSignedIn: false,
      user: null,
      isSignInLoaded: false,
      isSignUpLoaded: false,
      status: 'loading',
      loaded: false,
      client: { signIn: null, signUp: null },
      signOutCalls: 0,
      oauthCalls: [],
      listeners: new Set(),
      getTokenCalls: [],
      getTokenImpl: null,
      getTokenFn: async (opts) => {
        st.getTokenCalls.push(opts || null);
        if (st.getTokenImpl) return await st.getTokenImpl(opts, st);
        return st.isSignedIn ? ('header.' + btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })) + '.sig_' + (st.user?.id || 'u')) : null;
      },
      clerkSingleton: {
        loaded: false,
        status: 'loading',
        client: { signIn: null, signUp: null },
        session: null,
        user: null,
        openSignIn: () => {},
        openSignUp: () => {},
        on: (evt, fn) => {
          if (evt === 'status') {
            statusListeners.add(fn);
            st.allRegisteredStatusHandlers.push(fn);
          }
        },
        off: (evt, fn) => { if (evt === 'status') statusListeners.delete(fn); },
        addListener: () => () => {},
        signOut: async () => {
          st.signOutCalls += 1;
          st.emit({ isSignedIn: false, user: null, status: 'ready' });
        },
      },
      allRegisteredStatusHandlers: [],
      getStatusListenerCount: () => statusListeners.size,
      fireFirstStatusHandlerDirect: (s) => {
        st.allRegisteredStatusHandlers[0]?.(s);
      },
      fireLastRegisteredStatusDirect: (s) => {
        for (const fn of st.allRegisteredStatusHandlers) fn(s);
      },
      emit(patch) {
        const prevStatus = st.status;
        Object.assign(st, patch);
        st.clerkSingleton.loaded = st.loaded;
        st.clerkSingleton.status = st.status;
        st.clerkSingleton.client = st.client;
        st.clerkSingleton.session = st.isSignedIn ? { id: 'sess_' + (st.user?.id || '1') } : null;
        st.clerkSingleton.user = st.user;
        if (patch.status && patch.status !== prevStatus) {
          for (const fn of [...statusListeners]) fn(st.status);
        }
        for (const fn of [...st.listeners]) fn();
      },
      rotateClerkInstance() {
        const nextSingleton = {
          ...st.clerkSingleton,
          on: (evt, fn) => { if (evt === 'status') statusListeners.add(fn); },
          off: (evt, fn) => { if (evt === 'status') statusListeners.delete(fn); },
        };
        st.clerkSingleton = nextSingleton;
        for (const fn of [...st.listeners]) fn();
      },
      rotateGetToken(nextFn) {
        st.getTokenFn = nextFn;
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
      return { isLoaded: s.isLoaded, isSignedIn: s.isSignedIn, user: s.user };
    }
    export function useClerk() {
      useSub();
      return st.clerkSingleton;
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

  const MOCK_ROUTER = `
    import React from 'react';
    const routerState = globalThis.__MOCK_ROUTER__ = {
      location: { pathname: '/workstation', search: '?mode=passage' },
      redirects: [],
    };
    export function useLocation() {
      return routerState.location;
    }
    export function Navigate({ to, state, replace }) {
      routerState.redirects.push({ to, state, replace });
      return React.createElement('div', { 'data-testid': 'navigate', 'data-to': to });
    }
  `;

  const MOCK_STORAGE_STUBS = {
    lessonProgress: `
      let currentUser = null;
      export const setLessonProgressUser = (id) => { currentUser = id; };
      export const syncLessonProgressFromBackend = () => {};
      export const registerBackendSyncHandler = () => {};
      export const migrateGuestProgressToAccount = async () => {};
      export const resetGuestProgress = () => {};
      export const __getLessonUser = () => currentUser;
    `,
    arcadeStorage: `
      export const setArcadeStorageUser = () => {};
      export const syncArcadeRecordsFromBackend = () => {};
      export const migrateGuestArcadeRecordsToAccount = async () => {};
      export const resetGuestArcadeRecords = () => {};
    `,
    telemetryStorage: `
      export const syncTelemetrySessionsFromBackend = () => {};
      export const setPracticeGoal = () => {};
      export const setWeeklyPracticeGoal = () => {};
      export const setWeekStartPreference = () => {};
    `,
  };

  const ENTRY = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import api, { authAPI, setStoredToken, getStoredToken, clearStoredToken, registerTokenGetter } from '${path.join(srcRoot, 'utils/api.js').replace(/\\/g, '/')}';
    import { AuthProvider, useAuth } from '${path.join(srcRoot, 'context/AuthContext.jsx').replace(/\\/g, '/')}';
    import { ProtectedRoute } from '${path.join(srcRoot, 'components/auth/ProtectedRoute.jsx').replace(/\\/g, '/')}';

    let latestAuth = null;
    function ProtectedContent() {
      return React.createElement('div', { 'data-testid': 'protected-ok' }, 'Workstation Content');
    }
    function BridgeApp({ withProtectedRoute }) {
      latestAuth = useAuth();
      if (withProtectedRoute) {
        return React.createElement(ProtectedRoute, null, React.createElement(ProtectedContent));
      }
      return React.createElement('div', null, 'Guest Route Content');
    }

    let root = null;
    globalThis.__TEST_APP__ = {
      api,
      authAPI,
      setStoredToken,
      getStoredToken,
      clearStoredToken,
      registerTokenGetter,
      mount({ withProtectedRoute = true, isClerkConfigured = true } = {}) {
        root = createRoot(document.getElementById('root'));
        root.render(
          React.createElement(
            AuthProvider,
            { isClerkConfigured },
            React.createElement(BridgeApp, { withProtectedRoute })
          )
        );
      },
      unmount() {
        if (root) {
          root.unmount();
          root = null;
        }
      },
      getAuth: () => latestAuth,
    };
  `;

  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{}' } },
    plugins: [
      {
        name: 'phase61b-real-api-auth',
        resolveId(id, importer) {
          if (id === 'virtual:entry.js') return id;
          if (id === '@clerk/react') return 'virtual:clerk.js';
          if (id === 'react-router-dom') return 'virtual:router.js';
          if (id.endsWith('lessonProgress') || id.endsWith('lessonProgress.js')) return 'virtual:lessonProgress.js';
          if (id.endsWith('arcadeStorage') || id.endsWith('arcadeStorage.js')) return 'virtual:arcadeStorage.js';
          if (id.endsWith('telemetryStorage') || id.endsWith('telemetryStorage.js')) return 'virtual:telemetryStorage.js';
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id === 'axios') return path.join(nodeModulesRoot, 'axios/dist/browser/axios.cjs');
          if (id.startsWith('.') && importer && !importer.startsWith('virtual:')) {
            const base = path.resolve(path.dirname(importer), id);
            for (const ext of ['', '.js', '.jsx']) {
              if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext;
            }
          }
          return null;
        },
        load(id) {
          if (id === 'virtual:entry.js') return ENTRY;
          if (id === 'virtual:clerk.js') return MOCK_CLERK;
          if (id === 'virtual:router.js') return MOCK_ROUTER;
          if (id === 'virtual:lessonProgress.js') return MOCK_STORAGE_STUBS.lessonProgress;
          if (id === 'virtual:arcadeStorage.js') return MOCK_STORAGE_STUBS.arcadeStorage;
          if (id === 'virtual:telemetryStorage.js') return MOCK_STORAGE_STUBS.telemetryStorage;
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
    AbortController,
    AbortSignal,
    URLSearchParams,
    URL,
    Blob,
    FormData,
    module: { exports: {} },
    exports: {},
    require: () => { throw new Error('unexpected require'); },
    process,
    Buffer,
    TextEncoder,
    TextDecoder,
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInContext(generated.output[0].code, sandbox);

  const app = sandbox.__TEST_APP__;
  const requests = [];
  let adapterHandler = null;
  app.api.defaults.adapter = async (config) => {
    const authHeader = config.headers?.Authorization || config.headers?.get?.('Authorization') || null;
    requests.push({
      url: config.url,
      method: (config.method || 'get').toUpperCase(),
      authHeader,
      customHeader: config.headers?.['X-Trace'] || config.headers?.get?.('X-Trace') || null,
      signal: config.signal || null,
    });
    if (adapterHandler) return await adapterHandler(config, requests);
    return {
      data: { id: 99, username: 'default_user' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };

  const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  return {
    app,
    dom,
    clerk: sandbox.__MOCK_CLERK__,
    router: sandbox.__MOCK_ROUTER__,
    requests,
    setAdapter: (fn) => { adapterHandler = fn; },
    settle,
    async dispose() {
      try {
        app.unmount();
        await settle(15);
      } finally {
        dom.cleanup();
      }
    },
  };
}

const makeJwt = (label, expOffsetSec = 3600) =>
  `hdr.${Buffer.from(JSON.stringify({ sub: label, exp: Math.floor(Date.now() / 1000) + expOffsetSec })).toString('base64')}.${label}`;

describe('KEYFLOW Phase 6.1b — authAPI.me, Rejected JWT Fallback & ProtectedRoute Safety', () => {
  it('1. authAPI.me() works without args and authAPI.me(config) forwards custom headers and AbortSignal', async () => {
    const h = await createPhase61bHarness();
    try {
      h.app.setStoredToken('knox_valid_tok');

      // No-argument call preserves default behavior & attaches stored token
      const resDefault = await h.app.authAPI.me();
      assert.equal(resDefault.status, 200);
      assert.equal(h.requests[0].url, '/auth/me/');
      assert.equal(h.requests[0].authHeader, 'Token knox_valid_tok');

      // Config call forwards headers and AbortSignal cleanly
      const controller = new AbortController();
      const resCustom = await h.app.authAPI.me({
        headers: {
          Authorization: 'Bearer explicit_override_jwt',
          'X-Trace': 'phase61b-check',
        },
        signal: controller.signal,
      });
      assert.equal(resCustom.status, 200);
      assert.equal(h.requests[1].url, '/auth/me/');
      assert.equal(h.requests[1].authHeader, 'Bearer explicit_override_jwt');
      assert.equal(h.requests[1].customHeader, 'phase61b-check');
      assert.strictEqual(h.requests[1].signal, controller.signal);

      // Aborted signal cancels request via passed config
      const abortCtrl = new AbortController();
      h.setAdapter((config) => new Promise((_, reject) => {
        if (config.signal?.aborted) {
          const abortErr = new Error('canceled');
          abortErr.code = 'ERR_CANCELED';
          reject(abortErr);
          return;
        }
        config.signal?.addEventListener('abort', () => {
          const abortErr = new Error('canceled');
          abortErr.code = 'ERR_CANCELED';
          reject(abortErr);
        });
      }));
      const pending = h.app.authAPI.me({ signal: abortCtrl.signal });
      abortCtrl.abort();
      await assert.rejects(() => pending, /canceled/);
    } finally {
      await h.dispose();
    }
  });

  it('2. Clerk sync 401 with unchanged rejected JWT does NOT call /api/auth/me/, clears localStorage, avoids redirect loops, and settles', async () => {
    const h = await createPhase61bHarness();
    try {
      const rejectedJwt = makeJwt('rejected_user');
      h.dom.localStorage.setItem('keyflow_auth_token', 'stale_old_knox_token');
      h.dom.localStorage.setItem('keyflow_current_user_id', '777');
      h.clerk.getTokenImpl = async () => rejectedJwt;

      h.setAdapter(async (config) => {
        if (config.url === '/auth/clerk-sync/') {
          const err = new Error('Unauthorized');
          err.config = config;
          err.response = { status: 401, data: { detail: 'Invalid Clerk JWT' }, headers: {} };
          throw err;
        }
        throw new Error(`Unexpected request to ${config.url}`);
      });

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_bad_1', primaryEmailAddress: { emailAddress: 'bad@example.com' } },
      });
      await h.settle(40);

      // Exactly 1 clerk-sync request, ZERO /auth/me/ requests with the rejected JWT or stale localStorage token
      const syncCalls = h.requests.filter((r) => r.url === '/auth/clerk-sync/');
      const meCalls = h.requests.filter((r) => r.url === '/auth/me/');
      assert.equal(syncCalls.length, 1);
      assert.equal(syncCalls[0].authHeader, `Bearer ${rejectedJwt}`);
      assert.equal(meCalls.length, 0, 'Must NEVER fallback to /api/auth/me/ using the same rejected JWT or stale localStorage token');

      // 401 interceptor still clears token and emits keyflow-auth-expired
      assert.equal(h.dom.localStorage.getItem('keyflow_auth_token'), null);
      assert.equal(h.dom.localStorage.getItem('keyflow_current_user_id'), null);
      assert.ok(h.dom.dispatchedEvents.some((e) => e.type === 'keyflow-auth-expired'));

      // Loading settles, user is not marked offline-authenticated, Clerk session signed out cleanly so ProtectedRoute redirects to /login once without looping
      const auth = h.app.getAuth();
      assert.equal(auth.isLoading, false);
      assert.equal(auth.isSyncing, false);
      assert.equal(auth.isAuthenticated, false);
      assert.equal(auth.user, null);
      assert.equal(auth.authError, null, 'Stale authError must clear cleanly after transitioning to guest state');
      assert.equal(h.clerk.signOutCalls, 1);
      assert.equal(h.router.redirects.at(-1)?.to, '/login');
    } finally {
      await h.dispose();
    }
  });

  it('3. Clerk sync 401 recovers via a single /api/auth/me/ call ONLY when getToken({ skipCache: true }) yields a genuinely new token, and refuses duplicates on failure', async () => {
    const h = await createPhase61bHarness();
    try {
      const oldExpiredJwt = makeJwt('old_jwt');
      const freshJwt = makeJwt('fresh_jwt');
      h.clerk.getTokenImpl = async (opts) => (opts?.skipCache ? freshJwt : oldExpiredJwt);

      h.setAdapter(async (config) => {
        if (config.url === '/auth/clerk-sync/') {
          const err = new Error('Unauthorized');
          err.config = config;
          err.response = { status: 401, data: { detail: 'Token expired' }, headers: {} };
          throw err;
        }
        if (config.url === '/auth/me/') {
          assert.equal(
            config.headers?.Authorization,
            `Bearer ${freshJwt}`,
            'Fallback /auth/me/ must use the new fresh token, never the rejected token'
          );
          return {
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
            data: { id: 42, username: 'recovered_user', clerk_id: 'clerk_rec_1', preferences: {} },
          };
        }
        throw new Error(`Unexpected ${config.url}`);
      });

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_rec_1', primaryEmailAddress: { emailAddress: 'rec@example.com' } },
      });
      await h.settle(40);

      assert.equal(h.requests.filter((r) => r.url === '/auth/me/').length, 1);
      assert.equal(h.app.getAuth().isAuthenticated, true);
      assert.equal(h.app.getAuth().user?.id, 42);
      assert.equal(h.app.getAuth().isLoading, false);
      assert.equal(h.dom.localStorage.getItem('keyflow_auth_token'), freshJwt);

      // Now verify duplicate /auth/me/ prevention & clean failure when fresh token ALSO gets 401
      await h.app.getAuth().logout();
      await h.settle(25);
      h.requests.length = 0;

      const badJwt1 = makeJwt('bad_1');
      const badJwt2 = makeJwt('bad_2');
      h.clerk.getTokenImpl = async (opts) => (opts?.skipCache ? badJwt2 : badJwt1);
      h.setAdapter(async (config) => {
        const err = new Error('Unauthorized');
        err.config = config;
        err.response = { status: 401, data: { detail: 'Revoked' }, headers: {} };
        throw err;
      });

      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_bad_2', primaryEmailAddress: { emailAddress: 'b2@example.com' } },
      });
      await h.settle(40);

      assert.equal(h.requests.filter((r) => r.url === '/auth/clerk-sync/').length, 1);
      assert.equal(h.requests.filter((r) => r.url === '/auth/me/').length, 1, 'At most ONE /api/auth/me/ call allowed per failed sync attempt');
      assert.equal(h.app.getAuth().isAuthenticated, false);
      assert.equal(h.app.getAuth().isLoading, false);

      // Rotating getToken callback identity later does not re-trigger /auth/me/ with rejected tokens
      h.clerk.rotateGetToken(async () => badJwt2);
      await h.settle(25);
      assert.equal(h.requests.filter((r) => r.url === '/auth/me/').length, 1);
    } finally {
      await h.dispose();
    }
  });

  it('4. Distinguishes ordinary network failure (preserves offline fallback) from unrelated 500/403 server errors (no silent masking, no redirect loop)', async () => {
    const h = await createPhase61bHarness();
    try {
      // Case A: Network outage on clerkSync + /auth/me/ preserves graceful offline fallback
      const validJwt = makeJwt('net_user');
      h.clerk.getTokenImpl = async () => validJwt;
      h.setAdapter(async (config) => {
        const netErr = new Error('Network Error');
        netErr.code = 'ERR_NETWORK';
        netErr.config = config;
        throw netErr;
      });

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_offline_1', fullName: 'Offline Pilot', primaryEmailAddress: { emailAddress: 'off@example.com' } },
      });
      await h.settle(40);

      assert.equal(h.requests.filter((r) => r.url === '/auth/me/').length, 1);
      assert.equal(h.app.getAuth().isAuthenticated, true);
      assert.equal(h.app.getAuth().user?.isOfflineFallback, true);
      assert.equal(h.app.getAuth().isLoading, false);
      assert.equal(h.clerk.signOutCalls, 0, 'Network outage must NOT sign user out of Clerk');

      // Case B: Unrelated 500 server error must NOT be masked as offline fallback and must NOT loop /login
      await h.app.getAuth().logout();
      await h.settle(25);
      h.requests.length = 0;
      h.router.redirects.length = 0;

      h.setAdapter(async (config) => {
        const srvErr = new Error('Server Error');
        srvErr.config = config;
        srvErr.response = { status: 500, data: { detail: 'Database sync failure' }, headers: {} };
        throw srvErr;
      });

      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_500_user', primaryEmailAddress: { emailAddress: 'srv@example.com' } },
      });
      await h.settle(40);

      assert.equal(h.app.getAuth().isAuthenticated, false);
      assert.equal(h.app.getAuth().user, null);
      assert.equal(h.app.getAuth().isLoading, false);
      assert.match(h.app.getAuth().authError || '', /Database sync failure/);
      assert.equal(h.router.redirects.length, 0, 'ProtectedRoute renders retry/signout state cleanly without /login redirect loop when Clerk remains signed in');
      assert.match(h.dom.rootEl.textContent, /Session Verification Issue/);

      // Clicking retryAuthSync recovers cleanly once server is healthy
      h.setAdapter(async (config) => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { user: { id: 88, username: 'healed_user', clerk_id: 'clerk_500_user', preferences: {} } },
      }));
      h.app.getAuth().retryAuthSync();
      await h.settle(40);
      assert.equal(h.app.getAuth().isAuthenticated, true);
      assert.equal(h.app.getAuth().user?.id, 88);
      assert.equal(h.app.getAuth().authError, null);
    } finally {
      await h.dispose();
    }
  });

  it('5. Guest navigation & ProtectedRoute: holds while Clerk is initializing, redirects guest cleanly, settles on Clerk error, and preserves OAuth /sso-callback', async () => {
    // Non-protected guest routes stay immediately accessible even while Clerk initializes
    const hGuest = await createPhase61bHarness();
    try {
      hGuest.app.mount({ withProtectedRoute: false });
      await hGuest.settle(20);
      assert.match(hGuest.dom.rootEl.textContent, /Guest Route Content/, 'Guest routes must remain accessible without waiting on Clerk');
    } finally {
      await hGuest.dispose();
    }

    const h = await createPhase61bHarness();
    try {
      // ProtectedRoute holds while Clerk is genuinely loading (never assumes signed-out prematurely)
      h.app.mount({ withProtectedRoute: true });
      await h.settle(20);
      assert.equal(h.app.getAuth().isLoading, true, 'Must NOT assume guest before Clerk finishes loading');
      assert.match(h.dom.rootEl.textContent, /Verifying session/);
      assert.equal(h.router.redirects.length, 0);

      // When Clerk finishes loading as Guest -> settles and redirects protected route to /login with intended destination
      h.clerk.emit({ isLoaded: true, loaded: true, isSignedIn: false, status: 'ready', user: null, isSignInLoaded: true });
      await h.settle(25);
      assert.equal(h.app.getAuth().isLoading, false);
      assert.equal(h.app.getAuth().isAuthenticated, false);
      assert.equal(h.router.redirects.at(-1)?.to, '/login');
      assert.equal(h.router.redirects.at(-1)?.state?.from, '/workstation?mode=passage');

      // OAuth configuration & /sso-callback preservation check
      const appSrc = fs.readFileSync(path.join(srcRoot, 'App.jsx'), 'utf8');
      const authCtxSrc = fs.readFileSync(path.join(srcRoot, 'context/AuthContext.jsx'), 'utf8');
      assert.ok(appSrc.includes('path="/sso-callback/*"') && appSrc.includes('AuthenticateWithRedirectCallback'));
      assert.ok(authCtxSrc.includes("redirectUrl: '/sso-callback'"));
    } finally {
      await h.dispose();
    }

    // Separate mount where Clerk script initialization fails with status='error' -> loading settles cleanly instead of infinite spinner
    const hErr = await createPhase61bHarness();
    try {
      hErr.app.mount({ withProtectedRoute: true });
      await hErr.settle(20);
      assert.equal(hErr.app.getAuth().isLoading, true);

      hErr.clerk.emit({ status: 'error' });
      await hErr.settle(25);
      assert.equal(hErr.app.getAuth().isLoading, false, 'Clerk load error must settle ProtectedRoute instead of hanging indefinitely');
      assert.equal(hErr.router.redirects.at(-1)?.to, '/login');
    } finally {
      await hErr.dispose();
    }
  });

  it('6. Clerk sync 401 + transient token-refresh network throw keeps Clerk session intact, skips /auth/me/, settles loading, and supports retryAuthSync', async () => {
    const h = await createPhase61bHarness();
    try {
      const rejectedJwt = makeJwt('transient_refresh');
      const recoveredJwt = makeJwt('recovered_after_retry');
      h.clerk.getTokenImpl = async (opts) => {
        if (opts?.skipCache) {
          const err = new Error('Clerk FAPI network timeout');
          err.code = 'network_error';
          throw err;
        }
        return rejectedJwt;
      };

      h.setAdapter(async (config) => {
        const err = new Error('Unauthorized');
        err.config = config;
        err.response = { status: 401, data: { detail: 'JWT expired' }, headers: {} };
        throw err;
      });

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_transient_1', primaryEmailAddress: { emailAddress: 't1@example.com' } },
      });
      await h.settle(40);

      assert.equal(h.clerk.signOutCalls, 0, 'Transient refresh error must NOT sign user out of Clerk');
      assert.equal(h.requests.filter((r) => r.url === '/auth/me/').length, 0, 'Must NOT call /auth/me/ with rejected JWT');
      const auth = h.app.getAuth();
      assert.equal(auth.clerkUser?.id, 'clerk_transient_1');
      assert.equal(auth.isAuthenticated, false);
      assert.equal(auth.user, null);
      assert.equal(auth.isLoading, false);
      assert.equal(auth.isSyncing, false);
      assert.match(auth.authError || '', /Clerk FAPI network timeout/);
      assert.match(h.dom.rootEl.textContent, /Session Verification Issue/);

      // Recover cleanly via retryAuthSync once Clerk & backend succeed
      h.clerk.getTokenImpl = async () => recoveredJwt;
      h.setAdapter(async (config) => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { user: { id: 105, username: 'retried_ok', clerk_id: 'clerk_transient_1', preferences: {} } },
      }));
      auth.retryAuthSync();
      await h.settle(40);

      assert.equal(h.app.getAuth().isAuthenticated, true);
      assert.equal(h.app.getAuth().user?.id, 105);
      assert.equal(h.app.getAuth().authError, null);
      assert.equal(h.app.getAuth().isLoading, false);
    } finally {
      await h.dispose();
    }
  });

  it('7. Clerk sync 401 + non-network token-refresh error does NOT sign out unless error proves permanent revocation', async () => {
    const h = await createPhase61bHarness();
    try {
      const jwt1 = makeJwt('non_net_err');
      h.clerk.getTokenImpl = async (opts) => {
        if (opts?.skipCache) {
          throw new Error('Unexpected token generator exception');
        }
        return jwt1;
      };
      h.setAdapter(async (config) => {
        const err = new Error('Unauthorized');
        err.config = config;
        err.response = { status: 401, data: { detail: 'JWT expired' }, headers: {} };
        throw err;
      });

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_non_net_1', primaryEmailAddress: { emailAddress: 'nn@example.com' } },
      });
      await h.settle(40);

      assert.equal(h.clerk.signOutCalls, 0, 'Non-revocation throw must NOT trigger automatic sign-out');
      assert.equal(h.app.getAuth().isLoading, false);
      assert.equal(h.app.getAuth().isAuthenticated, false);
      assert.match(h.app.getAuth().authError || '', /Unexpected token generator exception/);

      // Now simulate explicit permanent revocation error during token refresh -> MUST follow sign-out policy
      h.clerk.getTokenImpl = async (opts) => {
        if (opts?.skipCache) {
          const revokedErr = new Error('Session has been revoked');
          revokedErr.code = 'session_revoked';
          throw revokedErr;
        }
        return makeJwt('revoked_after_retry');
      };
      h.app.getAuth().retryAuthSync();
      await h.settle(40);

      assert.equal(h.clerk.signOutCalls, 1, 'Explicit permanent revocation must sign out rejected session');
      assert.equal(h.app.getAuth().authError, null, 'Stale authError clears after guest transition');
    } finally {
      await h.dispose();
    }
  });

  it('8. Old sync resolving with 401 after effect cleanup/unmount cannot invoke clerk.signOut()', async () => {
    const h = await createPhase61bHarness();
    try {
      const jwtOld = makeJwt('unmount_race');
      h.clerk.getTokenImpl = async () => jwtOld;
      let rejectPendingSync;
      h.setAdapter((config) => new Promise((_, reject) => {
        rejectPendingSync = () => {
          const err = new Error('Unauthorized');
          err.config = config;
          err.response = { status: 401, data: { detail: 'Invalid Clerk JWT' }, headers: {} };
          reject(err);
        };
      }));

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_unmount_1', primaryEmailAddress: { emailAddress: 'u1@example.com' } },
      });
      await h.settle(20);
      assert.ok(rejectPendingSync, 'Sync request must be in-flight before unmount');

      // Unmount triggers effect cleanup before 401 settles
      h.app.unmount();
      await h.settle(15);

      rejectPendingSync();
      await h.settle(40);
      assert.equal(h.clerk.signOutCalls, 0, 'Unmounted/superseded sync must NEVER call clerk.signOut()');
    } finally {
      await h.dispose();
    }
  });

  it('9. Superseded user sync (401 or late 200) after account switch cannot sign out or overwrite the new account', async () => {
    const h = await createPhase61bHarness();
    try {
      const jwtA = makeJwt('user_A_slow');
      const jwtB = makeJwt('user_B_fast');
      h.clerk.getTokenImpl = async () => (h.clerk.user?.id === 'clerk_B' ? jwtB : jwtA);

      let rejectSlowA401;
      let resolveSlowA200;
      h.setAdapter(async (config) => {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (config.url === '/auth/clerk-sync/' && body?.clerk_id === 'clerk_A') {
          return await new Promise((resolve, reject) => {
            resolveSlowA200 = resolve;
            rejectSlowA401 = () => {
              const err = new Error('Unauthorized');
              err.config = config;
              err.response = { status: 401, data: { detail: 'Stale user A JWT' }, headers: {} };
              reject(err);
            };
          });
        }
        if (config.url === '/auth/clerk-sync/' && body?.clerk_id === 'clerk_B') {
          return {
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
            data: { user: { id: 202, username: 'account_B', clerk_id: 'clerk_B', preferences: {} } },
          };
        }
        throw new Error(`Unexpected ${config.url}`);
      });

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_A', primaryEmailAddress: { emailAddress: 'a@example.com' } },
      });
      await h.settle(20);

      // Account switches to User B while User A's sync is still in flight
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_B', primaryEmailAddress: { emailAddress: 'b@example.com' } },
      });
      await h.settle(35);

      assert.equal(h.app.getAuth().user?.id, 202);
      assert.equal(h.dom.localStorage.getItem('keyflow_auth_token'), jwtB);
      assert.equal(h.dom.localStorage.getItem('keyflow_current_user_id'), '202');

      // Now User A's stale sync rejects with 401 -> MUST NOT sign out User B or clear User B tokens
      rejectSlowA401();
      await h.settle(35);

      assert.equal(h.clerk.signOutCalls, 0, 'Stale User A 401 must NOT sign out active User B');
      assert.equal(h.app.getAuth().isAuthenticated, true);
      assert.equal(h.app.getAuth().user?.id, 202);
      assert.equal(h.dom.localStorage.getItem('keyflow_auth_token'), jwtB);
      assert.equal(h.dom.localStorage.getItem('keyflow_current_user_id'), '202');
      assert.equal(h.app.getAuth().authError, null);
      void resolveSlowA200;
    } finally {
      await h.dispose();
    }

    // Sub-case: Stale User A late 200 after switching to User B cannot overwrite User B's state
    const h2 = await createPhase61bHarness();
    try {
      const jwtA = makeJwt('a_late_200');
      const jwtB = makeJwt('b_active');
      h2.clerk.getTokenImpl = async () => (h2.clerk.user?.id === 'clerk_B2' ? jwtB : jwtA);

      let resolveSlowA;
      h2.setAdapter(async (config) => {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (config.url === '/auth/clerk-sync/' && body?.clerk_id === 'clerk_A2') {
          return await new Promise((resolve) => { resolveSlowA = () => resolve({
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
            data: { user: { id: 101, username: 'stale_A', clerk_id: 'clerk_A2', preferences: {} } },
          }); });
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: { user: { id: 205, username: 'fresh_B', clerk_id: 'clerk_B2', preferences: {} } },
        };
      });

      h2.app.mount({ withProtectedRoute: true });
      h2.clerk.emit({ isLoaded: true, loaded: true, isSignedIn: true, status: 'ready', user: { id: 'clerk_A2' } });
      await h2.settle(20);
      h2.clerk.emit({ isLoaded: true, loaded: true, isSignedIn: true, status: 'ready', user: { id: 'clerk_B2' } });
      await h2.settle(35);

      resolveSlowA();
      await h2.settle(35);

      assert.equal(h2.app.getAuth().user?.id, 205, 'Late User A 200 must never overwrite active User B');
      assert.equal(h2.dom.localStorage.getItem('keyflow_auth_token'), jwtB);
      assert.equal(h2.dom.localStorage.getItem('keyflow_current_user_id'), '205');
    } finally {
      await h2.dispose();
    }
  });

  it('10. Clerk status listener cleans up properly and ignores late events after cleanup or instance rotation', async () => {
    const h = await createPhase61bHarness();
    try {
      h.app.mount({ withProtectedRoute: true });
      await h.settle(20);
      assert.equal(h.clerk.getStatusListenerCount(), 1, 'Should attach exactly one status listener while loading');

      // Rotate clerk instance -> old listener cleaned up, stale handler firing on old instance has no effect
      h.clerk.rotateClerkInstance();
      await h.settle(20);
      h.clerk.fireFirstStatusHandlerDirect('error');
      await h.settle(20);
      assert.equal(h.app.getAuth().isLoading, true, 'Late event from old Clerk instance must not settle new Clerk instance');

      h.app.unmount();
      await h.settle(20);
      assert.equal(h.clerk.getStatusListenerCount(), 0, 'Unmount must remove Clerk status listeners');

      // Firing stale listener directly after cleanup must not crash or update unmounted state
      assert.doesNotThrow(() => h.clerk.fireLastRegisteredStatusDirect('error'));
    } finally {
      await h.dispose();
    }

    // Also verify status listener ignores stale event directly after unmount even if .off() fails to detach
    const hStale = await createPhase61bHarness();
    try {
      hStale.clerk.clerkSingleton.off = () => {};
      hStale.app.mount({ withProtectedRoute: true });
      await hStale.settle(20);
      assert.equal(hStale.app.getAuth().isLoading, true);

      hStale.clerk.emit({ isLoaded: true, loaded: true, isSignedIn: false, status: 'ready', user: null });
      await hStale.settle(20);
      assert.equal(hStale.app.getAuth().isLoading, false);

      // Fire 'error' on stale handler after isLoaded effect cleaned up -> must be ignored cleanly
      hStale.clerk.fireLastRegisteredStatusDirect('error');
      await hStale.settle(20);
      assert.equal(hStale.app.getAuth().isLoading, false);
    } finally {
      await hStale.dispose();
    }
  });

  it('11. HTTP 200 with malformed or missing user payload settles loading safely without fabricating a user', async () => {
    const h = await createPhase61bHarness();
    try {
      const jwt = makeJwt('malformed_200');
      h.clerk.getTokenImpl = async () => jwt;
      h.setAdapter(async (config) => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: {},
      }));

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_malformed_1', primaryEmailAddress: { emailAddress: 'm@example.com' } },
      });
      await h.settle(40);

      const auth1 = h.app.getAuth();
      assert.equal(auth1.isAuthenticated, false, 'Malformed 200 from clerk-sync must not fabricate user');
      assert.equal(auth1.user, null);
      assert.equal(auth1.isLoading, false, 'isLoading must settle even when 200 lacks user payload');
      assert.equal(auth1.isSyncing, false);
      assert.match(auth1.authError || '', /Unable to verify account profile/);

      // Also test fallback /api/auth/me/ returning HTTP 200 {} after clerk-sync 500
      h.setAdapter(async (config) => {
        if (config.url === '/auth/clerk-sync/') {
          const srv = new Error('Server Error');
          srv.config = config;
          srv.response = { status: 500, data: { detail: 'Sync down' }, headers: {} };
          throw srv;
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {},
        };
      });
      auth1.retryAuthSync();
      await h.settle(40);

      const auth2 = h.app.getAuth();
      assert.equal(auth2.isAuthenticated, false, 'Malformed 200 from /auth/me/ must not fabricate user');
      assert.equal(auth2.user, null);
      assert.equal(auth2.isLoading, false, 'isLoading must settle even when fallback /auth/me/ 200 lacks user payload');
      assert.equal(auth2.isSyncing, false);
      assert.match(auth2.authError || '', /Unable to verify account profile/);
    } finally {
      await h.dispose();
    }
  });

  it('12. Axios token-version stamping handles async tokenGetter races, expired JWT cleanup, same-token re-stores, and legitimate vs stale 401s', async () => {
    // Sub-case A: Request awaiting tokenGetter() while stored token changes gets the final version stamp (fallback to newly stored token)
    const h = await createPhase61bHarness();
    try {
      let releaseGetter;
      h.app.registerTokenGetter(() => new Promise((resolve) => { releaseGetter = resolve; }));
      h.setAdapter(async (config) => {
        const err = new Error('Unauthorized');
        err.config = config;
        err.response = { status: 401, data: { detail: 'Rejected current token' }, headers: {} };
        throw err;
      });

      const pendingReq = h.app.api.get('/profile/');
      await h.settle(10);
      assert.ok(releaseGetter, 'tokenGetter must be awaiting');

      // Concurrent session updates stored token while request interceptor awaits tokenGetter()
      h.app.setStoredToken('fresh_knox_after_await');
      releaseGetter(null);

      await assert.rejects(() => pendingReq);
      assert.equal(h.requests[0].authHeader, 'Token fresh_knox_after_await');
      // Legitimate current-session 401 was NOT suppressed by pre-await version stamp
      assert.equal(h.app.getStoredToken(), null);
      assert.equal(h.dom.dispatchedEvents.filter((e) => e.type === 'keyflow-auth-expired').length, 1);

      // Sub-case A2: Request awaiting tokenGetter() that resolves directly with the newly stored token also receives the final version stamp
      h.dom.dispatchedEvents.length = 0;
      const newSessionJwt = makeJwt('new_session_jwt');
      let releaseMatchingGetter;
      h.app.registerTokenGetter(() => new Promise((resolve) => { releaseMatchingGetter = resolve; }));
      const matchingPendingReq = h.app.api.get('/profile/');
      await h.settle(10);
      h.app.setStoredToken(newSessionJwt);
      releaseMatchingGetter(newSessionJwt);
      await assert.rejects(() => matchingPendingReq);
      assert.equal(h.requests.at(-1).authHeader, `Bearer ${newSessionJwt}`);
      assert.equal(h.app.getStoredToken(), null);
      assert.equal(h.dom.dispatchedEvents.filter((e) => e.type === 'keyflow-auth-expired').length, 1);

      // Sub-case B: Stale User A tokenGetter() resolving AFTER User B updated stored token cannot let late 401 clear User B token or fire event
      h.dom.dispatchedEvents.length = 0;
      let releaseStaleUserAGetter;
      h.app.setStoredToken('user_a_knox');
      h.app.registerTokenGetter(() => new Promise((resolve) => { releaseStaleUserAGetter = resolve; }));
      const staleUserAReq = h.app.api.get('/lessons/progress/');
      await h.settle(10);

      h.app.setStoredToken('user_b_knox');
      releaseStaleUserAGetter('user_a_knox');

      await assert.rejects(() => staleUserAReq);
      assert.equal(h.requests[2].authHeader, 'Token user_a_knox');
      assert.equal(h.app.getStoredToken(), 'user_b_knox', 'Late 401 from stale User A getter must NOT clear User B stored token');
      assert.equal(
        h.dom.dispatchedEvents.filter((e) => e.type === 'keyflow-auth-expired').length,
        0,
        'Late 401 from stale User A request must NOT dispatch keyflow-auth-expired for User B'
      );

      // Sub-case C: Re-storing identical token does not unnecessarily supersede in-flight request version
      h.dom.dispatchedEvents.length = 0;
      h.app.registerTokenGetter(null);
      let rejectInFlight;
      h.setAdapter((config) => new Promise((_, reject) => {
        rejectInFlight = () => {
          const err = new Error('Unauthorized');
          err.config = config;
          err.response = { status: 401, data: { detail: 'Revoked' }, headers: {} };
          reject(err);
        };
      }));
      const inFlightSame = h.app.api.get('/auth/me/');
      await h.settle(10);
      h.app.setStoredToken('user_b_knox'); // identical token -> must not bump version
      rejectInFlight();
      await assert.rejects(() => inFlightSame);
      assert.equal(h.app.getStoredToken(), null);
      assert.equal(h.dom.dispatchedEvents.filter((e) => e.type === 'keyflow-auth-expired').length, 1);

      // Sub-case D: Expired/malformed JWT cleanup before stamping avoids self-superseding 401 handling
      for (const badToken of [makeJwt('expired_tok', -60), 'not.a.valid_json_jwt']) {
        h.dom.dispatchedEvents.length = 0;
        h.dom.localStorage.setItem('keyflow_auth_token', badToken);
        h.setAdapter(async (config) => {
          const err = new Error('Unauthorized');
          err.config = config;
          err.response = { status: 401, data: { detail: 'Authentication required' }, headers: {} };
          throw err;
        });
        await assert.rejects(() => h.app.api.get('/auth/me/'));
        assert.equal(h.requests.at(-1).authHeader, null, 'Expired/malformed stored JWT must be cleared before sending');
        assert.equal(
          h.dom.dispatchedEvents.filter((e) => e.type === 'keyflow-auth-expired').length,
          1,
          'Pre-send expired/malformed JWT cleanup must not suppress current-request 401 event'
        );
      }
    } finally {
      await h.dispose();
    }
  });

  it('13. AuthContext preserves authError and Session Verification Issue UI when getToken rotates after transient failure', async () => {
    const h = await createPhase61bHarness();
    try {
      const rejectedJwt = makeJwt('transient_rotate_rejected');
      const recoveredJwt = makeJwt('transient_rotate_recovered');
      h.clerk.getTokenImpl = async (opts) => {
        if (opts?.skipCache) {
          throw new Error('Clerk FAPI temporarily unreachable');
        }
        return rejectedJwt;
      };
      h.setAdapter(async (config) => {
        const err = new Error('Unauthorized');
        err.config = config;
        err.response = { status: 401, data: { detail: 'JWT expired' }, headers: {} };
        throw err;
      });

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_rotate_err', primaryEmailAddress: { emailAddress: 'rot@example.com' } },
      });
      await h.settle(40);

      assert.equal(h.clerk.signOutCalls, 0);
      assert.equal(h.requests.filter((r) => r.url === '/auth/clerk-sync/').length, 1);
      assert.match(h.app.getAuth().authError || '', /Clerk FAPI temporarily unreachable/);
      assert.match(h.dom.rootEl.textContent, /Session Verification Issue/);
      assert.match(h.dom.rootEl.textContent, /Retry Verification/);

      // Simulate Clerk rotating getToken callback reference while cached token remains rejected
      let allowRecovery = false;
      h.clerk.rotateGetToken(async (opts) => {
        if (allowRecovery) return recoveredJwt;
        if (opts?.skipCache) throw new Error('Should not re-fetch skipCache during early return');
        return rejectedJwt;
      });
      await h.settle(35);

      const authAfterRotate = h.app.getAuth();
      assert.equal(h.clerk.signOutCalls, 0, 'Token rotation with cached rejected token must NOT trigger signOut');
      assert.equal(
        h.requests.filter((r) => r.url === '/auth/clerk-sync/').length,
        1,
        'Must NOT issue duplicate clerk-sync request for already-rejected cached token'
      );
      assert.match(
        authAfterRotate.authError || '',
        /Clerk FAPI temporarily unreachable/,
        'Existing authError must remain intact across getToken rotation'
      );
      assert.equal(authAfterRotate.isLoading, false);
      assert.equal(authAfterRotate.isAuthenticated, false);
      assert.match(h.dom.rootEl.textContent, /Session Verification Issue/);
      assert.match(h.dom.rootEl.textContent, /Retry Verification/);

      // Manual retry (without rotating getToken identity) recovers cleanly
      allowRecovery = true;
      h.setAdapter(async (config) => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { user: { id: 311, username: 'rotated_recovered', clerk_id: 'clerk_rotate_err', preferences: {} } },
      }));
      authAfterRotate.retryAuthSync();
      await h.settle(40);

      assert.equal(h.app.getAuth().isAuthenticated, true);
      assert.equal(h.app.getAuth().user?.id, 311);
      assert.equal(h.app.getAuth().authError, null);
    } finally {
      await h.dispose();
    }
  });

  it('14. Cleanup for User A during transition never clears User B active identity or suppresses User B rejection handling', async () => {
    const h = await createPhase61bHarness();
    try {
      const jwtA = makeJwt('cleanup_A');
      const jwtB = makeJwt('cleanup_B');
      h.clerk.getTokenImpl = async () => (h.clerk.user?.id === 'clerk_cleanup_B' ? jwtB : jwtA);

      let rejectA;
      let rejectB;
      h.setAdapter((config) => new Promise((_, reject) => {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (config.url === '/auth/clerk-sync/' && body?.clerk_id === 'clerk_cleanup_A') {
          rejectA = () => {
            const err = new Error('Unauthorized');
            err.config = config;
            err.response = { status: 401, data: { detail: 'User A 401' }, headers: {} };
            reject(err);
          };
          return;
        }
        if (config.url === '/auth/clerk-sync/' && body?.clerk_id === 'clerk_cleanup_B') {
          rejectB = () => {
            const err = new Error('Unauthorized');
            err.config = config;
            err.response = { status: 401, data: { detail: 'User B rejected' }, headers: {} };
            reject(err);
          };
          return;
        }
        const unexpectedErr = new Error(`Unexpected ${config.url}`);
        reject(unexpectedErr);
      }));

      h.app.mount({ withProtectedRoute: true });
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_cleanup_A', primaryEmailAddress: { emailAddress: 'ca@example.com' } },
      });
      await h.settle(20);
      assert.ok(rejectA, 'User A sync must be in-flight before switch');

      // Switch to User B (runs User A effect cleanup, then User B effect)
      h.clerk.emit({
        isLoaded: true,
        loaded: true,
        isSignedIn: true,
        status: 'ready',
        user: { id: 'clerk_cleanup_B', primaryEmailAddress: { emailAddress: 'cb@example.com' } },
      });
      await h.settle(20);
      assert.ok(rejectB, 'User B sync must be in-flight');

      // User A late 401 resolves -> must NOT sign out User B
      rejectA();
      await h.settle(25);
      assert.equal(h.clerk.signOutCalls, 0);

      // User B own permanent rejection -> proves User A cleanup did NOT clear User B active identity guard
      rejectB();
      await h.settle(40);
      assert.equal(h.clerk.signOutCalls, 1, 'User B active identity guard must remain intact after User A cleanup');
      assert.equal(h.app.getAuth().isAuthenticated, false);
      assert.equal(h.app.getAuth().isLoading, false);
    } finally {
      await h.dispose();
    }
  });
});
