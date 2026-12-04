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

function createHarnessDom() {
  const storage = new Map();
  const winListeners = new Map();
  const activeIntervals = [];
  const activeTimeouts = new Set();
  const activeChannels = [];
  let visibilityState = 'visible';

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
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? this.parentNode.childNodes[i + 1] || null : null;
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
    set textContent(v) { this.childNodes = v ? [new DomNode(3, '#text')] : []; }
    get textContent() { return this.childNodes.map((c) => c.nodeValue || '').join(''); }
  }

  class DomText extends DomNode {
    constructor(val) { super(3, '#text'); this.nodeValue = String(val); }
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
    get visibilityState() { return visibilityState; },
    set visibilityState(v) { visibilityState = v; },
    createElement: (t) => Object.assign(new DomElement(t), { ownerDocument: document }),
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
    setInterval: (fn, ms, ...args) => {
      const id = setInterval(fn, ms, ...args);
      activeIntervals.push({ id, ms, fn });
      return id;
    },
    clearInterval: (id) => {
      const idx = activeIntervals.findIndex((i) => i.id === id);
      if (idx >= 0) activeIntervals.splice(idx, 1);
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
  };

  const cleanup = () => {
    for (const item of [...activeIntervals]) clearInterval(item.id);
    activeIntervals.length = 0;
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    for (const ch of activeChannels) {
      try { ch.port1.close(); } catch {}
      try { ch.port2.close(); } catch {}
    }
    activeChannels.length = 0;
  };

  return { windowObj, document, localStorage, activeIntervals, cleanup };
}

