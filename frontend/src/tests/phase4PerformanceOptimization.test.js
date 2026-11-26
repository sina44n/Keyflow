import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STAGE_META as STAGE_META_LITE } from '../data/stageMeta.js';
import { STAGE_META as STAGE_META_ENGINE } from '../data/curriculumEngine.js';
import {
  DEFAULT_SOUND_SETTINGS,
  getSoundSettings,
  saveSoundSettings,
  warmAudioEngine,
} from '../utils/keyboardAudio.js';
import { isReducedMotionPreferred } from '../utils/fourLineScroll.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');

function withMockBrowserEnv(initialStorage = {}, mediaMatches = false, fn) {
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const store = new Map(Object.entries(initialStorage));
  let currentMatch = Boolean(mediaMatches);
  const listeners = new Set();

  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };

  const mockMedia = {
    get matches() { return currentMatch; },
    addEventListener: (_type, cb) => listeners.add(cb),
    removeEventListener: (_type, cb) => listeners.delete(cb),
  };

  globalThis.localStorage = mockStorage;
  globalThis.window = {
    matchMedia: () => mockMedia,
    dispatchEvent: () => true,
  };

  try {
    return fn({
      store,
      setMediaMatch: (val) => {
        currentMatch = Boolean(val);
        for (const cb of listeners) cb({ matches: currentMatch });
      },
    });
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
  }
}

