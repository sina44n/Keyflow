import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

import {
  REDUCED_MOTION_STORAGE_KEY,
  REDUCED_MOTION_CHANGE_EVENT,
} from '../utils/reducedMotionPreference.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');

function createKeyboardGuideTestEnv({
  initialOsReducedMotion = false,
  initialStoredReducedMotion = null,
} = {}) {
  const storage = new Map();
  if (initialStoredReducedMotion !== null) {
    storage.set(REDUCED_MOTION_STORAGE_KEY, String(initialStoredReducedMotion));
  }

  const winListeners = new Map();
  const docListeners = new Map();
  const mqlListeners = new Set();
  const activeChannels = [];
  const mutationObservers = [];

  let nowMs = 1000;
  let nextTimerId = 1;
  const scheduledTimers = new Map(); // id -> { id, fn, runAt, delay, cleared }
  const timerLog = [];

  const stats = {
    osReducedMotion: initialOsReducedMotion,
    keyGroupStyleTransformWrites: 0,
    keyGroupStyleAttrWrites: 0,
    keyGroupTransformSetWrites: 0,
    keyGroupTransformRemoveWrites: 0,
    keyGroupClassMutations: 0,
    keyGroupChildAttrWrites: 0,
    guideAriaWrites: 0,
  };

  const resetCounters = () => {
    stats.keyGroupStyleTransformWrites = 0;
    stats.keyGroupStyleAttrWrites = 0;
    stats.keyGroupTransformSetWrites = 0;
    stats.keyGroupTransformRemoveWrites = 0;
    stats.keyGroupClassMutations = 0;
    stats.keyGroupChildAttrWrites = 0;
    stats.guideAriaWrites = 0;
  };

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
      this.captureListeners = new Map();
      this.bubbleListeners = new Map();
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === htmlEl || cur === bodyEl || cur === rootEl) return true;
        cur = cur.parentNode;
      }
      return false;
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
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.insertBefore(c, ref);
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
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = capture ? this.captureListeners : this.bubbleListeners;
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = capture ? this.captureListeners : this.bubbleListeners;
      map.get(type)?.delete(fn);
    }
  }

  class DomText extends DomNode {
    constructor(text) {
      super(3, '#text');
      this._nodeValue = String(text ?? '');
    }
    get nodeValue() { return this._nodeValue; }
    set nodeValue(v) { this._nodeValue = String(v ?? ''); }
    get data() { return this._nodeValue; }
    set data(v) { this._nodeValue = String(v ?? ''); }
    get textContent() { return this._nodeValue; }
    set textContent(v) { this._nodeValue = String(v ?? ''); }
  }

  class DomElement extends DomNode {
    constructor(tagName, namespaceURI = null) {
      super(1, namespaceURI ? tagName : String(tagName).toUpperCase());
      this.tagName = this.nodeName;
      this.namespaceURI = namespaceURI;
      this.attrs = new Map();
      this.dataset = {};
      const self = this;

      const styleStore = {};
      this.style = new Proxy(styleStore, {
        get(target, prop) {
          if (prop === 'setProperty') {
            return (k, v) => {
              const camel = String(k).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
              target[k] = String(v);
              target[camel] = String(v);
              if ((k === 'transform' || camel === 'transform') && self.attrs.get('data-key-group') === 'true') {
                stats.keyGroupStyleTransformWrites += 1;
              }
            };
          }
          if (prop === 'removeProperty') {
            return (k) => {
              const camel = String(k).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
              delete target[k];
              delete target[camel];
            };
          }
          return target[prop] ?? '';
        },
        set(target, prop, value) {
          target[prop] = value;
          if (prop === 'transform' && self.attrs.get('data-key-group') === 'true') {
            stats.keyGroupStyleTransformWrites += 1;
          }
          return true;
        },
      });

      this.classList = {
        _set() {
          return new Set(String(self.attrs.get('class') || '').split(/\s+/).filter(Boolean));
        },
        contains(cls) {
          return this._set().has(cls);
        },
        add(...tokens) {
          const s = this._set();
          let changed = false;
          for (const t of tokens) {
            if (!s.has(t)) { s.add(t); changed = true; }
          }
          if (changed) {
            self.attrs.set('class', [...s].join(' '));
            self._recordClassMutation();
          }
        },
        remove(...tokens) {
          const s = this._set();
          let changed = false;
          for (const t of tokens) {
            if (s.delete(t)) changed = true;
          }
          if (changed) {
            self.attrs.set('class', [...s].join(' '));
            self._recordClassMutation();
          }
        },
      };
    }

    _recordClassMutation() {
      if (this.attrs.get('data-key-group') === 'true') {
        stats.keyGroupClassMutations += 1;
      }
    }

    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    get className() { return this.attrs.get('class') || ''; }
    set className(v) {
      const prev = this.attrs.get('class') || '';
      const next = String(v ?? '');
      if (prev !== next) {
        this.attrs.set('class', next);
        this._recordClassMutation();
      }
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) {
      this.childNodes = [];
      if (v !== '' && v !== null && v !== undefined) {
        this.appendChild(documentObj.createTextNode(String(v)));
      }
    }
    set innerHTML(v) {
      this.childNodes = [];
      if (v !== '' && v !== null && v !== undefined) {
        this.appendChild(documentObj.createTextNode(String(v)));
      }
    }
    getAttribute(name) {
      const k = String(name);
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(name) {
      return this.attrs.has(String(name));
    }
    setAttribute(name, value) {
      const k = String(name);
      const str = String(value);
      this.attrs.set(k, str);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
      if (this.attrs.get('data-guide-surface') === 'true' && k === 'aria-label') {
        stats.guideAriaWrites += 1;
      } else if (this.attrs.get('data-key-group') === 'true') {
        if (k === 'transform') stats.keyGroupTransformSetWrites += 1;
        if (k === 'style') stats.keyGroupStyleAttrWrites += 1;
      } else if (this.closest?.('[data-key-group="true"]') && !this.attrs.get('data-key-group')) {
        stats.keyGroupChildAttrWrites += 1;
      }
    }
    removeAttribute(name) {
      const k = String(name);
      if (this.attrs.get('data-key-group') === 'true' && k === 'transform') {
        stats.keyGroupTransformRemoveWrites += 1;
      }
      this.attrs.delete(k);
    }
    matches(selector) {
      const s = selector.trim();
      if (s === '.kg-key-target') return this.classList.contains('kg-key-target');
      if (s === '[data-guide-surface="true"]') return this.getAttribute('data-guide-surface') === 'true';
      if (s === '[data-key-group="true"]') return this.getAttribute('data-key-group') === 'true';
      if (s === 'style' || s === 'STYLE') return this.tagName.toUpperCase() === 'STYLE';
      if (s === 'svg' || s === 'SVG') return this.tagName.toUpperCase() === 'SVG';
      const mAttr = /^\[([^=\]]+)="([^"]*)"\]$/.exec(s);
      if (mAttr) return this.getAttribute(mAttr[1]) === mAttr[2];
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      return this.tagName.toUpperCase() === s.toUpperCase();
    }
    closest(selector) {
      const parts = selector.split(',').map((p) => p.trim()).filter(Boolean);
      let cur = this;
      while (cur && cur.nodeType === 1) {
        for (const p of parts) {
          if (cur.matches(p)) return cur;
        }
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const c of node.childNodes) {
          if (c.nodeType === 1) {
            if (c.matches(selector)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  class DomDocument extends DomNode {
    constructor() {
      super(9, '#document');
      this.body = null;
      this.documentElement = null;
      this.activeElement = null;
      this.defaultView = null;
      this.hidden = false;
    }
    createElement(tag) {
      const el = new DomElement(tag, null);
      el.ownerDocument = this;
      return el;
    }
    createElementNS(ns, tag) {
      const el = new DomElement(tag, ns);
      el.ownerDocument = this;
      return el;
    }
    createTextNode(text) {
      const n = new DomText(text);
      n.ownerDocument = this;
      return n;
    }
    createDocumentFragment() {
      const f = new DomNode(11, '#document-fragment');
      f.ownerDocument = this;
      return f;
    }
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    }
    getElementById(id) {
      let found = null;
      const walk = (n) => {
        if (found) return;
        for (const c of n.childNodes) {
          if (c.nodeType === 1 && c.id === id) { found = c; return; }
          walk(c);
        }
      };
      walk(htmlEl);
      return found;
    }
    querySelectorAll(selector) { return htmlEl.querySelectorAll(selector); }
    querySelector(selector) { return htmlEl.querySelector(selector); }
  }

  const documentObj = new DomDocument();
  const htmlEl = new DomElement('html');
  const headEl = new DomElement('head');
  const bodyEl = new DomElement('body');
  const rootEl = new DomElement('div');
  rootEl.id = 'root';
  for (const el of [htmlEl, headEl, bodyEl, rootEl]) el.ownerDocument = documentObj;
  documentObj.documentElement = htmlEl;
  documentObj.body = bodyEl;
  documentObj.activeElement = bodyEl;
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);
  bodyEl.appendChild(rootEl);

  const localStorageObj = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); },
  };

  class EventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
      Object.assign(this, init);
    }
  }

  const fakeSetTimeout = (fn, ms = 0, ...args) => {
    const id = nextTimerId++;
    const delay = Number(ms) || 0;
    const entry = {
      id,
      fn: () => fn(...args),
      rawFn: fn,
      delay,
      runAt: nowMs + delay,
      cleared: false,
      ran: false,
    };
    scheduledTimers.set(id, entry);
    timerLog.push(entry);
    return id;
  };

  const fakeClearTimeout = (id) => {
    if (scheduledTimers.has(id)) {
      const entry = scheduledTimers.get(id);
      entry.cleared = true;
      scheduledTimers.delete(id);
    }
  };

  const advanceTime = (ms) => {
    const target = nowMs + ms;
    while (true) {
      let earliest = null;
      for (const entry of scheduledTimers.values()) {
        if (entry.runAt <= target && (!earliest || entry.runAt < earliest.runAt || (entry.runAt === earliest.runAt && entry.id < earliest.id))) {
          earliest = entry;
        }
      }
      if (!earliest) break;
      nowMs = earliest.runAt;
      scheduledTimers.delete(earliest.id);
      earliest.ran = true;
      earliest.fn();
    }
    nowMs = target;
  };

  const windowObj = {
    document: documentObj,
    localStorage: localStorageObj,
    navigator: { userAgent: 'node-vm', webdriver: false },
    location: { href: 'http://localhost/workstation', pathname: '/workstation', search: '' },
    HTMLElement: DomElement,
    SVGElement: DomElement,
    Element: DomElement,
    Node: DomNode,
    Event: EventPolyfill,
    CustomEvent: EventPolyfill,
    MessageChannel: TrackedMessageChannel,
    matchMedia(query) {
      return {
        media: query,
        get matches() { return stats.osReducedMotion; },
        addEventListener(type, fn) { if (type === 'change') mqlListeners.add(fn); },
        removeEventListener(type, fn) { if (type === 'change') mqlListeners.delete(fn); },
      };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.active = false; mutationObservers.push(this); }
      observe() { this.active = true; }
      disconnect() { this.active = false; }
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    requestAnimationFrame(fn) { return fakeSetTimeout(() => fn(nowMs), 16); },
    cancelAnimationFrame(id) { fakeClearTimeout(id); },
  };
  windowObj.window = windowObj;

  return {
    rootEl,
    documentObj,
    windowObj,
    localStorageObj,
    stats,
    timerLog,
    scheduledTimers,
    advanceTime,
    resetCounters,
    getPendingPressTimers() {
      return [...scheduledTimers.values()].filter((t) => t.delay === 30 || t.delay === 90);
    },
    setOsReducedMotion(val) {
      stats.osReducedMotion = Boolean(val);
      for (const fn of [...mqlListeners]) fn({ matches: stats.osReducedMotion });
    },
    setStoredReducedMotion(val) {
      storage.set(REDUCED_MOTION_STORAGE_KEY, String(Boolean(val)));
      windowObj.dispatchEvent(new EventPolyfill(REDUCED_MOTION_CHANGE_EVENT, { detail: Boolean(val) }));
    },
    listenerCounts() {
      let winTotal = 0;
      for (const set of winListeners.values()) winTotal += set.size;
      return {
        mqlChange: mqlListeners.size,
        winListeners: winTotal,
        docVisibilityChange: docListeners.get('visibilitychange')?.size || 0,
        activeObservers: mutationObservers.filter((o) => o.active).length,
        pendingTimers: scheduledTimers.size,
      };
    },
    cleanup() {
      scheduledTimers.clear();
      for (const ch of activeChannels) {
        try { ch.port1.close(); } catch {}
        try { ch.port2.close(); } catch {}
      }
    },
    makeSandbox(extra = {}) {
      const base = {
        window: windowObj,
        document: documentObj,
        Document: Object,
        ShadowRoot: class ShadowRoot {},
        navigator: windowObj.navigator,
        location: windowObj.location,
        localStorage: localStorageObj,
        HTMLElement: DomElement,
        SVGElement: DomElement,
        HTMLInputElement: DomElement,
        HTMLIFrameElement: class extends DomElement {},
        Element: DomElement,
        Node: DomNode,
        Event: EventPolyfill,
        InputEvent: EventPolyfill,
        CustomEvent: EventPolyfill,
        MessageChannel: TrackedMessageChannel,
        AbortController,
        matchMedia: windowObj.matchMedia.bind(windowObj),
        addEventListener: windowObj.addEventListener.bind(windowObj),
        removeEventListener: windowObj.removeEventListener.bind(windowObj),
        dispatchEvent: windowObj.dispatchEvent.bind(windowObj),
        getComputedStyle: () => ({}),
        ResizeObserver: windowObj.ResizeObserver,
        MutationObserver: windowObj.MutationObserver,
        performance: { now: () => nowMs },
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        requestAnimationFrame: windowObj.requestAnimationFrame,
        cancelAnimationFrame: windowObj.cancelAnimationFrame,
        queueMicrotask: globalThis.queueMicrotask,
        reportError(err) { extra.__ERRORS__?.push(err); },
        console,
        ...extra,
      };
      const ctx = vm.createContext(base);
      base.window = ctx;
      base.self = ctx;
      base.globalThis = ctx;
      documentObj.defaultView = ctx;
      return ctx;
    },
  };
}

