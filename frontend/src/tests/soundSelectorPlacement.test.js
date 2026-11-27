import { describe, it } from 'node:test';
import assert from 'node:assert';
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

async function renderSoundSelectorAtSettings(initialSettings) {
  const storage = new Map([
    ['keyflow_keyboard_sound_settings_v1', JSON.stringify(initialSettings)],
  ]);
  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'sound-selector-test-mocks',
        resolveId(id, importer) {
          if (id === 'virtual:entry.js') return id;
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id === 'lucide-react') return path.join(nodeModulesRoot, 'lucide-react/dist/esm/lucide-react.js');
          if (id.includes('/utils/api') || id.endsWith('/api') || id.endsWith('/api.js')) return 'virtual:api.js';
          if (id.includes('/i18n/I18nContext')) return 'virtual:i18n.js';
          if (id.startsWith('.') && importer && !importer.startsWith('virtual:')) {
            const base = path.resolve(path.dirname(importer), id);
            for (const ext of ['', '.js', '.jsx']) {
              if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext;
            }
          }
          return null;
        },
        load(id) {
          if (id === 'virtual:entry.js') {
            return `
              import React from 'react';
              import { createRoot } from 'react-dom/client';
              import { SoundProvider } from '${path.join(srcRoot, 'context/SoundContext.jsx').replace(/\\/g, '/')}';
              import { SoundSelector } from '${path.join(srcRoot, 'components/common/SoundSelector.jsx').replace(/\\/g, '/')}';

              let root = null;
              globalThis.__MOUNT_SELECTOR__ = () => {
                const el = document.getElementById('root');
                if (root) root.unmount();
                root = createRoot(el);
                root.render(React.createElement(SoundProvider, null, React.createElement(SoundSelector, { variant: 'compact' })));
              };
              globalThis.__UNMOUNT_SELECTOR__ = () => {
                if (root) {
                  root.unmount();
                  root = null;
                }
              };
            `;
          }
          if (id === 'virtual:api.js') return 'export const profileAPI = { updatePreferences: async () => ({ data: {} }) }; export default {};';
          if (id === 'virtual:i18n.js') return 'export const useI18n = () => ({ t: (_k, def, fb) => fb || def || "" });';
          return null;
        },
      },
    ],
  });
  const generated = await bundle.generate({ format: 'cjs' });
  await bundle.close();

  const winListeners = new Map();
  const docListeners = new Map();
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
    get previousSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i > 0 ? this.parentNode.childNodes[i - 1] || null : null;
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
      const i = this.childNodes.indexOf(ref);
      if (i === -1) return this.appendChild(child);
      child.parentNode = this;
      this.childNodes.splice(i, 0, child);
      return child;
    }
    removeChild(child) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) { this.childNodes.splice(i, 1); child.parentNode = null; }
      return child;
    }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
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
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    getBoundingClientRect() { return { left: 100, right: 200, top: 20, bottom: 50, width: 100, height: 30 }; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      let cur = this;
      while (cur) {
        evt.currentTarget = cur;
        const set = cur.listeners?.get(evt.type);
        if (set) for (const fn of [...set]) fn(evt);
        cur = cur.parentNode;
      }
      const dset = docListeners.get(evt.type);
      if (dset) for (const fn of [...dset]) fn(evt);
      return true;
    }
  }
  class DomText extends DomNode { constructor(v) { super(3, '#text'); this.nodeValue = String(v); } }
  class DomComment extends DomNode { constructor(v) { super(8, '#comment'); this.nodeValue = String(v); } }
  class DomFragment extends DomNode { constructor() { super(11, '#document-fragment'); } }

  const rootEl = new DomElement('div');
  rootEl.setAttribute('id', 'root');
  const docEl = new DomElement('html');
  const headEl = new DomElement('head');
  const bodyEl = new DomElement('body');
  bodyEl.appendChild(rootEl);
  docEl.appendChild(headEl);
  docEl.appendChild(bodyEl);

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
    addEventListener: (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); },
    removeEventListener: (t, fn) => docListeners.get(t)?.delete(fn),
  };
  docEl.ownerDocument = document;
  bodyEl.ownerDocument = document;
  rootEl.ownerDocument = document;

  const activeChannels = [];
  class TrackedMessageChannel extends MessageChannel {
    constructor() { super(); activeChannels.push(this); }
  }

  const sandbox = {
    document,
    innerWidth: 1280,
    localStorage: {
      getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
      setItem: (k, v) => storage.set(String(k), String(v)),
      removeItem: (k) => storage.delete(String(k)),
    },
    navigator: { language: 'en-US' },
    performance,
    console: { ...console, error: (...a) => { sandbox.__ERRORS__.push(a.map(String).join(' ')); } },
    __ERRORS__: [],
    Event: class Event { constructor(t) { this.type = t; } },
    MouseEvent: class MouseEvent { constructor(t, init = {}) { this.type = t; this.bubbles = !!init.bubbles; } },
    CustomEvent: class CustomEvent { constructor(t, init = {}) { this.type = t; this.detail = init.detail; } },
    StorageEvent: class StorageEvent { constructor(t, init = {}) { this.type = t; Object.assign(this, init); } },
    Node: DomNode,
    Element: DomElement,
    HTMLElement: DomElement,
    HTMLInputElement: DomElement,
    HTMLIFrameElement: class HTMLIFrameElement extends DomElement {},
    Document: Object,
    queueMicrotask,
    setTimeout,
    clearTimeout,
    MessageChannel: TrackedMessageChannel,
    addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener: (t, fn) => winListeners.get(t)?.delete(fn),
    dispatchEvent: (e) => { const s = winListeners.get(e?.type); if (s) for (const fn of [...s]) fn(e); return true; },
    module: { exports: {} },
    exports: {},
    require: () => { throw new Error('unexpected require'); },
    process,
    Buffer,
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInContext(generated.output[0].code, sandbox);

  const findNodes = (node, pred, acc = []) => {
    if (pred(node)) acc.push(node);
    for (const c of node.childNodes || []) findNodes(c, pred, acc);
    return acc;
  };

  try {
    sandbox.__MOUNT_SELECTOR__();
    await new Promise((r) => setTimeout(r, 30));
    const triggerBtns = findNodes(rootEl, (n) => n.tagName === 'BUTTON');
    assert.ok(triggerBtns.length >= 1, 'Trigger button must render');
    triggerBtns[0].dispatchEvent(new sandbox.MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 40));

    const dialogs = findNodes(rootEl, (n) => n.getAttribute?.('role') === 'dialog');
    const svgs = findNodes(rootEl, (n) => n.tagName === 'svg' || n.tagName === 'SVG');
    return { dialogCount: dialogs.length, svgCount: svgs.length, errors: sandbox.__ERRORS__ };
  } finally {
    try { sandbox.__UNMOUNT_SELECTOR__(); } catch {}
    await new Promise((r) => setTimeout(r, 20));
    for (const ch of activeChannels) {
      try { ch.port1.close(); } catch {}
      try { ch.port2.close(); } catch {}
    }
  }
}

