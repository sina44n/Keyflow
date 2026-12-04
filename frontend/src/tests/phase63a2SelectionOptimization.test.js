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

function createSelectionDomEnv({ omitSelectionBounds = false } = {}) {
  const winListeners = new Map();
  const fontListeners = new Map();
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeChannels = [];
  const storage = new Map();

  const stats = {
    domMutations: 0,
    setSelectionRangeCalls: 0,
    focusCalls: 0,
    setSelectionRangeArgs: [],
  };

  let documentObj = null;
  let rootEl = null;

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
      if (!documentObj || !rootEl) return false;
      let cur = this;
      while (cur) {
        if (cur === documentObj.documentElement || cur === documentObj.body || cur === rootEl) return true;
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
    _invalidateScrollTrackCache() {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.attributes?.get('data-scroll-track') === 'true') {
          cur._flatCharSpans = null;
          break;
        }
        cur = cur.parentNode;
      }
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      this._invalidateScrollTrackCache();
      if (this.isConnected) stats.domMutations += 1;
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
      this._invalidateScrollTrackCache();
      if (this.isConnected) stats.domMutations += 1;
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        this._invalidateScrollTrackCache();
        if (this.isConnected) stats.domMutations += 1;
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

  class DomElement extends DomNode {
    constructor(tagName) {
      super(1, String(tagName).toUpperCase());
      this.tagName = this.nodeName;
      this.attributes = new Map();
      this._className = '';
      this._value = '';
      this._selectionStart = 0;
      this._selectionEnd = 0;
      this._selectionDirection = 'none';
      this._type = '';
      this._name = '';
      this.id = '';
      this.defaultValue = '';
      this.multiple = false;
      this.selectedIndex = 0;
      this.selected = false;
      this.checked = false;
      this.defaultChecked = false;
      this.disabled = false;
      this._scrollTop = 0;

      const el = this;
      this.classList = {
        add(...tokens) {
          const cur = new Set(String(el._className || '').split(/\s+/).filter(Boolean));
          for (const t of tokens) cur.add(t);
          el.className = [...cur].join(' ');
        },
        remove(...tokens) {
          const rem = new Set(tokens);
          el.className = String(el._className || '').split(/\s+/).filter((c) => c && !rem.has(c)).join(' ');
        },
        contains(token) {
          return String(el._className || '').split(/\s+/).includes(token);
        },
      };
      const rawStyle = {};
      this.style = new Proxy(rawStyle, {
        get(target, prop) {
          if (prop === 'setProperty') return (k, v) => { target[k] = String(v); };
          if (prop === 'removeProperty') return (k) => { delete target[k]; };
          return target[prop] ?? '';
        },
        set(target, prop, value) {
          target[prop] = String(value ?? '');
          return true;
        },
      });
      this.dataset = new Proxy({}, {
        get(_, prop) {
          const attrKey = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          return el.attributes.get(attrKey) ?? undefined;
        },
        set(_, prop, value) {
          const attrKey = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          el.attributes.set(attrKey, String(value ?? ''));
          if (el.isConnected) stats.domMutations += 1;
          return true;
        },
      });
    }

    get options() { return this.childNodes.filter((c) => c.tagName === 'OPTION'); }
    get className() { return this._className; }
    set className(val) {
      const next = String(val ?? '');
      if (this._className !== next && this.isConnected) stats.domMutations += 1;
      this._className = next;
      this.attributes.set('class', next);
    }
    get type() { return this._type || (this.tagName === 'INPUT' ? 'text' : ''); }
    set type(v) { this._type = String(v ?? ''); this.attributes.set('type', this._type); }
    get name() { return this._name; }
    set name(v) { this._name = String(v ?? ''); this.attributes.set('name', this._name); }
    get value() { return this._value; }
    set value(v) {
      this._value = String(v ?? '');
      this._selectionStart = this._value.length;
      this._selectionEnd = this._value.length;
      this._selectionDirection = 'none';
    }
    get selectionStart() {
      if (omitSelectionBounds) return undefined;
      return this._selectionStart;
    }
    set selectionStart(v) {
      const n = Math.max(0, Math.min(this._value.length, Number(v) || 0));
      this._selectionStart = n;
      if (this._selectionEnd < n) this._selectionEnd = n;
    }
    get selectionEnd() {
      if (omitSelectionBounds) return undefined;
      return this._selectionEnd;
    }
    set selectionEnd(v) {
      const n = Math.max(0, Math.min(this._value.length, Number(v) || 0));
      this._selectionEnd = n;
      if (this._selectionStart > n) this._selectionStart = n;
    }
    get selectionDirection() {
      if (omitSelectionBounds) return undefined;
      return this._selectionDirection;
    }
    set selectionDirection(v) { this._selectionDirection = String(v || 'none'); }
    setSelectionRange(start, end, dir = 'none') {
      const len = this._value.length;
      const s = Math.max(0, Math.min(len, Number(start) || 0));
      const e = Math.max(s, Math.min(len, Number(end) || 0));
      this._selectionStart = s;
      this._selectionEnd = e;
      this._selectionDirection = String(dir || 'none');
      stats.setSelectionRangeCalls += 1;
      stats.setSelectionRangeArgs.push({ start: s, end: e, len });
    }
    get scrollTop() { return this._scrollTop; }
    set scrollTop(v) { this._scrollTop = Number(v) || 0; }
    scrollTo(opts) {
      if (opts && typeof opts === 'object' && 'top' in opts) this._scrollTop = Number(opts.top) || 0;
    }
    get clientHeight() { return 160; }
    get scrollHeight() { return 600; }
    hasAttribute(k) { return k === 'class' ? Boolean(this._className) : this.attributes.has(String(k)); }
    setAttribute(k, v) {
      const key = String(k);
      const str = String(v ?? '');
      if (key === 'class') { this.className = str; return; }
      this.attributes.set(key, str);
      if (key === 'id') this.id = str;
      if (this.isConnected) stats.domMutations += 1;
    }
    getAttribute(k) { return this.attributes.get(String(k)) ?? null; }
    removeAttribute(k) { this.attributes.delete(String(k)); }
    focus() {
      stats.focusCalls += 1;
      const prev = documentObj.activeElement;
      documentObj.activeElement = this;
      if (prev !== this && this.isConnected) {
        this.dispatchEvent(new EventPolyfill('focus', { bubbles: false }));
        this.dispatchEvent(new EventPolyfill('focusin', { bubbles: true }));
      }
    }
    blur() {
      if (documentObj.activeElement === this) {
        documentObj.activeElement = documentObj.body;
        if (this.isConnected) {
          this.dispatchEvent(new EventPolyfill('blur', { bubbles: false }));
          this.dispatchEvent(new EventPolyfill('focusout', { bubbles: true }));
        }
      }
    }
    _computeCoords() {
      let track = this.parentNode;
      while (track && track.getAttribute?.('data-scroll-track') !== 'true') {
        track = track.parentNode;
      }
      if (!track) return { left: 0, top: 0, width: 100, height: 39 };
      if (!track._flatCharSpans) {
        const list = [];
        const walk = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 1) {
              if (String(c._className || '').includes('typing-char')) list.push(c);
              if (c.childNodes.length > 0) walk(c);
            }
          }
        };
        walk(track);
        track._flatCharSpans = list;
      }
      const idx = track._flatCharSpans.indexOf(this);
      if (idx === -1) return { left: 0, top: 0, width: 0, height: 39 };
      const row = Math.floor(idx / 44);
      const col = idx % 44;
      return { left: col * 12.48, top: row * 39, width: 12.48, height: 39 };
    }
    get offsetLeft() { return Math.round(this._computeCoords().left); }
    get offsetTop() { return Math.round(this._computeCoords().top); }
    get offsetWidth() { return Math.round(this._computeCoords().width); }
    get offsetHeight() { return Math.round(this._computeCoords().height); }
    getBoundingClientRect() {
      const c = this._computeCoords();
      return { left: c.left, top: c.top, width: c.width, height: c.height, right: c.left + c.width, bottom: c.top + c.height };
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) {
      const nextStr = v !== '' && v !== null && v !== undefined ? String(v) : '';
      this.childNodes = [];
      if (nextStr !== '') this.appendChild(new DomText(nextStr));
    }
    matches(selector) {
      const mAttr = /^\[([^=\]]+)="([^"]*)"\]$/.exec(selector.trim());
      if (mAttr) return this.getAttribute(mAttr[1]) === mAttr[2];
      if (selector.trim().startsWith('.')) return this.className.split(/\s+/).includes(selector.trim().slice(1));
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c.nodeType === 1) {
            if (c.matches(selector)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  class DomText extends DomNode {
    constructor(t) { super(3, '#text'); this._t = String(t ?? ''); }
    get nodeValue() { return this._t; }
    set nodeValue(v) { this._t = String(v ?? ''); }
    get textContent() { return this._t; }
    set textContent(v) { this._t = String(v ?? ''); }
  }

  class EventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.key = init.key ?? '';
      this.code = init.code ?? '';
      this.keyCode = init.keyCode ?? 0;
      this.isComposing = Boolean(init.isComposing);
      this.data = init.data ?? '';
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.altKey = Boolean(init.altKey);
      this.shiftKey = Boolean(init.shiftKey);
    }
  }

  const htmlEl = new DomElement('html');
  const headEl = new DomElement('head');
  const bodyEl = new DomElement('body');
  rootEl = new DomElement('div');
  rootEl.setAttribute('id', 'root');
  bodyEl.appendChild(rootEl);
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const docBubbleListeners = new Map();
  const docCaptureListeners = new Map();

  documentObj = {
    nodeType: 9,
    hidden: false,
    oninput: null,
    onselect: null,
    onselectionchange: null,
    oncompositionstart: null,
    oncompositionend: null,
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    defaultView: null,
    activeElement: bodyEl,
    fonts: {
      status: 'loaded',
      ready: Promise.resolve(),
      addEventListener(type, fn) {
        if (!fontListeners.has(type)) fontListeners.set(type, new Set());
        fontListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { fontListeners.get(type)?.delete(fn); },
    },
    createElement: (t) => { const e = new DomElement(t); e.ownerDocument = documentObj; return e; },
    createElementNS: (_ns, t) => { const e = new DomElement(t); e.ownerDocument = documentObj; return e; },
    createTextNode: (t) => { const n = new DomText(t); n.ownerDocument = documentObj; return n; },
    createComment: () => { const n = new DomNode(8, '#comment'); n.ownerDocument = documentObj; return n; },
    createDocumentFragment: () => { const n = new DomNode(11, '#document-fragment'); n.ownerDocument = documentObj; return n; },
    getElementById: (id) => (id === 'root' ? rootEl : null),
    querySelector: (s) => rootEl.querySelector(s),
    querySelectorAll: (s) => rootEl.querySelectorAll(s),
    captureListeners: docCaptureListeners,
    bubbleListeners: docBubbleListeners,
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = capture ? docCaptureListeners : docBubbleListeners;
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = capture ? docCaptureListeners : docBubbleListeners;
      map.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      Object.defineProperty(evt, 'target', { value: documentObj, configurable: true });
      Object.defineProperty(evt, 'currentTarget', { value: documentObj, configurable: true });
      for (const fn of [...(docCaptureListeners.get(evt.type) || []), ...(docBubbleListeners.get(evt.type) || [])]) {
        fn.call(documentObj, evt);
      }
      return !evt.defaultPrevented;
    },
  };
  rootEl.ownerDocument = documentObj;
  bodyEl.ownerDocument = documentObj;
  htmlEl.ownerDocument = documentObj;
  headEl.ownerDocument = documentObj;

  const windowObj = {
    document: documentObj,
    navigator: { userAgent: 'node-vm', webdriver: false },
    location: { href: 'http://localhost/workstation', pathname: '/workstation', search: '' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(t, fn) {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    getComputedStyle: () => ({ lineHeight: '39px', fontSize: '20px' }),
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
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
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
  };

  return {
    windowObj,
    documentObj,
    DomNode,
    DomElement,
    TrackedMessageChannel,
    EventPolyfill,
    rootEl,
    stats,
    resetStats() {
      stats.domMutations = 0;
      stats.setSelectionRangeCalls = 0;
      stats.focusCalls = 0;
      stats.setSelectionRangeArgs = [];
    },
    cleanup() {
      for (const id of [...activeTimeouts]) globalThis.clearTimeout(id);
      for (const id of [...activeIntervals]) globalThis.clearInterval(id);
      activeTimeouts.clear();
      activeIntervals.clear();
      for (const ch of activeChannels) {
        try { ch.port1.close(); ch.port2.close(); } catch {}
      }
      activeChannels.length = 0;
    },
  };
}

let cachedBundleCode = null;
async function getWorkstationBundleCode() {
  if (cachedBundleCode) return cachedBundleCode;

  const virtualModules = {
    'virtual:entry.js': `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { WorkstationPage } from '${path.join(srcRoot, 'pages/WorkstationPage.jsx').replace(/\\/g, '/')}';

      let root = null;
      globalThis.__WS63A2__ = {
        mount() {
          root = createRoot(document.getElementById('root'));
          root.render(React.createElement(WorkstationPage));
        },
        unmount() {
          if (root) {
            root.unmount();
            root = null;
          }
        },
      };
    `,
    'virtual:router.js': `
      import React from 'react';
      export const useNavigate = () => () => {};
      export const useLocation = () => ({ pathname: '/workstation', search: '?dev_preview=true' });
      export const Link = ({ children, ...rest }) => React.createElement('a', rest, children);
    `,
    'virtual:lucide.js': `
      import React from 'react';
      const Icon = () => React.createElement('span');
      export const RotateCcw = Icon; export const Gauge = Icon; export const Target = Icon;
      export const Clock = Icon; export const ArrowRight = Icon; export const BookOpen = Icon;
      export const Trophy = Icon; export const Eye = Icon; export const Minimize2 = Icon;
      export const Flag = Icon; export const AlertCircle = Icon; export const User = Icon;
      export const Pause = Icon; export const Play = Icon;
    `,
    'virtual:commonButton.js': `
      import React from 'react';
      export function Button({ children, onClick, ...rest }) {
        return React.createElement('button', { onClick, ...rest }, children);
      }
    `,
    'virtual:keyboardGuide.js': `
      import React, { useLayoutEffect } from 'react';
      export const KeyboardGuide = React.memo(function KeyboardGuide({ onBridgeReady }) {
        useLayoutEffect(() => {
          if (onBridgeReady) onBridgeReady({ sync() {}, reset() {} });
          return () => { if (onBridgeReady) onBridgeReady(null); };
        }, [onBridgeReady]);
        return null;
      });
    `,
    'virtual:handGuide.js': `export const HandGuide = () => null;`,
    'virtual:hand3dGuide.js': `export const Hand3DGuide = () => null;`,
    'virtual:touchTypingMap.js': `export const getAuthoritativeFingerForChar = () => null;`,
    'virtual:capsLock.js': `export const CapsLockNotification = () => null;`,
    'virtual:lessonProgress.js': `
      export const getGuidePreferences = () => ({ keyboardGuide: false, handGuide: false, showKeyHints: false });
      export const saveGuidePreferences = () => {};
    `,
    'virtual:soundContext.js': `
      export function useKeyboardSound() {
        return { playClick: () => {}, playKeyClick: () => {}, playErrorSound: () => {}, soundEnabled: false };
      }
    `,
    'virtual:i18nContext.js': `export function useI18n() { return { t: (_k, f) => f || _k, language: 'en' }; }`,
    'virtual:api.js': `
      export const practiceAPI = { getHistory: async () => ({ data: [] }), recordSession: async () => ({ data: {} }), getCustomPassages: async () => ({ data: [] }) };
      export const profileAPI = { updatePreferences: async () => ({ data: {} }) };
      export const competitionAPI = { list: async () => ({ data: [] }), my: async () => ({ data: [] }) };
    `,
    'virtual:authContext.js': `export function useAuth() { return { user: null, isAuthenticated: false, isClerkConfigured: true }; }`,
    'virtual:platformConfig.js': `export function usePlatformConfig() { return { config: { default_duration: 30 } }; }`,
    'virtual:telemetryStorage.js': `export function recordTelemetrySession() {}`,
    'virtual:textUtilities.js': `export function generateCustomTypingPrompt() { return 'fallback custom prompt'; }`,
    'virtual:universalFocus.js': `
      export function useUniversalTypingFocus() {}
      export function dispatchTypingCharacter() { return false; }
    `,
    'virtual:toolbar.js': `
      import React from 'react';
      export const WorkstationToolbar = React.memo(function WorkstationToolbar(props) {
        globalThis.__WS_CTRL__ = props;
        return React.createElement('div', { 'data-testid': 'mock-toolbar' });
      });
    `,
    'virtual:modalNull.js': `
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
    'virtual:emptyCss.js': 'export default "";',
  };

  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{}' } },
    plugins: [
      {
        name: 'phase63a2-workstation-harness',
        resolveId(id, importer) {
          const normId = id.replace(/\\/g, '/');
          if (id in virtualModules) return id;
          if (normId === 'react-router-dom') return 'virtual:router.js';
          if (normId === 'lucide-react') return 'virtual:lucide.js';
          if (normId.endsWith('.css')) return 'virtual:emptyCss.js';
          if (normId.endsWith('/Button')) return 'virtual:commonButton.js';
          if (normId.endsWith('KeyboardGuide')) return 'virtual:keyboardGuide.js';
          if (normId.endsWith('HandGuide')) return 'virtual:handGuide.js';
          if (normId.endsWith('Hand3DGuide')) return 'virtual:hand3dGuide.js';
          if (normId.endsWith('touchTypingMap')) return 'virtual:touchTypingMap.js';
          if (normId.endsWith('CapsLockNotification')) return 'virtual:capsLock.js';
          if (normId.endsWith('lessonProgress')) return 'virtual:lessonProgress.js';
          if (normId.endsWith('SoundContext')) return 'virtual:soundContext.js';
          if (normId.endsWith('I18nContext')) return 'virtual:i18nContext.js';
          if (normId.endsWith('/api')) return 'virtual:api.js';
          if (normId.endsWith('AuthContext')) return 'virtual:authContext.js';
          if (normId.endsWith('PlatformConfigContext')) return 'virtual:platformConfig.js';
          if (normId.endsWith('telemetryStorage')) return 'virtual:telemetryStorage.js';
          if (normId.endsWith('textUtilities')) return 'virtual:textUtilities.js';
          if (normId.endsWith('useUniversalTypingFocus')) return 'virtual:universalFocus.js';
          if (normId.endsWith('WorkstationToolbar')) return 'virtual:toolbar.js';
          if (
            normId.endsWith('CustomTypingStudio') ||
            normId.endsWith('SavedTextsModal') ||
            normId.endsWith('PracticeHistoryModal') ||
            normId.endsWith('ShortcutsModal') ||
            normId.endsWith('CompetitionModal') ||
            normId.endsWith('SoundSystemModal') ||
            normId.endsWith('TelemetryProfileModal') ||
            normId.endsWith('DedicatedResultsScreen') ||
            normId.endsWith('StickmanLoader') ||
            normId.includes('/components/workstation/')
          ) {
            return 'virtual:modalNull.js';
          }
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id.startsWith('.') && importer && !importer.startsWith('virtual:')) {
            const base = path.resolve(path.dirname(importer), id);
            for (const cand of [base, `${base}.js`, `${base}.jsx`]) {
              if (fs.existsSync(cand)) return cand;
            }
          }
          return null;
        },
        load(id) { return virtualModules[id] ?? null; },
      },
    ],
  });

  const { output } = await bundle.generate({ format: 'iife', codeSplitting: false });
  await bundle.close();
  cachedBundleCode = output[0].code;
  return cachedBundleCode;
}

async function bootWorkstation63a2({ omitSelectionBounds = false } = {}) {
  const code = await getWorkstationBundleCode();
  const dom = createSelectionDomEnv({ omitSelectionBounds });
  const errors = [];
  const sandbox = {
    ...dom.windowObj,
    window: null,
    self: null,
    globalThis: null,
    document: dom.documentObj,
    Document: Object,
    ShadowRoot: class ShadowRoot {},
    Node: dom.DomNode,
    Element: dom.DomElement,
    HTMLElement: dom.DomElement,
    HTMLInputElement: dom.DomElement,
    HTMLIFrameElement: class extends dom.DomElement {},
    Event: dom.EventPolyfill,
    InputEvent: dom.EventPolyfill,
    CompositionEvent: dom.EventPolyfill,
    CustomEvent: dom.EventPolyfill,
    MessageChannel: dom.TrackedMessageChannel,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    queueMicrotask,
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
    console: { log() {}, info() {}, warn() {}, debug() {}, error(...a) { errors.push(a.map((x) => String(x)).join(' ')); } },
  };
  const ctx = vm.createContext(sandbox);
  sandbox.window = ctx;
  sandbox.self = ctx;
  sandbox.globalThis = ctx;
  dom.documentObj.defaultView = ctx;

  const flush = async (n = 3) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 12));
  };
  const waitFor = async (pred, ms = 1500) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (pred()) return true;
      await new Promise((r) => setTimeout(r, 12));
    }
    return Boolean(pred());
  };

  try {
    vm.runInContext(code, ctx, { filename: 'phase63a2-ws-bundle.js' });
    sandbox.__WS63A2__.mount();
    const mounted = await waitFor(() => Boolean(dom.documentObj.querySelector('[data-testid="workstation-typing-input"]')));
    assert.ok(mounted, `Workstation failed to mount cleanly: ${errors.join(' | ')}`);
    await flush(3);
  } catch (err) {
    try { sandbox.__WS63A2__?.unmount(); } catch {}
    dom.cleanup();
    throw err;
  }

  const getInput = () => dom.documentObj.querySelector('[data-testid="workstation-typing-input"]');

  function simulateBrowserKeystroke(ch) {
    const input = getInput();
    dom.documentObj.activeElement = input;
    input.dispatchEvent(new dom.EventPolyfill('keydown', { bubbles: true, cancelable: true, key: ch }));
    input.value = `${input.value}${ch}`;
    input.dispatchEvent(new dom.EventPolyfill('input', { bubbles: true, cancelable: false, data: ch }));
    input.dispatchEvent(new dom.EventPolyfill('select', { bubbles: true, cancelable: false }));
    dom.documentObj.dispatchEvent(new dom.EventPolyfill('selectionchange', { bubbles: false }));
    input.dispatchEvent(new dom.EventPolyfill('keyup', { bubbles: true, cancelable: true, key: ch }));
  }

  function simulateBrowserBackspace() {
    const input = getInput();
    dom.documentObj.activeElement = input;
    input.dispatchEvent(new dom.EventPolyfill('keydown', { bubbles: true, cancelable: true, key: 'Backspace' }));
    if (input.selectionStart !== input.selectionEnd) {
      const s = input.selectionStart;
      const e = input.selectionEnd;
      input.value = input.value.slice(0, s) + input.value.slice(e);
      input.selectionStart = s;
      input.selectionEnd = s;
    } else if (input.selectionStart > 0) {
      const pos = input.selectionStart;
      input.value = input.value.slice(0, pos - 1) + input.value.slice(pos);
      input.selectionStart = pos - 1;
      input.selectionEnd = pos - 1;
    }
    input.dispatchEvent(new dom.EventPolyfill('input', { bubbles: true, cancelable: false }));
    input.dispatchEvent(new dom.EventPolyfill('select', { bubbles: true, cancelable: false }));
    dom.documentObj.dispatchEvent(new dom.EventPolyfill('selectionchange', { bubbles: false }));
    input.dispatchEvent(new dom.EventPolyfill('keyup', { bubbles: true, cancelable: true, key: 'Backspace' }));
  }

  return {
    dom,
    sandbox,
    errors,
    flush,
    waitFor,
    getInput,
    simulateBrowserKeystroke,
    simulateBrowserBackspace,
    close() {
      try { sandbox.__WS63A2__?.unmount(); } catch {}
      dom.cleanup();
    },
  };
}

describe('KEYFLOW Phase 6.3a2 — Redundant setSelectionRange() Optimization & Caret Pinning Parity', () => {
  it('1. Contract preserves syncInputCaret/focusInputAndSyncCaret, composition safety, and Phase 6.2c / 6.3a1 guards', () => {
    const source = fs.readFileSync(path.join(srcRoot, 'pages/WorkstationPage.jsx'), 'utf-8');

    assert.ok(source.includes('const pinInputSelectionToEnd = useCallback('));
    assert.ok(source.includes('const syncInputCaret = useCallback(() => {'));
    assert.ok(source.includes('const focusInputAndSyncCaret = useCallback(() => {'));
    assert.ok(source.includes('const handleCompositionStart = useCallback('));
    assert.ok(source.includes('const handleCompositionEnd = useCallback('));
    assert.ok(source.includes('const handleInputBlur = useCallback('));
    assert.ok(source.includes('compositionInterruptedOnBlurRef'));
    assert.ok(source.includes('onBlur={onBlur}'));
    assert.ok(source.includes('onClick={syncInputCaret}'));
    assert.ok(source.includes('onSelect={syncInputCaret}'));
    assert.ok(source.includes('onFocus={syncInputCaret}'));
    assert.ok(source.includes('onKeyUp={syncInputCaret}'));
    assert.ok(source.includes('onRestoreFocus={focusInputAndSyncCaret}'));
    assert.ok(source.includes('}, [focusMode, syncInputCaret, focusInputAndSyncCaret]);'));
    assert.ok(source.includes('e.stopPropagation();'), 'Phase 6.2c native input propagation stop must remain intact');
    assert.ok(source.includes('renderedTargetTextLength > prevRenderedLength'), 'Phase 6.3a1 window catch-up must remain intact');
  });

  it('2. Ordinary sequential typing eliminates all 3x redundant setSelectionRange() calls per keystroke with 100% span/caret parity', async () => {
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const passageText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      const target60 = passageText.slice(0, 60);
      assert.equal(target60.length, 60);

      ws.dom.resetStats();
      for (let i = 0; i < 60; i++) {
        ws.simulateBrowserKeystroke(target60[i]);
      }
      await ws.flush(2);

      const input = ws.getInput();
      assert.equal(input.value, target60);
      assert.equal(input.selectionStart, 60);
      assert.equal(input.selectionEnd, 60);
      assert.equal(
        ws.dom.stats.setSelectionRangeCalls,
        0,
        'When browser places collapsed caret at value.length, 60 sequential keystrokes must trigger 0 redundant setSelectionRange() calls',
      );

      const spans = ws.dom.rootEl.querySelectorAll('.typing-char');
      assert.equal(spans[0].dataset.charStatus, 'correct');
      assert.equal(spans[59].dataset.charStatus, 'correct');
      assert.equal(spans[60].dataset.charStatus, 'current');

      const caret = ws.dom.rootEl.querySelector('[data-testid="workstation-caret"]');
      assert.ok(caret, 'Caret element must remain mounted');
      assert.equal(caret.style.display, 'block');
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('3. Displaced caret click/selectionchange/ArrowLeft and existing-selection replacement re-pin once without duplicate calls', async () => {
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const passageText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      for (let i = 0; i < 12; i++) ws.simulateBrowserKeystroke(passageText[i]);
      await ws.flush(1);
      const inp = ws.getInput();
      assert.equal(inp.value.length, 12);

      // 3a. Displaced range [2, 6] + document selectionchange + click -> exactly 1 re-pin call
      ws.dom.resetStats();
      ws.dom.documentObj.activeElement = inp;
      inp.selectionStart = 2;
      inp.selectionEnd = 6;
      ws.dom.documentObj.dispatchEvent(new ws.dom.EventPolyfill('selectionchange', { bubbles: false }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('click', { bubbles: true }));
      assert.equal(inp.selectionStart, 12);
      assert.equal(inp.selectionEnd, 12);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1, 'Displaced range re-pins in 1 call; click sees pinned caret');

      // 3b. ArrowLeft keyup after cursor moved to index 8 -> re-pins to 12 in 1 call
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('keydown', { bubbles: true, key: 'ArrowLeft' }));
      inp.selectionStart = 8;
      inp.selectionEnd = 8;
      inp.dispatchEvent(new ws.dom.EventPolyfill('keyup', { bubbles: true, key: 'ArrowLeft' }));
      assert.equal(inp.selectionStart, 12);
      assert.equal(inp.selectionEnd, 12);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);

      // 3c. User selects [1, 3] and types 'x' with length expansion ('xyz') -> Phase 7.54 rewrites to typed + 'x' and pins at 13
      ws.dom.resetStats();
      inp.selectionStart = 1;
      inp.selectionEnd = 3;
      inp.dispatchEvent(new ws.dom.EventPolyfill('keydown', { bubbles: true, key: 'x' }));
      inp.value = `${inp.value.slice(0, 1)}xyz${inp.value.slice(3)}`;
      inp.selectionStart = 4;
      inp.selectionEnd = 4;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, data: 'x' }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('select', { bubbles: true }));
      ws.dom.documentObj.dispatchEvent(new ws.dom.EventPolyfill('selectionchange', { bubbles: false }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('keyup', { bubbles: true, key: 'x' }));

      assert.equal(inp.value, `${passageText.slice(0, 12)}x`);
      assert.equal(inp.selectionStart, 13);
      assert.equal(inp.selectionEnd, 13);
      assert.ok(ws.dom.stats.setSelectionRangeCalls <= 1, `Expected <=1 setSelectionRange call on selection replacement, got ${ws.dom.stats.setSelectionRangeCalls}`);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('4. Backspace at end triggers 0 setSelectionRange() calls while middle-cursor Backspace cleanly enforces end pin', async () => {
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const passageText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      for (let i = 0; i < 10; i++) ws.simulateBrowserKeystroke(passageText[i]);
      await ws.flush(1);
      const inp = ws.getInput();

      // Ordinary Backspace at end -> 0 setSelectionRange calls
      ws.dom.resetStats();
      ws.simulateBrowserBackspace();
      assert.equal(inp.value.length, 9);
      assert.equal(inp.selectionStart, 9);
      assert.equal(inp.selectionEnd, 9);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);

      // Middle-cursor Backspace (selection moved to 4 -> deleted char 3 -> browser leaves caret at 3)
      ws.dom.resetStats();
      inp.selectionStart = 4;
      inp.selectionEnd = 4;
      ws.simulateBrowserBackspace();
      // Phase 7.54 guard canonicalizes deletion from end -> len = 8, pinned at (8, 8)
      assert.equal(inp.value, passageText.slice(0, 8));
      assert.equal(inp.selectionStart, 8);
      assert.equal(inp.selectionEnd, 8);
      assert.ok(ws.dom.stats.setSelectionRangeCalls <= 1);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('5. Bulk input crossing window boundary expands rendered spans, updates caret/scroll, and avoids redundant selection writes', async () => {
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const initialSpans = ws.dom.rootEl.querySelectorAll('.typing-char');
      const fullPassage = initialSpans.map((s) => s.textContent).join('');
      const bulk185 = `${fullPassage} ${fullPassage}`.slice(0, 185);

      const inp = ws.getInput();
      ws.dom.resetStats();
      ws.dom.documentObj.activeElement = inp;
      inp.value = bulk185;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true }));
      ws.dom.documentObj.dispatchEvent(new ws.dom.EventPolyfill('selectionchange', { bubbles: false }));
      await ws.flush(4);

      const expandedSpans = ws.dom.rootEl.querySelectorAll('.typing-char');
      assert.ok(expandedSpans.length >= 260, `Expected expanded window >= 260 spans, got ${expandedSpans.length}`);
      assert.equal(inp.selectionStart, 185);
      assert.equal(inp.selectionEnd, 185);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);
      assert.equal(expandedSpans[184].dataset.charStatus !== 'untyped', true);
      assert.equal(expandedSpans[185].dataset.charStatus, 'current');
      const caret = ws.dom.rootEl.querySelector('[data-testid="workstation-caret"]');
      assert.equal(caret.style.display, 'block');
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('6. IME composition guard preserves active composing selection and restores end pin cleanly on compositionend', async () => {
    // Note: VM harness tests DOM event dispatch (compositionstart/input.isComposing/compositionend);
    // OS-level IME candidate overlay behavior can only be simulated via event flags in Node.
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const inp = ws.getInput();
      ws.dom.documentObj.activeElement = inp;
      ws.simulateBrowserKeystroke('T');
      ws.simulateBrowserKeystroke('y');

      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.value = 'Tyka';
      inp.selectionStart = 2;
      inp.selectionEnd = 4;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true, data: 'ka' }));
      ws.dom.documentObj.dispatchEvent(new ws.dom.EventPolyfill('selectionchange', { bubbles: false }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('keyup', { bubbles: true, key: 'a', isComposing: true }));

      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0, 'Must never collapse IME composing selection');
      assert.equal(inp.selectionStart, 2);
      assert.equal(inp.selectionEnd, 4);

      // End composition -> handleCompositionEnd unlocks & re-pins displaced caret
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionend', { bubbles: true, data: 'か' }));
      assert.equal(inp.selectionStart, 4);
      assert.equal(inp.selectionEnd, 4);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);

      // Synthetic InputEvent with isComposing: true without prior compositionstart also guards handleInputChange
      ws.dom.resetStats();
      inp.selectionStart = 1;
      inp.selectionEnd = 3;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true }));
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('7. Blur/refocus, Switch Mode, Reset, Mode Switching (timed/words/passage), Results completion, and legacy undefined bounds fallback', async () => {
    const ws = await bootWorkstation63a2();
    try {
      const inp = ws.getInput();
      ws.sandbox.__WS_CTRL__.setMode('words');
      await ws.flush(3);
      const wordsText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      for (let i = 0; i < 6; i++) ws.simulateBrowserKeystroke(wordsText[i]);
      await ws.flush(1);

      // Blur -> restoreFocus when already pinned at end -> focus returns, 0 setSelectionRange calls
      ws.dom.resetStats();
      inp.blur();
      ws.sandbox.__WS_CTRL__.onRestoreFocus();
      await ws.flush(1);
      assert.equal(ws.dom.documentObj.activeElement, inp);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);

      // Blur + displaced selection -> restoreFocus -> 1 setSelectionRange call (vs 2 pre-optimization!)
      ws.dom.resetStats();
      inp.blur();
      inp.selectionStart = 1;
      inp.selectionEnd = 4;
      ws.sandbox.__WS_CTRL__.onRestoreFocus();
      await ws.flush(1);
      assert.equal(ws.dom.documentObj.activeElement, inp);
      assert.equal(inp.selectionStart, 6);
      assert.equal(inp.selectionEnd, 6);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);

      // Toggle Switch/Focus mode + wait past 20ms restoration timer
      ws.sandbox.__WS_CTRL__.toggleFocusMode();
      await ws.flush(4);
      assert.equal(ws.dom.documentObj.activeElement, inp);
      assert.equal(inp.selectionStart, 0);
      assert.equal(inp.selectionEnd, 0);

      // Toggle back + reset + switch timed -> words -> complete words session cleanly
      ws.sandbox.__WS_CTRL__.toggleFocusMode();
      await ws.flush(4);
      ws.sandbox.__WS_CTRL__.onResetTest();
      ws.sandbox.__WS_CTRL__.setMode('timed');
      await ws.flush(2);
      ws.sandbox.__WS_CTRL__.setMode('words');
      await ws.flush(3);

      const finalWords = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      for (let i = 0; i < finalWords.length; i++) ws.simulateBrowserKeystroke(finalWords[i]);
      const gotResults = await ws.waitFor(() => Boolean(ws.sandbox.__WS_RESULTS__), 1500);
      assert.ok(gotResults, 'Completing words mode must still render DedicatedResultsScreen cleanly');
      ws.sandbox.__WS_RESULTS__.onRestart();
      await ws.flush(3);
      assert.equal(ws.getInput().value, '');
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }

    // 7b. Legacy mock element without selectionStart/selectionEnd getters still executes setSelectionRange fallback
    const legacyWs = await bootWorkstation63a2({ omitSelectionBounds: true });
    try {
      legacyWs.sandbox.__WS_CTRL__.setMode('passage');
      await legacyWs.flush(2);
      legacyWs.dom.resetStats();
      const inp = legacyWs.getInput();
      inp.value = 'T';
      inp.dispatchEvent(new legacyWs.dom.EventPolyfill('input', { bubbles: true }));
      assert.ok(legacyWs.dom.stats.setSelectionRangeCalls >= 1, 'Legacy mocks without selectionStart must still fall back to setSelectionRange');
      assert.deepEqual(legacyWs.errors, []);
    } finally {
      legacyWs.close();
    }
  });

  it('8. Phase 6.3a2.1: Interrupted IME composition cleanup across reset, blur, blur/compositionend ordering, completion unmount, and switch mode', async () => {
    // Note: Node VM simulates DOM Focus/Blur/CompositionEvent sequences; OS native IME UI cannot run inside Node.
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const passageText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      const inp = ws.getInput();

      // 8a. Explicit handleReset() mid-composition clears stale flag and restores normal pinning + 0-call typing
      ws.dom.documentObj.activeElement = inp;
      ws.simulateBrowserKeystroke(passageText[0]);
      ws.simulateBrowserKeystroke(passageText[1]);
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.value = `${passageText.slice(0, 2)}ki`;
      inp.selectionStart = 2;
      inp.selectionEnd = 4;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true, data: 'ki' }));
      assert.equal(inp.selectionStart, 2);
      assert.equal(inp.selectionEnd, 4);

      ws.sandbox.__WS_CTRL__.onResetTest();
      await ws.flush(3);
      assert.equal(ws.getInput().value, '');

      ws.dom.resetStats();
      for (let i = 0; i < 6; i++) ws.simulateBrowserKeystroke(passageText[i]);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0, 'After mid-composition reset, ordinary typing keeps 0 redundant calls');
      inp.selectionStart = 2;
      inp.selectionEnd = 2;
      inp.dispatchEvent(new ws.dom.EventPolyfill('click', { bubbles: true }));
      assert.equal(inp.selectionStart, 6);
      assert.equal(inp.selectionEnd, 6);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1, 'After mid-composition reset, click still re-pins displaced caret');

      // 8b. Blur interruption WITHOUT compositionend: must NOT collapse on blur, recovers cleanly on refocus
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.value = `${passageText.slice(0, 6)}ka`;
      inp.selectionStart = 6;
      inp.selectionEnd = 8;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true, data: 'ka' }));
      inp.blur();
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0, 'Blur during active composition must not prematurely collapse selection');
      assert.equal(inp.selectionStart, 6);
      assert.equal(inp.selectionEnd, 8);

      // Refocus after interrupted blur clears stale flag and re-pins displaced selection in 1 call
      ws.dom.resetStats();
      ws.sandbox.__WS_CTRL__.onRestoreFocus();
      await ws.flush(1);
      assert.equal(ws.dom.documentObj.activeElement, inp);
      assert.equal(inp.selectionStart, 8);
      assert.equal(inp.selectionEnd, 8);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1, 'Refocus after blur interruption restores displaced caret in 1 call');

      // Subsequent ordinary typing keeps 0 redundant calls and displaced click still re-pins
      ws.dom.resetStats();
      ws.simulateBrowserKeystroke(passageText[8]);
      ws.simulateBrowserKeystroke(passageText[9]);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);
      inp.selectionStart = 3;
      inp.selectionEnd = 3;
      inp.dispatchEvent(new ws.dom.EventPolyfill('click', { bubbles: true }));
      assert.equal(inp.selectionStart, 10);
      assert.equal(inp.selectionEnd, 10);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);

      // 8c. compositionend arriving immediately BEFORE blur
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.value = `${inp.value}ko`;
      inp.selectionStart = 10;
      inp.selectionEnd = 12;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionend', { bubbles: true, data: 'こ' }));
      assert.equal(inp.selectionStart, 12);
      assert.equal(inp.selectionEnd, 12);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);
      inp.blur();
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1, 'Blur right after compositionend emits 0 extra selection calls');
      ws.sandbox.__WS_CTRL__.onRestoreFocus();
      await ws.flush(1);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);

      // 8d. compositionend arriving immediately AFTER blur (Firefox/WebKit teardown order)
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.value = `${inp.value}sa`;
      inp.selectionStart = 12;
      inp.selectionEnd = 14;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true }));
      inp.blur();
      // Browser dispatches post-blur selectionchange before compositionend finishes -> must STILL preserve [12, 14]
      ws.dom.documentObj.dispatchEvent(new ws.dom.EventPolyfill('selectionchange', { bubbles: false }));
      assert.equal(inp.selectionStart, 12);
      assert.equal(inp.selectionEnd, 14);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0, 'Active composing guard survives blur until compositionend arrives');

      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionend', { bubbles: true, data: 'さ' }));
      assert.equal(inp.selectionStart, 14);
      assert.equal(inp.selectionEnd, 14);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1, 'Delayed post-blur compositionend clears flag and pins caret');

      // 8e. Switch mode mid-composition clears stale flag safely
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.selectionStart = 5;
      inp.selectionEnd = 9;
      ws.sandbox.__WS_CTRL__.toggleFocusMode();
      await ws.flush(4);
      assert.equal(ws.dom.documentObj.activeElement, inp);
      inp.selectionStart = 0;
      inp.selectionEnd = 0;
      ws.dom.resetStats();
      for (let i = 0; i < 5; i++) ws.simulateBrowserKeystroke(passageText[i]);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);
      inp.selectionStart = 2;
      inp.selectionEnd = 2;
      inp.dispatchEvent(new ws.dom.EventPolyfill('click', { bubbles: true }));
      assert.equal(inp.selectionStart, 5);
      assert.equal(inp.selectionEnd, 5);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);

      // 8f. Timed/words completion unmounts WorkstationTypingInput mid-composition without compositionend -> retry remount works cleanly
      ws.sandbox.__WS_CTRL__.toggleFocusMode();
      await ws.flush(4);
      ws.sandbox.__WS_CTRL__.setMode('words');
      await ws.flush(3);
      const wordStr = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      for (let i = 0; i < wordStr.length - 1; i++) ws.simulateBrowserKeystroke(wordStr[i]);
      // Start composition right as final character finishes word count (no compositionend fires!)
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      ws.simulateBrowserKeystroke(wordStr[wordStr.length - 1]);
      const gotResults = await ws.waitFor(() => Boolean(ws.sandbox.__WS_RESULTS__), 1500);
      assert.ok(gotResults, 'Completion during active composition still renders DedicatedResultsScreen');
      ws.sandbox.__WS_RESULTS__.onRestart();
      await ws.flush(3);

      const remountedInput = ws.getInput();
      assert.equal(remountedInput.value, '');
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const fullAfterRestart = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      ws.dom.resetStats();
      for (let i = 0; i < 50; i++) ws.simulateBrowserKeystroke(fullAfterRestart[i]);
      assert.equal(remountedInput.value, fullAfterRestart.slice(0, 50));
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0, '50 ordinary keystrokes after interrupted unmount + retry produce 0 setSelectionRange calls');
      remountedInput.selectionStart = 10;
      remountedInput.selectionEnd = 10;
      remountedInput.dispatchEvent(new ws.dom.EventPolyfill('click', { bubbles: true }));
      assert.equal(remountedInput.selectionStart, 50);
      assert.equal(remountedInput.selectionEnd, 50);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('9. Post-compositionend final input delivery (Safari order), non-composing keydown recovery, and Delete key semantics', async () => {
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const passageText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      const inp = ws.getInput();
      ws.dom.documentObj.activeElement = inp;
      ws.simulateBrowserKeystroke(passageText[0]);
      ws.simulateBrowserKeystroke(passageText[1]);

      // 9a. Final input arriving AFTER compositionend (WebKit/Safari ordering)
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionend', { bubbles: true, data: 'か' }));
      inp.value = `${passageText.slice(0, 2)}か`;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: false, data: 'か' }));
      assert.equal(inp.value, `${passageText.slice(0, 2)}か`);
      assert.equal(inp.selectionStart, 3);
      assert.equal(inp.selectionEnd, 3);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);

      // 9b. Interrupted blur followed by non-composing keydown even if focus event did not fire
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('blur', { bubbles: false }));
      ws.dom.documentObj.activeElement = inp; // focus restored without dispatching focus/focusin
      ws.simulateBrowserKeystroke(passageText[3]);
      inp.selectionStart = 1;
      inp.selectionEnd = 1;
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('click', { bubbles: true }));
      assert.equal(inp.selectionStart, 4);
      assert.equal(inp.selectionEnd, 4);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1);

      // 9c. Delete key over displaced middle cursor / selection canonicalizes deletion & re-pins to end
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('keydown', { bubbles: true, key: 'Delete' }));
      inp.selectionStart = 1;
      inp.selectionEnd = 3;
      inp.value = `${inp.value.slice(0, 1)}${inp.value.slice(3)}`;
      inp.selectionStart = 1;
      inp.selectionEnd = 1;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('keyup', { bubbles: true, key: 'Delete' }));
      assert.equal(inp.value.length, 2);
      assert.equal(inp.selectionStart, 2);
      assert.equal(inp.selectionEnd, 2);
      assert.ok(ws.dom.stats.setSelectionRangeCalls <= 1);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('10. Phase 6.3a2.2: Direct native .focus() recovery clears interrupted composition before React onFocus without focusInputAndSyncCaret()', async () => {
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const passageText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      const inp = ws.getInput();
      ws.dom.documentObj.activeElement = inp;

      for (let i = 0; i < 6; i++) ws.simulateBrowserKeystroke(passageText[i]);

      // Start IME composition, enter intermediate text, move selection to non-terminal range [1, 4], and blur without compositionend
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.value = `${passageText.slice(0, 6)}ka`;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true, data: 'ka' }));
      inp.selectionStart = 1;
      inp.selectionEnd = 4;
      inp.blur();

      assert.equal(inp.selectionStart, 1);
      assert.equal(inp.selectionEnd, 4);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0, 'Blur during active composition must preserve [1, 4] with 0 selection calls');

      // Directly invoke native .focus() without calling onRestoreFocus() or focusInputAndSyncCaret()
      // Fails immediately if handleNativeFocus were removed (React onFocus would return early on stale composing flag).
      ws.dom.resetStats();
      inp.focus();

      assert.equal(ws.dom.documentObj.activeElement, inp);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1, 'Native focus/focusin cleanup must unblock React onFocus to re-pin once');
      assert.equal(inp.selectionStart, 8);
      assert.equal(inp.selectionEnd, 8);

      // Subsequent ordinary sequential typing maintains 0 redundant setSelectionRange() calls
      ws.dom.resetStats();
      for (let i = 6; i < 16; i++) ws.simulateBrowserKeystroke(passageText[i]);
      assert.equal(inp.value.length, 18);
      assert.equal(inp.selectionStart, 18);
      assert.equal(inp.selectionEnd, 18);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });

  it('11. Phase 6.3a2.2: Keyboard fallback honors nativeEvent.isComposing when React SyntheticKeyboardEvent omits isComposing', async () => {
    const ws = await bootWorkstation63a2();
    try {
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);
      const passageText = ws.dom.rootEl.querySelectorAll('.typing-char').map((s) => s.textContent).join('');
      const inp = ws.getInput();
      ws.dom.documentObj.activeElement = inp;

      for (let i = 0; i < 4; i++) ws.simulateBrowserKeystroke(passageText[i]);

      // Interrupted composition after blur -> sets compositionInterruptedOnBlurRef while keeping isInputComposingRef active
      inp.dispatchEvent(new ws.dom.EventPolyfill('compositionstart', { bubbles: true }));
      inp.value = `${passageText.slice(0, 4)}ka`;
      inp.dispatchEvent(new ws.dom.EventPolyfill('input', { bubbles: true, isComposing: true, data: 'ka' }));
      inp.selectionStart = 1;
      inp.selectionEnd = 3;
      inp.dispatchEvent(new ws.dom.EventPolyfill('blur', { bubbles: false }));

      // Dispatch keydown with nativeEvent.isComposing = true, key != 'Process', keyCode != 229.
      // React 19 SyntheticKeyboardEvent leaves synthetic e.isComposing === undefined.
      ws.dom.resetStats();
      inp.dispatchEvent(new ws.dom.EventPolyfill('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'k',
        code: 'KeyK',
        keyCode: 75,
        isComposing: true,
      }));
      // Prove composing guard stayed active across keyup / selectionchange (would collapse to 6 if cleared prematurely)
      ws.dom.documentObj.dispatchEvent(new ws.dom.EventPolyfill('selectionchange', { bubbles: false }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('keyup', {
        bubbles: true,
        key: 'k',
        code: 'KeyK',
        keyCode: 75,
        isComposing: true,
      }));

      assert.equal(ws.dom.stats.setSelectionRangeCalls, 0, 'nativeEvent.isComposing=true must keep composition guard active');
      assert.equal(inp.selectionStart, 1);
      assert.equal(inp.selectionEnd, 3);

      // Genuinely non-composing recovery keydown clears interrupted guard cleanly
      inp.dispatchEvent(new ws.dom.EventPolyfill('keydown', {
        bubbles: true,
        cancelable: true,
        key: passageText[4],
        isComposing: false,
      }));
      inp.dispatchEvent(new ws.dom.EventPolyfill('click', { bubbles: true }));
      assert.equal(inp.selectionStart, 6);
      assert.equal(inp.selectionEnd, 6);
      assert.equal(ws.dom.stats.setSelectionRangeCalls, 1, 'Non-composing recovery keydown unlocks caret pinning on subsequent click');
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.close();
    }
  });
});
