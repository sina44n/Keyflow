import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import * as THREE from 'three';

import {
  CALIBRATED_KEYS,
  SHIFT_MAP,
  FINGERTIP_POSITIONS,
  resolveKeyToFinger,
} from '../utils/touchTypingMap.js';
import {
  createHandRigMesh,
  createHandAnimationController,
} from '../utils/hand3dRig.js';
import { REDUCED_MOTION_STORAGE_KEY } from '../utils/reducedMotionPreference.js';
import { dispatchTypingCharacter } from '../utils/useUniversalTypingFocus.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');

function createSvgCapableDomEnv({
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
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeChannels = [];
  const mutationObservers = [];

  const stats = {
    osReducedMotion: initialOsReducedMotion,
    matchMediaCalls: 0,
    lsReducedMotionReads: 0,
    keyGroupClassMutations: 0,
    keyGroupChildAttrWrites: 0,
    handGuideAttrWrites: 0,
    handGuideStyleWrites: 0,
    handGuideRedundantAttrWrites: 0,
    guideAriaWrites: 0,
    inputMutations: 0,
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
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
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
    dispatchEvent(evt) {
      let curTarget = null;
      let propagationStopped = false;
      Object.defineProperty(evt, 'target', { value: this, configurable: true });
      Object.defineProperty(evt, 'currentTarget', { get: () => curTarget, configurable: true });
      const origStop = typeof evt.stopPropagation === 'function' ? evt.stopPropagation.bind(evt) : null;
      evt.stopPropagation = () => {
        propagationStopped = true;
        if (origStop) try { origStop(); } catch {}
      };
      const origPrev = typeof evt.preventDefault === 'function' ? evt.preventDefault.bind(evt) : null;
      evt.preventDefault = () => {
        try { evt.defaultPrevented = true; } catch {}
        if (origPrev) try { origPrev(); } catch {}
      };

      const ancestors = [];
      for (let cur = this.parentNode; cur; cur = cur.parentNode) {
        ancestors.unshift(cur);
      }
      ancestors.unshift(documentObj);

      for (const node of ancestors) {
        if (propagationStopped) break;
        curTarget = node;
        for (const fn of [...(node.captureListeners?.get(evt.type) || [])]) {
          fn.call(node, evt);
        }
      }
      if (!propagationStopped) {
        curTarget = this;
        for (const fn of [...(this.captureListeners.get(evt.type) || []), ...(this.bubbleListeners.get(evt.type) || [])]) {
          fn.call(this, evt);
        }
      }
      if (evt.bubbles && !propagationStopped) {
        for (let i = ancestors.length - 1; i >= 0; i--) {
          if (propagationStopped) break;
          const node = ancestors[i];
          curTarget = node;
          for (const fn of [...(node.bubbleListeners?.get(evt.type) || [])]) {
            fn.call(node, evt);
          }
        }
      }
      return !evt.defaultPrevented;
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
      this._value = '';
      this.defaultValue = '';
      this._type = '';
      this._name = '';
      this.multiple = false;
      this.selectedIndex = 0;
      this.selected = false;
      this.checked = false;
      this.defaultChecked = false;
      this.disabled = false;
      this.selectionStart = 0;
      this.selectionEnd = 0;
      const self = this;

      const styleStore = {};
      this.style = new Proxy(styleStore, {
        get(target, prop) {
          if (prop === 'setProperty') {
            return (k, v) => {
              const camel = String(k).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
              target[k] = String(v);
              target[camel] = String(v);
              if (self.closest?.('.hand-guide-realistic-layer')) stats.handGuideStyleWrites += 1;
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
          if (self.closest?.('.hand-guide-realistic-layer')) {
            stats.handGuideStyleWrites += 1;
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
          const next = [...s].join(' ');
          if (changed) {
            self.attrs.set('class', next);
            self._recordClassMutation(next);
          }
          if (self === htmlEl) {
            for (const obs of mutationObservers) obs._notify(htmlEl, 'class');
          }
        },
        remove(...tokens) {
          const s = this._set();
          let changed = false;
          for (const t of tokens) {
            if (s.delete(t)) changed = true;
          }
          const next = [...s].join(' ');
          if (changed) {
            self.attrs.set('class', next);
            self._recordClassMutation(next);
          }
          if (self === htmlEl) {
            for (const obs of mutationObservers) obs._notify(htmlEl, 'class');
          }
        },
      };
    }

    _recordClassMutation() {
      if (this.attrs.get('data-key-group') === 'true') {
        stats.keyGroupClassMutations += 1;
      }
    }

    get options() { return this.childNodes.filter((c) => c.tagName.toUpperCase() === 'OPTION'); }
    get type() { return this._type || (this.tagName.toUpperCase() === 'INPUT' ? 'text' : ''); }
    set type(v) {
      if (this._isTypingInput) stats.inputMutations += 1;
      this._type = String(v ?? '');
      this.attrs.set('type', this._type);
    }
    get name() { return this._name; }
    set name(v) {
      if (this._isTypingInput) stats.inputMutations += 1;
      this._name = String(v ?? '');
      this.attrs.set('name', this._name);
    }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    get className() { return this.attrs.get('class') || ''; }
    set className(v) {
      const prev = this.attrs.get('class') || '';
      const next = String(v ?? '');
      if (prev !== next) {
        this.attrs.set('class', next);
        this._recordClassMutation(next);
      }
    }
    get value() { return this._value; }
    set value(v) { this._value = String(v ?? ''); }
    get offsetLeft() { return 0; }
    get offsetTop() { return this._charIdx >= 0 ? Math.floor(this._charIdx / 40) * 32 : 0; }
    get offsetWidth() { return 10; }
    get offsetHeight() { return 32; }
    get clientWidth() { return 820; }
    get clientHeight() { return 160; }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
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
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }
    setAttribute(name, value) {
      const k = String(name);
      const str = String(value);
      const prev = this.attrs.get(k);
      this.attrs.set(k, str);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
      if (k === 'data-testid' && str === 'workstation-typing-input') this._isTypingInput = true;
      if (this._isTypingInput) stats.inputMutations += 1;

      if (this.attrs.get('data-guide-surface') === 'true' && k === 'aria-label') {
        stats.guideAriaWrites += 1;
      } else if (this.closest?.('[data-key-group="true"]') && !this.attrs.get('data-key-group')) {
        stats.keyGroupChildAttrWrites += 1;
      } else if (this.closest?.('.hand-guide-realistic-layer')) {
        stats.handGuideAttrWrites += 1;
        if (prev === str) stats.handGuideRedundantAttrWrites += 1;
      }

      if (this === htmlEl && k === 'class') {
        for (const obs of mutationObservers) obs._notify(htmlEl, 'class');
      }
    }
    removeAttribute(name) {
      this.attrs.delete(String(name));
      if (this._isTypingInput) stats.inputMutations += 1;
    }
    hasAttribute(name) { return this.attrs.has(String(name)); }
    focus() { documentObj.activeElement = this; }
    blur() { if (documentObj.activeElement === this) documentObj.activeElement = bodyEl; }
    setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; }
    scrollTo() {}
    getBoundingClientRect() {
      return { top: 0, left: 0, width: 820, height: 320, right: 820, bottom: 320 };
    }
    getContext() { return null; }

    matches(selector) {
      const s = selector.trim();
      if (s === '.hand-guide-realistic-layer') return this.classList.contains('hand-guide-realistic-layer');
      if (s === '.kg-key-target') return this.classList.contains('kg-key-target');
      if (s === '[data-guide-surface="true"]') return this.getAttribute('data-guide-surface') === 'true';
      if (s === '[data-key-group="true"]') return this.getAttribute('data-key-group') === 'true';
      if (s === '[data-testid="workstation-typing-input"]') return this.getAttribute('data-testid') === 'workstation-typing-input';
      if (s === '[data-scroll-track="true"]') return this.getAttribute('data-scroll-track') === 'true';
      if (s === '.typing-char') return this.classList.contains('typing-char');
      const mAttr = /^\[([^=\]]+)="([^"]*)"\]$/.exec(s);
      if (mAttr) return this.getAttribute(mAttr[1]) === mAttr[2];
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      return false;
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
      this.hidden = false;
      this.fonts = {
        status: 'loaded',
        ready: Promise.resolve(),
        addEventListener() {},
        removeEventListener() {},
      };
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

  class EventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
      this.detail = init.detail;
      Object.assign(this, init);
    }
  }

  const windowObj = {
    document: documentObj,
    navigator: { userAgent: 'node-vm', webdriver: false },
    location: { href: 'http://localhost/workstation', pathname: '/workstation', search: '' },
    devicePixelRatio: 1,
    HTMLInputElement: class HTMLInputElement {},
    HTMLElement: DomElement,
    SVGElement: DomElement,
    Element: DomElement,
    Node: DomNode,
    Event: EventPolyfill,
    InputEvent: EventPolyfill,
    CustomEvent: EventPolyfill,
    MessageChannel: TrackedMessageChannel,
    matchMedia(query) {
      if (String(query).includes('reduced-motion')) stats.matchMediaCalls += 1;
      return {
        media: query,
        get matches() { return stats.osReducedMotion; },
        addEventListener(type, fn) { if (type === 'change') mqlListeners.add(fn); },
        removeEventListener(type, fn) { if (type === 'change') mqlListeners.delete(fn); },
      };
    },
    addEventListener(type, fn, opts) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
      void opts;
    },
    removeEventListener(type, fn, opts) {
      winListeners.get(type)?.delete(fn);
      void opts;
    },
    dispatchEvent(evt) {
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
    },
    getComputedStyle() {
      return { fontFamily: 'JetBrains Mono', fontSize: '20px', fontWeight: '400', lineHeight: '32px' };
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.active = false; mutationObservers.push(this); }
      observe() { this.active = true; }
      disconnect() { this.active = false; }
      _notify(target, attr) {
        if (this.active) this.cb([{ type: 'attributes', target, attributeName: attr }]);
      }
    },
    setTimeout(fn, ms, ...args) {
      const id = globalThis.setTimeout(() => { activeTimeouts.delete(id); fn(...args); }, ms);
      if (typeof id?.unref === 'function') id.unref();
      activeTimeouts.add(id);
      return id;
    },
    clearTimeout(id) { activeTimeouts.delete(id); globalThis.clearTimeout(id); },
    setInterval(fn, ms, ...args) {
      const id = globalThis.setInterval(fn, ms, ...args);
      if (typeof id?.unref === 'function') id.unref();
      activeIntervals.add(id);
      return id;
    },
    clearInterval(id) { activeIntervals.delete(id); globalThis.clearInterval(id); },
    requestAnimationFrame(cb) { return windowObj.setTimeout(() => cb(performance.now()), 8); },
    cancelAnimationFrame(id) { windowObj.clearTimeout(id); },
    AbortController,
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;

  const localStorageObj = {
    getItem(k) {
      if (k === REDUCED_MOTION_STORAGE_KEY) stats.lsReducedMotionReads += 1;
      return storage.has(k) ? storage.get(k) : null;
    },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); },
    clear() { storage.clear(); },
  };
  windowObj.localStorage = localStorageObj;

  return {
    windowObj,
    documentObj,
    DomNode,
    DomElement,
    rootEl,
    htmlEl,
    localStorageObj,
    storage,
    stats,
    EventPolyfill,
    setOsReducedMotion(val) {
      stats.osReducedMotion = Boolean(val);
      for (const fn of [...mqlListeners]) fn({ matches: stats.osReducedMotion });
    },
    listenerCounts() {
      return {
        mqlChange: mqlListeners.size,
        winStorage: winListeners.get('storage')?.size || 0,
        winFocus: winListeners.get('focus')?.size || 0,
        winKeydown: winListeners.get('keydown')?.size || 0,
        activeObservers: mutationObservers.filter((o) => o.active).length,
      };
    },
    resetCounters() {
      stats.matchMediaCalls = 0;
      stats.lsReducedMotionReads = 0;
      stats.keyGroupClassMutations = 0;
      stats.keyGroupChildAttrWrites = 0;
      stats.handGuideAttrWrites = 0;
      stats.handGuideStyleWrites = 0;
      stats.handGuideRedundantAttrWrites = 0;
      stats.guideAriaWrites = 0;
      stats.inputMutations = 0;
    },
    cleanup() {
      for (const id of activeTimeouts) globalThis.clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) globalThis.clearInterval(id);
      activeIntervals.clear();
      for (const ch of activeChannels) {
        try { ch.port1.close(); } catch {}
        try { ch.port2.close(); } catch {}
      }
      activeChannels.length = 0;
    },
  };
}

