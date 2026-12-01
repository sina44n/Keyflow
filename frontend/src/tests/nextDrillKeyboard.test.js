/**
 * KEYFLOW — Next Drill Enter-Key Accessibility Regression Tests
 * ===============================================================
 * Verifies the real DedicatedResultsScreen React component handles Enter safely:
 *  1. Enter activates Next Drill when Results screen is visible (timed & words/passage).
 *  2. Clicking Next Drill continues to work identically.
 *  3. Enter inside input, textarea, select, or contenteditable does not activate Next Drill.
 *  4. Enter on another interactive element (Restart button, link, or open modal/dialog) ignores Next Drill.
 *  5. Focusing the Next Drill button itself avoids double-firing onNextTest.
 *  6. Repeated Enter keydown events (repeat: true / burst overlap) do not trigger multiple drills.
 *  7. IME composition and defaultPrevented and non-Enter keys are ignored.
 *  8. Modifier combinations (Ctrl, Alt, Meta, Shift + Enter) are ignored.
 *  9. Listener cleans up completely when Results screen unmounts (no cross-route activation/leaks).
 * 10. Subsequent drills activate cleanly after transition/remount or results update.
 */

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

function matchesSimpleSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  const tag = (el.tagName || '').toUpperCase();
  const s = selector.trim();
  if (s === 'input' || s === 'textarea' || s === 'select' || s === 'option' || s === 'button' || s === 'summary' || s === 'details') {
    return tag === s.toUpperCase();
  }
  if (s === 'a[href]') return tag === 'A' && el.hasAttribute('href');
  if (s === 'dialog[open]') return tag === 'DIALOG' && el.hasAttribute('open');
  if (s === '.modal-container') {
    const cls = el.getAttribute('class') || el.className || '';
    return cls.split(/\s+/).includes('modal-container');
  }
  if (s === '[contenteditable="true"]') return el.getAttribute('contenteditable') === 'true' || Boolean(el.isContentEditable);
  if (s === '[contenteditable=""]') return el.getAttribute('contenteditable') === '';
  const attrPair = s.match(/^\[([^=\]]+)="([^"]*)"\]$/);
  if (attrPair) return el.getAttribute(attrPair[1]) === attrPair[2];
  if (s === '[aria-haspopup][aria-expanded="true"]') {
    return el.hasAttribute('aria-haspopup') && el.getAttribute('aria-expanded') === 'true';
  }
  return false;
}

function matchesSelectorList(el, selectorList) {
  return selectorList.split(',').some((part) => matchesSimpleSelector(el, part));
}

