import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { SOUND_STORAGE_KEY } from '../utils/keyboardAudio.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');
const nodeModulesRoot = path.resolve(frontendRoot, 'node_modules');

function createDomEnvironment() {
  const storage = new Map();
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
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] || null : null;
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
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(evt) {
      const set = this.listeners.get(evt?.type);
      if (set) for (const fn of [...set]) fn(evt);
      return true;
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
    querySelector: () => null,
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

  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); },
    clear: () => { storage.clear(); },
  };

  class MockEvent {
    constructor(type) { this.type = type; }
  }
  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  class MockStorageEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.key = init.key ?? null;
      this.oldValue = init.oldValue ?? null;
      this.newValue = init.newValue ?? null;
    }
  }

  const activeChannels = [];
  class TrackedMessageChannel extends MessageChannel {
    constructor() {
      super();
      activeChannels.push(this);
    }
  }

  const windowObj = {
    document,
    localStorage,
    navigator: { language: 'en-US' },
    performance,
    console,
    Event: MockEvent,
    CustomEvent: MockCustomEvent,
    StorageEvent: MockStorageEvent,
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
    for (const ch of activeChannels) {
      try { ch.port1.close(); } catch {}
      try { ch.port2.close(); } catch {}
    }
    activeChannels.length = 0;
  };

  return { windowObj, document, localStorage, rootEl, cleanup };
}

const API_MOCK_SOURCE = `
export const profileAPI = {
  updatePreferences: async () => ({ data: {} }),
};
export default {};
`;

const ENTRY_SOURCE = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SoundProvider, useKeyboardSound } from '${path.join(srcRoot, 'context/SoundContext.jsx').replace(/\\/g, '/')}';

const obs = globalThis.__SOUND_OBS__ = {
  latest: null,
  history: [],
};

function SoundConsumer() {
  const ctx = useKeyboardSound();
  obs.latest = {
    soundEnabled: ctx.soundEnabled,
    soundProfile: ctx.soundProfile,
    volume: ctx.volume,
    isAudible: ctx.isAudible,
    currentProfileId: ctx.currentProfileObj?.id ?? null,
    actions: {
      setSoundEnabled: ctx.setSoundEnabled,
      setSoundProfile: ctx.setSoundProfile,
      setVolume: ctx.setVolume,
      toggleSound: ctx.toggleSound,
    },
  };
  obs.history.push({
    soundEnabled: ctx.soundEnabled,
    soundProfile: ctx.soundProfile,
    volume: ctx.volume,
    isAudible: ctx.isAudible,
  });
  return React.createElement('div', {
    'data-enabled': String(ctx.soundEnabled),
    'data-profile': ctx.soundProfile,
    'data-volume': String(ctx.volume),
  });
}

