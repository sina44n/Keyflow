import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

import {
  CLERK_REDIRECT_QUERY_PARAMS,
  getClerkBootDecision,
  hasActiveClerkCookieSignal,
  hasClerkCallbackParams,
  hasPersistedClerkSessionHint,
  hasPersistedKnoxToken,
  isAuthRoutePath,
  isDevPreviewBypassActive,
  isJwtFormatToken,
  isProtectedRoutePath,
  shouldActivateClerkOnBoot,
} from '../utils/clerkBootPolicy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');

function createStorageMock(initialEntries = {}) {
  const map = new Map(Object.entries(initialEntries));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

describe('KEYFLOW Phase 6.2a — Clerk Boot Policy Unit Contracts', () => {
  it('suppresses Clerk when isClerkConfigured is false regardless of route or cookies', () => {
    const decision = getClerkBootDecision({
      isClerkConfigured: false,
      pathname: '/login',
      search: '?__clerk_handshake=abc',
      cookieString: '__session=jwt; __client_uat=1767091234',
      storage: createStorageMock({ keyflow_current_user_id: '7' }),
    });
    assert.equal(decision.activate, false);
    assert.equal(decision.reason, 'clerk-not-configured');
  });

  it('keeps genuine guests on public routes free of Clerk initialization', () => {
    for (const pathname of ['/', '/leaderboard', '/telemetry', '/themes', '/competitions/abc/results']) {
      const decision = getClerkBootDecision({
        isClerkConfigured: true,
        pathname,
        search: '',
        hash: '',
        cookieString: '',
        storage: createStorageMock({}),
        win: {},
      });
      assert.equal(decision.activate, false, `Expected ${pathname} to defer Clerk for guest`);
      assert.equal(decision.reason, 'guest-public-route');
    }
  });

  it('ignores signed-out Clerk artifacts (__client_uat=0, __clerk_db_jwt cookie, alias keys)', () => {
    const decision = getClerkBootDecision({
      isClerkConfigured: true,
      pathname: '/',
      search: '',
      hash: '',
      cookieString: '__client_uat=0; __client_uat_xyz=0; __clerk_db_jwt=anon_dev_token; __session=null',
      storage: createStorageMock({
        keyflow_user_alias_clerk_abc: '19',
        keyflow_user_clerk_19: 'clerk_abc',
      }),
      win: {},
    });
    assert.equal(decision.activate, false);
    assert.equal(decision.reason, 'guest-public-route');
    assert.equal(hasActiveClerkCookieSignal('__client_uat=0; __clerk_db_jwt=anon; __session=undefined'), false);
  });

  it('activates Clerk for active session cookies and persisted Clerk session hints on public routes', () => {
    assert.equal(hasActiveClerkCookieSignal('__session=tok123'), true);
    assert.equal(hasActiveClerkCookieSignal('__session_abc=tok123'), true);
    assert.equal(hasActiveClerkCookieSignal('__client_uat=1767091234'), true);
    assert.equal(hasActiveClerkCookieSignal('__client_uat_app=1767091234'), true);

    assert.equal(
      getClerkBootDecision({
        isClerkConfigured: true,
        pathname: '/',
        cookieString: '__client_uat=1767091234',
        storage: createStorageMock({}),
        win: {},
      }).reason,
      'clerk-cookie-signal',
    );

    assert.equal(
      getClerkBootDecision({
        isClerkConfigured: true,
        pathname: '/leaderboard',
        cookieString: '',
        storage: createStorageMock({ keyflow_current_user_id: '42' }),
        win: {},
      }).reason,
      'persisted-clerk-session',
    );

    assert.equal(
      hasPersistedClerkSessionHint(createStorageMock({ keyflow_auth_token: 'aaa.bbb.ccc' })),
      true,
    );
  });

  it('distinguishes non-JWT Knox tokens from Clerk JWT sessions', () => {
    assert.equal(isJwtFormatToken('header.payload.signature'), true);
    assert.equal(isJwtFormatToken('knox_token_value_12345'), false);

    const knoxStorage = createStorageMock({
      keyflow_auth_token: 'knox_token_value_12345',
      keyflow_current_user_id: '42',
    });

    assert.equal(hasPersistedKnoxToken(knoxStorage), true);
    assert.equal(hasPersistedClerkSessionHint(knoxStorage), false);

    const decision = getClerkBootDecision({
      isClerkConfigured: true,
      pathname: '/workstation',
      cookieString: '',
      storage: knoxStorage,
      win: {},
    });
    assert.equal(decision.activate, false);
    assert.equal(decision.reason, 'knox-token-deferred');
  });

  it('enforces dev_preview bypass without blocking explicit auth routes or callback handshakes', () => {
    const matrix = [
      ['?dev_preview=true', true],
      ['?not_dev_preview=true', false],
      ['?xdev_preview=true', false],
      ['?dev_preview=false', false],
      ['?dev_preview=True', false],
      ['?dev_preview=true&other=value', true],
      ['?other=value&dev_preview=true', true],
      ['?dev_preview=truefalse', false],
      ['?other_dev_preview=true', false],
    ];
    for (const [search, expected] of matrix) {
      assert.equal(
        isDevPreviewBypassActive(search, {}),
        expected,
        `Unexpected isDevPreviewBypassActive result for ${search}`,
      );
    }
    assert.equal(isDevPreviewBypassActive('?foo=bar', { __KEYFLOW_DEV_BYPASS_AUTH__: true }), true);

    const devPreviewWorkstation = getClerkBootDecision({
      isClerkConfigured: true,
      pathname: '/workstation',
      search: '?dev_preview=true&mode=passage',
      cookieString: '__session=jwt',
      storage: createStorageMock({ keyflow_current_user_id: '42', keyflow_auth_token: 'a.b.c' }),
      win: {},
    });
    assert.equal(devPreviewWorkstation.activate, false);
    assert.equal(devPreviewWorkstation.reason, 'dev-preview-bypass');

    for (const authPath of ['/login', '/login/factor-one', '/register', '/forgot-password', '/reset-password', '/sso-callback']) {
      assert.equal(isAuthRoutePath(authPath), true);
      const authDecision = getClerkBootDecision({
        isClerkConfigured: true,
        pathname: authPath,
        search: '?dev_preview=true',
        cookieString: '',
        storage: createStorageMock({}),
        win: {},
      });
      assert.equal(authDecision.activate, true, `Expected ${authPath} to activate Clerk`);
      assert.equal(authDecision.reason, 'auth-route');
    }

    for (const param of CLERK_REDIRECT_QUERY_PARAMS) {
      assert.equal(hasClerkCallbackParams(`?${param}=value`, ''), true);
      assert.equal(hasClerkCallbackParams('', `#/?${param}=value`), true);
      const callbackDecision = getClerkBootDecision({
        isClerkConfigured: true,
        pathname: '/',
        search: `?${param}=value`,
        cookieString: '',
        storage: createStorageMock({}),
        win: { __KEYFLOW_DEV_BYPASS_AUTH__: true },
      });
      assert.equal(callbackDecision.activate, true);
      assert.equal(callbackDecision.reason, 'clerk-callback-param');
    }
  });

  it('activates Clerk immediately on non-bypassed protected routes and tolerates restricted cookie/storage getters', () => {
    for (const protectedPath of ['/workstation', '/practice', '/academy', '/academy/stage/3', '/arcade', '/admin/users', '/curriculum']) {
      assert.equal(isProtectedRoutePath(protectedPath), true);
      const decision = getClerkBootDecision({
        isClerkConfigured: true,
        pathname: protectedPath,
        search: '',
        cookieString: '',
        storage: createStorageMock({}),
        win: {},
      });
      assert.equal(decision.activate, true);
      assert.equal(decision.reason, 'protected-route');
    }

    const restrictedDoc = {
      get cookie() {
        throw new Error('SecurityError');
      },
    };
    const restrictedStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
    };
    assert.equal(hasActiveClerkCookieSignal(undefined, restrictedDoc), false);
    assert.equal(hasPersistedClerkSessionHint(restrictedStorage), false);
    assert.equal(
      shouldActivateClerkOnBoot({
        isClerkConfigured: true,
        pathname: '/',
        search: '',
        hash: '',
        doc: restrictedDoc,
        storage: restrictedStorage,
        win: {},
      }),
      false,
    );
  });
});

