import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

import {
  syncCharacterSpanElement,
  syncCharacterSpanRange,
  INITIAL_TEXT_WINDOW,
  WINDOW_EXPAND_BUFFER,
} from '../utils/typingDomRenderer.js';
import { probeTypingTrackFontMetrics } from '../utils/workstationFontSync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');

describe('KEYFLOW Phase 6.3a1 — CSS Current-Char Color Rule, Theme Consistency & Renderer Contract', () => {
  it('1. Defines .typing-char[data-char-status="current"] without border/animation and preserves all theme color variables', () => {
    const indexCss = fs.readFileSync(path.join(srcRoot, 'index.css'), 'utf-8');

    assert.ok(
      indexCss.includes('.typing-char[data-char-status="current"] { color: var(--text-primary); }'),
      'index.css must color current typing span via [data-char-status="current"] using var(--text-primary)',
    );
    assert.ok(
      !indexCss.match(/\.typing-char\[data-char-status="current"\]\s*\{[^}]*(border-bottom|caretPulse)/),
      '.typing-char[data-char-status="current"] must not apply .char-current border-bottom or caretPulse animation',
    );
    assert.ok(indexCss.includes('.char-current   { color: var(--text-primary); border-bottom: 2px solid var(--typing-caret); animation: caretPulse 1s ease-in-out infinite; }'));
    assert.ok(indexCss.includes('.char-correct   { color: var(--typing-correct); }'));
    assert.ok(indexCss.includes('.char-corrected { color: var(--typing-corrected, #EAB308); }'));
    assert.ok(indexCss.includes('.char-incorrect { color: var(--typing-incorrect);'));
    assert.ok(indexCss.includes('.char-untyped   { color: var(--typing-untyped); }'));

    // Split by [data-theme= blocks and verify every theme defines all required color variables
    const themeBlocks = indexCss.split(/(?=\[data-theme=")/).filter((b) => b.startsWith('[data-theme="'));
    assert.ok(themeBlocks.length >= 15, `Expected at least 15 theme blocks, found ${themeBlocks.length}`);
    for (const block of themeBlocks) {
      const match = /\[data-theme="([^"]+)"\]/.exec(block);
      const themeName = match ? match[1] : 'unknown';
      if (!block.includes('{')) continue; // combined selector line [data-theme="dark-theme"],
      for (const token of ['--text-primary', '--typing-correct', '--typing-incorrect', '--typing-untyped', '--typing-caret']) {
        assert.ok(block.includes(token), `Theme "${themeName}" must define ${token}`);
      }
    }
  });

  it('2. syncCharacterSpanElement & syncCharacterSpanRange eliminate inline style.color writes while preserving data-char-status', () => {
    function makeSpan() {
      let cls = 'char-untyped typing-char';
      let color = '';
      let status = 'untyped';
      const writes = { className: 0, styleColor: 0, charStatus: 0 };
      return {
        writes,
        get className() { return cls; },
        set className(v) { cls = String(v); writes.className += 1; },
        style: {
          get color() { return color; },
          set color(v) { color = String(v); writes.styleColor += 1; },
        },
        dataset: {
          get charStatus() { return status; },
          set charStatus(v) { status = String(v); writes.charStatus += 1; },
        },
      };
    }

    const target = 'abc';
    const spans = [makeSpan(), makeSpan(), makeSpan()];
    const corrected = new Set();

    // Forward typing 'a' -> span 0 correct, span 1 current
    syncCharacterSpanRange({
      spanRefs: spans,
      prevLen: 0,
      nextTyped: 'a',
      targetText: target,
      renderedLen: 3,
      isCompleted: false,
      correctedIndices: corrected,
    });
    assert.equal(spans[0].className, 'char-correct typing-char');
    assert.equal(spans[0].dataset.charStatus, 'correct');
    assert.equal(spans[1].dataset.charStatus, 'current');
    assert.equal(spans[0].writes.styleColor, 0, 'Completed char must perform 0 inline style.color writes');
    assert.equal(spans[1].writes.styleColor, 0, 'Active current char must perform 0 inline style.color writes');

    // Legacy inline style (e.g., LessonCharSpan initial span 0 mount) clears once safely when synced
    const legacySpan = makeSpan();
    legacySpan.style.color = 'var(--text-primary)';
    legacySpan.writes.styleColor = 0;
    syncCharacterSpanElement(legacySpan, 0, 'a', target, false, corrected, false);
    assert.equal(legacySpan.style.color, '');
    assert.equal(legacySpan.writes.styleColor, 1);

    // Total writes on clean normal advance ('a' -> 'ab'): 1 className + 2 data-char-status = 3 writes (0 styleColor)
    const beforeAdvance = spans[1].writes.className + spans[1].writes.charStatus + spans[2].writes.className + spans[2].writes.charStatus;
    syncCharacterSpanRange({
      spanRefs: spans,
      prevLen: 1,
      nextTyped: 'ab',
      targetText: target,
      renderedLen: 3,
      isCompleted: false,
      correctedIndices: corrected,
    });
    const afterAdvance = spans[1].writes.className + spans[1].writes.charStatus + spans[2].writes.className + spans[2].writes.charStatus;
    assert.equal(afterAdvance - beforeAdvance, 3, 'Advancing 1 char must perform only 3 attr writes (class on prev, status on prev + cur)');
    assert.equal(spans.reduce((s, el) => s + el.writes.styleColor, 0), 0);
  });
});

function createWorkstationSpanDomEnv({ fontsInitiallyLoaded = true } = {}) {
  const winListeners = new Map();
  const fontListeners = new Map();
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeChannels = [];
  const storage = new Map();
  let resolveFontsReady;
  const fontsReadyPromise = fontsInitiallyLoaded
    ? Promise.resolve()
    : new Promise((res) => { resolveFontsReady = res; });

  const layoutState = {
    fontScale: 1.0,
    fontSizeMode: 'normal',
    focusMode: false,
  };

  function getPxMetrics() {
    const basePx = layoutState.fontSizeMode === 'large'
      ? 30
      : layoutState.fontSizeMode === 'compact'
        ? 18
        : 24;
    const charWidth = (basePx * 0.52) * layoutState.fontScale;
    const lineHeight = Math.round(basePx * (layoutState.focusMode ? 2.2 : 1.625));
    const maxCharsPerLine = layoutState.focusMode ? 36 : 44;
    return { charWidth, lineHeight, maxCharsPerLine };
  }

  const stats = {
    styleColorWritesOnTypingSpans: 0,
    classWritesOnTypingSpans: 0,
    statusWritesOnTypingSpans: 0,
    untypedStatusWritesAfterMount: 0,
    hudTextWrites: 0,
    hudIdenticalWrites: 0,
    probeCallsDuringProbeFn: 0,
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
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        this._invalidateScrollTrackCache();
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
      this.listeners = new Map();
      this._className = '';
      this._value = '';
      this._selectionStart = 0;
      this._selectionEnd = 0;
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

      const el = this;
      this.classList = {
        add(...tokens) {
          const cur = new Set(String(el._className || '').split(/\s+/).filter(Boolean));
          for (const t of tokens) cur.add(t);
          el.className = [...cur].join(' ');
        },
        remove(...tokens) {
          const cur = new Set(String(el._className || '').split(/\s+/).filter(Boolean));
          for (const t of tokens) cur.delete(t);
          el.className = [...cur].join(' ');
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
          if (prop === 'color' && el.isConnected && el._isTypingSpan()) {
            stats.styleColorWritesOnTypingSpans += 1;
          }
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
          const next = String(value ?? '');
          el.attributes.set(attrKey, next);
          if (prop === 'charStatus' && el.isConnected && el._isTypingSpan()) {
            stats.statusWritesOnTypingSpans += 1;
            if (next === 'untyped') stats.untypedStatusWritesAfterMount += 1;
          }
          return true;
        },
      });
    }

    _isTypingSpan() {
      return this.tagName === 'SPAN' && String(this._className).includes('typing-char');
    }

    get options() { return this.childNodes.filter((c) => c.tagName === 'OPTION'); }
    get className() { return this._className; }
    set className(val) {
      const next = String(val ?? '');
      if (this._className !== next && this.isConnected && (next.includes('typing-char') || this._className.includes('typing-char'))) {
        stats.classWritesOnTypingSpans += 1;
      }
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
    }
    get innerHTML() { return ''; }
    set innerHTML(v) {
      this.childNodes = [];
      if (v) this.appendChild(new DomText(v));
      this._invalidateScrollTrackCache();
    }
    hasAttribute(k) {
      if (k === 'class') return Boolean(this._className);
      return this.attributes.has(String(k));
    }
    setAttribute(k, v) {
      const key = String(k);
      const str = String(v ?? '');
      if (key === 'class') {
        this.className = str;
        return;
      }
      this.attributes.set(key, str);
      if (key === 'id') this.id = str;
      if (key === 'data-char-status' && this.isConnected && this._isTypingSpan()) {
        stats.statusWritesOnTypingSpans += 1;
        if (str === 'untyped') stats.untypedStatusWritesAfterMount += 1;
      }
    }
    getAttribute(k) { return this.attributes.get(String(k)) ?? null; }
    removeAttribute(k) { this.attributes.delete(String(k)); }
    focus() { documentObj.activeElement = this; }
    blur() { if (documentObj.activeElement === this) documentObj.activeElement = documentObj.body; }
    setSelectionRange(s, e) { this._selectionStart = s; this._selectionEnd = e; }
    scrollTo() {}
    _computeCoords() {
      let track = this.parentNode;
      while (track && track.getAttribute?.('data-scroll-track') !== 'true') {
        track = track.parentNode;
      }
      if (!track) {
        return { left: 0, top: 0, width: 100, height: 39 };
      }
      const { charWidth, lineHeight, maxCharsPerLine } = getPxMetrics();
      if (!track._flatCharSpans) {
        const list = [];
        const walk = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 1) {
              if (String(c._className || '').includes('typing-char')) {
                list.push(c);
              }
              if (c.childNodes.length > 0) walk(c);
            }
          }
        };
        walk(track);
        track._flatCharSpans = list;
      }
      const idx = track._flatCharSpans.indexOf(this);
      if (idx === -1) return { left: 0, top: 0, width: 0, height: lineHeight };
      const row = Math.floor(idx / maxCharsPerLine);
      const col = idx % maxCharsPerLine;
      return { left: col * charWidth, top: row * lineHeight, width: charWidth, height: lineHeight };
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
      if (
        this.tagName === 'SPAN' &&
        this.getAttribute('data-no-transition') === 'true' &&
        this.getAttribute('data-testid') !== 'workstation-caret'
      ) {
        stats.hudTextWrites += 1;
        if (this.textContent === nextStr) stats.hudIdenticalWrites += 1;
      }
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
    }
  }

  const htmlEl = new DomElement('html');
  const headEl = new DomElement('head');
  const bodyEl = new DomElement('body');
  const rootEl = new DomElement('div');
  rootEl.setAttribute('id', 'root');
  bodyEl.appendChild(rootEl);
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const docBubbleListeners = new Map();
  const docCaptureListeners = new Map();

  const documentObj = {
    nodeType: 9,
    hidden: false,
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    defaultView: null,
    activeElement: bodyEl,
    fonts: {
      status: fontsInitiallyLoaded ? 'loaded' : 'loading',
      ready: fontsReadyPromise,
      addEventListener(type, fn) {
        if (!fontListeners.has(type)) fontListeners.set(type, new Set());
        fontListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { fontListeners.get(type)?.delete(fn); },
      emitLoadingDone(fontfaces) {
        for (const fn of [...(fontListeners.get('loadingdone') || [])]) fn({ fontfaces });
      },
      resolveReady() { if (resolveFontsReady) resolveFontsReady(); },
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
    getComputedStyle: () => ({ lineHeight: `${getPxMetrics().lineHeight}px`, fontSize: '20px' }),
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
    layoutState,
    stats,
    fontListeners,
    resetStats() {
      stats.styleColorWritesOnTypingSpans = 0;
      stats.classWritesOnTypingSpans = 0;
      stats.statusWritesOnTypingSpans = 0;
      stats.untypedStatusWritesAfterMount = 0;
      stats.hudTextWrites = 0;
      stats.hudIdenticalWrites = 0;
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
      globalThis.__WS63A1__ = {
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
        name: 'phase63a1-workstation-harness',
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

async function bootWorkstation63a1({ fontsInitiallyLoaded = true } = {}) {
  const code = await getWorkstationBundleCode();
  const dom = createWorkstationSpanDomEnv({ fontsInitiallyLoaded });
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

  async function flush(n = 3) {
    for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 12));
  }
  async function waitFor(pred, ms = 1500) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (pred()) return true;
      await new Promise((r) => setTimeout(r, 12));
    }
    return Boolean(pred());
  }

  try {
    vm.runInContext(code, ctx, { filename: 'phase63a1-ws-bundle.js' });
    sandbox.__WS63A1__.mount();

    const ready = await waitFor(() => Boolean(dom.documentObj.querySelector('[data-testid="workstation-typing-input"]')));
    assert.ok(ready, `Workstation must mount cleanly: ${errors.join(' | ')}`);
    await flush(3);
  } catch (err) {
    try { sandbox.__WS63A1__?.unmount(); } catch {}
    dom.cleanup();
    throw err;
  }

  function typeNativeValue(val) {
    const input = dom.documentObj.querySelector('[data-testid="workstation-typing-input"]');
    input.value = val;
    input.dispatchEvent(new dom.EventPolyfill('input', { bubbles: true, cancelable: false }));
  }

  return {
    dom,
    sandbox,
    errors,
    flush,
    waitFor,
    typeNativeValue,
    getSpans: () => dom.rootEl.querySelectorAll('.typing-char'),
    getTrack: () => dom.documentObj.querySelector('[data-scroll-track="true"]'),
    getCaret: () => dom.documentObj.querySelector('[data-testid="workstation-caret"]'),
    getSyncDiag: () => sandbox.__KEYFLOW_WORKSTATION_SYNC_DIAG__ || null,
    getFontDiag: () => sandbox.__KEYFLOW_WORKSTATION_FONT_DIAG__ || null,
    destroy() {
      sandbox.__WS63A1__.unmount();
      dom.cleanup();
    },
  };
}

describe('KEYFLOW Phase 6.3a1 — Real WorkstationPage Span, Scroll, Window, Reset, Completion & Font Contracts', () => {
  it('1. Initial mount, Key 1 startTime, scroll-line changes, errors, Backspace corrections, window expansion, completion & reset avoid full-track scans', async () => {
    const ws = await bootWorkstation63a1({ fontsInitiallyLoaded: true });
    try {
      const initialSpans = ws.getSpans();
      assert.ok(initialSpans.length >= INITIAL_TEXT_WINDOW, 'Initial progressive window mounts 600+ spans');

      // Initial character state: declarative data-char-status & zero inline style.color
      assert.equal(initialSpans[0].className, 'char-untyped typing-char');
      assert.equal(initialSpans[0].getAttribute('data-char-status'), 'current');
      assert.equal(initialSpans[0].style.color, '');
      assert.equal(initialSpans[1].getAttribute('data-char-status'), 'untyped');
      assert.equal(initialSpans[1].style.color, '');

      const mountDiag = { ...ws.getSyncDiag() };
      assert.equal(mountDiag.fullTrackSyncCount, 1, 'Initial mount performs exactly 1 syncFullTrackDom');
      assert.ok(mountDiag.fontProbeCount >= 1 && mountDiag.fontProbeCount <= 2, 'Initial mount + document.fonts.ready probes baseline at most twice');

      ws.dom.resetStats();

      // First keystroke (triggers setStartTime commit!)
      const passagePrefix = initialSpans.slice(0, INITIAL_TEXT_WINDOW).map((s) => s.textContent).join('');
      ws.typeNativeValue(passagePrefix[0]);
      await ws.flush(3);

      assert.equal(ws.getSpans()[0].className, 'char-correct typing-char');
      assert.equal(ws.getSpans()[0].getAttribute('data-char-status'), 'correct');
      assert.equal(ws.getSpans()[1].getAttribute('data-char-status'), 'current');
      assert.equal(ws.dom.stats.styleColorWritesOnTypingSpans, 0, 'Key 1 must perform 0 inline style.color writes');
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, 1, 'Key 1 startTime commit must NOT run full-track scan');
      assert.equal(ws.getSyncDiag().fontProbeCount, mountDiag.fontProbeCount, 'Key 1 startTime commit must NOT re-run font probe');

      // Consecutive chars + scroll-line transitions (maxCharsPerLine = 44; line 2 = idx 88, line 3 = idx 132 -> 2 scroll commits!)
      let buffer = passagePrefix[0];
      for (let i = 1; i < 140; i++) {
        buffer += passagePrefix[i];
        ws.typeNativeValue(buffer);
      }
      await ws.flush(3);
      assert.notEqual(ws.getTrack().style.transform, 'translate3d(0, -0px, 0)', 'Wrapped scroll must update track translate3d');
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, 1, 'Scroll-line commits must NOT trigger full-track scan');
      assert.equal(ws.getSyncDiag().fontProbeCount, mountDiag.fontProbeCount, 'Scroll-line commits must NOT trigger font probe');
      assert.equal(ws.dom.stats.styleColorWritesOnTypingSpans, 0, 'Typing across scroll lines performs 0 inline style.color writes');

      // Wrong key -> Backspace -> Corrected char -> yellow char-corrected
      const wrong = passagePrefix[140] === 'z' ? 'q' : 'z';
      ws.typeNativeValue(buffer + wrong);
      assert.equal(ws.getSpans()[140].className, 'char-incorrect typing-char');
      assert.equal(ws.getSpans()[140].getAttribute('data-char-status'), 'incorrect');

      ws.typeNativeValue(buffer); // Backspace
      assert.equal(ws.getSpans()[140].className, 'char-untyped typing-char');
      assert.equal(ws.getSpans()[140].getAttribute('data-char-status'), 'current');

      buffer += passagePrefix[140];
      ws.typeNativeValue(buffer);
      assert.equal(ws.getSpans()[140].className, 'char-corrected typing-char');
      assert.equal(ws.getSpans()[140].getAttribute('data-char-status'), 'corrected');

      // Advance past progressive window expansion boundary (600 - 220 = 380) cleanly
      for (let i = 141; i <= INITIAL_TEXT_WINDOW - WINDOW_EXPAND_BUFFER + 25; i++) {
        buffer += passagePrefix[i];
        ws.typeNativeValue(buffer);
      }
      await ws.flush(4);

      const expandedSpans = ws.getSpans();
      assert.ok(expandedSpans.length > initialSpans.length, 'Progressive window must expand beyond initial 600 chars');
      assert.equal(
        expandedSpans[initialSpans.length].getAttribute('data-char-status'),
        'untyped',
        'Newly mounted expanded-window spans must initialize data-char-status="untyped" declaratively',
      );
      assert.equal(expandedSpans[initialSpans.length].style.color, '');
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, 1, 'Window expansion must NOT trigger full-track scan');
      assert.equal(ws.getSyncDiag().fontProbeCount, mountDiag.fontProbeCount, 'Window expansion must NOT trigger font probe');
      assert.equal(ws.getSyncDiag().windowRangeSyncCount, 0, 'When typed < old window end, window expansion needs 0 imperative catch-up writes');
      assert.equal(ws.dom.stats.styleColorWritesOnTypingSpans, 0);

      // Reset clears all spans & bumps sync count once
      ws.sandbox.__WS_CTRL__.onResetTest();
      await ws.flush(3);
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, 2, 'Reset cleanly executes 1 full-track resync');
      const resetSpans = ws.getSpans();
      assert.equal(resetSpans[0].getAttribute('data-char-status'), 'current');
      assert.equal(resetSpans[1].getAttribute('data-char-status'), 'untyped');
      assert.equal(resetSpans[140].className, 'char-untyped typing-char');

      // Word completion + Retry
      ws.sandbox.__WS_CTRL__.setMode('words');
      ws.sandbox.__WS_CTRL__.setWordLimit(10);
      await ws.flush(3);
      const wordSpans = ws.getSpans();
      const wordsText = wordSpans.map((s) => s.textContent).join('');
      for (let i = 1; i <= wordsText.length; i++) {
        ws.typeNativeValue(wordsText.slice(0, i));
      }
      await ws.flush(3);
      assert.ok(ws.sandbox.__WS_RESULTS__?.results, 'Word sprint completes accurately');
      assert.equal(ws.sandbox.__WS_RESULTS__.results.accuracy, 100);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.destroy();
    }
  });

  it('2. Font swap, fontSize changes, and focusMode switching preserve exact Phase 6.2b caret geometry without redundant span rewrites', async () => {
    const ws = await bootWorkstation63a1({ fontsInitiallyLoaded: false });
    try {
      const spans = ws.getSpans();
      const sample = spans.slice(0, 6).map((s) => s.textContent).join('');
      ws.typeNativeValue(sample);
      await ws.flush(2);

      const beforeTransform = ws.getCaret().style.transform;
      ws.dom.resetStats();

      // Simulate JetBrains Mono swap mid-typing
      ws.dom.layoutState.fontScale = 1.4;
      ws.dom.documentObj.fonts.emitLoadingDone([{ family: '"JetBrains Mono"', weight: '400' }]);
      await ws.flush(2);

      assert.notEqual(ws.getCaret().style.transform, beforeTransform, 'Caret must resnap cleanly on font metric swap');
      assert.equal(ws.dom.stats.classWritesOnTypingSpans, 0, 'Font swap must rewrite 0 typing span classNames');
      assert.equal(ws.dom.stats.styleColorWritesOnTypingSpans, 0, 'Font swap must perform 0 inline style.color writes');

      // Font size change updates layout & caret while keeping typed buffer
      const fontLargePrevFull = ws.getSyncDiag().fullTrackSyncCount;
      const largeBeforeTransform = ws.getCaret().style.transform;
      ws.dom.layoutState.fontSizeMode = 'large';
      ws.sandbox.__WS_CTRL__.setFontSize('large');
      await ws.flush(3);
      assert.notEqual(ws.getCaret().style.transform, largeBeforeTransform, 'fontSize change updates caret geometry');
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, fontLargePrevFull + 1, 'fontSize change explicitly resyncs track');

      // Focus mode change also recalculates caret geometry & explicitly resyncs once
      const focusPrevFull = ws.getSyncDiag().fullTrackSyncCount;
      const focusBeforeTransform = ws.getCaret().style.transform;
      ws.dom.layoutState.focusMode = true;
      ws.sandbox.__WS_CTRL__.toggleFocusMode();
      await ws.flush(3);
      assert.notEqual(ws.getCaret().style.transform, focusBeforeTransform, 'focusMode toggle updates caret geometry');
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, focusPrevFull + 1, 'focusMode toggle explicitly resyncs track');

      assert.deepEqual(ws.errors, []);
      void probeTypingTrackFontMetrics;
    } finally {
      ws.destroy();
    }
  });

  it('3. Timed-mode timer expiry performs O(1) active-span cleanup without full-track rescan', async () => {
    const ws = await bootWorkstation63a1({ fontsInitiallyLoaded: true });
    try {
      ws.sandbox.__WS_CTRL__.setMode('timed');
      ws.sandbox.__WS_CTRL__.setTimeLimit(1);
      await ws.flush(3);

      const spans = ws.getSpans();
      const prefix = spans.slice(0, 4).map((s) => s.textContent).join('');
      const fullBefore = ws.getSyncDiag().fullTrackSyncCount;

      ws.typeNativeValue(prefix);
      await ws.flush(2);

      // Before expiry, active span[4] is current
      assert.equal(spans[4].getAttribute('data-char-status'), 'current');

      const completed = await ws.waitFor(() => Boolean(ws.sandbox.__WS_RESULTS__?.results), 1800);
      assert.ok(completed, '1-second timed test must complete via timer expiry');
      await ws.flush(2);

      assert.equal(
        ws.getSyncDiag().fullTrackSyncCount,
        fullBefore,
        'Timer expiry completion must not run full-track rescan',
      );
      assert.equal(ws.getSpans().length, 0, 'DedicatedResultsScreen unmounts typing track cleanly on completion');
      assert.equal(spans[4].isConnected, false, 'Previous typing spans are detached after results view mounts');

      // Retry remounts track cleanly with 1 resync & resets span 0 to current
      ws.sandbox.__WS_RESULTS__.onRestart();
      await ws.flush(3);
      const restartedSpans = ws.getSpans();
      assert.ok(restartedSpans.length >= 20, 'Retry remounts typing track');
      assert.equal(restartedSpans[0].getAttribute('data-char-status'), 'current');
      assert.equal(restartedSpans[4].getAttribute('data-char-status'), 'untyped');
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, fullBefore + 1, 'Retry remount performs 1 full-track resync');
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.destroy();
    }
  });

  it('4. Bulk native input crossing rendered window boundary restores caret geometry, active span, and scroll cleanly', async () => {
    const ws = await bootWorkstation63a1({ fontsInitiallyLoaded: true });
    try {
      const initialSpans = ws.getSpans();
      const prevRenderedLength = initialSpans.length;
      assert.ok(prevRenderedLength >= INITIAL_TEXT_WINDOW, 'Initial window mounts full initial slice');
      const mountDiag = { ...ws.getSyncDiag() };

      // Negative control: type char-by-char inside the initial window without crossing expansion trigger
      const beforeBoundary = Math.max(10, prevRenderedLength - WINDOW_EXPAND_BUFFER - 30);
      let prefix = '';
      for (let i = 0; i < beforeBoundary; i++) {
        prefix += initialSpans[i].textContent;
        ws.typeNativeValue(prefix);
      }
      await ws.flush(3);

      assert.equal(ws.getSpans().length, prevRenderedLength, 'Sequential typing before buffer keeps initial window size');
      assert.equal(ws.getSyncDiag().windowRangeSyncCount, 0, 'Ordinary pre-boundary typing never enters window catch-up branch');
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, 1, 'Ordinary pre-boundary typing avoids full-track scans');
      assert.equal(ws.getSyncDiag().fontProbeCount, mountDiag.fontProbeCount, 'Ordinary typing avoids extra font probes');
      assert.equal(ws.getCaret().style.display, 'block', 'Caret remains visible before jump');

      const scrollBeforeJump = ws.getTrack().style.transform;
      ws.dom.resetStats();

      // Bulk native input crosses prevRenderedLength before React commits the expanded window
      const jumpSpanCount = (prevRenderedLength - beforeBoundary) + 20;
      const bulkChunk = ' the quick brown fox jumps over lazy dogs and keyflow typing cadence '
        .repeat(Math.ceil(jumpSpanCount / 69) + 1)
        .slice(0, jumpSpanCount);
      const bulkValue = prefix + bulkChunk;
      assert.ok(bulkValue.length > prevRenderedLength, 'Bulk jump must exceed previous rendered window boundary');

      ws.typeNativeValue(bulkValue);

      // Immediately after synchronous handler (pre-commit): newly mounted active span does not exist yet so caret hides
      assert.equal(ws.getSpans().length, prevRenderedLength, 'Window has not committed synchronously inside input handler');
      assert.equal(ws.getCaret().style.display, 'none', 'Caret is hidden pre-commit when target index exceeds old window');

      // Flush React window commit and layout effects
      await ws.flush(4);

      const expandedSpans = ws.getSpans();
      assert.ok(expandedSpans.length > bulkValue.length, 'Expanded window must mount spans past the bulk target index');

      const postDiag = ws.getSyncDiag();
      assert.equal(postDiag.windowRangeSyncCount, 1, 'Catch-up branch must execute once when typed crosses prevRenderedLength');
      assert.equal(postDiag.fullTrackSyncCount, 1, 'Catch-up transition must NOT trigger full-track rescan');
      assert.equal(postDiag.fontProbeCount, mountDiag.fontProbeCount, 'Catch-up transition must NOT re-run font probe');
      assert.equal(ws.dom.stats.styleColorWritesOnTypingSpans, 0, 'Catch-up transition writes 0 inline style.color values');
      assert.equal(ws.dom.stats.hudIdenticalWrites, 0, 'Catch-up transition performs 0 redundant identical HUD writes');

      // Verify previously mounted & newly mounted spans up to typed boundary plus active current span
      for (let i = prevRenderedLength - 5; i < bulkValue.length; i++) {
        const isCorrect = bulkValue[i] === expandedSpans[i].textContent;
        assert.equal(
          expandedSpans[i].className,
          isCorrect ? 'char-correct typing-char' : 'char-incorrect typing-char',
          `Span ${i} must have accurate feedback class after catch-up sync`,
        );
        assert.equal(
          expandedSpans[i].getAttribute('data-char-status'),
          isCorrect ? 'correct' : 'incorrect',
          `Span ${i} must have accurate data-char-status after catch-up sync`,
        );
      }

      const activeIdx = bulkValue.length;
      const activeSpan = expandedSpans[activeIdx];
      assert.equal(activeSpan.className, 'char-untyped typing-char');
      assert.equal(activeSpan.getAttribute('data-char-status'), 'current');
      assert.equal(activeSpan.style.color, '');

      // Verify caret visibility and exact transform geometry matching newly mounted active span
      const caret = ws.getCaret();
      assert.equal(caret.style.display, 'block', 'Caret overlay must become visible again after catch-up commit');
      const expectedCaretTransform = `translate3d(${activeSpan.offsetLeft}px, ${activeSpan.offsetTop + activeSpan.offsetHeight - 2}px, 0)`;
      assert.equal(caret.style.transform, expectedCaretTransform, 'Caret transform must align with newly mounted active span');

      // Verify viewport scroll transform updated for the jumped line boundary
      const trackTransform = ws.getTrack().style.transform;
      assert.notEqual(trackTransform, scrollBeforeJump, 'Viewport track scroll must advance across line boundaries after jump');
      const lineHeight = Math.round(24 * 1.625);
      const activeRow = Math.round((activeSpan.offsetTop - expandedSpans[0].offsetTop) / lineHeight);
      const expectedScrollTop = Math.max(0, activeRow * lineHeight - lineHeight);
      assert.equal(trackTransform, `translate3d(0, -${expectedScrollTop}px, 0)`);

      // Verify HUD reflects bulk typed buffer cleanly (timed-mode live accuracy drops below 100% with 0 duplicate writes)
      let expectedCorrectCount = 0;
      for (let i = 0; i < bulkValue.length; i++) {
        if (bulkValue[i] === expandedSpans[i].textContent) expectedCorrectCount += 1;
      }
      const expectedAccPct = Math.round((expectedCorrectCount / bulkValue.length) * 100);
      assert.ok(expectedAccPct < 100, 'Bulk jump includes mismatched chars so accuracy changes from 100%');
      const hudNodes = ws.dom.rootEl
        .querySelectorAll('[data-no-transition="true"]')
        .filter((el) => el.getAttribute('data-testid') !== 'workstation-caret');
      assert.ok(
        hudNodes.some((el) => el.textContent === `${expectedAccPct}%`),
        `HUD accuracy must update to ${expectedAccPct}% for bulk buffer`,
      );
      assert.ok(ws.dom.stats.hudTextWrites >= 1, 'HUD updates on bulk typed buffer change');
      assert.equal(ws.dom.stats.hudIdenticalWrites, 0, 'Catch-up transition performs 0 redundant identical HUD writes');

      // Verify typing continues smoothly past the catch-up boundary
      const inputEl = ws.dom.documentObj.querySelector('[data-testid="workstation-typing-input"]');
      const nextChar = activeSpan.textContent;
      ws.typeNativeValue(bulkValue + nextChar);
      await ws.flush(2);

      assert.equal(inputEl.value.length, bulkValue.length + 1, 'Zero missing or duplicate characters on continuation');
      assert.equal(expandedSpans[activeIdx].className, 'char-correct typing-char');
      assert.equal(expandedSpans[activeIdx].getAttribute('data-char-status'), 'correct');
      assert.equal(expandedSpans[activeIdx + 1].getAttribute('data-char-status'), 'current');
      assert.equal(ws.getSyncDiag().windowRangeSyncCount, 1);
      assert.equal(ws.getSyncDiag().fullTrackSyncCount, 1);
      assert.deepEqual(ws.errors, []);
    } finally {
      ws.destroy();
    }
  });
});