let root = null;
globalThis.__MOUNT_SOUND__ = () => {
  const el = document.getElementById('root');
  if (root) root.unmount();
  root = createRoot(el);
  root.render(
    React.createElement(SoundProvider, null, React.createElement(SoundConsumer))
  );
};
globalThis.__UNMOUNT_SOUND__ = () => {
  if (root) {
    root.unmount();
    root = null;
  }
};
`;

async function createSoundHarness() {
  const bundle = await rolldown({
    cwd: frontendRoot,
    input: 'virtual:entry.js',
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      {
        name: 'sound-crosstab-test-mocks',
        resolveId(id, importer) {
          if (id === 'virtual:entry.js') return id;
          if (id === 'react') return path.join(nodeModulesRoot, 'react/index.js');
          if (id === 'react-dom/client') return path.join(nodeModulesRoot, 'react-dom/client.js');
          if (id === 'react-dom') return path.join(nodeModulesRoot, 'react-dom/index.js');
          if (id === 'react/jsx-runtime') return path.join(nodeModulesRoot, 'react/jsx-runtime.js');
          if (id.includes('/utils/api') || id.endsWith('/api') || id.endsWith('/api.js')) {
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
          if (id === 'virtual:entry.js') return ENTRY_SOURCE;
          if (id === 'virtual:api.js') return API_MOCK_SOURCE;
          return null;
        },
      },
    ],
  });

  const generated = await bundle.generate({ format: 'cjs' });
  await bundle.close();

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
  vm.runInContext(generated.output[0].code, sandbox);

  const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  const unmount = async () => {
    try {
      sandbox.__UNMOUNT_SOUND__();
      await settle(15);
    } finally {
      dom.cleanup();
    }
  };

  return { sandbox, settle, unmount };
}

describe('Phase 5.4.1: Cross-Tab Sound Settings Synchronization', () => {
  it('exports the canonical v1 keyboard sound storage key shared with keyboardAudio', () => {
    assert.equal(SOUND_STORAGE_KEY, 'keyflow_keyboard_sound_settings_v1');
  });

  it('synchronizes profile, enabled: false, and volume when storage event fires with keyflow_keyboard_sound_settings_v1', async () => {
    const h = await createSoundHarness();
    try {
      h.sandbox.__MOUNT_SOUND__();
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundEnabled, true);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'mechanical-blue');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.75);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.isAudible, true);

      // Simulate another tab persisting a new profile + volume to keyflow_keyboard_sound_settings_v1
      const crossTabPayload1 = JSON.stringify({
        enabled: true,
        profile: 'holy-panda',
        volume: 0.35,
      });
      h.sandbox.localStorage.setItem('keyflow_keyboard_sound_settings_v1', crossTabPayload1);
      h.sandbox.dispatchEvent(
        new h.sandbox.StorageEvent('storage', {
          key: 'keyflow_keyboard_sound_settings_v1',
          newValue: crossTabPayload1,
        })
      );
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'holy-panda');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.currentProfileId, 'holy-panda');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundEnabled, true);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.35);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.isAudible, true);

      // Simulate another tab disabling sound and adjusting volume
      const crossTabPayload2 = JSON.stringify({
        enabled: false,
        profile: 'creamy-thock',
        volume: 0.15,
      });
      h.sandbox.localStorage.setItem('keyflow_keyboard_sound_settings_v1', crossTabPayload2);
      h.sandbox.dispatchEvent(
        new h.sandbox.StorageEvent('storage', {
          key: 'keyflow_keyboard_sound_settings_v1',
          newValue: crossTabPayload2,
        })
      );
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundEnabled, false);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'creamy-thock');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.15);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.isAudible, false);

      // Simulate synthetic storage event delivering e.newValue without pre-mutating localStorage
      const syntheticPayload = JSON.stringify({
        enabled: true,
        profile: 'topre-electro',
        volume: 0.9,
      });
      h.sandbox.dispatchEvent(
        new h.sandbox.StorageEvent('storage', {
          key: 'keyflow_keyboard_sound_settings_v1',
          newValue: syntheticPayload,
        })
      );
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundEnabled, true);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'topre-electro');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.9);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.isAudible, true);
    } finally {
      await h.unmount();
    }
  });

  it('ignores storage events for unrelated or unversioned storage keys and null newValue removals', async () => {
    const h = await createSoundHarness();
    try {
      h.sandbox.__MOUNT_SOUND__();
      await h.settle();

      const beforeProfile = h.sandbox.__SOUND_OBS__.latest.soundProfile;
      const beforeEnabled = h.sandbox.__SOUND_OBS__.latest.soundEnabled;
      const beforeVolume = h.sandbox.__SOUND_OBS__.latest.volume;

      // Old mismatched key (without _v1) must not trigger sync updates
      h.sandbox.dispatchEvent(
        new h.sandbox.StorageEvent('storage', {
          key: 'keyflow_keyboard_sound_settings',
          newValue: JSON.stringify({ enabled: false, profile: 'box-jade', volume: 0.1 }),
        })
      );
      // Unrelated application key
      h.sandbox.dispatchEvent(
        new h.sandbox.StorageEvent('storage', {
          key: 'keyflow_theme',
          newValue: JSON.stringify({ enabled: false, profile: 'deep-bass', volume: 0.2 }),
        })
      );
      // Removal event with null newValue
      h.sandbox.dispatchEvent(
        new h.sandbox.StorageEvent('storage', {
          key: 'keyflow_keyboard_sound_settings_v1',
          newValue: null,
        })
      );
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, beforeProfile);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundEnabled, beforeEnabled);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, beforeVolume);
    } finally {
      await h.unmount();
    }
  });

  it('preserves same-tab SoundProvider setter persistence and CustomEvent updates', async () => {
    const h = await createSoundHarness();
    try {
      h.sandbox.__MOUNT_SOUND__();
      await h.settle();

      h.sandbox.__SOUND_OBS__.latest.actions.setSoundProfile('marble-pop');
      h.sandbox.__SOUND_OBS__.latest.actions.setVolume(0.5);
      await h.settle();

      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'marble-pop');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.5);
      const stored = JSON.parse(h.sandbox.localStorage.getItem('keyflow_keyboard_sound_settings_v1'));
      assert.equal(stored.profile, 'marble-pop');
      assert.equal(stored.volume, 0.5);
      assert.equal(stored.enabled, true);

      h.sandbox.__SOUND_OBS__.latest.actions.setSoundEnabled(false);
      await h.settle();
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundEnabled, false);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.isAudible, false);

      // Account sync event in same tab still applies
      h.sandbox.dispatchEvent(
        new h.sandbox.CustomEvent('keyflow-sound-sync', {
          detail: { profile: 'buckling-spring', enabled: true, volume: 0.85 },
        })
      );
      await h.settle();
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundProfile, 'buckling-spring');
      assert.equal(h.sandbox.__SOUND_OBS__.latest.soundEnabled, true);
      assert.equal(h.sandbox.__SOUND_OBS__.latest.volume, 0.85);
    } finally {
      await h.unmount();
    }
  });
});