function createDomEnvironment({ initialUrl = 'http://localhost:5173/' } = {}) {
  const storage = new Map();
  const winListeners = new Map();
  const activeTimeouts = new Set();
  const activeChannels = [];
  const parsedInitial = new URL(initialUrl);

  class TrackedMessageChannel extends MessageChannel {
    constructor() {
      super();
      activeChannels.push(this);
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
  const headEl = new DomElement('head');
  const htmlEl = new DomElement('html');
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);
  bodyEl.appendChild(rootEl);

  let currentCookie = '';
  const documentObj = {
    nodeType: 9,
    documentElement: htmlEl,
    body: bodyEl,
    head: headEl,
    defaultView: null,
    activeElement: bodyEl,
    get cookie() { return currentCookie; },
    set cookie(val) { currentCookie = String(val); },
    createElement: (tag) => {
      const el = new DomElement(tag);
      el.ownerDocument = documentObj;
      return el;
    },
    createElementNS: (_ns, tag) => {
      const el = new DomElement(tag);
      el.ownerDocument = documentObj;
      return el;
    },
    createTextNode: (txt) => {
      const n = new DomText(txt);
      n.ownerDocument = documentObj;
      return n;
    },
    createComment: () => Object.assign(new DomNode(8, '#comment'), { ownerDocument: documentObj }),
    createDocumentFragment: () => Object.assign(new DomNode(11, '#document-fragment'), { ownerDocument: documentObj }),
    getElementById: (id) => (id === 'root' ? rootEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  rootEl.ownerDocument = documentObj;
  bodyEl.ownerDocument = documentObj;
  htmlEl.ownerDocument = documentObj;

  class CustomEventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const locationObj = {
    origin: parsedInitial.origin,
    hostname: parsedInitial.hostname,
    href: parsedInitial.href,
    pathname: parsedInitial.pathname,
    search: parsedInitial.search,
    hash: parsedInitial.hash,
  };

  const windowObj = {
    document: documentObj,
    location: locationObj,
    navigator: { userAgent: 'node-test' },
    CustomEvent: CustomEventPolyfill,
    Event: CustomEventPolyfill,
    scrollTo: () => {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); },
      clear: () => storage.clear(),
      key: (idx) => Array.from(storage.keys())[idx] ?? null,
      get length() { return storage.size; },
    },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (evt) => {
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
    },
  };
  documentObj.defaultView = windowObj;
  windowObj.window = windowObj;

  function setLocationUrl(nextUrl) {
    const u = new URL(nextUrl, 'http://localhost:5173');
    locationObj.href = u.href;
    locationObj.pathname = u.pathname;
    locationObj.search = u.search;
    locationObj.hash = u.hash;
  }

  function managedSetTimeout(fn, ms, ...args) {
    const id = setTimeout(() => {
      activeTimeouts.delete(id);
      fn(...args);
    }, ms);
    activeTimeouts.add(id);
    return id;
  }
  function managedClearTimeout(id) {
    activeTimeouts.delete(id);
    clearTimeout(id);
  }

  return {
    windowObj,
    documentObj,
    rootEl,
    DomNode,
    DomElement,
    HTMLIFrameElementStub: class HTMLIFrameElement extends DomElement {},
    TrackedMessageChannel,
    storage,
    setCookie(val) { currentCookie = String(val); },
    setLocationUrl,
    cleanup() {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const ch of activeChannels) {
        try { ch.port1.close(); } catch {}
        try { ch.port2.close(); } catch {}
      }
      activeChannels.length = 0;
    },
    managedSetTimeout,
    managedClearTimeout,
  };
}