function createDomEnvironment() {
  const winListeners = new Map();
  const docListeners = new Map();
  const storage = new Map();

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
    get textContent() {
      if (this.nodeType === 3) return this.nodeValue;
      return this.childNodes.map((c) => c.textContent || '').join('');
    }
    set textContent(v) {
      this.childNodes = v ? [document.createTextNode(String(v))] : [];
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
      this.isContentEditable = false;
      this.disabled = false;
    }
    get className() { return this.getAttribute('class') || ''; }
    set className(v) { this.setAttribute('class', String(v)); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    closest(selectorList) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelectorList(cur, selectorList)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    focus() {
      document.activeElement = this;
    }
    blur() {
      if (document.activeElement === this) document.activeElement = document.body;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      const chain = [];
      let cur = this;
      while (cur) {
        chain.push(cur);
        cur = cur.parentNode;
      }
      for (const node of chain) {
        if (evt.cancelBubble) break;
        evt.currentTarget = node;
        const set = node.listeners?.get(evt.type);
        if (set) {
          for (const fn of [...set]) fn(evt);
        }
      }
      return !evt.defaultPrevented;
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

  function findInTree(node, predicate) {
    if (!node) return null;
    if (predicate(node)) return node;
    for (const child of node.childNodes || []) {
      const found = findInTree(child, predicate);
      if (found) return found;
    }
    return null;
  }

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
    querySelector: (selectorList) => findInTree(docEl, (el) => matchesSelectorList(el, selectorList)),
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

  const activeTimeouts = new Set();
  const activeChannels = [];
  class TrackedMessageChannel extends MessageChannel {
    constructor() {
      super();
      activeChannels.push(this);
    }
  }
  class MockEvent {
    constructor(type) { this.type = type; }
  }
  const windowObj = {
    document,
    localStorage: {
      getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
      setItem: (k, v) => { storage.set(String(k), String(v)); },
      removeItem: (k) => { storage.delete(String(k)); },
      clear: () => { storage.clear(); },
    },
    navigator: { language: 'en-US', clipboard: { writeText: () => {} } },
    performance,
    console,
    Event: MockEvent,
    Node: DomNode,
    Element: DomElement,
    HTMLElement: DomElement,
    HTMLInputElement: DomElement,
    HTMLTextAreaElement: DomElement,
    HTMLSelectElement: DomElement,
    HTMLIFrameElement: class HTMLIFrameElement extends DomElement {},
    Document: Object,
    MessageChannel: TrackedMessageChannel,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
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
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => winListeners.get(t)?.delete(fn),
    dispatchEvent: (e) => {
      const set = winListeners.get(e?.type);
      if (set) for (const fn of [...set]) fn(e);
      return !e?.defaultPrevented;
    },
  };

  function makeEvent(type, opts = {}) {
    return {
      type,
      key: opts.key ?? '',
      code: opts.code ?? '',
      repeat: Boolean(opts.repeat),
      isComposing: Boolean(opts.isComposing),
      keyCode: opts.keyCode ?? 0,
      ctrlKey: Boolean(opts.ctrlKey),
      altKey: Boolean(opts.altKey),
      metaKey: Boolean(opts.metaKey),
      shiftKey: Boolean(opts.shiftKey),
      defaultPrevented: Boolean(opts.defaultPrevented),
      cancelBubble: false,
      target: opts.target ?? document.activeElement ?? bodyEl,
      currentTarget: null,
      nativeEvent: null,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.cancelBubble = true; },
    };
  }

  return {
    windowObj,
    document,
    rootEl,
    bodyEl,
    winListeners,
    activeTimeouts,
    findButtonByText: (text) =>
      findInTree(rootEl, (n) => n.nodeType === 1 && n.tagName === 'BUTTON' && n.textContent.includes(text)),
    makeEvent,
    cleanup: () => {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const ch of activeChannels) {
        try { ch.port1.close(); } catch {}
        try { ch.port2.close(); } catch {}
      }
      activeChannels.length = 0;
    },
  };
}

const ENTRY_SOURCE = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { DedicatedResultsScreen } from '${path.join(srcRoot, 'components/workstation/DedicatedResultsScreen.jsx').replace(/\\/g, '/')}';