function makeSandboxFromDom(dom, extraGlobals = {}) {
  const sandbox = {
    ...dom.windowObj,
    window: null,
    self: null,
    globalThis: null,
    document: dom.documentObj,
    navigator: dom.windowObj.navigator,
    localStorage: dom.localStorageObj,
    location: dom.windowObj.location,
    Document: Object,
    ShadowRoot: class ShadowRoot {},
    Node: dom.DomNode,
    Element: dom.DomElement,
    HTMLElement: dom.DomElement,
    SVGElement: dom.DomElement,
    HTMLInputElement: dom.DomElement,
    HTMLIFrameElement: class extends dom.DomElement {},
    Event: dom.EventPolyfill,
    InputEvent: dom.EventPolyfill,
    CustomEvent: dom.EventPolyfill,
    MessageChannel: dom.windowObj.MessageChannel,
    ResizeObserver: dom.windowObj.ResizeObserver,
    MutationObserver: dom.windowObj.MutationObserver,
    AbortController,
    getComputedStyle: dom.windowObj.getComputedStyle,
    matchMedia: dom.windowObj.matchMedia.bind(dom.windowObj),
    addEventListener: dom.windowObj.addEventListener.bind(dom.windowObj),
    removeEventListener: dom.windowObj.removeEventListener.bind(dom.windowObj),
    setTimeout: dom.windowObj.setTimeout,
    clearTimeout: dom.windowObj.clearTimeout,
    setInterval: dom.windowObj.setInterval,
    clearInterval: dom.windowObj.clearInterval,
    requestAnimationFrame: dom.windowObj.requestAnimationFrame,
    cancelAnimationFrame: dom.windowObj.cancelAnimationFrame,
    queueMicrotask,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    performance,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Promise,
    Error,
    TypeError,
    RangeError,
    console: { log() {}, info() {}, warn() {}, debug() {}, error(...a) { extraGlobals.__ERRORS__?.push(a.map((x) => x?.stack || String(x)).join(' ')); } },
    process: { env: { NODE_ENV: 'production' } },
    ...extraGlobals,
  };
  const ctx = vm.createContext(sandbox);
  sandbox.window = ctx;
  sandbox.self = ctx;
  sandbox.globalThis = ctx;
  dom.documentObj.defaultView = ctx;
  return ctx;
}