let cachedBundleCode = null;
async function buildAppHarnessBundle() {
  if (cachedBundleCode) return cachedBundleCode;

  const MOCK_CLERK = `
    import React from 'react';
    const statusListeners = new Set();
    const init = globalThis.__INITIAL_CLERK_STATE__ || {};
    const st = globalThis.__MOCK_CLERK__ = {
      isLoaded: init.isLoaded ?? true,
      isSignedIn: init.isSignedIn ?? false,
      loaded: init.loaded ?? (init.isLoaded ?? true),
      status: init.status ?? ((init.isLoaded ?? true) ? 'ready' : 'loading'),
      user: init.user ?? null,
      token: init.token ?? null,
      signOutCalls: 0,
      clerkProviderMounts: 0,
      clerkProviderUnmounts: 0,
      clerkProviderActive: 0,
      clerkHookCalls: 0,
      redirectCallbackMounts: 0,
      lastRedirectCallbackProps: null,
      publishableKeysSeen: [],
      listeners: new Set(),
      getTokenCalls: [],
      getTokenImpl: null,
      signOutImpl: null,
      client: {
        signIn: { authenticateWithRedirect: async () => {} },
        signUp: { authenticateWithRedirect: async () => {} },
      },
      clerkSingleton: {
        loaded: true,
        status: 'ready',
        client: null,
        session: null,
        user: null,
        on(evt, fn) { if (evt === 'status') statusListeners.add(fn); },
        off(evt, fn) { if (evt === 'status') statusListeners.delete(fn); },
        addListener(fn) {
          fn({ client: st.client, session: st.clerkSingleton.session, user: st.user });
          return () => {};
        },
        signOut: async () => {
          st.signOutCalls += 1;
          if (typeof st.signOutImpl === 'function') {
            return st.signOutImpl();
          }
          st.emit({ isLoaded: true, isSignedIn: false, user: null, token: null });
        },
      },
      getTokenFn: async (opts = {}) => {
        st.getTokenCalls.push(opts);
        if (typeof st.getTokenImpl === 'function') {
          return st.getTokenImpl(opts);
        }
        return st.token;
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
    };
    st.clerkSingleton.client = st.client;

    export function ClerkProvider({ publishableKey, children }) {
      st.publishableKeysSeen.push(publishableKey);
      React.useEffect(() => {
        st.clerkProviderMounts += 1;
        st.clerkProviderActive += 1;
        return () => {
          st.clerkProviderUnmounts += 1;
          st.clerkProviderActive -= 1;
        };
      }, []);
      return React.createElement(React.Fragment, null, children);
    }

    export function AuthenticateWithRedirectCallback(props) {
      React.useEffect(() => {
        st.redirectCallbackMounts += 1;
        st.lastRedirectCallbackProps = props;
      }, []);
      return React.createElement('div', { 'data-testid': 'sso-callback' }, 'SSO Callback');
    }

    function useSub() {
      const [, bump] = React.useReducer((x) => x + 1, 0);
      React.useEffect(() => {
        st.listeners.add(bump);
        return () => st.listeners.delete(bump);
      }, []);
      return st;
    }
    export function useAuth() {
      st.clerkHookCalls += 1;
      const s = useSub();
      return { isLoaded: s.isLoaded, isSignedIn: s.isSignedIn, getToken: s.getTokenFn };
    }
    export function useUser() {
      st.clerkHookCalls += 1;
      const s = useSub();
      return { isLoaded: s.isLoaded, isSignedIn: s.isSignedIn, user: s.user };
    }
    export function useClerk() {
      st.clerkHookCalls += 1;
      useSub();
      return st.clerkSingleton;
    }
    export function useSignIn() {
      st.clerkHookCalls += 1;
      const s = useSub();
      return { isLoaded: s.isLoaded, signIn: s.client.signIn };
    }
    export function useSignUp() {
      st.clerkHookCalls += 1;
      const s = useSub();
      return { isLoaded: s.isLoaded, signUp: s.client.signUp };
    }
  `;

  const MOCK_ROUTER = `
    import React from 'react';
    const LocationContext = React.createContext(null);

    function parseUrl(to) {
      const raw = typeof to === 'string' ? to : (to?.pathname || '/');
      const u = new URL(raw, 'http://localhost:5173');
      return {
        pathname: u.pathname,
        search: u.search,
        hash: u.hash,
        state: typeof to === 'object' ? (to?.state ?? null) : null,
      };
    }

    function matchRoute(pattern, pathname) {
      if (pattern === '*') return true;
      const normPath = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
      if (pattern.endsWith('/*')) {
        const base = pattern.slice(0, -2) || '/';
        return normPath === base || normPath.startsWith(base + '/');
      }
      const normPattern = pattern.length > 1 && pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
      if (normPattern.includes(':')) {
        const pParts = normPattern.split('/').filter(Boolean);
        const uParts = normPath.split('/').filter(Boolean);
        if (pParts.length !== uParts.length) return false;
        return pParts.every((p, i) => p.startsWith(':') || p === uParts[i]);
      }
      return normPattern === normPath;
    }

    export function BrowserRouter({ children }) {
      const counts = globalThis.__MOUNT_COUNTS__ = globalThis.__MOUNT_COUNTS__ || {};
      React.useEffect(() => {
        counts.browserRouter = (counts.browserRouter || 0) + 1;
      }, []);

      const [loc, setLoc] = React.useState(() => ({
        pathname: window.location.pathname || '/',
        search: window.location.search || '',
        hash: window.location.hash || '',
        state: null,
      }));

      const navigate = React.useCallback((to) => {
        const next = parseUrl(to);
        const full = next.pathname + next.search + next.hash;
        window.location.pathname = next.pathname;
        window.location.search = next.search;
        window.location.hash = next.hash;
        window.location.href = 'http://localhost:5173' + full;
        setLoc(next);
      }, []);

      globalThis.__NAVIGATE__ = navigate;
      const ctxVal = React.useMemo(() => ({ loc, navigate }), [loc, navigate]);
      return React.createElement(LocationContext.Provider, { value: ctxVal }, children);
    }

    export function useLocation() {
      const ctx = React.useContext(LocationContext);
      return ctx ? ctx.loc : { pathname: window.location.pathname || '/', search: window.location.search || '', hash: window.location.hash || '' };
    }

    export function useNavigate() {
      const ctx = React.useContext(LocationContext);
      return ctx ? ctx.navigate : (() => {});
    }

    export function useParams() {
      return { stageId: '1', code: 'TEST' };
    }

    export function Navigate({ to }) {
      const nav = useNavigate();
      React.useEffect(() => {
        const counts = globalThis.__ROUTER_REDIRECTS__ = globalThis.__ROUTER_REDIRECTS__ || [];
        counts.push(to);
        nav(to);
      }, [to, nav]);
      return React.createElement('div', { 'data-testid': 'navigate', 'data-to': to });
    }

    export function Routes({ children }) {
      const loc = useLocation();
      const items = React.Children.toArray(children);
      for (const child of items) {
        if (!React.isValidElement(child)) continue;
        const p = child.props?.path;
        if (typeof p === 'string' && matchRoute(p, loc.pathname)) {
          return child.props.element || null;
        }
      }
      return null;
    }

    export function Route() {
      return null;
    }
  `;

  const MOCK_APP_SHELL_DEPS = {
    themeContext: `
      import React from 'react';
      export function ThemeProvider({ children }) {
        React.useEffect(() => {
          const c = globalThis.__MOUNT_COUNTS__ = globalThis.__MOUNT_COUNTS__ || {};
          c.theme = (c.theme || 0) + 1;
        }, []);
        return children;
      }
      export function useTheme() { return { theme: 'dark', setTheme: () => {} }; }
    `,
    soundContext: `
      import React from 'react';
      export function SoundProvider({ children }) {
        React.useEffect(() => {
          const c = globalThis.__MOUNT_COUNTS__ = globalThis.__MOUNT_COUNTS__ || {};
          c.sound = (c.sound || 0) + 1;
        }, []);
        return children;
      }
    `,
    i18nContext: `
      import React from 'react';
      export function I18nProvider({ children }) { return children; }
      export function useI18n() { return { t: (_k, f) => f || _k, language: 'en' }; }
    `,
    platformConfigContext: `
      import React from 'react';
      export function PlatformConfigProvider({ children }) {
        React.useEffect(() => {
          const c = globalThis.__MOUNT_COUNTS__ = globalThis.__MOUNT_COUNTS__ || {};
          c.platformConfig = (c.platformConfig || 0) + 1;
        }, []);
        return children;
      }
      export function usePlatformConfig() { return { isMaintenanceMode: false }; }
    `,
    navbar: `
      import React from 'react';
      export function Navbar() { return React.createElement('nav', { 'data-testid': 'navbar' }); }
    `,
    scrollToTop: `export function ScrollToTop() { return null; }`,
    pageLoadingFallback: `
      import React from 'react';
      export function PageLoadingFallback() { return React.createElement('div', null, 'Loading...'); }
    `,
    announcementBanner: `export function AnnouncementBanner() { return null; }`,
    maintenanceScreen: `export function MaintenanceScreen() { return null; }`,
    maintenanceBadge: `export function MaintenanceAlertBadge() { return null; }`,
    adminRouteGuard: `export function AdminRouteGuard({ children }) { return children; }`,
    stickmanLoader: `
      import React from 'react';
      export function StickmanLoader({ label }) {
        return React.createElement('div', { 'data-testid': 'loader' }, label || 'Loading');
      }
    `,
    landingPage: `
      import React from 'react';
      export function LandingPage() { return React.createElement('div', { 'data-testid': 'landing-page' }, 'Landing'); }
      export default LandingPage;
    `,
    workstationPage: `
      import React from 'react';
      export function WorkstationPage() { return React.createElement('div', { 'data-testid': 'workstation-page' }, 'Workstation'); }
      export default WorkstationPage;
    `,
    authPage: `
      import React from 'react';
      import { useAuth } from '${path.join(srcRoot, 'context/AuthContext.jsx').replace(/\\/g, '/')}';
      export function AuthPage({ mode }) {
        const auth = useAuth();
        globalThis.__LAST_AUTHPAGE__ = { mode, isClerkConfigured: auth.isClerkConfigured, isAuthReady: auth.isAuthReady };
        return React.createElement('div', { 'data-testid': 'auth-page', 'data-mode': mode }, 'AuthPage-' + mode);
      }
      export default AuthPage;
    `,
    genericPage: (testId) => `
      import React from 'react';
      const Comp = () => React.createElement('div', { 'data-testid': '${testId}' }, '${testId}');
      export { Comp as AcademyPage, Comp as ArcadePage, Comp as Footer, Comp as CompetitionResultsPage };
      export { Comp as AdminLayout, Comp as AdminOverviewPage, Comp as AdminUsersPage, Comp as AdminUserDetailPage, Comp as AdminTypingPage, Comp as AdminAcademyPage, Comp as AdminArcadePage, Comp as AdminLeaderboardPage, Comp as AdminAnalyticsPage, Comp as AdminAnnouncementsPage, Comp as AdminSettingsPage, Comp as AdminDatabasePage, Comp as AdminHealthPage, Comp as AdminAuditLogsPage };
      export default Comp;
    `,
    lessonProgress: `
      export const setLessonProgressUser = () => {};
      export const syncLessonProgressFromBackend = () => {};
      export const registerBackendSyncHandler = () => {};
      export const migrateGuestProgressToAccount = async () => {};
      export const resetGuestProgress = () => {};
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
    import App from '${path.join(srcRoot, 'App.jsx').replace(/\\/g, '/')}';
    import api, { authAPI, setStoredToken, getStoredToken, clearStoredToken } from '${path.join(srcRoot, 'utils/api.js').replace(/\\/g, '/')}';
    import { useAuth } from '${path.join(srcRoot, 'context/AuthContext.jsx').replace(/\\/g, '/')}';

    // Observe live auth state cleanly via an inner child isn't possible around App directly,
    // so expose React + api helpers and inspect DOM / __LAST_AUTHPAGE__ / AuthContext consumer helper.
    let root = null;
    globalThis.__APP_HARNESS__ = {
      React,
      api,
      authAPI,
      useAuth,
      setStoredToken,
      getStoredToken,
      clearStoredToken,
      mount({ strictMode = false } = {}) {
        root = createRoot(document.getElementById('root'));
        const tree = React.createElement(App);
        root.render(strictMode ? React.createElement(React.StrictMode, null, tree) : tree);
      },
      unmount() {
        if (root) {
          root.unmount();
          root = null;
        }
      },
    };
  `;

  const virtualModules = {
    'virtual:entry.js': ENTRY,
    'virtual:clerk.js': MOCK_CLERK,
    'virtual:router.js': MOCK_ROUTER,
    'virtual:empty_css.js': 'export default "";',
    'virtual:themeContext.js': MOCK_APP_SHELL_DEPS.themeContext,
    'virtual:soundContext.js': MOCK_APP_SHELL_DEPS.soundContext,
    'virtual:i18nContext.js': MOCK_APP_SHELL_DEPS.i18nContext,
    'virtual:platformConfigContext.js': MOCK_APP_SHELL_DEPS.platformConfigContext,
    'virtual:navbar.js': MOCK_APP_SHELL_DEPS.navbar,
    'virtual:scrollToTop.js': MOCK_APP_SHELL_DEPS.scrollToTop,
    'virtual:pageLoadingFallback.js': MOCK_APP_SHELL_DEPS.pageLoadingFallback,
    'virtual:announcementBanner.js': MOCK_APP_SHELL_DEPS.announcementBanner,
    'virtual:maintenanceScreen.js': MOCK_APP_SHELL_DEPS.maintenanceScreen,
    'virtual:maintenanceBadge.js': MOCK_APP_SHELL_DEPS.maintenanceBadge,
    'virtual:adminRouteGuard.js': MOCK_APP_SHELL_DEPS.adminRouteGuard,
    'virtual:stickmanLoader.js': MOCK_APP_SHELL_DEPS.stickmanLoader,
    'virtual:landingPage.js': MOCK_APP_SHELL_DEPS.landingPage,
    'virtual:workstationPage.js': MOCK_APP_SHELL_DEPS.workstationPage,
    'virtual:authPage.js': MOCK_APP_SHELL_DEPS.authPage,
    'virtual:genericPage.js': MOCK_APP_SHELL_DEPS.genericPage('generic-page'),
    'virtual:lessonProgress.js': MOCK_APP_SHELL_DEPS.lessonProgress,
    'virtual:arcadeStorage.js': MOCK_APP_SHELL_DEPS.arcadeStorage,
    'virtual:telemetryStorage.js': MOCK_APP_SHELL_DEPS.telemetryStorage,
  };

  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: {
      define: {
        'process.env.NODE_ENV': '"production"',
        'import.meta': '({ env: (globalThis.__TEST_ENV__ || {}) })',
      },
    },
    plugins: [
      {
        name: 'phase62a-app-harness',
        resolveId(id, importer) {
          if (id in virtualModules) return id;
          if (id === '@clerk/react') return 'virtual:clerk.js';
          if (id === 'react-router-dom') return 'virtual:router.js';
          if (id.endsWith('.css')) return 'virtual:empty_css.js';
          if (id.endsWith('ThemeContext') || id.endsWith('ThemeContext.jsx')) return 'virtual:themeContext.js';
          if (id.endsWith('SoundContext') || id.endsWith('SoundContext.jsx')) return 'virtual:soundContext.js';
          if (id.endsWith('I18nContext') || id.endsWith('I18nContext.jsx')) return 'virtual:i18nContext.js';
          if (id.endsWith('PlatformConfigContext') || id.endsWith('PlatformConfigContext.jsx')) return 'virtual:platformConfigContext.js';
          if (id.endsWith('Navbar') || id.endsWith('Navbar.jsx')) return 'virtual:navbar.js';
          if (id.endsWith('ScrollToTop') || id.endsWith('ScrollToTop.jsx')) return 'virtual:scrollToTop.js';
          if (id.endsWith('PageLoadingFallback') || id.endsWith('PageLoadingFallback.jsx')) return 'virtual:pageLoadingFallback.js';
          if (id.endsWith('AnnouncementBanner') || id.endsWith('AnnouncementBanner.jsx')) return 'virtual:announcementBanner.js';
          if (id.endsWith('MaintenanceScreen') || id.endsWith('MaintenanceScreen.jsx')) return 'virtual:maintenanceScreen.js';
          if (id.endsWith('MaintenanceAlertBadge') || id.endsWith('MaintenanceAlertBadge.jsx')) return 'virtual:maintenanceBadge.js';
          if (id.endsWith('AdminRouteGuard') || id.endsWith('AdminRouteGuard.jsx')) return 'virtual:adminRouteGuard.js';
          if (id.endsWith('StickmanLoader') || id.endsWith('StickmanLoader.jsx')) return 'virtual:stickmanLoader.js';
          if (id.endsWith('LandingPage') || id.endsWith('LandingPage.jsx')) return 'virtual:landingPage.js';
          if (id.endsWith('WorkstationPage') || id.endsWith('WorkstationPage.jsx')) return 'virtual:workstationPage.js';
          if (id.endsWith('AuthPage') || id.endsWith('AuthPage.jsx')) return 'virtual:authPage.js';
          if (id.includes('/pages/') || id.includes('/admin/') || id.endsWith('/Footer')) return 'virtual:genericPage.js';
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
            for (const cand of [base, `${base}.js`, `${base}.jsx`]) {
              if (fs.existsSync(cand)) return cand;
            }
          }
          return null;
        },
        load(id) {
          if (id in virtualModules) return virtualModules[id];
          return null;
        },
      },
    ],
  });

  const out = await bundle.generate({ format: 'iife', codeSplitting: false });
  cachedBundleCode = out.output[0].code;
  return cachedBundleCode;
}