let root = null;
globalThis.__MOUNT_RESULTS__ = (props) => {
  const el = document.getElementById('root');
  if (!root) root = createRoot(el);
  root.render(React.createElement(DedicatedResultsScreen, props));
};
globalThis.__UNMOUNT_RESULTS__ = () => {
  if (root) {
    root.unmount();
    root = null;
  }
};
`;

let cachedBundleCode = null;
async function createResultsHarness() {
  if (!cachedBundleCode) {
    const bundle = await rolldown({
      cwd: frontendRoot,
      input: 'virtual:entry.js',
      platform: 'browser',
      transform: { define: { 'process.env.NODE_ENV': '"production"' } },
      plugins: [
        {
          name: 'next-drill-test-resolver',
          resolveId(id, importer) {
            if (id === 'virtual:entry.js') return id;
            if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
            if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
            if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
            if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
            if (id === 'lucide-react') return 'virtual:lucide.js';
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
            if (id === 'virtual:lucide.js') {
              return `
                import React from 'react';
                const Icon = (props) => React.createElement('svg', props);
                export const RotateCcw = Icon;
                export const ArrowRight = Icon;
                export const Download = Icon;
                export const AlertCircle = Icon;
                export const Sparkles = Icon;
                export const Keyboard = Icon;
                export const BookOpen = Icon;
                export const Trophy = Icon;
                export const CheckCircle2 = Icon;
                export const Copy = Icon;
                export const Share2 = Icon;
              `;
            }
            return null;
          },
        },
      ],
    });
    const generated = await bundle.generate({ format: 'cjs' });
    await bundle.close();
    cachedBundleCode = generated.output[0].code;
  }

  const dom = createDomEnvironment();
  const sandbox = {
    ...dom.windowObj,
    module: { exports: {} },
    exports: {},
    require: () => { throw new Error('unexpected require in test VM'); },
    process,
    Buffer,
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInContext(cachedBundleCode, sandbox);

  const flush = () => new Promise((r) => setTimeout(r, 25));

  return {
    dom,
    mount: async (props) => {
      sandbox.__MOUNT_RESULTS__(props);
      await flush();
    },
    unmount: async () => {
      sandbox.__UNMOUNT_RESULTS__();
      await flush();
    },
    destroy: () => {
      sandbox.__UNMOUNT_RESULTS__();
      dom.cleanup();
    },
  };
}

function makeResults(overrides = {}) {
  return {
    sessionId: 'sess_1',
    netWpm: 72,
    grossWpm: 75,
    accuracy: 97,
    rawAccuracy: 97,
    consistency: 88,
    durationSeconds: 30,
    mode: 'timed',
    timeLimit: 30,
    wordLimit: 25,
    correctKeystrokes: 180,
    mistakes: 5,
    correctedMistakes: 3,
    remainingErrors: 2,
    backspaces: 3,
    timeline: [
      { second: 1, wpm: 70, rawWpm: 72, errors: 0 },
      { second: 2, wpm: 75, rawWpm: 76, errors: 1 },
    ],
    errorDetails: [],
    ...overrides,
  };
}

describe('Sub-phase B: Workstation Next Drill Enter-Key Accessibility', () => {
  it('1. Enter activates Next Drill when Results screen is visible (Timed and Words drills)', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults({ mode: 'timed', timeLimit: 30 }),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      const ev = h.dom.makeEvent('keydown', { key: 'Enter', code: 'Enter' });
      h.dom.windowObj.dispatchEvent(ev);
      assert.strictEqual(ev.defaultPrevented, true, 'Enter should prevent default when activating Next Drill');
      assert.strictEqual(nextCalls, 1, 'Enter should trigger onNextTest once on timed results');

      await h.mount({
        results: makeResults({ mode: 'words', wordLimit: 25 }),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      const ev2 = h.dom.makeEvent('keydown', { key: 'Enter', code: 'NumpadEnter' });
      h.dom.windowObj.dispatchEvent(ev2);
      assert.strictEqual(nextCalls, 2, 'Enter should trigger onNextTest cleanly for words sprint results');
    } finally {
      h.destroy();
    }
  });

  it('2. Clicking the Next Drill button works identically', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults(),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      const nextBtn = h.dom.findButtonByText('Next Drill');
      assert.ok(nextBtn, 'Next Drill button should render');
      nextBtn.dispatchEvent(h.dom.makeEvent('click', { target: nextBtn }));
      assert.strictEqual(nextCalls, 1, 'Clicking Next Drill should invoke onNextTest once');
    } finally {
      h.destroy();
    }
  });

  it('3. Enter does not activate Next Drill when input, textarea, select, or contenteditable is focused', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults(),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      for (const setupTarget of [
        () => h.dom.document.createElement('input'),
        () => h.dom.document.createElement('textarea'),
        () => h.dom.document.createElement('select'),
        () => {
          const d = h.dom.document.createElement('div');
          d.isContentEditable = true;
          d.setAttribute('contenteditable', 'true');
          return d;
        },
      ]) {
        const el = setupTarget();
        h.dom.bodyEl.appendChild(el);
        el.focus();
        const ev = h.dom.makeEvent('keydown', { key: 'Enter', target: el });
        h.dom.windowObj.dispatchEvent(ev);
        assert.strictEqual(ev.defaultPrevented, false);
        assert.strictEqual(nextCalls, 0);
        h.dom.bodyEl.removeChild(el);
        h.dom.document.activeElement = h.dom.bodyEl;
      }
    } finally {
      h.destroy();
    }
  });

  it('4. Enter does not activate Next Drill when another interactive element or modal is open', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults(),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      const restartBtn = h.dom.findButtonByText('Restart Test');
      restartBtn.focus();
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', target: restartBtn }));
      assert.strictEqual(nextCalls, 0, 'Focused Restart button must not trigger Next Drill');

      const link = h.dom.document.createElement('a');
      link.setAttribute('href', '/leaderboard');
      h.dom.bodyEl.appendChild(link);
      link.focus();
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', target: link }));
      assert.strictEqual(nextCalls, 0, 'Focused link must not trigger Next Drill');
      h.dom.bodyEl.removeChild(link);

      const modal = h.dom.document.createElement('div');
      modal.setAttribute('aria-modal', 'true');
      h.dom.bodyEl.appendChild(modal);
      h.dom.document.activeElement = h.dom.bodyEl;
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 0, 'Open aria-modal dialog must block Enter shortcut');
    } finally {
      h.destroy();
    }
  });

  it('5. Focusing Next Drill itself uses native button activation without double-firing', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults(),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      const nextBtn = h.dom.findButtonByText('Next Drill');
      nextBtn.focus();

      // Simulate browser behavior for focused <button>: keydown (Enter) followed by native click if not prevented
      const keyEv = h.dom.makeEvent('keydown', { key: 'Enter', target: nextBtn });
      h.dom.windowObj.dispatchEvent(keyEv);
      assert.strictEqual(keyEv.defaultPrevented, false, 'Handler must not swallow native Enter on focused Next Drill button');
      assert.strictEqual(nextCalls, 0, 'Window keydown alone must wait for native button click');

      nextBtn.dispatchEvent(h.dom.makeEvent('click', { target: nextBtn }));
      assert.strictEqual(nextCalls, 1, 'Native button activation must trigger Next Drill exactly once');
    } finally {
      h.destroy();
    }
  });

  it('6. Repeated Enter keydown events (held key repeat & burst overlap) do not trigger multiple drills', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults(),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      // Repeat events should always be ignored, and rapid duplicate Enter in same transition burst is locked
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: false }));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: true }));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: true }));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: false }));
      assert.strictEqual(nextCalls, 1, 'Holding or rapidly repeating Enter must trigger only one transition');
    } finally {
      h.destroy();
    }
  });

  it('7. Composition, defaultPrevented, and non-Enter keys are ignored', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults(),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', isComposing: true }));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', keyCode: 229 }));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', defaultPrevented: true }));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Space' }));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Tab' }));
      assert.strictEqual(nextCalls, 0);
    } finally {
      h.destroy();
    }
  });

  it('8. Modifier-key combinations with Enter are ignored', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults(),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
        onBackToWorkstation: () => {},
      });

      for (const mod of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) {
        h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', [mod]: true }));
      }
      assert.strictEqual(nextCalls, 0);
    } finally {
      h.destroy();
    }
  });

  it('9. Keyboard handling is inactive while loading, without onNextTest, and after unmount (no listener leak)', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;

      await h.mount({
        results: { isLoading: true },
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 0, 'Must not fire while loading results');
      assert.strictEqual(h.dom.winListeners.get('keydown')?.size || 0, 0, 'Expected zero listeners while loading');
      await h.unmount();

      await h.mount({
        results: makeResults({ sessionId: 'sess_no_cb' }),
        onRestart: () => {},
      });
      assert.strictEqual(h.dom.winListeners.get('keydown')?.size || 0, 0, 'Expected zero listeners when onNextTest is absent');
      await h.unmount();

      await h.mount({
        results: makeResults({ sessionId: 'sess_active' }),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });
      assert.strictEqual(h.dom.winListeners.get('keydown')?.size || 0, 1, 'Expected single window keydown listener while mounted');

      await h.unmount();
      assert.strictEqual(h.dom.winListeners.get('keydown')?.size || 0, 0, 'Expected zero window keydown listeners after unmount');

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 0, 'Enter after unmount must not activate Next Drill');
    } finally {
      h.destroy();
    }
  });

  it('10. A subsequent drill can still be activated after previous drill completes', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;

      // Cycle 1: Complete drill 1 -> Enter -> Unmount -> Complete drill 2 -> Enter
      await h.mount({
        results: makeResults({ sessionId: 'drill_1' }),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 1);

      await h.unmount();
      await h.mount({
        results: makeResults({ sessionId: 'drill_2' }),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 2);

      // Cycle 2: Non-unmounting callback where results object refreshes or lock releases after transition
      await h.mount({
        results: makeResults({ sessionId: 'drill_3' }),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 3);
    } finally {
      h.destroy();
    }
  });

  it('11. Second Enter after 150ms (and inline parent re-render) does not duplicate while same Results stay mounted', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      const stableResults = makeResults({ sessionId: 'delayed_transition_1' });

      await h.mount({
        results: stableResults,
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 1);

      // Simulate unrelated parent re-render passing a new inline onNextTest closure with the same results
      await h.mount({
        results: stableResults,
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });

      // Wait well past the old 150ms threshold while old Results remain mounted
      await new Promise((r) => setTimeout(r, 200));

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 1, 'Second deliberate Enter after 150ms must remain locked while old results stay mounted');

      const nextBtn = h.dom.findButtonByText('Next Drill');
      nextBtn.dispatchEvent(h.dom.makeEvent('click', { target: nextBtn }));
      assert.strictEqual(nextCalls, 1, 'Button click must also remain locked until genuine transition occurs');
    } finally {
      h.destroy();
    }
  });

  it('12. Multiple deliberate Enter presses during delayed transition fire once, then next drill unlocks cleanly', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      const drill1 = makeResults({ sessionId: 'delayed_1' });

      await h.mount({
        results: drill1,
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: false }));
      await new Promise((r) => setTimeout(r, 70));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: false }));
      await new Promise((r) => setTimeout(r, 110));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: false }));
      await new Promise((r) => setTimeout(r, 80));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: false }));

      assert.strictEqual(nextCalls, 1, 'Delayed transition (~260ms) must block all duplicate deliberate Enter presses');

      // Genuine transition completes -> next drill results arrive (or component remounts)
      const drill2 = makeResults({ sessionId: 'delayed_2' });
      await h.mount({
        results: drill2,
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter', repeat: false }));
      assert.strictEqual(nextCalls, 2, 'Subsequent drill must activate normally after genuine transition');
    } finally {
      h.destroy();
    }
  });

  it('13. Synchronous callback failure immediately unlocks so retry succeeds without lockout', async () => {
    const h = await createResultsHarness();
    try {
      let shouldFail = true;
      let successes = 0;

      await h.mount({
        results: makeResults({ sessionId: 'sync_fail' }),
        onRestart: () => {},
        onNextTest: () => {
          if (shouldFail) throw new Error('Simulated sync failure');
          successes += 1;
        },
      });

      assert.throws(() => {
        h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      }, /Simulated sync failure/);
      assert.strictEqual(successes, 0);
      assert.strictEqual(h.dom.activeTimeouts.size, 0, 'Sync failure must not leave recovery timers armed');

      shouldFail = false;
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(successes, 1, 'Retry Enter immediately after sync throw must succeed');
    } finally {
      h.destroy();
    }
  });

  it('14. Async callback stays locked across >150ms pending promise, unlocks on rejection, and transitions cleanly on retry', async () => {
    const h = await createResultsHarness();
    try {
      let attempts = 0;
      let shouldReject = true;
      let resolveSecond = null;

      await h.mount({
        results: makeResults({ sessionId: 'async_case' }),
        onRestart: () => {},
        onNextTest: () => {
          attempts += 1;
          if (shouldReject) {
            return new Promise((_res, rej) => {
              setTimeout(() => rej(new Error('Simulated async failure')), 180);
            });
          }
          return new Promise((res) => {
            resolveSecond = res;
          });
        },
      });

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(attempts, 1);

      // Even past 150ms while promise is still pending, duplicate Enter must be ignored
      await new Promise((r) => setTimeout(r, 160));
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(attempts, 1, 'Pending async promise past 150ms must stay locked');

      // Wait for rejection at 180ms + microtask settle
      await new Promise((r) => setTimeout(r, 60));
      assert.strictEqual(h.dom.activeTimeouts.size, 0, 'Rejected async callback must leave zero lingering timers');

      // Retry after failure must succeed and hold lock again while new promise is pending
      shouldReject = false;
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(attempts, 2, 'Retry after async rejection must unlock and invoke callback');

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(attempts, 2, 'Retry in progress must still prevent duplicates');

      resolveSecond?.();
      await h.mount({
        results: makeResults({ sessionId: 'async_next_drill' }),
        onRestart: () => {},
        onNextTest: () => { attempts += 1; },
      });
      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(attempts, 3, 'Post-transition subsequent drill must activate cleanly');
    } finally {
      h.destroy();
    }
  });

  it('15. Unmount cleans up listeners and recovery timers with zero leaks', async () => {
    const h = await createResultsHarness();
    try {
      let nextCalls = 0;
      await h.mount({
        results: makeResults({ sessionId: 'cleanup_check' }),
        onRestart: () => {},
        onNextTest: () => { nextCalls += 1; },
      });

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 1);
      assert.strictEqual(h.dom.winListeners.get('keydown')?.size || 0, 1);

      await h.unmount();
      assert.strictEqual(h.dom.winListeners.get('keydown')?.size || 0, 0, 'Unmount must remove window keydown listener');
      assert.strictEqual(h.dom.activeTimeouts.size, 0, 'Unmount must clear any pending failsafe recovery timer');

      h.dom.windowObj.dispatchEvent(h.dom.makeEvent('keydown', { key: 'Enter' }));
      assert.strictEqual(nextCalls, 1, 'Enter after unmount must never fire stale callback');
    } finally {
      h.destroy();
    }
  });
});
