import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

import {
  doesFontEventAffectMonospaceTrack,
  probeTypingTrackFontMetrics,
  readSpanGeometryMetrics,
  subscribeToFontLayoutChanges,
} from '../utils/workstationFontSync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');

describe('KEYFLOW Phase 6.2b — Non-Blocking Font Loading & Pure Font Sync Contracts', () => {
  it('1. index.html loads Google Fonts non-blockingly without duplicate preload hints or inline handlers', () => {
    const indexHtml = fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf-8');
    assert.ok(indexHtml.includes('Plus+Jakarta+Sans'), 'Must preserve Plus Jakarta Sans font family');
    assert.ok(indexHtml.includes('JetBrains+Mono:wght@400;500;600;700'), 'Must preserve JetBrains Mono weights');
    assert.ok(indexHtml.includes('id="keyflow-google-fonts"'), 'Must identify non-blocking font stylesheet link');
    assert.ok(indexHtml.includes('media="print"'), 'Google Fonts stylesheet must start non-render-blocking via media="print"');
    assert.ok(indexHtml.includes('<noscript>'), 'Must provide noscript fallback for no-JS environments');
    assert.ok(!indexHtml.includes('rel="preload"'), 'Must avoid unnecessary font stylesheet preload hints');
    assert.ok(!/onload\s*=/.test(indexHtml), 'Must avoid inline onload attribute handlers for CSP cleanliness');
  });

  it('2. doesFontEventAffectMonospaceTrack filters out sans-only updates while keeping monospace and generic events', () => {
    assert.equal(
      doesFontEventAffectMonospaceTrack({ fontfaces: [{ family: '"Plus Jakarta Sans"', weight: '600' }] }),
      false,
    );
    assert.equal(
      doesFontEventAffectMonospaceTrack({ fontfaces: [{ family: '"JetBrains Mono"', weight: '400' }] }),
      true,
    );
    assert.equal(
      doesFontEventAffectMonospaceTrack({
        fontfaces: [{ family: 'Plus Jakarta Sans' }, { family: 'JetBrains Mono' }],
      }),
      true,
    );
    assert.equal(doesFontEventAffectMonospaceTrack({ fontfaces: [] }), true);
    assert.equal(doesFontEventAffectMonospaceTrack(undefined), true);
  });

  it('3. probeTypingTrackFontMetrics catches sub-pixel swaps while staying invariant to typing progress', () => {
    let charWidth = 10.1;
    let lineHeightPx = 39;

    function makeSpan(idx) {
      return {
        isConnected: true,
        get offsetWidth() { return Math.round(charWidth); },
        get offsetHeight() { return lineHeightPx; },
        get offsetLeft() { return Math.round(idx * charWidth); },
        get offsetTop() { return 0; },
        getBoundingClientRect() {
          return {
            width: charWidth,
            height: lineHeightPx,
            left: idx * charWidth,
            top: 0,
          };
        },
      };
    }

    const spans = Array.from({ length: 40 }, (_, i) => makeSpan(i));
    const viewport = { tagName: 'DIV' };
    const win = { getComputedStyle: () => ({ lineHeight: `${lineHeightPx}px` }) };

    const sigBefore = probeTypingTrackFontMetrics({
      viewportEl: viewport,
      spanRefs: spans,
      renderedLength: 40,
      win,
    });
    const sigSame = probeTypingTrackFontMetrics({
      viewportEl: viewport,
      spanRefs: spans,
      renderedLength: 40,
      win,
    });
    assert.equal(sigBefore, sigSame);

    // Sub-pixel change (10.1 -> 10.35 leaves offsetWidth rounded at 10px, but shifts line positions)
    charWidth = 10.35;
    const sigSubpixelSwap = probeTypingTrackFontMetrics({
      viewportEl: viewport,
      spanRefs: spans,
      renderedLength: 40,
      win,
    });
    assert.notEqual(sigBefore, sigSubpixelSwap);

    // Null-safety when disconnected or empty
    assert.equal(readSpanGeometryMetrics(null), null);
    assert.equal(readSpanGeometryMetrics({ isConnected: false }), null);
    assert.equal(probeTypingTrackFontMetrics({ viewportEl: null, spanRefs: spans, renderedLength: 40 }), null);
  });

  it('4. subscribeToFontLayoutChanges cleans up ready/loadingdone listeners on unmount', async () => {
    let resolveReady;
    const readyPromise = new Promise((res) => { resolveReady = res; });
    const listeners = new Map();
    const fontSet = {
      ready: readyPromise,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
    };

    const calls = [];
    const unsubscribe = subscribeToFontLayoutChanges({
      fontSet,
      onFontsUpdated: (reason) => calls.push(reason),
    });

    assert.equal(listeners.get('loadingdone')?.size, 1);
    for (const fn of listeners.get('loadingdone')) {
      fn({ fontfaces: [{ family: 'Plus Jakarta Sans' }] });
      fn({ fontfaces: [{ family: 'JetBrains Mono' }] });
    }
    assert.deepEqual(calls, ['loadingdone']);

    // Simulate unmount BEFORE fonts.ready resolves
    unsubscribe();
    assert.equal(listeners.get('loadingdone')?.size, 0);

    resolveReady();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(calls, ['loadingdone']);
  });
});