const TEST_PUBLISHABLE_KEY = `pk_test_${Buffer.from('clerk.keyflow.dev$').toString('base64')}`;

async function bootAppInVm({
  initialUrl = 'http://localhost:5173/',
  publishableKey = TEST_PUBLISHABLE_KEY,
  initialStorage = {},
  initialCookie = '',
  devBypass = false,
  strictMode = false,
  mockAdapter = null,
  initialClerkState = null,
} = {}) {
  const code = await buildAppHarnessBundle();
  const dom = createDomEnvironment({ initialUrl });
  for (const [k, v] of Object.entries(initialStorage)) {
    dom.storage.set(k, String(v));
  }
  if (initialCookie) dom.setCookie(initialCookie);
  if (devBypass) dom.windowObj.__KEYFLOW_DEV_BYPASS_AUTH__ = true;

  const consoleErrors = [];
  const sandbox = {
    ...dom.windowObj,
    window: null,
    self: null,
    globalThis: null,
    console: {
      log: () => {},
      warn: () => {},
      error: (...args) => consoleErrors.push(args.map((a) => String(a?.stack || a)).join(' ')),
    },
    __CONSOLE_ERRORS__: consoleErrors,
    __INITIAL_CLERK_STATE__: initialClerkState,
    setTimeout: dom.managedSetTimeout,
    clearTimeout: dom.managedClearTimeout,
    queueMicrotask,
    MessageChannel: dom.TrackedMessageChannel,
    performance,
    Promise,
    Error,
    URL,
    URLSearchParams,
    Document: Object,
    ShadowRoot: class ShadowRoot {},
    Node: dom.DomNode,
    Element: dom.DomElement,
    HTMLElement: dom.DomElement,
    HTMLInputElement: dom.DomElement,
    HTMLIFrameElement: dom.HTMLIFrameElementStub,
    TextEncoder,
    TextDecoder,
    AbortController,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    __TEST_ENV__: publishableKey ? { VITE_CLERK_PUBLISHABLE_KEY: publishableKey } : {},
  };
  const context = vm.createContext(sandbox);
  sandbox.window = context;
  sandbox.self = context;
  sandbox.globalThis = context;
  dom.documentObj.defaultView = context;
  vm.runInContext(code, context, { filename: 'phase62a-app-harness.js' });

  const requests = [];
  sandbox.__APP_HARNESS__.api.defaults.adapter = async (config) => {
    requests.push({
      url: config.url,
      method: (config.method || 'get').toUpperCase(),
      headers: { ...config.headers },
    });
    if (typeof mockAdapter === 'function') {
      return mockAdapter(config);
    }
    return { status: 404, data: {}, headers: {}, config };
  };

  sandbox.__APP_HARNESS__.mount({ strictMode });

  async function flush(ticks = 6) {
    for (let i = 0; i < ticks; i++) {
      await new Promise((r) => setTimeout(r, 12));
    }
  }

  async function waitFor(predicate, timeoutMs = 1200) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return Boolean(predicate());
  }

  await flush();

  return {
    sandbox,
    dom,
    requests,
    flush,
    waitFor,
    navigate(to) {
      sandbox.__NAVIGATE__(to);
    },
    destroy() {
      sandbox.__APP_HARNESS__.unmount();
      dom.cleanup();
    },
  };
}

