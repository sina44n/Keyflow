import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

import {
  REDUCED_MOTION_CHANGE_EVENT,
  REDUCED_MOTION_MEDIA_QUERY,
  REDUCED_MOTION_STORAGE_KEY,
  readReducedMotionSnapshot,
  subscribeToReducedMotionPreference,
} from '../utils/reducedMotionPreference.js';
import { dispatchTypingCharacter } from '../utils/useUniversalTypingFocus.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');

describe('KEYFLOW Phase 6.2c — Reduced-Motion Preference Caching Unit Contracts', () => {
  it('1. Reads OS and stored reduced-motion preferences safely with error isolation', () => {
    assert.equal(readReducedMotionSnapshot({ win: null, storage: null }), false);
    assert.equal(
      readReducedMotionSnapshot({
        win: { matchMedia: () => ({ matches: true }) },
        storage: { getItem: () => 'false' },
      }),
      true,
    );
    assert.equal(
      readReducedMotionSnapshot({
        win: { matchMedia: () => ({ matches: false }) },
        storage: { getItem: (k) => (k === REDUCED_MOTION_STORAGE_KEY ? 'true' : null) },
      }),
      true,
    );
    assert.equal(
      readReducedMotionSnapshot({
        win: {
          matchMedia() {
            throw new Error('blocked');
          },
        },
        storage: {
          getItem() {
            throw new Error('blocked');
          },
        },
      }),
      false,
    );
  });

  it('2. Responds to OS changes, storage events, class toggles, focus, and cleans up all listeners', () => {
    let osMatches = false;
    const store = new Map();
    const mqlListeners = new Set();
    const winListeners = new Map();
    const docListeners = new Map();
    const observerInstances = [];

    const mockMql = {
      media: REDUCED_MOTION_MEDIA_QUERY,
      get matches() {
        return osMatches;
      },
      addEventListener(type, fn) {
        if (type === 'change') mqlListeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'change') mqlListeners.delete(fn);
      },
    };

    const mockWin = {
      matchMedia: () => mockMql,
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        winListeners.get(type)?.delete(fn);
      },
      MutationObserver: class MockMutationObserver {
        constructor(cb) {
          this.cb = cb;
          this.disconnected = false;
          observerInstances.push(this);
        }
        observe() {}
        disconnect() {
          this.disconnected = true;
        }
        trigger() {
          if (!this.disconnected) this.cb([]);
        }
      },
    };

    const mockDoc = {
      hidden: false,
      documentElement: { tagName: 'HTML' },
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        docListeners.get(type)?.delete(fn);
      },
    };

    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
    };

    const history = [];
    const unsubscribe = subscribeToReducedMotionPreference({
      onChange: (val) => history.push(val),
      win: mockWin,
      doc: mockDoc,
      storage: mockStorage,
    });

    assert.deepEqual(history, [false]);
    assert.equal(mqlListeners.size, 1);
    assert.equal(observerInstances.length, 1);

    // OS preference toggle
    osMatches = true;
    for (const fn of mqlListeners) fn({ matches: true });
    assert.deepEqual(history, [false, true]);

    osMatches = false;
    for (const fn of mqlListeners) fn({ matches: false });
    assert.deepEqual(history, [false, true, false]);

    // Same-tab documentElement class toggle (TelemetryProfileModal path)
    store.set(REDUCED_MOTION_STORAGE_KEY, 'true');
    observerInstances[0].trigger();
    assert.deepEqual(history, [false, true, false, true]);

    // Cross-tab storage event reset
    store.set(REDUCED_MOTION_STORAGE_KEY, 'false');
    for (const fn of winListeners.get('storage')) fn({ key: 'unrelated_key' });
    assert.deepEqual(history, [false, true, false, true]); // Unrelated key ignored
    for (const fn of winListeners.get('storage')) fn({ key: REDUCED_MOTION_STORAGE_KEY });
    assert.deepEqual(history, [false, true, false, true, false]);

    // Custom event & visibility/focus reconciliation
    for (const fn of winListeners.get(REDUCED_MOTION_CHANGE_EVENT)) fn({ detail: true });
    assert.deepEqual(history, [false, true, false, true, false, true]);

    store.set(REDUCED_MOTION_STORAGE_KEY, 'false');
    for (const fn of winListeners.get('focus')) fn({});
    assert.deepEqual(history, [false, true, false, true, false, true, false]);

    // Strict cleanup removes all listeners and stops post-unmount deliveries
    unsubscribe();
    assert.equal(mqlListeners.size, 0);
    assert.equal(winListeners.get('storage')?.size || 0, 0);
    assert.equal(winListeners.get('focus')?.size || 0, 0);
    assert.equal(winListeners.get(REDUCED_MOTION_CHANGE_EVENT)?.size || 0, 0);
    assert.equal(docListeners.get('visibilitychange')?.size || 0, 0);
    assert.equal(observerInstances[0].disconnected, true);

    osMatches = true;
    store.set(REDUCED_MOTION_STORAGE_KEY, 'true');
    assert.equal(history.length, 7);
  });
});