async function flushTicks(n = 3) {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function waitUntil(pred, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 12));
  }
  return false;
}

describe('KEYFLOW Phase 6.2d — Standalone Guide & Rig Unit Optimization Contracts', () => {
  it('hand3dRig.triggerKeystroke caches reducedMotion, supports explicit boolean override with 0 queries, and cleans up via dispose()', () => {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevStorage = globalThis.localStorage;
    let mmCalls = 0;
    let mqlListeners = new Set();
    let osReduced = false;

    globalThis.window = {
      matchMedia() {
        mmCalls += 1;
        return {
          get matches() { return osReduced; },
          addEventListener(_e, fn) { mqlListeners.add(fn); },
          removeEventListener(_e, fn) { mqlListeners.delete(fn); },
        };
      },
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.document = {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
      documentElement: null,
    };
    globalThis.localStorage = { getItem: () => null };

    try {
      const rig = createHandRigMesh();
      const ctrl = createHandAnimationController(rig.boneMap);

      // 1. Explicit boolean override avoids matchMedia entirely
      ctrl.triggerKeystroke({ key: 'f', code: 'KeyF' }, { reducedMotion: false });
      ctrl.triggerKeystroke({ key: 'j', code: 'KeyJ' }, { reducedMotion: true });
      assert.equal(mmCalls, 0, 'Explicit reducedMotion option must execute 0 matchMedia calls');

      // 2. Fallback caches MQL after initial query and responds to live OS change without re-querying
      ctrl.triggerKeystroke({ key: 'a', code: 'KeyA' });
      const initialMm = mmCalls;
      assert.ok(initialMm <= 1, 'Initial fallback caches reduced-motion subscription');
      for (const ch of ['s', 'd', 'f', 'j', 'k', 'l']) {
        ctrl.triggerKeystroke({ key: ch, code: `Key${ch.toUpperCase()}` });
      }
      assert.equal(mmCalls, initialMm, 'Subsequent fallback triggers must perform 0 additional matchMedia calls');

      // Live OS change notifies active subscription
      osReduced = true;
      for (const fn of mqlListeners) fn({ matches: true });
      ctrl.resetAll();
      ctrl.triggerKeystroke({ key: 'g', code: 'KeyG' });
      const activeDiag = ctrl.getDiagnostics();
      assert.equal(activeDiag.length, 1);

      ctrl.dispose();
      assert.equal(mqlListeners.size, 0, 'Controller dispose() must detach cached MQL listener');
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.localStorage = prevStorage;
    }
  });

  it('KeyboardGuide + HandGuide only update changed key classes, cache identical targets, preserve shift/punctuation/thumbs, and handle StrictMode', async () => {
    const dom = createSvgCapableDomEnv();
    const errors = [];
    const h3dCalls = { triggers: [], resets: 0, reducedMotionProps: [] };

    const HAND3D_STUB = `
      import React, { useLayoutEffect } from 'react';
      export default React.memo(function Hand3DGuide({ isVisible, reducedMotion, onBridgeReady }) {
        globalThis.__H3D_CALLS__.reducedMotionProps.push(reducedMotion);
        useLayoutEffect(() => {
          if (!onBridgeReady) return undefined;
          onBridgeReady({
            triggerKeystroke(stroke) { globalThis.__H3D_CALLS__.triggers.push(stroke); },
            reset() { globalThis.__H3D_CALLS__.resets += 1; },
          });
          return () => onBridgeReady(null);
        }, [onBridgeReady]);
        return isVisible ? React.createElement('canvas', { 'data-testid': 'mock-hand3d' }) : null;
      });
    `;

    const ENTRY = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { KeyboardGuide } from '${path.join(srcRoot, 'components/academy/KeyboardGuide.jsx').replace(/\\/g, '/')}';

      let bridge = null;
      let root = null;
      globalThis.__KG_TEST__ = {
        mount({ targetChar = null, isVisible = true, handGuideVisible = true, reducedMotion = false, strictMode = false } = {}) {
          root = createRoot(document.getElementById('root'));
          const render = (props = {}) => {
            const el = React.createElement(KeyboardGuide, {
              targetChar,
              lastKeystroke: null,
              isVisible,
              handGuideVisible,
              reducedMotion,
              onBridgeReady: (api) => { bridge = api; },
              ...props,
            });
            root.render(strictMode ? React.createElement(React.StrictMode, null, el) : el);
          };
          render();
          return { render };
        },
        sync(ch, stroke) { bridge?.sync(ch, stroke); },
        reset() { bridge?.reset(); },
        hasBridge() { return Boolean(bridge); },
        unmount() { root?.unmount(); },
      };
    `;

    const bundle = await rolldown({
      cwd: frontendRoot,
      input: 'virtual:kg-entry.js',
      platform: 'browser',
      transform: { define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{}' } },
      plugins: [
        {
          name: 'phase62d-kg-harness',
          resolveId(id) {
            if (id === 'virtual:kg-entry.js') return id;
            if (id.endsWith('Hand3DGuide')) return 'virtual:hand3d-stub.js';
            if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
            if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
            if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
            if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
            return null;
          },
          load(id) {
            if (id === 'virtual:kg-entry.js') return ENTRY;
            if (id === 'virtual:hand3d-stub.js') return HAND3D_STUB;
            return null;
          },
        },
      ],
    });

    try {
      const { output } = await bundle.generate({ format: 'iife', codeSplitting: false });
      await bundle.close();
      const sandbox = makeSandboxFromDom(dom, { __ERRORS__: errors, __H3D_CALLS__: h3dCalls });
      vm.runInNewContext(output[0].code, sandbox, { filename: 'phase62d-kg-bundle.js' });

      const api = sandbox.__KG_TEST__;
      const ctrl = api.mount({ targetChar: 'a', strictMode: true });
      const kgReady = await waitUntil(
        () => api.hasBridge() && Boolean(dom.rootEl.querySelector('[data-testid="mock-hand3d"]')),
      );
      assert.ok(kgReady, 'KeyboardGuide and lazy Hand3DGuide bridge must mount');

      const getHighlightedKeys = () =>
        dom.rootEl.querySelectorAll('.kg-key-target').map((g) => g.getAttribute('data-key-group'));

      // Initial 'a' target highlighted
      assert.equal(dom.rootEl.querySelectorAll('.kg-key-target').length, 1);

      dom.resetCounters();

      // Transition 'a' -> 'f': 1 removed + 1 added = 2 class mutations, 0 child SVG attribute writes!
      api.sync('f', { key: 'a', code: 'KeyA' });
      assert.equal(dom.stats.keyGroupChildAttrWrites, 0, 'KeyboardGuide must never mutate child SVG attrs on highlight change');
      assert.equal(dom.stats.keyGroupClassMutations, 2, 'Single key transition must perform only 2 class mutations');
      assert.equal(dom.rootEl.querySelectorAll('.kg-key-target').length, 1);

      // Identical repeat target 'f' -> 'f': 0 KeyboardGuide or HandGuide mutations!
      dom.resetCounters();
      const prevTriggers = h3dCalls.triggers.length;
      api.sync('f');
      assert.equal(dom.stats.keyGroupClassMutations, 0, 'Repeated identical target must execute 0 key class mutations');
      assert.equal(dom.stats.guideAriaWrites, 0, 'Repeated identical target must execute 0 aria-label writes');
      assert.equal(dom.stats.handGuideAttrWrites + dom.stats.handGuideStyleWrites, 0, 'Repeated target must execute 0 HandGuide mutations');
      assert.equal(h3dCalls.triggers.length, prevTriggers, 'Target-only sync (stroke === undefined) must not trigger Hand3D');

      // Shifted uppercase 'A' -> highlights 'a' + 'shift-left' + 'shift-right' (3 active keycaps)
      dom.resetCounters();
      api.sync('A', { key: 'f', code: 'KeyF' });
      assert.equal(dom.rootEl.querySelectorAll('.kg-key-target').length, 3, 'Uppercase A must highlight key + both Shifts');

      // Next uppercase 'B' -> shifts remain highlighted without remove/re-add! Only 'a' removed & 'b' added = 2 class mutations!
      dom.resetCounters();
      api.sync('B', { key: 'A', code: 'KeyA' });
      assert.equal(dom.stats.keyGroupClassMutations, 2, 'Consecutive shifted chars keep Shift highlights untouched (only 2 mutations)');
      assert.equal(dom.rootEl.querySelectorAll('.kg-key-target').length, 3);

      // Shifted punctuation '?' -> highlights '/' + both Shifts
      api.sync('?');
      assert.equal(dom.rootEl.querySelectorAll('.kg-key-target').length, 3);
      assert.equal(dom.stats.handGuideRedundantAttrWrites, 0, 'HandGuide must execute 0 redundant SVG attribute writes');

      // Non-home key shows directional dotted reach line; home-row 'a' hides it; ' ' shows both thumbs!
      api.sync('t');
      const visibleTipsForT = dom.rootEl.querySelectorAll('[data-no-transition="true"]').filter(
        (n) => n.tagName.toUpperCase() === 'G' && n.style.display === 'inline',
      );
      assert.ok(visibleTipsForT.length >= 2, 'Non-home reach key t must show fingertip slot and dashed direction line');

      api.sync(' ');
      const spaceSlotTransforms = dom.rootEl
        .querySelectorAll('[data-no-transition="true"]')
        .map((n) => n.getAttribute('transform'))
        .filter(Boolean);
      assert.ok(
        spaceSlotTransforms.includes(`translate(${FINGERTIP_POSITIONS['right-thumb'].x} ${FINGERTIP_POSITIONS['right-thumb'].y})`),
        'Space target must position default right-thumb slot via translate transform',
      );

      // Partial-code duplicate suppression in syncStrokeImpulse regardless of order (code:'' then code:'KeyX')
      h3dCalls.triggers.length = 0;
      api.sync('e', { key: 'r', code: '' });
      api.sync('e', { key: 'r', code: 'KeyR' });
      assert.equal(h3dCalls.triggers.length, 1, 'Partial-code duplicate within 5ms must only trigger Hand3D once');

      // Unmount StrictMode cleanup clears bridge cleanly
      assert.ok(api.hasBridge());
      api.unmount();
      await flushTicks(2);
      assert.equal(api.hasBridge(), false, 'Unmount must clear KeyboardGuide bridge cleanly via onBridgeReady(null)');
      assert.deepEqual(errors, []);
      void ctrl;
      void getHighlightedKeys;
    } finally {
      dom.cleanup();
    }
  });
});

describe('KEYFLOW Phase 6.2d — Real WorkstationPage End-to-End Guide Integration Verification', () => {
  async function bootWorkstation62d({ strictMode = false, initialReducedMotion = false } = {}) {
    const dom = createSvgCapableDomEnv({ initialStoredReducedMotion: initialReducedMotion });
    const errors = [];
    const h3dLog = { triggers: [], resets: 0, reducedProps: [] };

    const STUBS = {
      router: `
        import React from 'react';
        export const useNavigate = () => () => {};
        export const Link = ({ children, ...rest }) => React.createElement('a', rest, children);
      `,
      lucide: `
        import React from 'react';
        const Icon = (props) => React.createElement('span', { className: props.className || '' });
        export const RotateCcw = Icon; export const Gauge = Icon; export const Target = Icon;
        export const Clock = Icon; export const ArrowRight = Icon; export const BookOpen = Icon;
        export const Trophy = Icon; export const Eye = Icon; export const Minimize2 = Icon;
        export const Flag = Icon; export const AlertCircle = Icon; export const User = Icon;
        export const Pause = Icon; export const Play = Icon;
      `,
      commonButton: `
        import React from 'react';
        export function Button({ children, onClick, ...rest }) {
          return React.createElement('button', { onClick, ...rest }, children);
        }
      `,
      hand3dGuide: `
        import React, { useLayoutEffect } from 'react';
        export default React.memo(function Hand3DGuide({ isVisible, reducedMotion, onBridgeReady }) {
          globalThis.__H3D_LOG__.reducedProps.push(reducedMotion);
          useLayoutEffect(() => {
            if (!onBridgeReady) return undefined;
            onBridgeReady({
              triggerKeystroke(stroke) {
                if (reducedMotion) return;
                globalThis.__H3D_LOG__.triggers.push({ stroke, reducedMotion });
              },
              reset() {
                globalThis.__H3D_LOG__.resets += 1;
              },
            });
            return () => onBridgeReady(null);
          }, [onBridgeReady, reducedMotion]);
          return isVisible ? React.createElement('canvas', { 'data-testid': 'mock-hand3d' }) : null;
        });
      `,
      capsLock: `export const CapsLockNotification = () => null;`,
      lessonProgress: `
        let prefs = { keyboardGuide: true, handGuide: true, showKeyHints: true };
        export const getGuidePreferences = () => ({ ...prefs });
        export const saveGuidePreferences = (k, h) => { prefs = { ...prefs, keyboardGuide: Boolean(k), handGuide: Boolean(h) }; };
      `,
      soundContext: `
        export function useKeyboardSound() {
          return { playClick: () => {}, playKeyClick: () => {}, playErrorSound: () => {}, soundEnabled: false };
        }
      `,
      i18nContext: `export function useI18n() { return { t: (_k, f) => f || _k, language: 'en' }; }`,
      apiStub: `
        export const practiceAPI = {
          getHistory: async () => ({ data: [] }),
          recordSession: async () => ({ data: {} }),
          getCustomPassages: async () => ({ data: [] }),
        };
        export const profileAPI = { updatePreferences: async () => ({ data: {} }) };
        export const competitionAPI = { list: async () => ({ data: [] }), my: async () => ({ data: [] }) };
      `,
      authContext: `export function useAuth() { return { user: null, isAuthenticated: false, isClerkConfigured: true }; }`,
      platformConfig: `export function usePlatformConfig() { return { config: { default_duration: 30 } }; }`,
      telemetryStorage: `export function recordTelemetrySession() {}`,
      textUtilities: `export function generateCustomTypingPrompt() { return 'fallback custom prompt'; }`,
      fontSync: `
        export function probeTypingTrackFontMetrics() { return 'loaded|20px|JetBrains Mono'; }
        export function subscribeToFontLayoutChanges({ onLayoutInvalidation }) {
          return () => {};
        }
      `,
      toolbar: `
        import React from 'react';
        export const WorkstationToolbar = React.memo(function WorkstationToolbar(props) {
          globalThis.__WS_CTRL__ = props;
          return React.createElement('div', { 'data-testid': 'mock-toolbar' });
        });
      `,
      modalNull: `
        export default function NullStub() { return null; }
        export const CompetitionResultsModal = NullStub;
        export const WorkstationPausedOverlay = NullStub;
        export const WorkstationResultsCard = NullStub;
        export const CustomTypingStudio = NullStub;
        export const SavedTextsModal = NullStub;
        export const PracticeHistoryModal = NullStub;
        export const ShortcutsModal = NullStub;
        export const CompetitionModal = NullStub;
        export const SoundSystemModal = NullStub;
        export const StickmanLoader = NullStub;
        export const calculateConsistency = () => 100;
        export const DedicatedResultsScreen = ({ results, onRestart }) => {
          globalThis.__WS_RESULTS__ = { results, onRestart };
          return null;
        };
      `,
    };

    const ENTRY = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { WorkstationPage } from '${path.join(srcRoot, 'pages/WorkstationPage.jsx').replace(/\\/g, '/')}';

      let root = null;
      globalThis.__WS_HARNESS__ = {
        mount({ strictMode = false } = {}) {
          root = createRoot(document.getElementById('root'));
          const el = React.createElement(WorkstationPage);
          root.render(strictMode ? React.createElement(React.StrictMode, null, el) : el);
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
      'virtual:router.js': STUBS.router,
      'virtual:lucide.js': STUBS.lucide,
      'virtual:commonButton.js': STUBS.commonButton,
      'virtual:hand3dGuide.js': STUBS.hand3dGuide,
      'virtual:capsLock.js': STUBS.capsLock,
      'virtual:lessonProgress.js': STUBS.lessonProgress,
      'virtual:soundContext.js': STUBS.soundContext,
      'virtual:i18nContext.js': STUBS.i18nContext,
      'virtual:apiStub.js': STUBS.apiStub,
      'virtual:authContext.js': STUBS.authContext,
      'virtual:platformConfig.js': STUBS.platformConfig,
      'virtual:telemetryStorage.js': STUBS.telemetryStorage,
      'virtual:textUtilities.js': STUBS.textUtilities,
      'virtual:fontSync.js': STUBS.fontSync,
      'virtual:toolbar.js': STUBS.toolbar,
      'virtual:modalNull.js': STUBS.modalNull,
      'virtual:empty_css.js': 'export default "";',
    };

    const bundle = await rolldown({
      cwd: frontendRoot,
      input: 'virtual:entry.js',
      platform: 'browser',
      transform: { define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{}' } },
      plugins: [
        {
          name: 'phase62d-workstation-harness',
          resolveId(id) {
            if (id in virtualModules) return id;
            if (id === 'react-router-dom') return 'virtual:router.js';
            if (id === 'lucide-react') return 'virtual:lucide.js';
            if (id.endsWith('.css')) return 'virtual:empty_css.js';
            if (id.endsWith('/Button')) return 'virtual:commonButton.js';
            if (id.endsWith('Hand3DGuide')) return 'virtual:hand3dGuide.js';
            if (id.endsWith('CapsLockNotification')) return 'virtual:capsLock.js';
            if (id.endsWith('lessonProgress')) return 'virtual:lessonProgress.js';
            if (id.endsWith('SoundContext')) return 'virtual:soundContext.js';
            if (id.endsWith('I18nContext')) return 'virtual:i18nContext.js';
            if (id.endsWith('/api')) return 'virtual:apiStub.js';
            if (id.endsWith('AuthContext')) return 'virtual:authContext.js';
            if (id.endsWith('PlatformConfigContext')) return 'virtual:platformConfig.js';
            if (id.endsWith('telemetryStorage')) return 'virtual:telemetryStorage.js';
            if (id.endsWith('textUtilities')) return 'virtual:textUtilities.js';
            if (id.endsWith('workstationFontSync')) return 'virtual:fontSync.js';
            if (id.endsWith('WorkstationToolbar')) return 'virtual:toolbar.js';
            if (
              id.endsWith('CustomTypingStudio') ||
              id.endsWith('SavedTextsModal') ||
              id.endsWith('PracticeHistoryModal') ||
              id.endsWith('ShortcutsModal') ||
              id.endsWith('CompetitionModal') ||
              id.endsWith('SoundSystemModal') ||
              id.endsWith('TelemetryProfileModal') ||
              id.endsWith('DedicatedResultsScreen') ||
              id.endsWith('StickmanLoader') ||
              id.includes('/components/workstation/')
            ) {
              return 'virtual:modalNull.js';
            }
            if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
            if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
            if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
            if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
            return null;
          },
          load(id) {
            return virtualModules[id] ?? null;
          },
        },
      ],
    });

    const { output } = await bundle.generate({ format: 'iife', codeSplitting: false });
    await bundle.close();
    const sandbox = makeSandboxFromDom(dom, { __ERRORS__: errors, __H3D_LOG__: h3dLog });
    vm.runInNewContext(output[0].code, sandbox, { filename: 'phase62d-workstation-bundle.js' });
    sandbox.__WS_HARNESS__.mount({ strictMode });

    const ready = await waitUntil(
      () =>
        Boolean(dom.documentObj.querySelector('[data-guide-surface="true"]')) &&
        Boolean(dom.documentObj.querySelector('[data-testid="mock-hand3d"]')),
    );
    if (!ready) {
      dom.cleanup();
      throw new Error(`WorkstationPage with real guides must mount. Errors: ${errors.join(' | ') || 'none'}`);
    }
    await flushTicks(4);

    return {
      dom,
      sandbox,
      errors,
      h3dLog,
      typeNativeChar(nextValue, ch) {
        const inputEl = dom.documentObj.querySelector('[data-testid="workstation-typing-input"]');
        inputEl.value = nextValue;
        inputEl.dispatchEvent(new dom.EventPolyfill('input', { bubbles: true, cancelable: false, data: ch }));
      },
      destroy() {
        sandbox.__WS_HARNESS__.unmount();
        dom.cleanup();
      },
    };
  }

  it('1. Typing, unfocused direct typing, Key-1 commit, disable/enable, pause/resume, reduced-motion, StrictMode, and completion/Retry stay accurate with minimal mutations', async () => {
    const ws = await bootWorkstation62d({ strictMode: true, initialReducedMotion: false });
    try {
      const spans = ws.dom.rootEl.querySelectorAll('.typing-char');
      const passage = spans.slice(0, 40).map((s) => s.textContent).join('');

      ws.dom.resetCounters();
      ws.h3dLog.triggers.length = 0;
      ws.h3dLog.resets = 0;

      // 1) Unfocused direct typing via global keydown router triggers Hand3D EXACTLY ONCE (not twice!)
      ws.dom.documentObj.activeElement = ws.dom.documentObj.body;
      ws.dom.windowObj.dispatchEvent({
        type: 'keydown',
        key: passage[0],
        code: `Key${passage[0].toUpperCase()}`,
        preventDefault() {},
      });
      await flushTicks(3);
      assert.equal(ws.h3dLog.triggers.length, 1, 'Unfocused direct first keystroke must trigger Hand3D once, not twice');
      assert.equal(ws.h3dLog.resets, 0, 'Key-1 startTime commit must NOT reset active Hand3D stroke animation mid-typing');

      // 2) Continue focused native typing for 29 more keys
      for (let i = 2; i <= 30; i++) {
        ws.typeNativeChar(passage.slice(0, i), passage[i - 1]);
      }
      await flushTicks(3);

      assert.equal(ws.h3dLog.triggers.length, 30, 'Each accepted keystroke triggers Hand3D exactly once');
      assert.equal(ws.dom.stats.inputMutations, 0, 'Phase 6.2c zero input attr mutations preserved');
      assert.equal(ws.dom.stats.keyGroupChildAttrWrites, 0, '0 child SVG attr mutations across 30 keys');
      assert.equal(ws.dom.stats.handGuideRedundantAttrWrites, 0, '0 redundant HandGuide writes across 30 keys');
      assert.equal(ws.dom.stats.matchMediaCalls, 0, '0 matchMedia calls in Workstation + Hand3D during active typing');
      assert.equal(ws.dom.stats.lsReducedMotionReads, 0, '0 localStorage reduced-motion reads during active typing');

      const guideSurface = ws.dom.documentObj.querySelector('[data-guide-surface="true"]');
      assert.equal(
        guideSurface.getAttribute('aria-label'),
        `Virtual keyboard, target key: ${passage[30]}`,
      );

      // 3) Pause -> Resume preserves guide sync cleanly
      ws.sandbox.__WS_CTRL__.onTogglePause();
      await flushTicks(3);
      ws.typeNativeChar(passage.slice(0, 31), passage[30]);
      await flushTicks(3);
      assert.equal(ws.h3dLog.triggers.length, 31, 'Auto-resume keystroke resumes guide stroke cleanly');

      // 4) Disable -> Enable guides
      ws.sandbox.__WS_CTRL__.toggleHandGuide();
      ws.sandbox.__WS_CTRL__.toggleKeyboardGuide();
      await flushTicks(3);
      assert.equal(ws.dom.documentObj.querySelector('[data-guide-surface="true"]'), null, 'Guides unmount cleanly when toggled off');

      ws.dom.resetCounters();
      ws.typeNativeChar(passage.slice(0, 32), passage[31]);
      assert.equal(ws.dom.stats.keyGroupClassMutations + ws.dom.stats.handGuideAttrWrites, 0, 'Disabled guides produce 0 guide writes');

      ws.sandbox.__WS_CTRL__.toggleKeyboardGuide();
      ws.sandbox.__WS_CTRL__.toggleHandGuide();
      await flushTicks(4);
      const reenabledSurface = ws.dom.documentObj.querySelector('[data-guide-surface="true"]');
      assert.ok(reenabledSurface, 'Re-enabled guide surface remounts');
      assert.equal(
        reenabledSurface.getAttribute('aria-label'),
        `Virtual keyboard, target key: ${passage[32]}`,
        'Re-enabled KeyboardGuide restores current target highlight cleanly',
      );

      // 5) Reduced-motion live toggle stops Hand3D animations without keystroke polling
      ws.dom.setOsReducedMotion(true);
      await flushTicks(3);
      ws.dom.resetCounters();
      const countBeforeRm = ws.h3dLog.triggers.length;
      ws.typeNativeChar(passage.slice(0, 33), passage[32]);
      assert.equal(ws.h3dLog.triggers.length, countBeforeRm, 'Live reduced-motion skips Hand3D trigger');
      assert.equal(ws.dom.stats.matchMediaCalls, 0);
      assert.equal(ws.dom.stats.lsReducedMotionReads, 0);

      ws.dom.setOsReducedMotion(false);
      await flushTicks(3);

      // 6) Completion -> DedicatedResultsScreen -> Retry restores target highlight cleanly
      ws.sandbox.__WS_CTRL__.setMode('words');
      ws.sandbox.__WS_CTRL__.setWordLimit(10);
      await flushTicks(4);
      const wordText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      for (let i = 1; i <= wordText.length; i++) {
        ws.typeNativeChar(wordText.slice(0, i), wordText[i - 1]);
      }
      await flushTicks(4);
      assert.ok(ws.sandbox.__WS_RESULTS__?.results, 'Word sprint completes accurately');
      assert.equal(ws.sandbox.__WS_RESULTS__.results.accuracy, 100, 'Typing accuracy stays 100%');

      ws.sandbox.__WS_RESULTS__.onRestart();
      await flushTicks(4);
      const restartedSurface = ws.dom.documentObj.querySelector('[data-guide-surface="true"]');
      assert.equal(
        restartedSurface.getAttribute('aria-label'),
        `Virtual keyboard, target key: ${wordText[0]}`,
        'Retry resets KeyboardGuide target cleanly to first char',
      );

      // Unmount StrictMode cleanup removes all listeners
      ws.sandbox.__WS_HARNESS__.unmount();
      await flushTicks(3);
      const counts = ws.dom.listenerCounts();
      assert.equal(counts.mqlChange, 0);
      assert.equal(counts.winStorage, 0);
      assert.equal(counts.winFocus, 0);
      assert.equal(counts.winKeydown, 0);
      assert.equal(counts.activeObservers, 0);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.destroy();
    }
  });

  it('2. Workstation remount picks up fresh reduced-motion preference and restores active KeyboardGuide highlight', async () => {
    const ws1 = await bootWorkstation62d({ initialReducedMotion: false });
    try {
      assert.equal(ws1.h3dLog.reducedProps.at(-1), false);
    } finally {
      ws1.destroy();
    }

    const ws2 = await bootWorkstation62d({ initialReducedMotion: true });
    try {
      assert.equal(ws2.h3dLog.reducedProps.at(-1), true, 'Remounted Workstation forwards updated reducedMotion=true to Hand3DGuide');
      const spans = ws2.dom.rootEl.querySelectorAll('.typing-char');
      const sample = spans.slice(0, 5).map((s) => s.textContent).join('');
      ws2.dom.resetCounters();
      ws2.h3dLog.triggers.length = 0;
      for (let i = 1; i <= sample.length; i++) {
        ws2.typeNativeChar(sample.slice(0, i), sample[i - 1]);
      }
      assert.equal(ws2.h3dLog.triggers.length, 0);
      assert.equal(ws2.dom.stats.matchMediaCalls, 0);
      assert.equal(ws2.dom.stats.lsReducedMotionReads, 0);
    } finally {
      ws2.destroy();
    }
  });
});

describe('KEYFLOW Phase 6.2d — Real Hand3DGuide reducedMotion & Rig Dispose Contract', () => {
  it('Hand3DGuide skips localStorage/matchMedia polling when reducedMotion prop is supplied and calls controller.dispose()', async () => {
    const src = fs.readFileSync(path.join(srcRoot, 'components/academy/Hand3DGuide.jsx'), 'utf-8');
    assert.ok(src.includes('reducedMotion = undefined'));
    assert.ok(src.includes('controllerRef.current?.dispose?.()'));

    const dom = createSvgCapableDomEnv();
    const calls = { mm: 0, ls: 0, riggedDispose: 0, rigTriggers: [] };
    dom.windowObj.matchMedia = () => {
      calls.mm += 1;
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    };
    dom.localStorageObj.getItem = () => {
      calls.ls += 1;
      return 'false';
    };

    const ENTRY = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Hand3DGuide } from '${path.join(srcRoot, 'components/academy/Hand3DGuide.jsx').replace(/\\/g, '/')}';

      let bridge = null;
      let root = null;
      globalThis.__H3D_REAL_TEST__ = {
        mount(reducedMotion) {
          root = createRoot(document.getElementById('root'));
          const render = (rm) => root.render(React.createElement(Hand3DGuide, {
            isVisible: true,
            reducedMotion: rm,
            onBridgeReady: (api) => { bridge = api; },
          }));
          render(reducedMotion);
          return { render };
        },
        trigger(stroke) { bridge?.triggerKeystroke(stroke); },
        unmount() { root?.unmount(); },
      };
    `;

    const mockThree = `
      export const SRGBColorSpace = 'srgb';
      export const LinearFilter = 1006;
      export class Texture { constructor() { this.needsUpdate = false; } dispose() {} }
      export class OrthographicCamera { constructor() { this.position = { set() {} }; } lookAt() {} }
      export class Scene { add() {} remove() {} }
      export class DirectionalLight { constructor() { this.position = { set() {} }; } }
      export class AmbientLight {}
      export class WebGLRenderer {
        constructor() { this.debug = {}; this.outputColorSpace = 'srgb'; }
        setPixelRatio() {}
        setSize() {}
        getContext() { return { isContextLost: () => false }; }
        render() {}
        dispose() {}
      }
    `;

    const mockRig = `
      export function createHandRigMesh() {
        return {
          skinnedMesh: { geometry: { dispose() {} }, material: { map: null, dispose() {}, needsUpdate: false } },
          skeleton: { dispose() {} },
          boneMap: {},
        };
      }
      export function createHandAnimationController() {
        return {
          triggerKeystroke(stroke, opts) { globalThis.__REAL_CALLS__.rigTriggers.push({ stroke, opts }); },
          update() { return false; },
          resetAll() {},
          dispose() { globalThis.__REAL_CALLS__.riggedDispose += 1; },
          getActiveCount() { return 0; },
        };
      }
    `;

    const bundle = await rolldown({
      cwd: frontendRoot,
      input: 'virtual:h3d-real.js',
      platform: 'browser',
      transform: { define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{}' } },
      plugins: [
        {
          name: 'phase62d-h3d-real',
          resolveId(id) {
            if (id === 'virtual:h3d-real.js') return id;
            if (id === 'three') return 'virtual:mock-three.js';
            if (id.endsWith('hand3dRig.js')) return 'virtual:mock-rig.js';
            if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
            if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
            if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
            if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
            return null;
          },
          load(id) {
            if (id === 'virtual:h3d-real.js') return ENTRY;
            if (id === 'virtual:mock-three.js') return mockThree;
            if (id === 'virtual:mock-rig.js') return mockRig;
            return null;
          },
        },
      ],
    });

    try {
      const { output } = await bundle.generate({ format: 'iife', codeSplitting: false });
      await bundle.close();
      const sandbox = makeSandboxFromDom(dom, {
        __REAL_CALLS__: calls,
        fetch: async () => ({ ok: true, status: 200, blob: async () => ({ size: 100 }) }),
        createImageBitmap: async () => ({ width: 100, height: 100, close() {} }),
      });
      vm.runInNewContext(output[0].code, sandbox, { filename: 'phase62d-h3d-bundle.js' });

      const api = sandbox.__H3D_REAL_TEST__;
      const { render } = api.mount(false);
      await flushTicks(8);

      calls.mm = 0;
      calls.ls = 0;
      api.trigger({ key: 'f', code: 'KeyF' });
      api.trigger({ key: 'j', code: 'KeyJ' });
      assert.equal(calls.mm, 0, '0 matchMedia calls when reducedMotion=false prop passed');
      assert.equal(calls.ls, 0, '0 localStorage calls when reducedMotion=false prop passed');
      assert.equal(calls.rigTriggers.length, 2);
      assert.equal(calls.rigTriggers[0].opts.reducedMotion, false);

      render(true);
      await flushTicks(2);
      api.trigger({ key: 'k', code: 'KeyK' });
      assert.equal(calls.rigTriggers.length, 2, 'reducedMotion=true prop skips rig trigger completely');

      api.unmount();
      await flushTicks(2);
      assert.equal(calls.riggedDispose, 1, 'Unmount calls animation controller.dispose() cleanly');
      void THREE;
      void CALIBRATED_KEYS;
      void SHIFT_MAP;
      void resolveKeyToFinger;
      void dispatchTypingCharacter;
    } finally {
      dom.cleanup();
    }
  });
});