describe('KEYFLOW Phase 6.2a — Real App.jsx & AuthContext Boot Isolation', () => {
  it('1. Guest landing route / leaves ClerkProvider unmounted and makes zero auth requests', async () => {
    const app = await bootAppInVm({ initialUrl: 'http://localhost:5173/' });
    try {
      await app.waitFor(() => /Landing/.test(app.dom.rootEl.innerText));
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkHookCalls, 0);
      assert.equal(app.requests.length, 0);
      assert.match(app.dom.rootEl.innerText, /Landing/);
    } finally {
      app.destroy();
    }
  });

  it('2. /workstation?dev_preview=true and __KEYFLOW_DEV_BYPASS_AUTH__ skip ClerkProvider and preserve stored JWT', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/workstation?dev_preview=true&mode=passage',
      initialStorage: { keyflow_auth_token: 'aaa.bbb.ccc', keyflow_current_user_id: '7' },
      initialCookie: '__session=active_session_jwt',
    });
    try {
      await app.waitFor(() => /Workstation/.test(app.dom.rootEl.innerText));
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkHookCalls, 0);
      assert.equal(app.requests.length, 0);
      assert.match(app.dom.rootEl.innerText, /Workstation/);
      assert.equal(app.dom.storage.get('keyflow_auth_token'), 'aaa.bbb.ccc');
    } finally {
      app.destroy();
    }
  });

  it('3. SPA navigation Guest / -> /login mounts ClerkProvider once without remounting root providers or router', async () => {
    const app = await bootAppInVm({ initialUrl: 'http://localhost:5173/' });
    try {
      await app.waitFor(() => /Landing/.test(app.dom.rootEl.innerText));
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);
      assert.deepEqual({ ...app.sandbox.__MOUNT_COUNTS__ }, {
        theme: 1,
        sound: 1,
        platformConfig: 1,
        browserRouter: 1,
      });

      app.navigate('/login');
      await app.waitFor(() => /AuthPage-login/.test(app.dom.rootEl.innerText));

      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1);
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderUnmounts, 0);
      assert.ok(app.sandbox.__MOCK_CLERK__.clerkHookCalls > 0);
      assert.equal(app.sandbox.__LAST_AUTHPAGE__?.mode, 'login');
      assert.equal(app.sandbox.__LAST_AUTHPAGE__?.isClerkConfigured, true);
      assert.match(app.dom.rootEl.innerText, /AuthPage-login/);

      // Root providers & BrowserRouter stayed continuously mounted
      assert.deepEqual({ ...app.sandbox.__MOUNT_COUNTS__ }, {
        theme: 1,
        sound: 1,
        platformConfig: 1,
        browserRouter: 1,
      });

      // Returning back to / keeps ClerkProvider latched monotonically (never clears singleton)
      app.navigate('/');
      await app.waitFor(() => /Landing/.test(app.dom.rootEl.innerText));
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1);
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderUnmounts, 0);
    } finally {
      app.destroy();
    }
  });

  it('4. Guest / -> /workstation (no bypass) boots ClerkProvider and redirects guest to /login', async () => {
    const app = await bootAppInVm({ initialUrl: 'http://localhost:5173/' });
    try {
      await app.waitFor(() => /Landing/.test(app.dom.rootEl.innerText));
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);
      app.navigate('/workstation');
      await app.waitFor(() => /AuthPage-login/.test(app.dom.rootEl.innerText));

      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1);
      assert.ok(app.sandbox.__ROUTER_REDIRECTS__.includes('/login'));
      assert.match(app.dom.rootEl.innerText, /AuthPage-login/);
    } finally {
      app.destroy();
    }
  });

  it('5. Returning user with active Clerk cookie on / boots ClerkProvider on frame 1 and restores Django session', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/',
      initialCookie: '__client_uat=1767091234',
    });
    try {
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1);
      app.sandbox.__APP_HARNESS__.api.defaults.adapter = async (config) => {
        app.requests.push({ url: config.url, headers: { ...config.headers } });
        if (config.url === '/auth/clerk-sync/') {
          return {
            status: 200,
            data: { user: { id: 88, username: 'alice', email: 'alice@example.com' } },
            headers: {},
            config,
          };
        }
        return { status: 200, data: {}, headers: {}, config };
      };

      app.sandbox.__MOCK_CLERK__.emit({
        isLoaded: true,
        isSignedIn: true,
        user: { id: 'clerk_88', primaryEmailAddress: { emailAddress: 'alice@example.com' } },
        token: 'hdr.payload.sig',
      });
      await app.flush();

      assert.ok(app.requests.some((r) => r.url === '/auth/clerk-sync/'));
      assert.equal(app.dom.storage.get('keyflow_current_user_id'), '88');
    } finally {
      app.destroy();
    }
  });

  it('6. Signed-out returning guest (__client_uat=0 + leftover account alias) keeps ClerkProvider unmounted on /', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/',
      initialCookie: '__client_uat=0; __clerk_db_jwt=stale_dev_browser',
      initialStorage: {
        keyflow_user_alias_clerk_88: '88',
        keyflow_user_clerk_88: 'clerk_88',
      },
    });
    try {
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);
      assert.equal(app.requests.length, 0);
    } finally {
      app.destroy();
    }
  });

  it('7. Google OAuth /sso-callback mounts ClerkProvider and AuthenticateWithRedirectCallback immediately', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/sso-callback?__clerk_status=verified',
    });
    try {
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1);
      assert.equal(app.sandbox.__MOCK_CLERK__.redirectCallbackMounts, 1);
      assert.equal(app.sandbox.__MOCK_CLERK__.lastRedirectCallbackProps?.signInFallbackRedirectUrl, '/');
      assert.equal(app.sandbox.__MOCK_CLERK__.lastRedirectCallbackProps?.signUpFallbackRedirectUrl, '/');
      assert.match(app.dom.rootEl.innerText, /SSO Callback/);
    } finally {
      app.destroy();
    }
  });

  it('8. Transient 401 refresh throw on /workstation inside real App preserves Clerk session and renders verification UI', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/workstation',
      initialClerkState: { isLoaded: false, isSignedIn: false },
    });
    try {
      app.sandbox.__APP_HARNESS__.api.defaults.adapter = async (config) => {
        if (config.url === '/auth/clerk-sync/') {
          const err = new Error('Unauthorized');
          err.response = { status: 401, data: { detail: 'Rejected' } };
          throw err;
        }
        return { status: 200, data: {}, headers: {}, config };
      };
      app.sandbox.__MOCK_CLERK__.getTokenImpl = async (opts) => {
        if (opts?.skipCache) throw new Error('Clerk FAPI timeout');
        return 'hdr.payload.sig';
      };

      app.sandbox.__MOCK_CLERK__.emit({
        isLoaded: true,
        isSignedIn: true,
        user: { id: 'clerk_91', primaryEmailAddress: { emailAddress: 'bob@example.com' } },
        token: 'hdr.payload.sig',
      });
      await app.waitFor(() => /Session Verification Issue/.test(app.dom.rootEl.innerText));

      assert.equal(app.sandbox.__MOCK_CLERK__.signOutCalls, 0);
      assert.match(app.dom.rootEl.innerText, /Session Verification Issue/);
    } finally {
      app.destroy();
    }
  });

  it('9. Unconfigured publishable key falls back cleanly to Knox FallbackAuthBridge without ClerkProvider', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/workstation',
      publishableKey: '',
      initialStorage: { keyflow_auth_token: 'knox_valid_tok_123' },
      mockAdapter: async (config) => {
        if (config.url === '/auth/me/') {
          return { status: 200, data: { id: 55, username: 'knoxuser' }, headers: {}, config };
        }
        return { status: 200, data: {}, headers: {}, config };
      },
    });
    try {
      await app.waitFor(() => /Workstation/.test(app.dom.rootEl.innerText));
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);
      assert.ok(app.requests.some((r) => r.url === '/auth/me/' && r.headers.Authorization === 'Token knox_valid_tok_123'));
      assert.match(app.dom.rootEl.innerText, /Workstation/);
    } finally {
      app.destroy();
    }
  });

  it('10. StrictMode guest mount stays free of ClerkProvider, and cross-tab storage login activates Clerk cleanly', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/',
      strictMode: true,
    });
    try {
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);

      app.dom.windowObj.dispatchEvent({
        type: 'storage',
        key: 'keyflow_current_user_id',
        newValue: '99',
      });
      await app.flush();

      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1);
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderUnmounts, 0);
    } finally {
      app.destroy();
    }
  });

  it('11. ProtectedRoute enforces strict ?dev_preview=true and global __KEYFLOW_DEV_BYPASS_AUTH__ consistency across all URL variants', async () => {
    const positiveUrls = [
      '/workstation?dev_preview=true',
      '/workstation?dev_preview=true&other=value',
      '/workstation?other=value&dev_preview=true',
    ];
    for (const url of positiveUrls) {
      const app = await bootAppInVm({ initialUrl: `http://localhost:5173${url}` });
      try {
        await app.waitFor(() => /Workstation/.test(app.dom.rootEl.innerText));
        assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0, `${url} must defer ClerkProvider`);
        assert.equal(app.requests.length, 0, `${url} must not issue auth requests`);
        assert.match(app.dom.rootEl.innerText, /Workstation/);
      } finally {
        app.destroy();
      }
    }

    const negativeUrls = [
      '/workstation?not_dev_preview=true',
      '/workstation?xdev_preview=true',
      '/workstation?dev_preview=false',
      '/workstation?dev_preview=True',
      '/workstation?dev_preview=truefalse',
    ];
    for (const url of negativeUrls) {
      const app = await bootAppInVm({ initialUrl: `http://localhost:5173${url}` });
      try {
        await app.waitFor(() => /AuthPage-login/.test(app.dom.rootEl.innerText));
        assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1, `${url} must activate ClerkProvider`);
        assert.ok(app.sandbox.__ROUTER_REDIRECTS__.includes('/login'), `${url} must redirect unauthenticated guest to /login`);
        assert.doesNotMatch(app.dom.rootEl.innerText, /Workstation/);
        assert.match(app.dom.rootEl.innerText, /AuthPage-login/);
      } finally {
        app.destroy();
      }
    }

    const globalBypassApp = await bootAppInVm({
      initialUrl: 'http://localhost:5173/workstation?other=value',
      devBypass: true,
    });
    try {
      await globalBypassApp.waitFor(() => /Workstation/.test(globalBypassApp.dom.rootEl.innerText));
      assert.equal(globalBypassApp.sandbox.__MOCK_CLERK__.clerkProviderMounts, 0);
      assert.equal(globalBypassApp.requests.length, 0);
      assert.match(globalBypassApp.dom.rootEl.innerText, /Workstation/);
    } finally {
      globalBypassApp.destroy();
    }
  });

  it('12. ?dev_preview=true cannot suppress OAuth /sso-callback or weaken ProtectedRoute/AdminRouteGuard contracts', async () => {
    const app = await bootAppInVm({
      initialUrl: 'http://localhost:5173/sso-callback?dev_preview=true&__clerk_status=verified',
    });
    try {
      assert.equal(app.sandbox.__MOCK_CLERK__.clerkProviderMounts, 1);
      assert.equal(app.sandbox.__MOCK_CLERK__.redirectCallbackMounts, 1);
      assert.match(app.dom.rootEl.innerText, /SSO Callback/);
    } finally {
      app.destroy();
    }

    const protectedRouteSrc = fs.readFileSync(
      path.join(srcRoot, 'components/auth/ProtectedRoute.jsx'),
      'utf-8',
    );
    assert.ok(protectedRouteSrc.includes('isDevPreviewBypassActive(location.search'));
    assert.ok(!protectedRouteSrc.includes("location.search.includes('dev_preview=true')"));

    const adminGuardSrc = fs.readFileSync(
      path.join(srcRoot, 'admin/components/AdminRouteGuard.jsx'),
      'utf-8',
    );
    assert.ok(!adminGuardSrc.includes('dev_preview'));
    assert.ok(!adminGuardSrc.includes('__KEYFLOW_DEV_BYPASS_AUTH__'));
  });
});