async function flushReact(ticks = 4) {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 4));
  }
}

async function mountRealKeyboardGuide({
  initialOsReducedMotion = false,
  initialStoredReducedMotion = null,
  mountProps = {},
} = {}) {
  const env = createKeyboardGuideTestEnv({
    initialOsReducedMotion,
    initialStoredReducedMotion,
  });
  const errors = [];
  const hand3dCalls = { triggers: [], resets: 0 };

  const HAND3D_STUB = `
    import React, { useEffect } from 'react';
    export default function Hand3DGuide({ isVisible, onBridgeReady }) {
      useEffect(() => {
        if (!onBridgeReady) return undefined;
        onBridgeReady({
          triggerKeystroke(stroke) { globalThis.__H3D_CALLS__.triggers.push(stroke); },
          reset() { globalThis.__H3D_CALLS__.resets += 1; },
        });
        return () => onBridgeReady(null);
      }, [onBridgeReady]);
      return isVisible ? React.createElement('canvas', { 'data-testid': 'mock-hand3d' }) : null;
    }
  `;

  const ENTRY = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { KeyboardGuide } from '${path.join(srcRoot, 'components/academy/KeyboardGuide.jsx').replace(/\\/g, '/')}';

    let bridge = null;
    let root = null;
    let currentProps = {};

    globalThis.__KG63B__ = {
      mount(initialProps = {}) {
        root = createRoot(document.getElementById('root'));
        currentProps = {
          targetChar: 'a',
          lastKeystroke: null,
          isVisible: true,
          handGuideVisible: true,
          reducedMotion: false,
          ...initialProps,
          onBridgeReady: (api) => { bridge = api; },
        };
        root.render(React.createElement(KeyboardGuide, currentProps));
      },
      update(nextProps = {}) {
        currentProps = { ...currentProps, ...nextProps };
        root.render(React.createElement(KeyboardGuide, currentProps));
      },
      sync(ch, stroke) { bridge?.sync(ch, stroke); },
      reset() { bridge?.reset(); },
      hasBridge() { return Boolean(bridge); },
      unmount() { root?.unmount(); },
    };
  `;

  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:kg63b-entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{}' } },
    plugins: [
      {
        name: 'phase63b-kg-harness',
        resolveId(id) {
          if (id === 'virtual:kg63b-entry.js') return id;
          if (id.endsWith('Hand3DGuide')) return 'virtual:hand3d-stub.js';
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          return null;
        },
        load(id) {
          if (id === 'virtual:kg63b-entry.js') return ENTRY;
          if (id === 'virtual:hand3d-stub.js') return HAND3D_STUB;
          return null;
        },
      },
    ],
  });

  const { output } = await bundle.generate({ format: 'iife', codeSplitting: false });
  await bundle.close();

  try {
    const sandbox = env.makeSandbox({ __ERRORS__: errors, __H3D_CALLS__: hand3dCalls });
    vm.runInNewContext(output[0].code, sandbox, { filename: 'phase63b-kg-bundle.js' });

    const api = sandbox.__KG63B__;
    api.mount(mountProps);
    await flushReact(6);

    const getKeyGroups = () => env.rootEl.querySelectorAll('[data-key-group="true"]');
    const findKeyGroupByMainText = (label) =>
      getKeyGroups().find((g) =>
        g.querySelectorAll('.kg-main-text').some((t) => t.textContent === label),
      );
    const findSpaceGroup = () =>
      getKeyGroups().find((g) => Boolean(g.querySelector('.kg-space-line')));

    return {
      env,
      api,
      errors,
      hand3dCalls,
      getKeyGroups,
      findKeyGroupByMainText,
      findSpaceGroup,
      destroy() {
        try { api.unmount(); } catch {}
        env.cleanup();
      },
    };
  } catch (err) {
    env.cleanup();
    throw err;
  }
}

describe('KEYFLOW Phase 6.3b — KeyboardGuide SVG Layout Elimination & Reduced Motion Optimization', () => {
  it('A1-A3: Key groups mount without inline CSS style.transform and press/release toggles SVG transform attribute cleanly', async () => {
    const h = await mountRealKeyboardGuide({ mountProps: { targetChar: 'a', reducedMotion: false } });
    try {
      const groups = h.getKeyGroups();
      assert.equal(groups.length, 61, 'Expected all 61 mechanical keycap groups');

      // Initial state: zero inline CSS transform and zero transform attribute
      for (const g of groups) {
        assert.equal(g.style.transform, '', 'Key group must not carry initial inline CSS style.transform');
        assert.equal(g.getAttribute('style'), null, 'Key group must not carry initial inline style attribute');
        assert.equal(g.getAttribute('transform'), null, 'Key group must not start with pressed SVG transform');
      }

      const keyA = h.findKeyGroupByMainText('A');
      assert.ok(keyA, 'Expected A keycap group');

      h.env.resetCounters();
      h.api.sync('f', { key: 'a', code: 'KeyA' });
      assert.equal(h.env.stats.keyGroupStyleTransformWrites, 0, 'Must never write CSS style.transform');

      // Before 30ms contact timer, key is not pressed yet
      assert.equal(keyA.getAttribute('transform'), null);
      assert.equal(h.env.stats.keyGroupTransformSetWrites, 0);

      // Advance 30ms -> contact triggers SVG transform attribute
      h.env.advanceTime(30);
      assert.equal(keyA.getAttribute('transform'), 'translate(0, 3.8)');
      assert.equal(h.env.stats.keyGroupTransformSetWrites, 1);
      assert.equal(h.env.stats.keyGroupStyleTransformWrites, 0);

      // Advance remaining 60ms (total 90ms) -> release removes transform attribute
      h.env.advanceTime(60);
      assert.equal(keyA.hasAttribute('transform'), false, 'Released key must remove SVG transform attribute');
      assert.equal(keyA.getAttribute('transform'), null);
      assert.equal(h.env.stats.keyGroupTransformRemoveWrites, 1);
      assert.equal(h.env.stats.keyGroupStyleTransformWrites, 0);
      assert.deepEqual(h.errors, []);
    } finally {
      h.destroy();
    }
  });

  it('A4-A5: Skips redundant transform attribute writes and handles rapid same-key and alternating sequences accurately', async () => {
    const h = await mountRealKeyboardGuide({ mountProps: { targetChar: 'a', reducedMotion: false } });
    try {
      const keyA = h.findKeyGroupByMainText('A');
      const keyF = h.findKeyGroupByMainText('F');
      const keyJ = h.findKeyGroupByMainText('J');
      const keySpace = h.findSpaceGroup();
      assert.ok(keyA && keyF && keyJ && keySpace);

      // Redundant pressed write avoidance: repeat same key while already depressed (<90ms)
      h.env.resetCounters();
      h.api.sync('a', { key: 'a', code: 'KeyA' });
      h.env.advanceTime(30);
      assert.equal(keyA.getAttribute('transform'), 'translate(0, 3.8)');
      assert.equal(h.env.stats.keyGroupTransformSetWrites, 1);

      // Second press on already-depressed 'a' within 45ms keeps 'a' depressed with 0 extra setAttribute writes
      h.env.advanceTime(20);
      h.api.sync('a', { key: 'a', code: 'KeyA' });
      h.env.advanceTime(30);
      assert.equal(keyA.getAttribute('transform'), 'translate(0, 3.8)');
      assert.equal(
        h.env.stats.keyGroupTransformSetWrites,
        1,
        'Re-pressing an already depressed key must perform 0 redundant setAttribute("transform") writes',
      );

      // Release settles cleanly
      h.env.advanceTime(60);
      assert.equal(keyA.hasAttribute('transform'), false);
      assert.equal(h.env.stats.keyGroupTransformRemoveWrites, 1);

      // Redundant release avoidance: resetting or hiding when already released does 0 removeAttribute writes
      h.api.reset();
      h.api.reset();
      assert.equal(
        h.env.stats.keyGroupTransformRemoveWrites,
        1,
        'Resetting an already released keyboard must perform 0 redundant removeAttribute("transform") writes',
      );

      // Rapid alternating sequence f -> j -> f -> space spaced 45ms apart
      h.api.sync('j', { key: 'f', code: 'KeyF' });
      h.env.advanceTime(30); // F pressed
      assert.equal(keyF.getAttribute('transform'), 'translate(0, 3.8)');

      h.env.advanceTime(15);
      h.api.sync('f', { key: 'j', code: 'KeyJ' });
      h.env.advanceTime(30); // J pressed, F released immediately
      assert.equal(keyF.hasAttribute('transform'), false);
      assert.equal(keyJ.getAttribute('transform'), 'translate(0, 3.8)');

      h.env.advanceTime(15);
      h.api.sync(' ', { key: ' ', code: 'Space' });
      h.env.advanceTime(30); // Space pressed, J released
      assert.equal(keyJ.hasAttribute('transform'), false);
      assert.equal(keySpace.getAttribute('transform'), 'translate(0, 3.8)');

      // Rapid burst of 10 same-key + alternating strokes leaves zero stale pressed transform once settled
      for (let i = 0; i < 10; i += 1) {
        h.api.sync(i % 2 === 0 ? 'a' : 'A', { key: 'a', code: 'KeyA' });
        h.env.advanceTime(25);
      }
      h.env.advanceTime(120);
      for (const g of h.getKeyGroups()) {
        assert.equal(g.hasAttribute('transform'), false, 'No key may retain stale transform after burst settles');
      }
      assert.deepEqual(h.errors, []);
    } finally {
      h.destroy();
    }
  });

  it('B6-B10: Target highlighting updates .kg-key-target, Shift pairs, and aria-label without geometry-changing CSS rules', async () => {
    const h = await mountRealKeyboardGuide({ mountProps: { targetChar: 'a', reducedMotion: false } });
    try {
      const svgStyle = h.env.rootEl.querySelector('style');
      assert.ok(svgStyle, 'KeyboardGuide SVG must keep embedded <style> block');
      const cssText = svgStyle.textContent;

      // Highlight contrast styles preserved, geometry-changing rules eliminated
      assert.ok(cssText.includes('.kg-key-target > .kg-skirt'));
      assert.ok(cssText.includes('.kg-key-target > .kg-dish'));
      assert.ok(cssText.includes('.kg-key-target .kg-main-text'));
      assert.equal(/stroke-width\s*:/i.test(cssText), false, 'Target styles must not alter stroke-width');
      assert.equal(/font-weight\s*:/i.test(cssText), false, 'Target styles must not alter font-weight');

      // Initial 'a'
      const keyA = h.findKeyGroupByMainText('A');
      const keyF = h.findKeyGroupByMainText('F');
      assert.ok(keyA.classList.contains('kg-key-target'));
      assert.equal(h.env.rootEl.querySelectorAll('.kg-key-target').length, 1);
      assert.equal(
        h.env.rootEl.querySelector('[data-guide-surface="true"]').getAttribute('aria-label'),
        'Virtual keyboard, target key: a',
      );

      // Transition 'a' -> 'f'
      h.api.sync('f');
      assert.equal(keyA.classList.contains('kg-key-target'), false);
      assert.equal(keyF.classList.contains('kg-key-target'), true);
      assert.equal(h.env.rootEl.querySelectorAll('.kg-key-target').length, 1);
      assert.equal(
        h.env.rootEl.querySelector('[data-guide-surface="true"]').getAttribute('aria-label'),
        'Virtual keyboard, target key: f',
      );

      // Shift target 'A' -> 3 highlighted keys ('a' + left Shift + right Shift)
      h.api.sync('A');
      assert.equal(h.env.rootEl.querySelectorAll('.kg-key-target').length, 3);
      assert.equal(keyF.classList.contains('kg-key-target'), false);
      assert.equal(keyA.classList.contains('kg-key-target'), true);
      assert.equal(
        h.env.rootEl.querySelector('[data-guide-surface="true"]').getAttribute('aria-label'),
        'Virtual keyboard, target key: A',
      );

      // Shift symbol '?' -> 3 highlighted keys and uniform dish stroke-width / text font-weight
      h.api.sync('?');
      const activeTargets = h.env.rootEl.querySelectorAll('.kg-key-target');
      assert.equal(activeTargets.length, 3);
      for (const dish of activeTargets.map((g) => g.querySelector('.kg-dish')).filter(Boolean)) {
        assert.equal(dish.getAttribute('stroke-width'), '0.8');
      }
      for (const txt of activeTargets.flatMap((g) => g.querySelectorAll('.kg-main-text'))) {
        assert.equal(txt.getAttribute('font-weight'), '700');
      }

      // Redundant target transition & reset aria-label check
      h.env.resetCounters();
      h.api.sync('?');
      assert.equal(h.env.stats.keyGroupClassMutations, 0);
      assert.equal(h.env.stats.guideAriaWrites, 0);
      h.api.reset();
      assert.equal(
        h.env.rootEl.querySelector('[data-guide-surface="true"]').getAttribute('aria-label'),
        'Virtual keyboard, target key: none',
      );
      assert.equal(h.env.rootEl.querySelectorAll('.kg-key-target').length, 0);
      assert.deepEqual(h.errors, []);
    } finally {
      h.destroy();
    }
  });

  it('C11-C14: Reduced motion prevents timers, clears pending/depressed state, blocks stale callbacks, and restores animation when disabled', async () => {
    // Part 1: Mounted with reducedMotion=true -> schedules 0 timers on strokes while preserving highlight & aria-label
    const h = await mountRealKeyboardGuide({ mountProps: { targetChar: 'a', reducedMotion: true } });
    try {
      const keyA = h.findKeyGroupByMainText('A');
      const keyF = h.findKeyGroupByMainText('F');
      h.env.timerLog.length = 0;
      h.env.resetCounters();

      h.api.sync('f', { key: 'a', code: 'KeyA' });
      assert.equal(
        h.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90).length,
        0,
        'Reduced motion must schedule 0 press/release timers',
      );
      assert.equal(keyF.classList.contains('kg-key-target'), true, 'Target highlight still updates under reduced motion');
      assert.equal(
        h.env.rootEl.querySelector('[data-guide-surface="true"]').getAttribute('aria-label'),
        'Virtual keyboard, target key: f',
      );
      h.env.advanceTime(120);
      assert.equal(keyA.hasAttribute('transform'), false);
      assert.equal(h.env.stats.keyGroupTransformSetWrites, 0);

      // C14: Disable reduced motion (true -> false) -> restores normal press/release animation
      h.api.update({ reducedMotion: false });
      await flushReact(4);

      h.env.timerLog.length = 0;
      h.api.sync('j', { key: 'f', code: 'KeyF' });
      assert.equal(
        h.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90).length,
        2,
        'Disabling reduced motion must restore normal contact and release timers',
      );
      h.env.advanceTime(30);
      assert.equal(keyF.getAttribute('transform'), 'translate(0, 3.8)');
      h.env.advanceTime(60);
      assert.equal(keyF.hasAttribute('transform'), false);

      // C12 & C13 (pending timers before contact): schedule stroke, toggle reducedMotion=true BEFORE 30ms
      h.env.timerLog.length = 0;
      h.api.sync('a', { key: 'j', code: 'KeyJ' });
      const pendingBatch1 = h.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90);
      assert.equal(pendingBatch1.length, 2);

      h.api.update({ reducedMotion: true });
      await flushReact(4);

      assert.equal(pendingBatch1[0].cleared, true, 'Enabling reduced motion must clear pending contact timer');
      assert.equal(pendingBatch1[1].cleared, true, 'Enabling reduced motion must clear pending release timer');
      assert.equal(h.env.getPendingPressTimers().length, 0);

      // Manually execute captured stale callbacks -> must perform 0 DOM mutations
      h.env.resetCounters();
      pendingBatch1[0].fn();
      pendingBatch1[1].fn();
      const keyJ = h.findKeyGroupByMainText('J');
      assert.equal(keyJ.hasAttribute('transform'), false);
      assert.equal(h.env.stats.keyGroupTransformSetWrites, 0);
      assert.equal(h.env.stats.keyGroupTransformRemoveWrites, 0);

      // C12 & C13 (mid-press while depressed & release pending): press triggers -> enable reducedMotion=true -> clears immediately
      h.api.update({ reducedMotion: false });
      await flushReact(4);

      h.env.timerLog.length = 0;
      h.api.sync('f', { key: 'j', code: 'KeyJ' });
      const pendingBatch2 = h.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90);
      h.env.advanceTime(30); // J is now depressed; release timer still pending
      assert.equal(keyJ.getAttribute('transform'), 'translate(0, 3.8)');
      assert.equal(pendingBatch2[1].cleared, false);

      h.api.update({ reducedMotion: true });
      await flushReact(4);

      assert.equal(pendingBatch2[1].cleared, true, 'Pending release timer must be cleared when reduced motion turns on');
      assert.equal(keyJ.hasAttribute('transform'), false, 'Depressed key must immediately release with zero stale state');

      // Re-toggle reducedMotion=false and invoke stale release/contact callbacks from batch2 -> still inert!
      h.api.update({ reducedMotion: false });
      await flushReact(4);
      h.env.resetCounters();
      pendingBatch2[0].fn();
      pendingBatch2[1].fn();
      assert.equal(keyJ.hasAttribute('transform'), false);
      assert.equal(h.env.stats.keyGroupTransformSetWrites, 0);
      assert.equal(h.env.stats.keyGroupTransformRemoveWrites, 0);
      assert.deepEqual(h.errors, []);
    } finally {
      h.destroy();
    }
  });

  it('C11-C15 (uncontrolled reducedMotion + declarative lastKeystroke + unmount): honors live OS/storage toggles without phantom replay or leaked listeners', async () => {
    const h = await mountRealKeyboardGuide({
      initialOsReducedMotion: false,
      mountProps: { targetChar: 'a', reducedMotion: undefined, lastKeystroke: null },
    });
    try {
      const keyA = h.findKeyGroupByMainText('A');

      // Normal animation works when OS/storage reduced motion is off
      h.api.sync('f', { key: 'a', code: 'KeyA' });
      h.env.advanceTime(30);
      assert.equal(keyA.getAttribute('transform'), 'translate(0, 3.8)');

      // Live OS media query toggles reduced motion ON mid-press -> clears depressed key & release timer immediately
      h.env.setOsReducedMotion(true);
      assert.equal(keyA.hasAttribute('transform'), false, 'Live OS reduced-motion toggle must clear pressed key immediately');
      assert.equal(h.env.getPendingPressTimers().length, 0);

      // Strokes under OS reduced motion schedule 0 press timers
      h.env.timerLog.length = 0;
      h.api.sync('j', { key: 'f', code: 'KeyF' });
      assert.equal(h.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90).length, 0);

      // Declarative lastKeystroke prop update while reduced motion enabled via storage -> no timers;
      // toggling back OFF must not phantom-replay stale lastKeystroke until a new stroke arrives
      h.env.setOsReducedMotion(false);
      h.env.setStoredReducedMotion(true);
      h.env.timerLog.length = 0;
      h.api.update({ lastKeystroke: { key: 'f', code: 'KeyF', ts: 1 } });
      await flushReact(4);
      assert.equal(h.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90).length, 0);

      h.env.setStoredReducedMotion(false);
      await flushReact(4);
      assert.equal(
        h.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90).length,
        0,
        'Toggling reduced motion off must not phantom-replay previous lastKeystroke',
      );

      // Unmount cleans up all listeners and pending press timers cleanly
      h.api.sync('k', { key: 'j', code: 'KeyJ' });
      assert.equal(h.env.getPendingPressTimers().length, 2);
      h.api.unmount();
      await flushReact(4);
      const counts = h.env.listenerCounts();
      assert.equal(counts.mqlChange, 0, 'Unmounting KeyboardGuide must remove matchMedia listener');
      assert.equal(counts.winListeners, 0, 'Unmounting KeyboardGuide must remove window listeners');
      assert.equal(counts.docVisibilityChange, 0, 'Unmounting KeyboardGuide must remove visibilitychange listener');
      assert.equal(counts.activeObservers, 0, 'Unmounting KeyboardGuide must disconnect MutationObservers');
      assert.equal(h.env.getPendingPressTimers().length, 0, 'Unmounting KeyboardGuide must clear pending key timers');
      assert.deepEqual(h.errors, []);
    } finally {
      h.destroy();
    }

    // Mount with initialOsReducedMotion=true and initial lastKeystroke -> useLayoutEffect runs before useEffect, 0 timers scheduled
    const hInit = await mountRealKeyboardGuide({
      initialOsReducedMotion: true,
      mountProps: {
        targetChar: 'a',
        reducedMotion: undefined,
        lastKeystroke: { key: 'a', code: 'KeyA', ts: 99 },
      },
    });
    try {
      assert.equal(
        hInit.env.timerLog.filter((t) => t.delay === 30 || t.delay === 90).length,
        0,
        'Mounting with reducedMotion=undefined and OS reduced motion enabled must schedule 0 initial keystroke timers',
      );
      assert.deepEqual(hInit.errors, []);
    } finally {
      hInit.destroy();
    }
  });
});