describe('SoundSelector Dropdown Positioning & Overflow Resilience', () => {
  const soundSelectorPath = path.resolve(__dirname, '../components/common/SoundSelector.jsx');
  const heroSectionPath = path.resolve(__dirname, '../components/landing/HeroSection.jsx');

  const soundSelectorSrc = fs.readFileSync(soundSelectorPath, 'utf-8');
  const heroSectionSrc = fs.readFileSync(heroSectionPath, 'utf-8');

  it('guarantees SoundSelector defaults to auto alignment with dynamic positioning', () => {
    assert.ok(
      soundSelectorSrc.includes("align = 'auto'"),
      'SoundSelector must have align = "auto" default prop'
    );
    assert.ok(
      soundSelectorSrc.includes('computePlacement'),
      'SoundSelector must implement computePlacement for dynamic viewport/boundary calculation'
    );
  });

  it('guarantees SoundSelector popover has responsive dimensions and viewport boundary constraints', () => {
    assert.ok(
      soundSelectorSrc.includes('max-w-[calc(100vw-1.5rem)]'),
      'SoundSelector popover must constrain max-width to viewport width minus margins'
    );
    assert.ok(
      soundSelectorSrc.includes('w-[320px] sm:w-[360px]'),
      'SoundSelector popover must define proportional width across screen sizes'
    );
  });

  it('guarantees HeroSection sandbox terminal has overflow-visible to prevent clipping popovers', () => {
    assert.ok(
      heroSectionSrc.includes('id="sandbox"'),
      'HeroSection must retain id="sandbox"'
    );
    assert.ok(
      heroSectionSrc.includes('overflow-visible'),
      'HeroSection sandbox container must use overflow-visible instead of overflow-hidden'
    );
    assert.ok(
      !heroSectionSrc.includes('id="sandbox"\n              className="card-panel p-4 sm:p-6 shadow-xl relative overflow-hidden'),
      'HeroSection sandbox container must not clip popovers with overflow-hidden'
    );
  });

  it('guarantees HeroSection invokes SoundSelector with compact variant', () => {
    assert.ok(
      heroSectionSrc.includes('<SoundSelector variant="compact"'),
      'HeroSection must invoke SoundSelector with variant="compact"'
    );
  });

  it('guarantees SoundSelector category tabs and profile list prevent unwanted scrollbar collision', () => {
    assert.ok(
      soundSelectorSrc.includes('[scrollbar-width:none]'),
      'Category tabs must suppress horizontal scrollbars across browsers'
    );
    assert.ok(
      soundSelectorSrc.includes('pr-1.5'),
      'Profile list must provide adequate right padding for scrollbars'
    );
  });

  it('opens SoundSelector popover without throwing ReferenceError across volume <= 0.5, > 0.5, zero, and disabled states', async () => {
    for (const cfg of [
      { enabled: true, profile: 'mechanical-blue', volume: 0.75 },
      { enabled: true, profile: 'mechanical-blue', volume: 0.4 },
      { enabled: true, profile: 'mechanical-blue', volume: 0.0 },
      { enabled: false, profile: 'mechanical-blue', volume: 0.4 },
    ]) {
      const res = await renderSoundSelectorAtSettings(cfg);
      assert.equal(res.errors.length, 0, `Unexpected runtime errors at ${JSON.stringify(cfg)}: ${res.errors.join('; ')}`);
      assert.equal(res.dialogCount, 1, `SoundSelector popover dialog must render at ${JSON.stringify(cfg)}`);
      assert.ok(res.svgCount >= 2, 'Volume and icon SVGs must mount cleanly');
    }
  });
});