function createWorkstationDomEnvironment() {
  const storage = new Map();
  const winListeners = new Map();
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeChannels = [];
  const fontListeners = new Map();

  let resolveFontsReady;
  let fontsReadyPromise = new Promise((res) => { resolveFontsReady = res; });

  const layoutState = {
    fontScale: 1.0, // 1.0 fallback monospace -> 1.4 JetBrains Mono swap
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
      this.dataset = {};
      this.listeners = new Map();
      this._className = '';
      this.id = '';
      this._value = '';
      this._selectionStart = 0;
      this._selectionEnd = 0;
      this.multiple = false;
      this.selectedIndex = 0;
      this.selected = false;
      this.classWriteCount = 0;
      this.styleColorWriteCount = 0;
    }
    get options() {
      return this.childNodes.filter((c) => c.tagName === 'OPTION');
    }
    set className(val) {
      this._className = String(val || '');
      this.classWriteCount += 1;
      this.attributes.set('class', this._className);
    }
    get className() { return this._className; }
    set value(v) {
      this._value = String(v ?? '');
      this._selectionStart = this._value.length;
      this._selectionEnd = this._value.length;
    }
    get value() { return this._value; }
    setAttribute(k, v) {
      const str = String(v);
      this.attributes.set(k, str);
      if (k === 'id') this.id = str;
      if (k === 'class') this._className = str;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    focus() { documentObj.activeElement = this; }
    setSelectionRange(s, e) { this._selectionStart = s; this._selectionEnd = e; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    _computeSpanCoords() {
      const track = this.parentNode;
      if (!track || !track.attributes || track.attributes.get('data-scroll-track') !== 'true') {
        return { left: 0, top: 0, width: 100, height: 40 };
      }
      const { charWidth, lineHeight, maxCharsPerLine } = getPxMetrics();
      const charSpans = track.childNodes.filter((n) => n.nodeType === 1 && String(n.className || '').includes('typing-char'));
      const idx = charSpans.indexOf(this);
      if (idx === -1) return { left: 0, top: 0, width: 0, height: lineHeight };
      const row = Math.floor(idx / maxCharsPerLine);
      const col = idx % maxCharsPerLine;
      return {
        left: col * charWidth,
        top: row * lineHeight,
        width: charWidth,
        height: lineHeight,
      };
    }
    get offsetLeft() { return Math.round(this._computeSpanCoords().left); }
    get offsetTop() { return Math.round(this._computeSpanCoords().top); }
    get offsetWidth() { return Math.round(this._computeSpanCoords().width); }
    get offsetHeight() { return Math.round(this._computeSpanCoords().height); }
    getBoundingClientRect() {
      const c = this._computeSpanCoords();
      return {
        left: c.left,
        top: c.top,
        width: c.width,
        height: c.height,
        right: c.left + c.width,
        bottom: c.top + c.height,
      };
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.childNodes) {
          if (c.nodeType === 1) {
            if (sel === '.typing-char' && String(c.className || '').includes('typing-char')) {
              out.push(c);
            }
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return findBySelector(this, sel);
    }
    get innerText() { return this.childNodes.map((c) => c.innerText ?? c.nodeValue ?? '').join(' '); }
    set textContent(v) { this.childNodes = v ? [new DomText(String(v))] : []; }
    get textContent() { return this.childNodes.map((c) => c.textContent ?? c.nodeValue ?? '').join(''); }
  }

  function matchesSelector(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    if (sel.startsWith('.')) return String(el.className || '').includes(sel.slice(1));
    const attrMatch = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
    if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
    return el.tagName === sel.toUpperCase();
  }

  function findBySelector(root, sel) {
    for (const c of root.childNodes) {
      if (c.nodeType === 1) {
        if (matchesSelector(c, sel)) return c;
        const found = findBySelector(c, sel);
        if (found) return found;
      }
    }
    return null;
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

  const fontSetObj = {
    status: 'loading',
    get ready() { return fontsReadyPromise; },
    addEventListener(type, fn) {
      if (!fontListeners.has(type)) fontListeners.set(type, new Set());
      fontListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      fontListeners.get(type)?.delete(fn);
    },
    emitLoadingDone(fontfaces = [{ family: 'JetBrains Mono', weight: '400', status: 'loaded' }]) {
      for (const fn of [...(fontListeners.get('loadingdone') || [])]) {
        fn({ fontfaces });
      }
    },
    resolveReady() {
      this.status = 'loaded';
      resolveFontsReady();
    },
    resetReady() {
      this.status = 'loading';
      fontsReadyPromise = new Promise((res) => { resolveFontsReady = res; });
    },
    listenerCount(type = 'loadingdone') {
      return fontListeners.get(type)?.size || 0;
    },
  };

  const documentObj = {
    nodeType: 9,
    documentElement: htmlEl,
    body: bodyEl,
    head: headEl,
    defaultView: null,
    activeElement: bodyEl,
    fonts: fontSetObj,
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
    querySelector: (sel) => findBySelector(rootEl, sel),
    querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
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

  const windowObj = {
    document: documentObj,
    location: {
      origin: 'http://localhost:5173',
      hostname: 'localhost',
      href: 'http://localhost:5173/workstation?dev_preview=true',
      pathname: '/workstation',
      search: '?dev_preview=true',
      hash: '',
    },
    navigator: { userAgent: 'node-test' },
    CustomEvent: CustomEventPolyfill,
    Event: CustomEventPolyfill,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    getComputedStyle: () => {
      const { lineHeight } = getPxMetrics();
      return { lineHeight: `${lineHeight}px` };
    },
    ResizeObserver: class MockResizeObserver {
      observe() {}
      disconnect() {}
    },
    scrollTo: () => {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); },
      clear: () => storage.clear(),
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
  function managedSetInterval(fn, ms, ...args) {
    const id = setInterval(fn, ms, ...args);
    activeIntervals.add(id);
    return id;
  }
  function managedClearInterval(id) {
    activeIntervals.delete(id);
    clearInterval(id);
  }

  return {
    windowObj,
    documentObj,
    rootEl,
    DomNode,
    DomElement,
    TrackedMessageChannel,
    fontSetObj,
    layoutState,
    storage,
    managedSetTimeout,
    managedClearTimeout,
    managedSetInterval,
    managedClearInterval,
    cleanup() {
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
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

let cachedWorkstationBundle = null;
async function buildWorkstationHarnessBundle() {
  if (cachedWorkstationBundle) return cachedWorkstationBundle;

  const STUBS = {
    router: `
      export function useNavigate() { return () => {}; }
      export function useLocation() { return { pathname: '/workstation', search: '?dev_preview=true' }; }
    `,
    lucide: `
      import React from 'react';
      const Icon = () => React.createElement('span', null);
      export const RotateCcw = Icon;
      export const Gauge = Icon;
      export const Target = Icon;
      export const Clock = Icon;
      export const ArrowRight = Icon;
      export const BookOpen = Icon;
      export const Trophy = Icon;
      export const Eye = Icon;
      export const Minimize2 = Icon;
      export const Flag = Icon;
      export const AlertCircle = Icon;
      export const User = Icon;
      export const Pause = Icon;
      export const Play = Icon;
    `,
    commonButton: `
      import React from 'react';
      export function Button({ children, onClick, ...rest }) {
        return React.createElement('button', { onClick, ...rest }, children);
      }
    `,
    keyboardGuide: `export const KeyboardGuide = () => null;`,
    handGuide: `export const HandGuide = () => null;`,
    hand3dGuide: `export const Hand3DGuide = () => null;`,
    capsLock: `export const CapsLockNotification = () => null;`,
    lessonProgress: `
      export const getGuidePreferences = () => ({ keyboardGuide: false, handGuide: false, showKeyHints: true });
      export const saveGuidePreferences = () => {};
    `,
    soundContext: `
      export function useKeyboardSound() {
        return {
          playClick: () => {},
          playKeyClick: () => {},
          playErrorSound: () => {},
          soundEnabled: false,
        };
      }
    `,
    i18nContext: `
      export function useI18n() {
        return { t: (_k, f) => f || _k, language: 'en' };
      }
    `,
    apiStub: `
      export const practiceAPI = {
        getHistory: async () => ({ data: [] }),
        recordSession: async () => ({ data: {} }),
        getCustomPassages: async () => ({ data: [] }),
      };
      export const profileAPI = { updatePreferences: async () => ({ data: {} }) };
      export const competitionAPI = { list: async () => ({ data: [] }), my: async () => ({ data: [] }) };
    `,
    authContext: `
      export function useAuth() {
        return { user: null, isAuthenticated: false, isClerkConfigured: true };
      }
    `,
    platformConfig: `
      export function usePlatformConfig() {
        return { config: { arcade_enabled: true, academy_enabled: true, leaderboard_enabled: true } };
      }
    `,
    telemetryStorage: `
      export const recordTelemetrySession = () => {};
    `,
    textUtilities: `
      export const generateCustomTypingPrompt = () => 'custom typing text sample';
    `,
    touchTypingMap: `
      export const getAuthoritativeFingerForChar = () => null;
    `,
    universalFocus: `
      export function useUniversalTypingFocus() {}
    `,
    toolbar: `
      import React from 'react';
      export function WorkstationToolbar({ fontSize, setFontSize, focusMode, toggleFocusMode }) {
        globalThis.__WORKSTATION_CONTROLS__ = { fontSize, setFontSize, focusMode, toggleFocusMode };
        return React.createElement('div', { 'data-testid': 'workstation-toolbar' },
          React.createElement('button', {
            type: 'button',
            'data-testid': 'toggle-fontsize',
            onClick: () => setFontSize(fontSize === 'normal' ? 'large' : fontSize === 'large' ? 'compact' : 'normal'),
          }, fontSize),
          React.createElement('button', {
            type: 'button',
            'data-testid': 'toggle-focusmode',
            onClick: () => toggleFocusMode(),
          }, String(focusMode))
        );
      }
    `,
    customStudio: `export function CustomTypingStudio() { return null; }`,
    savedTextsModal: `export function SavedTextsModal() { return null; }`,
    historyModal: `export function PracticeHistoryModal() { return null; }`,
    shortcutsModal: `export function ShortcutsModal() { return null; }`,
    competitionModal: `export function CompetitionModal() { return null; }`,
    workstationModalNull: `export default function NullStub() { return null; } export const CompetitionResultsModal = NullStub; export const WorkstationPausedOverlay = NullStub; export const WorkstationResultsCard = NullStub; export const SoundSystemModal = NullStub; export const DedicatedResultsScreen = NullStub; export const StickmanLoader = NullStub; export const calculateConsistency = () => 100;`,
    sessionTracker: `
      export function initSessionTracker() { return {}; }
    `,
  };

  const ENTRY = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { WorkstationPage } from '${path.join(srcRoot, 'pages/WorkstationPage.jsx').replace(/\\/g, '/')}';

    let root = null;
    globalThis.__WS_HARNESS__ = {
      React,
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
    'virtual:keyboardGuide.js': STUBS.keyboardGuide,
    'virtual:handGuide.js': STUBS.handGuide,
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
    'virtual:touchTypingMap.js': STUBS.touchTypingMap,
    'virtual:universalFocus.js': STUBS.universalFocus,
    'virtual:toolbar.js': STUBS.toolbar,
    'virtual:customStudio.js': STUBS.customStudio,
    'virtual:savedTextsModal.js': STUBS.savedTextsModal,
    'virtual:historyModal.js': STUBS.historyModal,
    'virtual:shortcutsModal.js': STUBS.shortcutsModal,
    'virtual:competitionModal.js': STUBS.competitionModal,
    'virtual:modalNull.js': STUBS.workstationModalNull,
    'virtual:empty_css.js': 'export default "";',
  };

  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"', 'import.meta': '{}' } },
    plugins: [
      {
        name: 'phase62b-workstation-harness',
        resolveId(id, importer) {
          if (id in virtualModules) return id;
          if (id === 'react-router-dom') return 'virtual:router.js';
          if (id === 'lucide-react') return 'virtual:lucide.js';
          if (id.endsWith('.css')) return 'virtual:empty_css.js';
          if (id.endsWith('/Button')) return 'virtual:commonButton.js';
          if (id.endsWith('KeyboardGuide')) return 'virtual:keyboardGuide.js';
          if (id.endsWith('HandGuide')) return 'virtual:handGuide.js';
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
          if (id.endsWith('touchTypingMap')) return 'virtual:touchTypingMap.js';
          if (id.endsWith('useUniversalTypingFocus')) return 'virtual:universalFocus.js';
          if (id.endsWith('WorkstationToolbar')) return 'virtual:toolbar.js';
          if (id.endsWith('CustomTypingStudio')) return 'virtual:customStudio.js';
          if (id.endsWith('SavedTextsModal')) return 'virtual:savedTextsModal.js';
          if (id.endsWith('PracticeHistoryModal')) return 'virtual:historyModal.js';
          if (id.endsWith('ShortcutsModal')) return 'virtual:shortcutsModal.js';
          if (id.endsWith('CompetitionModal')) return 'virtual:competitionModal.js';
          if (id.endsWith('SoundSystemModal') || id.endsWith('TelemetryProfileModal') || id.endsWith('DedicatedResultsScreen') || id.endsWith('StickmanLoader') || id.includes('/components/workstation/')) return 'virtual:modalNull.js';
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
        load(id) {
          if (id in virtualModules) return virtualModules[id];
          return null;
        },
      },
    ],
  });

  const out = await bundle.generate({ format: 'iife', codeSplitting: false });
  cachedWorkstationBundle = out.output[0].code;
  return cachedWorkstationBundle;
}

async function bootWorkstationInVm({
  fontsInitiallyLoaded = false,
  strictMode = false,
} = {}) {
  const code = await buildWorkstationHarnessBundle();
  const dom = createWorkstationDomEnvironment();
  if (fontsInitiallyLoaded) {
    dom.layoutState.fontScale = 1.4;
    dom.fontSetObj.resolveReady();
  }

  const errors = [];
  const sandbox = {
    ...dom.windowObj,
    window: null,
    self: null,
    globalThis: null,
    console: {
      log: () => {},
      warn: () => {},
      error: (...a) => errors.push(a.map((x) => x?.stack || String(x)).join(' ')),
    },
    setTimeout: dom.managedSetTimeout,
    clearTimeout: dom.managedClearTimeout,
    setInterval: dom.managedSetInterval,
    clearInterval: dom.managedClearInterval,
    queueMicrotask,
    MessageChannel: dom.TrackedMessageChannel,
    requestAnimationFrame: (fn) => dom.managedSetTimeout(() => fn(performance.now()), 8),
    cancelAnimationFrame: (id) => dom.managedClearTimeout(id),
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
    HTMLIFrameElement: class HTMLIFrameElement extends dom.DomElement {},
    TextEncoder,
    TextDecoder,
  };
  const context = vm.createContext(sandbox);
  sandbox.window = context;
  sandbox.self = context;
  sandbox.globalThis = context;
  dom.documentObj.defaultView = context;
  vm.runInContext(code, context, { filename: 'phase62b-workstation-harness.js' });

  sandbox.__WS_HARNESS__.mount({ strictMode });

  async function waitFor(predicate, timeoutMs = 1500) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return Boolean(predicate());
  }

  async function flush(ticks = 6) {
    for (let i = 0; i < ticks; i++) {
      await new Promise((r) => setTimeout(r, 12));
    }
  }

  const ready = await waitFor(() => Boolean(dom.documentObj.querySelector('[data-testid="workstation-caret"]')), 600);
  if (!ready) {
    try { sandbox.__WS_HARNESS__.unmount(); } catch {}
    dom.cleanup();
    throw new Error(`Workstation failed to mount caret. Console errors: ${errors.join(' | ') || 'none'}; root: ${dom.rootEl.innerText}`);
  }

  function simulateTyping(nextText) {
    const input = dom.documentObj.querySelector('[data-testid="workstation-typing-input"]');
    assert.ok(input, 'Typing input element must exist');
    const reactPropsKey = Object.keys(input).find((k) => k.startsWith('__reactProps$'));
    assert.ok(reactPropsKey, 'React input props must exist');
    input.value = nextText;
    input[reactPropsKey].onChange({
      target: input,
      currentTarget: input,
      preventDefault() {},
    });
  }

  return {
    sandbox,
    dom,
    errors,
    waitFor,
    flush,
    simulateTyping,
    getCaretEl: () => dom.documentObj.querySelector('[data-testid="workstation-caret"]'),
    getInputEl: () => dom.documentObj.querySelector('[data-testid="workstation-typing-input"]'),
    getFontDiag: () => sandbox.__KEYFLOW_WORKSTATION_FONT_DIAG__ || null,
    getCharSpans: () => dom.rootEl.querySelectorAll('.typing-char'),
    unmount() {
      sandbox.__WS_HARNESS__.unmount();
    },
    destroy() {
      sandbox.__WS_HARNESS__.unmount();
      dom.cleanup();
    },
  };
}

describe('KEYFLOW Phase 6.2b — Real WorkstationPage Font Swap & Geometry Synchronization', () => {
  it('1. Re-syncs caret coordinates when loadingdone/ready fires while typing mid-session, preserving input & progress without full-track rewrites', async () => {
    const ws = await bootWorkstationInVm({ fontsInitiallyLoaded: false });
    try {
      const spans = ws.getCharSpans();
      assert.ok(spans.length > 50, 'Workstation passage spans should be mounted');

      const firstChar = spans[0].textContent;
      const sampleText = spans.slice(0, 6).map((s) => s.textContent).join('');
      assert.equal(sampleText.length, 6);

      // Simulate active typing BEFORE JetBrains Mono finishes loading
      ws.simulateTyping(sampleText);
      await ws.flush();

      const caret = ws.getCaretEl();
      const input = ws.getInputEl();
      assert.equal(input.value, sampleText);
      const transformBeforeSwap = caret.style.transform;
      const widthBeforeSwap = caret.style.width;
      assert.match(transformBeforeSwap, /translate3d\(75px,/); // 6 * 12.48px = 74.88 -> 75px

      // Reset per-span classWriteCount counters AFTER initial typing to prove font swap avoids full-track DOM sync
      for (const s of spans) s.classWriteCount = 0;

      // Simulate JetBrains Mono finishing download and swapping font metrics (1.4x scale)
      ws.dom.layoutState.fontScale = 1.4;
      ws.dom.fontSetObj.emitLoadingDone([{ family: '"JetBrains Mono"', weight: '400', status: 'loaded' }]);
      await ws.flush();

      const transformAfterSwap = caret.style.transform;
      const widthAfterSwap = caret.style.width;
      assert.notEqual(transformAfterSwap, transformBeforeSwap, 'Caret horizontal transform must snap to updated JetBrains Mono position');
      assert.match(transformAfterSwap, /translate3d\(105px,/); // 6 * (24 * 0.52 * 1.4) = 104.832 -> 105px
      assert.notEqual(widthAfterSwap, widthBeforeSwap, 'Caret width must update cleanly to match JetBrains Mono character width');

      // Typing buffer and active caret character remain completely intact
      assert.equal(input.value, sampleText);
      assert.ok(firstChar && spans[6].textContent.length === 1);

      // Full-track DOM class synchronization must NOT have run on unchanged span statuses
      const totalSpanClassWrites = spans.reduce((acc, s) => acc + s.classWriteCount, 0);
      assert.equal(totalSpanClassWrites, 0, 'Font swap must sync caret/scroll without rewriting className across all spans');

      const diag = ws.getFontDiag();
      assert.equal(diag.invalidationCount, 1);
      assert.equal(diag.lastReason, 'loadingdone');

      // Duplicate loadingdone or fonts.ready resolving with identical metrics must NOT re-invalidate
      ws.dom.fontSetObj.emitLoadingDone([{ family: '"JetBrains Mono"', weight: '400', status: 'loaded' }]);
      ws.dom.fontSetObj.resolveReady();
      await ws.flush();
      assert.equal(ws.getFontDiag().invalidationCount, 1, 'Duplicate font events with unchanged metrics must not re-invalidate');
      assert.ok(ws.getFontDiag().skippedNoChangeCount >= 1);
    } finally {
      ws.destroy();
    }
  });

  it('2. Skips geometry recalculation when metrics were already loaded or when Plus Jakarta Sans completes', async () => {
    const ws = await bootWorkstationInVm({ fontsInitiallyLoaded: true });
    try {
      await ws.flush();
      assert.equal(ws.getFontDiag().invalidationCount, 0);

      // Plus Jakarta Sans finishing must not invalidate monospace track
      ws.dom.fontSetObj.emitLoadingDone([{ family: '"Plus Jakarta Sans"', weight: '600', status: 'loaded' }]);
      await ws.flush();
      assert.equal(ws.getFontDiag().invalidationCount, 0);
    } finally {
      ws.destroy();
    }
  });

  it('3. Font-size and Focus-mode changes during active typing immediately update caret geometry and keep typing buffer intact', async () => {
    const ws = await bootWorkstationInVm({ fontsInitiallyLoaded: true });
    try {
      const spans = ws.getCharSpans();
      const typedChunk = spans.slice(0, 5).map((s) => s.textContent).join('');
      ws.simulateTyping(typedChunk);
      await ws.flush();

      const caret = ws.getCaretEl();
      const input = ws.getInputEl();
      const normalTransform = caret.style.transform;

      // Change fontSize normal -> large via toolbar control
      ws.dom.layoutState.fontSizeMode = 'large';
      ws.sandbox.__WORKSTATION_CONTROLS__.setFontSize('large');
      await ws.waitFor(() => caret.style.transform !== normalTransform);
      assert.equal(input.value, typedChunk, 'Font-size change must not clear typed buffer');
      const largeTransform = caret.style.transform;
      assert.notEqual(largeTransform, normalTransform);

      // Toggle focusMode (Page A -> Page B has isolated session), type in Focus Mode, then toggle back to Page A
      ws.dom.layoutState.focusMode = true;
      ws.sandbox.__WORKSTATION_CONTROLS__.toggleFocusMode();
      await ws.waitFor(() => ws.sandbox.__WORKSTATION_CONTROLS__.focusMode === true);
      await ws.flush();
      assert.equal(input.value, '', 'Page B Focus Mode starts its own isolated session');

      const focusTyped = spans.slice(0, 3).map((s) => s.textContent).join('');
      ws.simulateTyping(focusTyped);
      await ws.flush();
      assert.equal(input.value, focusTyped);

      // Toggle back Page B -> Page A: original Page A typing buffer and caret geometry restore cleanly
      ws.dom.layoutState.focusMode = false;
      ws.sandbox.__WORKSTATION_CONTROLS__.toggleFocusMode();
      await ws.waitFor(() => ws.sandbox.__WORKSTATION_CONTROLS__.focusMode === false);
      await ws.flush();
      assert.equal(input.value, typedChunk, 'Returning from Focus Mode restores Page A typed buffer');
      assert.equal(caret.style.transform, largeTransform, 'Returning to Page A preserves Page A caret position at active font size');
    } finally {
      ws.destroy();
    }
  });

  it('4. StrictMode double-mount and unmount cleanly dispose listeners and ignore post-unmount font events', async () => {
    const ws = await bootWorkstationInVm({
      fontsInitiallyLoaded: false,
      strictMode: true,
    });
    try {
      await ws.flush();
      assert.equal(ws.dom.fontSetObj.listenerCount('loadingdone'), 1);

      ws.unmount();
      await ws.flush();
      assert.equal(ws.dom.fontSetObj.listenerCount('loadingdone'), 0, 'All FontFaceSet listeners must be cleaned up on unmount');

      // Firing loadingdone and resolving fonts.ready AFTER unmount must be a safe no-op with zero errors
      const diagBeforeUnmountEvent = { ...ws.getFontDiag() };
      ws.dom.layoutState.fontScale = 1.4;
      ws.dom.fontSetObj.emitLoadingDone([{ family: 'JetBrains Mono' }]);
      ws.dom.fontSetObj.resolveReady();
      await ws.flush();

      assert.deepEqual({ ...ws.getFontDiag() }, diagBeforeUnmountEvent);
      assert.equal(ws.errors.length, 0);
    } finally {
      ws.destroy();
    }
  });
});