describe('Phase 4: Evidence-Based Performance Optimization Regression Suite', () => {
  it('shares identical 10-stage metadata between lightweight stageMeta.js and curriculumEngine.js', () => {
    assert.equal(STAGE_META_LITE.length, 10);
    assert.deepEqual(STAGE_META_LITE, STAGE_META_ENGINE);
  });

  it('configures Vite stageMeta tree-shaking and separates vendor-three and stage-meta bundles', () => {
    const viteCfg = fs.readFileSync(path.join(frontendRoot, 'vite.config.js'), 'utf-8');
    assert.ok(viteCfg.includes('stageMetaTreeShakePlugin'), 'Vite config must include stageMetaTreeShakePlugin');
    assert.ok(viteCfg.includes("name: 'stage-meta'"), 'Vite config must split stage-meta chunk');
    assert.ok(viteCfg.includes("name: 'vendor-three'"), 'Vite config must isolate three.js into vendor-three');
  });

  it('excludes academy-curriculum and vendor-three from dist/index.html initial modulepreloads when built', () => {
    const distHtmlPath = path.join(frontendRoot, 'dist/index.html');
    if (fs.existsSync(distHtmlPath)) {
      const html = fs.readFileSync(distHtmlPath, 'utf-8');
      assert.equal(html.includes('academy-curriculum'), false, 'dist/index.html must never modulepreload academy-curriculum');
      assert.equal(html.includes('vendor-three'), false, 'dist/index.html must never eagerly modulepreload vendor-three');
    }
  });

  it('lazy-loads LandingPage, Footer, AdminLayout, and all Admin routes in App.jsx', () => {
    const appSrc = fs.readFileSync(path.join(srcRoot, 'App.jsx'), 'utf-8');
    assert.ok(appSrc.includes('const LandingPage = lazy('), 'LandingPage must be lazy-loaded');
    assert.ok(appSrc.includes('const Footer = lazy('), 'Footer must be lazy-loaded');
    assert.ok(appSrc.includes('const AdminLayout = lazy('), 'AdminLayout must be lazy-loaded');
    assert.ok(appSrc.includes('const AdminOverviewPage = lazy('), 'AdminOverviewPage must be lazy-loaded');
    assert.ok(appSrc.includes('const AdminAuditLogsPage = lazy('), 'AdminAuditLogsPage must be lazy-loaded');
  });

  it('lazy-loads below-the-fold LandingPage sections inside Suspense boundaries', () => {
    const landingSrc = fs.readFileSync(path.join(srcRoot, 'pages/LandingPage.jsx'), 'utf-8');
    assert.ok(landingSrc.includes('const ArcadePreview = lazy('), 'ArcadePreview must be lazy-loaded');
    assert.ok(landingSrc.includes('const ThemesShowcase = lazy('), 'ThemesShowcase must be lazy-loaded');
    assert.ok(landingSrc.includes('const TelemetryPreview = lazy('), 'TelemetryPreview must be lazy-loaded');
    assert.ok(landingSrc.includes('<Suspense'), 'LandingPage must wrap lazy sections in Suspense');
  });

  it('guards WebGL device probing behind visibility flags in PerformanceTelemetryHUD and GlobalGameSettingsModal', () => {
    const hudSrc = fs.readFileSync(path.join(srcRoot, 'components/arcade/performance/PerformanceTelemetryHUD.jsx'), 'utf-8');
    const modalSrc = fs.readFileSync(path.join(srcRoot, 'components/arcade/performance/GlobalGameSettingsModal.jsx'), 'utf-8');
    assert.ok(hudSrc.includes('if (!isVisible) return null;'), 'HUD must short-circuit before running hooks');
    assert.ok(hudSrc.includes('PerformanceTelemetryHUDContent'), 'HUD hooks must reside in PerformanceTelemetryHUDContent');
    assert.ok(modalSrc.includes('if (!isOpen) return null;'), 'Settings modal must short-circuit before device probing');
    assert.ok(modalSrc.includes('GlobalGameSettingsModalContent'), 'Settings modal hooks must reside in content component');
  });

  it('preserves sound defaults, invalidates sound settings cache on direct storage writes, and safely no-ops warmAudioEngine in SSR', () => {
    assert.equal(DEFAULT_SOUND_SETTINGS.enabled, true);
    assert.equal(DEFAULT_SOUND_SETTINGS.profile, 'mechanical-blue');
    assert.equal(DEFAULT_SOUND_SETTINGS.volume, 0.75);
    assert.equal(warmAudioEngine(), null);

    withMockBrowserEnv({}, false, ({ store }) => {
      assert.deepEqual(getSoundSettings(), DEFAULT_SOUND_SETTINGS);
      saveSoundSettings({ profile: 'creamy-thock', volume: 0.5 }, { broadcast: false });
      assert.equal(getSoundSettings().profile, 'creamy-thock');
      assert.equal(getSoundSettings().volume, 0.5);

      // Direct storage update outside saveSoundSettings must still invalidate cached entry immediately
      store.set(
        'keyflow_keyboard_sound_settings_v1',
        JSON.stringify({ enabled: false, profile: 'silent-office', volume: 0.2 })
      );
      const updated = getSoundSettings();
      assert.equal(updated.enabled, false);
      assert.equal(updated.profile, 'silent-office');
      assert.equal(updated.volume, 0.2);
      assert.equal(warmAudioEngine(), null);
    });
  });

  it('keeps compact noise buffer and idle audio pre-warming hooks in place', () => {
    const audioSrc = fs.readFileSync(path.join(srcRoot, 'utils/keyboardAudio.js'), 'utf-8');
    const focusSrc = fs.readFileSync(path.join(srcRoot, 'utils/useUniversalTypingFocus.js'), 'utf-8');
    assert.ok(audioSrc.includes('ctx.sampleRate * 0.08'), 'Noise buffer should use compact 80ms buffer');
    assert.ok(audioSrc.includes('export function warmAudioEngine'), 'keyboardAudio must export warmAudioEngine');
    assert.ok(focusSrc.includes('warmAudioEngine'), 'useUniversalTypingFocus must pre-warm audio on idle mount');
  });

  it('tracks live reduced-motion changes and localStorage updates accurately via isReducedMotionPreferred', () => {
    withMockBrowserEnv({}, false, ({ store, setMediaMatch }) => {
      assert.equal(isReducedMotionPreferred(), false);
      store.set('keyflow_reduced_motion', 'true');
      assert.equal(isReducedMotionPreferred(), true);
      store.set('keyflow_reduced_motion', 'false');
      assert.equal(isReducedMotionPreferred(), false);
      setMediaMatch(true);
      assert.equal(isReducedMotionPreferred(), true);
    });
  });

  it('lazy-loads Hand3DGuide in KeyboardGuide, keeps Academy guide bridge connected, and optimizes 3D WebGL cadence', () => {
    const kgSrc = fs.readFileSync(path.join(srcRoot, 'components/academy/KeyboardGuide.jsx'), 'utf-8');
    const h3dSrc = fs.readFileSync(path.join(srcRoot, 'components/academy/Hand3DGuide.jsx'), 'utf-8');
    const rigSrc = fs.readFileSync(path.join(srcRoot, 'utils/hand3dRig.js'), 'utf-8');
    const lpSrc = fs.readFileSync(path.join(srcRoot, 'components/academy/LessonPlayer.jsx'), 'utf-8');

    assert.ok(kgSrc.includes("lazy(() => import('./Hand3DGuide'))"), 'KeyboardGuide must lazy-load Hand3DGuide');
    assert.ok(kgSrc.includes('hasSyncedTargetRef'), 'KeyboardGuide must skip redundant targetChar DOM updates');
    assert.ok(kgSrc.includes('lastStrokeDispatchRef'), 'KeyboardGuide must deduplicate duplicate same-tick keystroke dispatches');

    assert.ok(h3dSrc.includes('HAND_FRAME_INTERVAL_MS'), 'Hand3DGuide must cap animation frame cadence cleanly');
    assert.ok(h3dSrc.includes('checkShaderErrors'), 'Hand3DGuide must gate production shader info log stalls');
    assert.ok(h3dSrc.includes('THREE.LinearFilter'), 'Hand3DGuide texture should avoid unnecessary mipmap generation');
    assert.ok(rigSrc.includes('PlaneGeometry(meshWidth, meshHeight, 56, 34)'), 'Hand rig uses balanced 56x34 geometry');

    assert.ok(lpSrc.includes('onBridgeReady={handleBridgeReady}'), 'LessonPlayer must keep onBridgeReady connected to KeyboardGuide');
  });
});