function createPhase62cDomEnvironment() {
  const storage = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const fontListeners = new Map();
  const mqlListeners = new Set();
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const activeChannels = [];
  const mutationObservers = [];

  const metricsCounter = {
    matchMediaCalls: 0,
    lsReducedMotionReads: 0,
    inputDomMutations: [],
    hudAssignCalls: 0,
    hudIdenticalAssignCalls: 0,
    osReducedMotion: false,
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

      // 1. Capture phase
      for (const node of ancestors) {
        if (propagationStopped) break;
        curTarget = node;
        for (const fn of [...(node.captureListeners?.get(evt.type) || [])]) {
          fn.call(node, evt);
        }
      }
      // 2. Target capture + bubble listeners
      if (!propagationStopped) {
        curTarget = this;
        for (const fn of [...(this.captureListeners.get(evt.type) || []), ...(this.bubbleListeners.get(evt.type) || [])]) {
          fn.call(this, evt);
        }
      }
      // 3. Bubble phase (reverse ancestors)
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
    get nodeValue() {
      return this._nodeValue;
    }
    set nodeValue(v) {
      this._nodeValue = String(v ?? '');
    }
    get textContent() {
      return this._nodeValue;
    }
    set textContent(v) {
      this._nodeValue = String(v ?? '');
    }
  }

  function recordInputAttrMutation(el, kind, detail) {
    if (el.attributes.get('data-testid') === 'workstation-typing-input' || el._trackInputMutations) {
      metricsCounter.inputDomMutations.push({ kind, detail });
    }
  }

  class DomElement extends DomNode {
    constructor(tagName) {
      super(1, String(tagName).toUpperCase());
      this.tagName = this.nodeName;
      this.attributes = new Map();
      this.style = { setProperty: () => {}, removeProperty: () => {} };
      this.dataset = {};
      this._className = '';
      this.id = '';
      this._value = '';
      this._defaultValue = '';
      this._type = '';
      this._name = '';
      this._selectionStart = 0;
      this._selectionEnd = 0;
      this.multiple = false;
      this.selectedIndex = 0;
      this.selected = false;
      this.checked = false;
      this.defaultChecked = false;
      this.disabled = false;
      this._charIdx = -1;
      this._trackInputMutations = false;
      this._hudTracked = false;

      const elem = this;
      this.classList = {
        add(...tokens) {
          const cur = new Set(String(elem._className || '').split(/\s+/).filter(Boolean));
          for (const t of tokens) cur.add(t);
          elem._className = [...cur].join(' ');
          elem._notifyClassObservers();
        },
        remove(...tokens) {
          const cur = new Set(String(elem._className || '').split(/\s+/).filter(Boolean));
          for (const t of tokens) cur.delete(t);
          elem._className = [...cur].join(' ');
          elem._notifyClassObservers();
        },
        contains(token) {
          return String(elem._className || '').split(/\s+/).includes(token);
        },
      };
    }

    _notifyClassObservers() {
      for (const obs of mutationObservers) {
        if (!obs.disconnected && obs.target === this) {
          obs.cb([{ type: 'attributes', attributeName: 'class', target: this }]);
        }
      }
    }

    get options() {
      return this.childNodes.filter((c) => c.tagName === 'OPTION');
    }

    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val ?? '');
    }
    get type() {
      return this._type || (this.tagName === 'INPUT' ? 'text' : '');
    }
    set type(v) {
      const next = String(v ?? '');
      recordInputAttrMutation(this, 'set:type', next);
      this._type = next;
      this.attributes.set('type', next);
    }
    get name() {
      return this._name;
    }
    set name(v) {
      const next = String(v ?? '');
      recordInputAttrMutation(this, 'set:name', next);
      this._name = next;
      this.attributes.set('name', next);
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v ?? '');
      this._selectionStart = this._value.length;
      this._selectionEnd = this._value.length;
    }
    get defaultValue() {
      return this._defaultValue;
    }
    set defaultValue(v) {
      const next = String(v ?? '');
      recordInputAttrMutation(this, 'set:defaultValue', next);
      this._defaultValue = next;
      this.attributes.set('value', next);
    }
    get textContent() {
      let out = '';
      for (const c of this.childNodes) out += c.textContent || '';
      return out;
    }
    set textContent(v) {
      const nextStr = String(v ?? '');
      if (this._hudTracked) {
        metricsCounter.hudAssignCalls += 1;
        if (this.textContent === nextStr) {
          metricsCounter.hudIdenticalAssignCalls += 1;
        }
      }
      this.childNodes = [];
      if (nextStr !== '') {
        const tn = new DomText(nextStr);
        tn.parentNode = this;
        this.childNodes.push(tn);
      }
    }
    get innerHTML() {
      return '';
    }
    set innerHTML(v) {
      this.childNodes = [];
      if (v) this.appendChild(new DomText(v));
    }
    setAttribute(k, v) {
      const str = String(v ?? '');
      if (k === 'data-testid' && str === 'workstation-typing-input') this._trackInputMutations = true;
      if (k === 'data-no-transition' && str === 'true') this._hudTracked = true;
      if (k === 'class') this._className = str;
      else if (k === 'id') this.id = str;
      else if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
      if (this._trackInputMutations && (k === 'name' || k === 'type' || k === 'value')) {
        recordInputAttrMutation(this, `setAttribute:${k}`, str);
      }
      this.attributes.set(k, str);
    }
    getAttribute(k) {
      if (k === 'class') return this._className || null;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) {
      return this.attributes.has(k);
    }
    removeAttribute(k) {
      if (this._trackInputMutations && (k === 'name' || k === 'type' || k === 'value')) {
        recordInputAttrMutation(this, `removeAttribute:${k}`, null);
      }
      this.attributes.delete(k);
    }
    focus() {
      documentObj.activeElement = this;
    }
    blur() {
      if (documentObj.activeElement === this) documentObj.activeElement = bodyEl;
    }
    scrollTo() {}
    setSelectionRange(s, e) {
      this._selectionStart = s;
      this._selectionEnd = e;
    }
    closest() {
      return null;
    }
    querySelectorAll(sel) {
      return collectMatches(this, sel);
    }
    querySelector(sel) {
      return findBySelector(this, sel);
    }
    get offsetWidth() {
      return 12;
    }
    get offsetHeight() {
      return 39;
    }
    get offsetLeft() {
      if (this._charIdx >= 0) return (this._charIdx % 44) * 12;
      return 0;
    }
    get offsetTop() {
      if (this._charIdx >= 0) return Math.floor(this._charIdx / 44) * 39;
      return 0;
    }
    getBoundingClientRect() {
      return { left: this.offsetLeft, top: this.offsetTop, width: this.offsetWidth, height: this.offsetHeight };
    }
    appendChild(child) {
      if (child.nodeType === 1 && String(child._className || '').includes('typing-char')) {
        const parentTrack = findAncestorWithAttr(this, 'data-scroll-track');
        if (parentTrack) {
          child._charIdx = countTypingCharsBefore(parentTrack);
        }
      }
      return super.appendChild(child);
    }
  }

  function findAncestorWithAttr(node, attr) {
    let cur = node;
    while (cur) {
      if (cur.attributes?.has(attr)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  function countTypingCharsBefore(track) {
    let n = 0;
    (function walk(node) {
      for (const c of node.childNodes) {
        if (c.nodeType === 1) {
          if (String(c._className || '').includes('typing-char')) n++;
          walk(c);
        }
      }
    })(track);
    return n;
  }
  function matchesSelector(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    if (sel.startsWith('.')) return String(el._className || '').split(/\s+/).includes(sel.slice(1));
    if (sel.startsWith('[') && sel.endsWith(']')) {
      const eq = sel.indexOf('=');
      if (eq === -1) return el.attributes.has(sel.slice(1, -1));
      const attr = sel.slice(1, eq);
      const val = sel.slice(eq + 1, -1).replace(/^["']|["']$/g, '');
      return el.getAttribute(attr) === val;
    }
    return el.tagName.toLowerCase() === sel.toLowerCase();
  }
  function collectMatches(root, sel, out = []) {
    for (const c of root.childNodes) {
      if (c.nodeType === 1) {
        if (matchesSelector(c, sel)) out.push(c);
        collectMatches(c, sel, out);
      }
    }
    return out;
  }
  function findBySelector(root, sel) {
    for (const c of root.childNodes) {
      if (c.nodeType === 1) {
        if (matchesSelector(c, sel)) return c;
        const inner = findBySelector(c, sel);
        if (inner) return inner;
      }
    }
    return null;
  }

  const htmlEl = new DomElement('html');
  const headEl = new DomElement('head');
  const bodyEl = new DomElement('body');
  const rootEl = new DomElement('div');
  rootEl.setAttribute('id', 'root');
  bodyEl.appendChild(rootEl);
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const fontSetObj = {
    status: 'loaded',
    ready: Promise.resolve(),
    addEventListener(type, fn) {
      if (!fontListeners.has(type)) fontListeners.set(type, new Set());
      fontListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      fontListeners.get(type)?.delete(fn);
    },
  };

  const documentObj = {
    nodeType: 9,
    hidden: false,
    documentElement: htmlEl,
    body: bodyEl,
    head: headEl,
    defaultView: null,
    activeElement: bodyEl,
    fonts: fontSetObj,
    createElement: (tag) => Object.assign(new DomElement(tag), { ownerDocument: documentObj }),
    createElementNS: (_ns, tag) => Object.assign(new DomElement(tag), { ownerDocument: documentObj }),
    createTextNode: (txt) => Object.assign(new DomText(txt), { ownerDocument: documentObj }),
    createComment: () => Object.assign(new DomNode(8, '#comment'), { ownerDocument: documentObj }),
    createDocumentFragment: () => Object.assign(new DomNode(11, '#document-fragment'), { ownerDocument: documentObj }),
    getElementById: (id) => (id === 'root' ? rootEl : null),
    querySelector: (sel) => findBySelector(rootEl, sel),
    querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
    addEventListener: (type, fn, opts) => {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = capture ? documentObj._docCap : docListeners;
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    },
    removeEventListener: (type, fn, opts) => {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = capture ? documentObj._docCap : docListeners;
      map.get(type)?.delete(fn);
    },
    _docCap: new Map(),
    captureListeners: new Map(),
    bubbleListeners: docListeners,
  };
  documentObj.captureListeners = documentObj._docCap;
  rootEl.ownerDocument = documentObj;
  bodyEl.ownerDocument = documentObj;
  htmlEl.ownerDocument = documentObj;

  class EventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.detail = init.detail;
      this.key = init.key;
      this.code = init.code;
      this.defaultPrevented = false;
      this.isComposing = Boolean(init.isComposing);
    }
  }

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.disconnected = false;
      mutationObservers.push(this);
    }
    observe(target) {
      this.target = target;
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  const windowObj = {
    document: documentObj,
    HTMLInputElement: DomElement,
    location: {
      origin: 'http://localhost:5173',
      hostname: 'localhost',
      href: 'http://localhost:5173/workstation?dev_preview=true',
      pathname: '/workstation',
      search: '?dev_preview=true',
      hash: '',
    },
    navigator: { userAgent: 'node-test' },
    CustomEvent: EventPolyfill,
    Event: EventPolyfill,
    InputEvent: EventPolyfill,
    MutationObserver: MockMutationObserver,
    matchMedia(q) {
      if (String(q).includes('reduced-motion')) {
        metricsCounter.matchMediaCalls += 1;
      }
      return {
        media: q,
        get matches() {
          return metricsCounter.osReducedMotion;
        },
        addEventListener(type, fn) {
          if (type === 'change') mqlListeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'change') mqlListeners.delete(fn);
        },
      };
    },
    getComputedStyle: () => ({ lineHeight: '39px' }),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    scrollTo: () => {},
    localStorage: {
      getItem(k) {
        if (k === REDUCED_MOTION_STORAGE_KEY) metricsCounter.lsReducedMotionReads += 1;
        return storage.has(k) ? storage.get(k) : null;
      },
      setItem: (k, v) => {
        storage.set(k, String(v));
      },
      removeItem: (k) => {
        storage.delete(k);
      },
      clear: () => storage.clear(),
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
      return true;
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
    htmlEl,
    rootEl,
    DomNode,
    DomElement,
    EventPolyfill,
    TrackedMessageChannel,
    storage,
    metricsCounter,
    listenerCounts() {
      return {
        mqlChange: mqlListeners.size,
        winStorage: winListeners.get('storage')?.size || 0,
        winFocus: winListeners.get('focus')?.size || 0,
        winCustom: winListeners.get(REDUCED_MOTION_CHANGE_EVENT)?.size || 0,
        docVisibility: docListeners.get('visibilitychange')?.size || 0,
        activeObservers: mutationObservers.filter((o) => !o.disconnected).length,
        fontLoadingDone: fontListeners.get('loadingdone')?.size || 0,
      };
    },
    setOsReducedMotion(val) {
      metricsCounter.osReducedMotion = Boolean(val);
      for (const fn of [...mqlListeners]) fn({ matches: metricsCounter.osReducedMotion });
    },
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

let cachedPhase62cBundle = null;
async function buildWorkstationBundle62c() {
  if (cachedPhase62cBundle) return cachedPhase62cBundle;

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
    keyboardGuide: `
      import React, { useEffect } from 'react';
      export const KeyboardGuide = ({ onBridgeReady }) => {
        useEffect(() => {
          if (!onBridgeReady) return undefined;
          const api = {
            sync(targetChar, stroke) {
              globalThis.__GUIDE_BRIDGE_CALLS__.push({ targetChar, stroke });
            },
            reset() {
              globalThis.__GUIDE_BRIDGE_RESETS__ += 1;
            },
          };
          onBridgeReady(api);
          return () => onBridgeReady(null);
        }, [onBridgeReady]);
        return React.createElement('div', { 'data-testid': 'mock-keyboard-guide' });
      };
    `,
    handGuide: `export const HandGuide = () => null;`,
    hand3dGuide: `export const Hand3DGuide = () => null;`,
    capsLock: `export const CapsLockNotification = () => null;`,
    lessonProgress: `
      export const getGuidePreferences = () => ({ keyboardGuide: true, handGuide: false, showKeyHints: true });
      export const saveGuidePreferences = () => {};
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
    platformConfig: `export function usePlatformConfig() { return { config: { arcade_enabled: true, academy_enabled: true, leaderboard_enabled: true } }; }`,
    telemetryStorage: `export const recordTelemetrySession = () => {};`,
    textUtilities: `export const generateCustomTypingPrompt = () => 'short test words';`,
    touchTypingMap: `export const getAuthoritativeFingerForChar = () => null;`,
    universalFocus: `export function useUniversalTypingFocus() {}`,
    toolbar: `
      import React from 'react';
      export function WorkstationToolbar({
        mode,
        setMode,
        wordLimit,
        setWordLimit,
        fontSize,
        setFontSize,
        focusMode,
        toggleFocusMode,
        showLiveWpm,
        setShowLiveWpm,
        onResetTest,
      }) {
        globalThis.__WS_CTRL__ = {
          mode,
          setMode,
          wordLimit,
          setWordLimit,
          fontSize,
          setFontSize,
          focusMode,
          toggleFocusMode,
          showLiveWpm,
          setShowLiveWpm,
          onResetTest,
        };
        return React.createElement('div', { 'data-testid': 'workstation-toolbar' });
      }
    `,
    customStudio: `export function CustomTypingStudio() { return null; }`,
    savedTextsModal: `export function SavedTextsModal() { return null; }`,
    historyModal: `export function PracticeHistoryModal() { return null; }`,
    shortcutsModal: `export function ShortcutsModal() { return null; }`,
    competitionModal: `export function CompetitionModal() { return null; }`,
    workstationModalNull: `
      export default function NullStub() { return null; }
      export const CompetitionResultsModal = NullStub;
      export const WorkstationPausedOverlay = NullStub;
      export const WorkstationResultsCard = NullStub;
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

    globalThis.__GUIDE_BRIDGE_CALLS__ = [];
    globalThis.__GUIDE_BRIDGE_RESETS__ = 0;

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
        name: 'phase62c-workstation-harness',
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
          if (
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
  cachedPhase62cBundle = out.output[0].code;
  return cachedPhase62cBundle;
}

async function bootWorkstation62c({ strictMode = false, initialStoredReducedMotion = null } = {}) {
  const code = await buildWorkstationBundle62c();
  const dom = createPhase62cDomEnvironment();
  if (initialStoredReducedMotion !== null) {
    dom.storage.set(REDUCED_MOTION_STORAGE_KEY, String(initialStoredReducedMotion));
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
    HTMLIFrameElement: class extends dom.DomElement {},
    TextEncoder,
    TextDecoder,
  };
  const ctx = vm.createContext(sandbox);
  sandbox.window = ctx;
  sandbox.self = ctx;
  sandbox.globalThis = ctx;
  dom.documentObj.defaultView = ctx;
  vm.runInContext(code, ctx, { filename: 'phase62c-workstation-harness.js' });

  sandbox.__WS_HARNESS__.mount({ strictMode });

  async function flush(ticks = 5) {
    for (let i = 0; i < ticks; i++) {
      await new Promise((r) => setTimeout(r, 12));
    }
  }
  async function waitFor(predicate, timeoutMs = 1500) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 12));
    }
    return Boolean(predicate());
  }
  const mounted = await waitFor(() => Boolean(dom.documentObj.querySelector('[data-testid="workstation-typing-input"]')), 800);
  if (!mounted) {
    throw new Error(`WorkstationPage VM failed to mount typing input. Errors: ${errors.join(' | ') || 'none'}`);
  }
  await flush(3);

  function dispatchNativeInputValue(nextValue) {
    const inputEl = dom.documentObj.querySelector('[data-testid="workstation-typing-input"]');
    assert.ok(inputEl, 'Typing input element must exist');
    inputEl.value = nextValue;
    inputEl.dispatchEvent(new dom.EventPolyfill('input', { bubbles: true, cancelable: false }));
  }

  function dispatchNativeChange() {
    const inputEl = dom.documentObj.querySelector('[data-testid="workstation-typing-input"]');
    inputEl.dispatchEvent(new dom.EventPolyfill('change', { bubbles: true, cancelable: false }));
  }

  return {
    dom,
    sandbox,
    errors,
    flush,
    dispatchNativeInputValue,
    dispatchNativeChange,
    getInput: () => dom.documentObj.querySelector('[data-testid="workstation-typing-input"]'),
    getTrack: () => dom.documentObj.querySelector('[data-scroll-track="true"]'),
    getCharSpans: () => dom.rootEl.querySelectorAll('.typing-char'),
    getHudSpans: () => dom.rootEl.querySelectorAll('[data-no-transition="true"]'),
    unmount() {
      sandbox.__WS_HARNESS__.unmount();
    },
    destroy() {
      sandbox.__WS_HARNESS__.unmount();
      dom.cleanup();
    },
  };
}

describe('KEYFLOW Phase 6.2c — Real WorkstationPage Typing Mutations, HUD & Reduced-Motion Verification', () => {
  it('1. Keeps input uncontrolled and eliminates React 19 state-restoration DOM mutations across typing, backspace, completion & reset', async () => {
    const ws = await bootWorkstation62c();
    try {
      const workstationSrc = fs.readFileSync(path.join(srcRoot, 'pages/WorkstationPage.jsx'), 'utf-8');
      assert.ok(workstationSrc.includes('defaultValue=""'), 'Typing input must remain uncontrolled with defaultValue=""');
      assert.equal(ws.dom.rootEl.bubbleListeners.has('input'), true, 'React 19 delegated input listener must be active on #root');

      const input = ws.getInput();
      assert.equal(input.defaultValue, '', 'Initial defaultValue stays empty string');

      const spans = ws.getCharSpans();
      const targetSample = spans.slice(0, 60).map((s) => s.textContent).join('');

      // Reset counter right before active keystroke loop
      ws.dom.metricsCounter.inputDomMutations.length = 0;

      // Type 50 sequential keys using real bubbling native InputEvent
      for (let i = 1; i <= 50; i++) {
        ws.dispatchNativeInputValue(targetSample.slice(0, i));
      }
      await ws.flush(3);

      assert.equal(ws.getInput().value, targetSample.slice(0, 50));
      assert.equal(ws.getInput().defaultValue, '', 'Typing must not mutate HTML defaultValue');
      assert.deepEqual(
        ws.dom.metricsCounter.inputDomMutations,
        [],
        'Native input typing must produce 0 React state-restoration DOM attribute mutations on typing input',
      );

      // Unfocused first key delivery via dispatchTypingCharacter on fresh reset
      ws.sandbox.__WS_CTRL__.onResetTest();
      await ws.flush(4);
      ws.dom.metricsCounter.inputDomMutations.length = 0;
      const accepted = dispatchTypingCharacter(ws.getInput(), targetSample[0]);
      assert.equal(accepted, true);
      assert.equal(ws.getInput().value, targetSample[0]);
      assert.equal(ws.dom.metricsCounter.inputDomMutations.length, 0);

      // Backspace & middle-insert clamp work cleanly with zero attribute mutations
      ws.dispatchNativeInputValue(targetSample.slice(0, 2));
      ws.dispatchNativeInputValue(targetSample.slice(0, 1));
      assert.equal(ws.getInput().value, targetSample.slice(0, 1));
      // Blur change event produces 0 attribute mutations and doesn't corrupt buffer
      ws.dispatchNativeChange();
      assert.equal(ws.getInput().value, targetSample.slice(0, 1));
      assert.equal(ws.dom.metricsCounter.inputDomMutations.length, 0);

      // Complete 10-word sprint -> Results screen unmounts input -> Restart remounts & rebinds native listener
      ws.sandbox.__WS_CTRL__.setMode('words');
      ws.sandbox.__WS_CTRL__.setWordLimit(10);
      await ws.flush(4);
      const wordSpans = ws.getCharSpans();
      const fullWords = wordSpans.map((s) => s.textContent).join('');
      for (let i = 1; i <= fullWords.length; i++) {
        ws.dispatchNativeInputValue(fullWords.slice(0, i));
      }
      await ws.flush(4);
      assert.ok(ws.sandbox.__WS_RESULTS__?.results, 'Word sprint completion must emit DedicatedResultsScreen results');

      ws.sandbox.__WS_RESULTS__.onRestart();
      await ws.flush(4);
      ws.dom.metricsCounter.inputDomMutations.length = 0;
      const restartedInput = ws.getInput();
      assert.ok(restartedInput);
      ws.dispatchNativeInputValue(fullWords[0]);
      assert.equal(ws.getInput().value, fullWords[0]);
      assert.equal(ws.dom.metricsCounter.inputDomMutations.length, 0, 'Remounted input after results must keep 0 attribute mutations');
    } finally {
      ws.destroy();
    }
  });

  it('2. Skips identical HUD textContent rewrites while accurately updating changing WPM, accuracy, char/word progress & timers', async () => {
    const ws = await bootWorkstation62c();
    try {
      const spans = ws.getCharSpans();
      const sample = spans.slice(0, 35).map((s) => s.textContent).join('');

      // Wait past initial timer threshold & reset metrics
      ws.dom.metricsCounter.hudAssignCalls = 0;
      ws.dom.metricsCounter.hudIdenticalAssignCalls = 0;

      // In timed mode within <0.5s and 100% accuracy, all 25 keys match initial HUD ("0", "100%", "30s")
      for (let i = 1; i <= 25; i++) {
        ws.dispatchNativeInputValue(sample.slice(0, i));
      }
      await ws.flush(2);
      assert.equal(ws.dom.metricsCounter.hudIdenticalAssignCalls, 0, 'Must perform 0 redundant identical textContent writes in timed mode');
      assert.equal(ws.dom.metricsCounter.hudAssignCalls, 0, 'Unchanged timed HUD values must require 0 DOM textContent assignments');

      // Switch to passage mode so char counter updates on every keystroke (1..25)
      ws.sandbox.__WS_CTRL__.onResetTest();
      await ws.flush(3);
      ws.sandbox.__WS_CTRL__.setMode('passage');
      await ws.flush(3);

      ws.dom.metricsCounter.hudAssignCalls = 0;
      ws.dom.metricsCounter.hudIdenticalAssignCalls = 0;

      for (let i = 1; i <= 25; i++) {
        ws.dispatchNativeInputValue(sample.slice(0, i));
      }
      await ws.flush(3);

      assert.equal(
        ws.dom.metricsCounter.hudIdenticalAssignCalls,
        0,
        'updateHudDom must perform 0 identical-value textContent assignments across keystrokes',
      );
      assert.ok(ws.dom.metricsCounter.hudAssignCalls >= 25, 'Changing character count / HUD fields must still write immediately');

      const hudTextsBeforeErr = ws.getHudSpans().map((el) => el.textContent);
      assert.ok(hudTextsBeforeErr.includes('100%'), 'Accuracy must show 100% before mistake');
      assert.ok(hudTextsBeforeErr.includes('25'), 'Char counter must reflect 25 typed chars');

      // Introduce an intentional error at char 26 -> accuracy updates immediately without identical writes
      const wrongChar = sample[25] === 'x' ? 'z' : 'x';
      ws.dispatchNativeInputValue(sample.slice(0, 25) + wrongChar);
      const hudTextsAfterErr = ws.getHudSpans().map((el) => el.textContent);
      assert.ok(!hudTextsAfterErr.includes('100%'), 'Accuracy HUD must drop from 100% on error');
      assert.equal(ws.dom.metricsCounter.hudIdenticalAssignCalls, 0);

      // Verify Switch/Focus Mode word-count HUD updates on word boundary without identical mid-word writes
      ws.sandbox.__WS_CTRL__.toggleFocusMode();
      await ws.flush(4);
      ws.sandbox.__WS_CTRL__.setMode('words');
      await ws.flush(4);
      ws.dom.metricsCounter.hudAssignCalls = 0;
      ws.dom.metricsCounter.hudIdenticalAssignCalls = 0;
      const focusWords = ws.getCharSpans().slice(0, 15).map((s) => s.textContent).join('');
      const expectedWords = focusWords.trim().split(/\s+/).filter(Boolean).length;
      for (let i = 1; i <= focusWords.length; i++) {
        ws.dispatchNativeInputValue(focusWords.slice(0, i));
      }
      assert.equal(ws.dom.metricsCounter.hudIdenticalAssignCalls, 0);
      assert.ok(ws.getHudSpans().map((el) => el.textContent).includes(String(expectedWords)));
    } finally {
      ws.destroy();
    }
  });

  it('3. Caches reduced-motion with 0 per-keystroke reads, responds live to OS/storage/StrictMode, and preserves KeyboardGuide/Phase 6.2b contracts', async () => {
    const ws = await bootWorkstation62c({ strictMode: true, initialStoredReducedMotion: false });
    try {
      const spans = ws.getCharSpans();
      const sample = spans.slice(0, 30).map((s) => s.textContent).join('');

      assert.match(ws.getTrack().style.transition || '', /transform 200ms/);

      // Reset read counters after initial mount/StrictMode settle
      ws.dom.metricsCounter.matchMediaCalls = 0;
      ws.dom.metricsCounter.lsReducedMotionReads = 0;

      for (let i = 1; i <= 30; i++) {
        ws.dispatchNativeInputValue(sample.slice(0, i));
      }
      await ws.flush(3);

      assert.equal(ws.dom.metricsCounter.matchMediaCalls, 0, 'Typing must execute 0 window.matchMedia calls');
      assert.equal(ws.dom.metricsCounter.lsReducedMotionReads, 0, 'Typing must execute 0 localStorage reduced-motion reads');

      // OS preference live update disables transition
      ws.dom.setOsReducedMotion(true);
      await ws.flush(3);
      assert.equal(ws.getTrack().style.transition, 'none');

      ws.dom.setOsReducedMotion(false);
      await ws.flush(3);
      assert.match(ws.getTrack().style.transition || '', /200ms/);

      // Same-tab accessibility class toggle (TelemetryProfileModal contract) updates transition cleanly
      ws.dom.storage.set(REDUCED_MOTION_STORAGE_KEY, 'true');
      ws.dom.htmlEl.classList.add('reduce-motion');
      await ws.flush(3);
      assert.equal(ws.getTrack().style.transition, 'none');

      // Cross-tab storage event updates transition cleanly back to animated
      ws.dom.storage.set(REDUCED_MOTION_STORAGE_KEY, 'false');
      ws.dom.windowObj.dispatchEvent({ type: 'storage', key: REDUCED_MOTION_STORAGE_KEY });
      await ws.flush(3);
      assert.match(ws.getTrack().style.transition || '', /200ms/);

      // KeyboardGuide bridge + Phase 6.2b font diag remain active
      assert.ok(ws.sandbox.__GUIDE_BRIDGE_CALLS__.length >= 30, 'KeyboardGuide bridge must still sync on keystrokes');
      assert.ok(ws.sandbox.__KEYFLOW_WORKSTATION_FONT_DIAG__ !== undefined, 'Phase 6.2b font diagnostic state must remain intact');

      // Unmount cleans up all StrictMode subscriptions completely
      ws.unmount();
      await ws.flush(3);
      const counts = ws.dom.listenerCounts();
      assert.equal(counts.mqlChange, 0);
      assert.equal(counts.winStorage, 0);
      assert.equal(counts.winFocus, 0);
      assert.equal(counts.winCustom, 0);
      assert.equal(counts.docVisibility, 0);
      assert.equal(counts.activeObservers, 0);
      assert.equal(counts.fontLoadingDone, 0);
      assert.equal(ws.errors.length, 0);
    } finally {
      ws.destroy();
    }
  });

  it('4. Picks up updated reduced-motion preference freshly on warm remount', async () => {
    const ws = await bootWorkstation62c({ initialStoredReducedMotion: true });
    try {
      assert.equal(ws.getTrack().style.transition, 'none');
    } finally {
      ws.destroy();
    }
  });
});