async function createPhase61aHarness() {
  const ENTRY = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { PlatformConfigProvider, usePlatformConfig } from '${path.join(srcRoot, 'context/PlatformConfigContext.jsx').replace(/\\/g, '/')}';
    import { resetPlatformConfigClientState, FOCUS_REFRESH_COOLDOWN_MS, BACKGROUND_POLL_INTERVAL_MS } from '${path.join(srcRoot, 'utils/platformConfigClient.js').replace(/\\/g, '/')}';
    import { fetchArcadeStats, getCachedArcadeStats, toggleGameLike, clearArcadeStatsCache } from '${path.join(srcRoot, 'utils/arcadeStatsService.js').replace(/\\/g, '/')}';
    import { fetchLeaderboardWithCache, buildLeaderboardCacheKey, clearLeaderboardCache } from '${path.join(srcRoot, 'utils/leaderboardClient.js').replace(/\\/g, '/')}';

    let latestPlatform = null;
    function Consumer() {
      latestPlatform = usePlatformConfig();
      return null;
    }

    let rootA = null;
    let rootB = null;
    globalThis.__TEST_APP__ = {
      mountPlatform(second = false) {
        const host = second ? document.createElement('div') : document.getElementById('root');
        const r = createRoot(host);
        r.render(React.createElement(PlatformConfigProvider, null, React.createElement(Consumer)));
        if (second) rootB = r; else rootA = r;
      },
      unmountAll() {
        if (rootA) { rootA.unmount(); rootA = null; }
        if (rootB) { rootB.unmount(); rootB = null; }
      },
      getPlatform: () => latestPlatform,
      resetPlatformConfigClientState,
      FOCUS_REFRESH_COOLDOWN_MS,
      BACKGROUND_POLL_INTERVAL_MS,
      fetchArcadeStats,
      getCachedArcadeStats,
      toggleGameLike,
      clearArcadeStatsCache,
      fetchLeaderboardWithCache,
      buildLeaderboardCacheKey,
      clearLeaderboardCache,
    };
  `;

  const MOCK_API = `
    const state = globalThis.__MOCK_API__ = {
      configCalls: 0,
      announcementsCalls: 0,
      gamesStatsCalls: [],
      leaderboardCalls: [],
      configHandler: null,
      announcementsHandler: null,
      gamesStatsHandler: null,
      leaderboardHandler: null,
    };
    export const platformAPI = {
      getConfig: async () => {
        state.configCalls += 1;
        if (state.configHandler) return await state.configHandler(state.configCalls);
        return { data: { maintenance_mode: false, default_duration: 60 } };
      },
    };
    export const announcementsAPI = {
      getActive: async () => {
        state.announcementsCalls += 1;
        if (state.announcementsHandler) return await state.announcementsHandler(state.announcementsCalls);
        return { data: { announcements: [] } };
      },
      dismiss: async () => ({ data: { ok: true } }),
    };
    export const gamesAPI = {
      getStats: async (guestId) => {
        state.gamesStatsCalls.push(guestId);
        if (state.gamesStatsHandler) return await state.gamesStatsHandler(guestId, state.gamesStatsCalls.length);
        return {
          data: {
            cascade: { likes: 2700, plays: 180000, hasLiked: guestId === 'guest_A' },
          },
        };
      },
      toggleLike: async (gameId, guestId) => ({ data: { gameId, likes: 2701, hasLiked: true } }),
      recordPlay: async (gameId, sessionId) => ({ data: { gameId, plays: 180001, sessionId } }),
    };
    export const leaderboardAPI = {
      getLeaderboard: async (params) => {
        state.leaderboardCalls.push({ ...params });
        if (state.leaderboardHandler) return await state.leaderboardHandler(params, state.leaderboardCalls.length);
        return {
          data: {
            scope: params.scope,
            period: params.period,
            category: params.category,
            duration: params.duration,
            entries: [{ rank: 1, user_id: 1, username: 'ace_' + params.duration, net_wpm: 120 }],
            stats: { registered_typists: 1 },
          },
        };
      },
    };
  `;

  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'phase61a-mocks',
        resolveId(id, importer) {
          if (id === 'virtual:entry.js') return id;
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id.endsWith('/api') || id.endsWith('/api.js') || id === './api' || id === './api.js') {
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
          if (id === 'virtual:entry.js') return ENTRY;
          if (id === 'virtual:api.js') return MOCK_API;
          return null;
        },
      },
    ],
  });
  const generated = await bundle.generate({ format: 'cjs' });
  await bundle.close();

  const dom = createHarnessDom();
  let offsetMs = 0;
  const HostDate = Date;
  class HarnessDate extends HostDate {
    constructor(...args) {
      if (args.length === 0) super(HostDate.now() + offsetMs);
      else super(...args);
    }
    static now() { return HostDate.now() + offsetMs; }
  }

  const sandbox = {
    ...dom.windowObj,
    Date: HarnessDate,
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

  const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  const advanceTime = (ms) => { offsetMs += ms; };

  return {
    sandbox,
    dom,
    settle,
    advanceTime,
    api: sandbox.__MOCK_API__,
    app: sandbox.__TEST_APP__,
    async dispose() {
      try {
        sandbox.__TEST_APP__.unmountAll();
        await settle(15);
      } finally {
        dom.cleanup();
      }
    },
  };
}

describe('KEYFLOW Phase 6.1a — Public API Throttling, Dedupe & Cache Tests', () => {
  it('1. PlatformConfigContext: deduplicates concurrent mounts, enforces 60s focus cooldown, skips hidden focus, uses 5m interval, and respects Retry-After', async () => {
    const h = await createPhase61aHarness();
    try {
      let releaseFirst;
      h.api.configHandler = () => new Promise((resolve) => { releaseFirst = resolve; });

      // Concurrent dual mount -> only 1 in-flight request pair
      h.app.mountPlatform(false);
      h.app.mountPlatform(true);
      await h.settle(15);
      assert.equal(h.api.configCalls, 1, 'Concurrent mounts must coalesce into 1 config request');
      assert.equal(h.api.announcementsCalls, 1, 'Concurrent mounts must coalesce into 1 announcements request');

      releaseFirst({ data: { maintenance_mode: false, default_duration: 60 } });
      h.api.configHandler = null;
      await h.settle(20);

      // Verify background interval is ~5 minutes (300000ms)
      assert.ok(
        h.dom.activeIntervals.some((i) => i.ms === 300_000),
        'Background polling interval must be 300000ms (5 minutes)'
      );

      // Repeated focus inside 60s cooldown must NOT trigger network calls
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      h.advanceTime(25_000);
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      await h.settle(20);
      assert.equal(h.api.configCalls, 1, 'Focus inside 60s cooldown must skip refetch');

      // Focus while tab is hidden even AFTER 60s must NOT trigger network calls
      h.advanceTime(40_000); // total 65s > 60s
      h.dom.document.visibilityState = 'hidden';
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      await h.settle(20);
      assert.equal(h.api.configCalls, 1, 'Hidden-tab focus must not fetch');

      // Focus while visible after 60s triggers refresh cleanly
      h.dom.document.visibilityState = 'visible';
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      await h.settle(20);
      assert.equal(h.api.configCalls, 2, 'Visible focus after 60s cooldown must refresh');

      // keyflow-config-updated bypasses focus cooldown immediately
      h.sandbox.dispatchEvent(new h.sandbox.CustomEvent('keyflow-config-updated'));
      await h.settle(20);
      assert.equal(h.api.configCalls, 3, 'keyflow-config-updated must bypass focus cooldown');

      // Simulated 429 with Retry-After: 120 blocks retries during backoff (zero retry storm)
      h.api.configHandler = async () => {
        const err = new Error('Too Many Requests');
        err.response = { status: 429, headers: { 'retry-after': '120' } };
        throw err;
      };
      h.advanceTime(70_000);
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      await h.settle(20);
      assert.equal(h.api.configCalls, 4);

      // Inside 120s Retry-After window: repeated focus, keyflow-config-updated, and refreshConfig must not hammer API
      h.advanceTime(30_000);
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      h.sandbox.dispatchEvent(new h.sandbox.CustomEvent('keyflow-config-updated'));
      await h.app.getPlatform().refreshConfig();
      await h.settle(20);
      assert.equal(h.api.configCalls, 4, 'No retry storm permitted inside 429 Retry-After window');
      assert.equal(h.app.getPlatform().config.default_duration, 60, 'Fallback/existing config preserved on 429');

      // After 120s Retry-After expires: refresh works normally again
      h.api.configHandler = null;
      h.advanceTime(95_000); // total 125s > 120s
      h.sandbox.dispatchEvent(new h.sandbox.Event('focus'));
      await h.settle(20);
      assert.equal(h.api.configCalls, 5, 'Refreshes cleanly once Retry-After expires');
    } finally {
      await h.dispose();
    }
  });

  it('2. arcadeStatsService: deduplicates in-flight calls, uses 60s TTL, strictly isolates guest_ids, and respects 429 Retry-After', async () => {
    const h = await createPhase61aHarness();
    try {
      h.app.clearArcadeStatsCache();
      h.dom.localStorage.setItem('keyflow_arcade_guest_uuid', 'guest_A');

      // Concurrent fetches coalesce into 1 network request
      let releaseStats;
      h.api.gamesStatsHandler = () => new Promise((r) => { releaseStats = r; });
      const p1 = h.app.fetchArcadeStats();
      const p2 = h.app.fetchArcadeStats();
      await h.settle(10);
      assert.deepEqual([...h.api.gamesStatsCalls], ['guest_A'], 'Concurrent calls must deduplicate');

      releaseStats({ data: { cascade: { likes: 2705, plays: 180500, hasLiked: true } } });
      h.api.gamesStatsHandler = null;
      const [s1, s2] = await Promise.all([p1, p2]);
      assert.equal(s1.cascade.hasLiked, true);
      assert.equal(s2.cascade.likes, 2705);

      // Inside 60s TTL -> serves cached entry with 0 network calls
      const sCached = await h.app.fetchArcadeStats();
      assert.equal(sCached.cascade.likes, 2705);
      assert.equal(h.api.gamesStatsCalls.length, 1, 'TTL hit must avoid network call');

      // Switching guest_id to guest_B MUST NOT hit guest_A cache or leak guest_A hasLiked
      h.dom.localStorage.setItem('keyflow_arcade_guest_uuid', 'guest_B');
      assert.equal(
        h.app.getCachedArcadeStats('guest_B').cascade.hasLiked,
        false,
        'guest_B local fallback must not inherit guest_A hasLiked state'
      );
      const sGuestB = await h.app.fetchArcadeStats();
      assert.equal(sGuestB.cascade.hasLiked, false);
      assert.deepEqual([...h.api.gamesStatsCalls], ['guest_A', 'guest_B']);

      // Returning to guest_A inside 60s TTL still serves guest_A isolated cache without network call
      h.dom.localStorage.setItem('keyflow_arcade_guest_uuid', 'guest_A');
      const sGuestAAgain = await h.app.fetchArcadeStats();
      assert.equal(sGuestAAgain.cascade.hasLiked, true);
      assert.equal(h.api.gamesStatsCalls.length, 2);

      // After 60s TTL expires -> fetches fresh data and handles 429 Retry-After cleanly
      h.advanceTime(65_000);
      h.api.gamesStatsHandler = async () => {
        const err = new Error('429');
        err.response = { status: 429, headers: { 'Retry-After': '45' } };
        throw err;
      };
      const fallbackOn429 = await h.app.fetchArcadeStats();
      assert.equal(fallbackOn429.cascade.likes, 2705, 'Falls back to scoped local cache on 429');
      assert.equal(h.api.gamesStatsCalls.length, 3);

      // Subsequent calls inside Retry-After do not trigger retry storm
      h.advanceTime(20_000);
      await h.app.fetchArcadeStats();
      assert.equal(h.api.gamesStatsCalls.length, 3, 'No retry storm during 429 Retry-After window');

      // After 45s Retry-After expires -> resumes fetching
      h.api.gamesStatsHandler = null;
      h.advanceTime(30_000);
      await h.app.fetchArcadeStats();
      assert.equal(h.api.gamesStatsCalls.length, 4);
    } finally {
      await h.dispose();
    }
  });

  it('3. leaderboardClient: deduplicates in-flight calls, keys cache by all filter+auth params, honors TTL/forceRefresh, and respects 429 Retry-After', async () => {
    const h = await createPhase61aHarness();
    try {
      h.app.clearLeaderboardCache();

      // Concurrent identical calls deduplicate to 1 request
      let releaseLb;
      h.api.leaderboardHandler = () => new Promise((r) => { releaseLb = r; });
      const q15 = { scope: 'global', period: 'all_time', category: 'speed', duration: '15', limit: 10 };
      const r1 = h.app.fetchLeaderboardWithCache({ params: q15, authScope: 'anon' });
      const r2 = h.app.fetchLeaderboardWithCache({ params: q15, authScope: 'anon' });
      await h.settle(10);
      assert.equal(h.api.leaderboardCalls.length, 1, 'Concurrent identical leaderboard requests must deduplicate');

      releaseLb({
        data: { scope: 'global', period: 'all_time', category: 'speed', duration: '15', entries: [{ rank: 1, net_wpm: 130 }] },
      });
      h.api.leaderboardHandler = null;
      await Promise.all([r1, r2]);

      // Repeat inside 45s TTL -> 0 network requests
      const hitRes = await h.app.fetchLeaderboardWithCache({ params: q15, authScope: 'anon' });
      assert.equal(hitRes.status, 'hit');
      assert.equal(h.api.leaderboardCalls.length, 1);

      // Different filter params (duration=30, category=accuracy, scope=weekly, or user:7 authScope) get separate keys
      await h.app.fetchLeaderboardWithCache({ params: { ...q15, duration: '30' }, authScope: 'anon' });
      await h.app.fetchLeaderboardWithCache({ params: { ...q15, category: 'accuracy' }, authScope: 'anon' });
      await h.app.fetchLeaderboardWithCache({ params: { ...q15, scope: 'weekly' }, authScope: 'anon' });
      await h.app.fetchLeaderboardWithCache({ params: q15, authScope: 'user:7' });
      assert.equal(h.api.leaderboardCalls.length, 5, 'Distinct filters and auth scopes must never share cache entries');

      // Manual forceRefresh bypasses TTL cache cleanly
      await h.app.fetchLeaderboardWithCache({ params: q15, authScope: 'anon', forceRefresh: true });
      assert.equal(h.api.leaderboardCalls.length, 6);

      // After 45s TTL expires, q15 re-fetches; if 429 occurs, Retry-After pauses further calls across filters
      h.advanceTime(50_000);
      h.api.leaderboardHandler = async () => {
        const err = new Error('429');
        err.response = { status: 429, headers: { 'retry-after': '30' } };
        throw err;
      };
      await assert.rejects(
        () => h.app.fetchLeaderboardWithCache({ params: q15, authScope: 'anon' }),
        /429/
      );
      assert.equal(h.api.leaderboardCalls.length, 7);

      // Inside 30s backoff: filter switch or accidental rerender does NOT hit network
      h.advanceTime(10_000);
      const backoffRes = await h.app.fetchLeaderboardWithCache({
        params: { ...q15, duration: '60' },
        authScope: 'anon',
        forceRefresh: true,
      });
      assert.equal(backoffRes.status, 'backoff');
      assert.ok(backoffRes.retryAfterSeconds >= 19);
      assert.equal(h.api.leaderboardCalls.length, 7, '429 Retry-After must block retry storms');

      // Once Retry-After expires -> manual retry succeeds cleanly
      h.api.leaderboardHandler = null;
      h.advanceTime(25_000);
      const recovered = await h.app.fetchLeaderboardWithCache({ params: q15, authScope: 'anon', forceRefresh: true });
      assert.equal(recovered.status, 'fetched');
      assert.equal(h.api.leaderboardCalls.length, 8);
    } finally {
      await h.dispose();
    }
  });
});
