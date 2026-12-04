import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  PWA_INSTALL_STATES,
  isStandaloneDisplayMode,
  detectInstallCapabilities,
  deriveInstallState,
  createPwaInstallController,
} from '../utils/pwaInstall.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '../..');
const rootDir = path.resolve(frontendDir, '..');
const publicDir = path.join(frontendDir, 'public');

function createMockRuntime({
  ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0',
  maxTouchPoints = 0,
  standaloneMedia = false,
  navStandalone = false,
  referrer = '',
  secure = true,
  existingRegistration = null,
  supportsBeforeInstallPrompt = true,
} = {}) {
  const listeners = new Map();
  const mediaListeners = new Map();
  let swRegisterCount = 0;
  let swRegisterCalls = [];

  const win = {
    isSecureContext: secure,
    chrome: supportsBeforeInstallPrompt ? {} : undefined,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    matchMedia(query) {
      const mql = {
        matches: query === '(display-mode: standalone)' ? standaloneMedia : false,
        media: query,
        addEventListener(type, fn) {
          if (type === 'change') {
            if (!mediaListeners.has(query)) mediaListeners.set(query, new Set());
            mediaListeners.get(query).add(fn);
          }
        },
        removeEventListener(type, fn) {
          if (type === 'change') {
            mediaListeners.get(query)?.delete(fn);
          }
        },
      };
      return mql;
    },
  };

  if (supportsBeforeInstallPrompt) {
    win.onbeforeinstallprompt = null;
  }

  const nav = {
    userAgent: ua,
    maxTouchPoints,
    standalone: navStandalone,
    serviceWorker: {
      async getRegistration() {
        return existingRegistration;
      },
      async register(url, opts) {
        swRegisterCount += 1;
        swRegisterCalls.push({ url, opts });
        return { scope: opts?.scope || '/', active: { scriptURL: `https://keyflow.app${url}` } };
      },
    },
  };

  const doc = { referrer };

  const dispatch = (type, event = {}) => {
    const set = listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      fn(event);
    }
  };

  const listenerCount = (type) => listeners.get(type)?.size || 0;

  return {
    win,
    nav,
    doc,
    dispatch,
    listenerCount,
    getSwRegisterCount: () => swRegisterCount,
    getSwRegisterCalls: () => swRegisterCalls,
  };
}

describe('Phase 4 PWA Configuration & App Identity', () => {
  it('site.webmanifest defines valid KEYFLOW identity, scope, standalone mode, and real icons', () => {
    const manifestPath = path.join(publicDir, 'site.webmanifest');
    assert.ok(fs.existsSync(manifestPath), 'site.webmanifest must exist');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    assert.strictEqual(manifest.name, 'KEYFLOW');
    assert.strictEqual(manifest.short_name, 'KEYFLOW');
    assert.strictEqual(manifest.start_url, '/');
    assert.strictEqual(manifest.scope, '/');
    assert.strictEqual(manifest.id, '/');
    assert.strictEqual(manifest.display, 'standalone');
    assert.ok(manifest.theme_color, 'theme_color must be defined');
    assert.ok(manifest.background_color, 'background_color must be defined');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 4);

    for (const icon of manifest.icons) {
      assert.notStrictEqual(
        icon.purpose,
        'any maskable',
        'Avoid combined any maskable icon purpose warning'
      );
      const relPath = icon.src.replace(/^\//, '');
      const fullIconPath = path.join(publicDir, relPath);
      assert.ok(fs.existsSync(fullIconPath), `Manifest icon ${icon.src} must exist`);
      const pngData = PNG.sync.read(fs.readFileSync(fullIconPath));
      assert.strictEqual(`${pngData.width}x${pngData.height}`, icon.sizes);
    }
  });

  it('index.html links manifest, apple-touch-icon, and mobile standalone meta tags', () => {
    const html = fs.readFileSync(path.join(frontendDir, 'index.html'), 'utf-8');
    assert.ok(html.includes('href="/site.webmanifest'));
    assert.ok(html.includes('href="/apple-touch-icon.png'));
    assert.ok(html.includes('name="mobile-web-app-capable" content="yes"'));
    assert.ok(html.includes('name="apple-mobile-web-app-capable" content="yes"'));
    assert.ok(html.includes('name="apple-mobile-web-app-title" content="KEYFLOW"'));
  });

  it('sw.js stays strictly auth-safe without caching API routes or private data', () => {
    const swPath = path.join(publicDir, 'sw.js');
    assert.ok(fs.existsSync(swPath), 'public/sw.js must exist');
    const swSrc = fs.readFileSync(swPath, 'utf-8');
    assert.ok(swSrc.includes('skipWaiting'), 'sw.js activates updates promptly');
    assert.ok(swSrc.includes('clients.claim'), 'sw.js claims active clients cleanly');
    assert.strictEqual(
      swSrc.includes('respondWith'),
      false,
      'sw.js must never hijack responses or cache authenticated API/Clerk traffic'
    );
  });

  it('vercel.json includes manifest and service-worker headers while preserving sitemap rule', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf-8'));
    const manifestHeader = vercelConfig.headers.find((h) => h.source === '/site.webmanifest');
    const swHeader = vercelConfig.headers.find((h) => h.source === '/sw.js');
    assert.ok(manifestHeader, 'vercel.json should configure /site.webmanifest headers');
    assert.ok(swHeader, 'vercel.json should configure /sw.js no-cache headers');
  });
});

describe('Phase 4 PWA Install Controller & Capability Detection', () => {
  it('initializes idempotently without duplicate window listeners or duplicate SW registrations', async () => {
    const rt = createMockRuntime();
    const ctrl = createPwaInstallController({ win: rt.win, nav: rt.nav, doc: rt.doc });

    assert.strictEqual(ctrl.init(), true);
    assert.strictEqual(ctrl.init(), false);
    assert.strictEqual(ctrl.init(), false);

    assert.strictEqual(rt.listenerCount('beforeinstallprompt'), 1);
    assert.strictEqual(rt.listenerCount('appinstalled'), 1);

    await ctrl.registerServiceWorker();
    await ctrl.registerServiceWorker();
    assert.strictEqual(rt.getSwRegisterCount(), 1);
    assert.deepStrictEqual(rt.getSwRegisterCalls()[0], {
      url: '/sw.js',
      opts: { scope: '/', updateViaCache: 'none' },
    });

    ctrl.destroy();
    assert.strictEqual(rt.listenerCount('beforeinstallprompt'), 0);
    assert.strictEqual(rt.listenerCount('appinstalled'), 0);
  });

  it('reuses an existing matching /sw.js registration instead of re-registering', async () => {
    const existing = { scope: '/', active: { scriptURL: 'https://keyflow.app/sw.js' } };
    const rt = createMockRuntime({ existingRegistration: existing });
    const ctrl = createPwaInstallController({ win: rt.win, nav: rt.nav, doc: rt.doc });

    const reg = await ctrl.registerServiceWorker();
    assert.strictEqual(reg, existing);
    assert.strictEqual(rt.getSwRegisterCount(), 0);
  });

  it('captures beforeinstallprompt, awaits userChoice, and never claims installed before confirmation', async () => {
    const rt = createMockRuntime();
    const ctrl = createPwaInstallController({ win: rt.win, nav: rt.nav, doc: rt.doc });
    ctrl.init({ registerWorker: false });

    assert.strictEqual(ctrl.getSnapshot().installState, PWA_INSTALL_STATES.UNAVAILABLE);

    let prevented = false;
    let resolveChoice;
    const choicePromise = new Promise((resolve) => {
      resolveChoice = resolve;
    });
    let promptCalled = 0;

    rt.dispatch('beforeinstallprompt', {
      preventDefault() {
        prevented = true;
      },
      prompt() {
        promptCalled += 1;
        return Promise.resolve();
      },
      userChoice: choicePromise,
    });

    assert.strictEqual(prevented, true);
    assert.strictEqual(ctrl.getSnapshot().installState, PWA_INSTALL_STATES.AVAILABLE);
    assert.strictEqual(ctrl.getSnapshot().canPromptInstall, true);

    // Start install and confirm we are busy BEFORE userChoice settles (never prematurely installed)
    const installPromise = ctrl.triggerInstall();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(promptCalled, 1);
    assert.strictEqual(ctrl.getSnapshot().isInstalling, true);
    assert.strictEqual(ctrl.getSnapshot().isInstalled, false);
    assert.notStrictEqual(ctrl.getSnapshot().installState, PWA_INSTALL_STATES.INSTALLED);

    // Now browser reports user accepted
    resolveChoice({ outcome: 'accepted' });
    const result = await installPromise;
    assert.strictEqual(result.outcome, 'accepted');
    assert.strictEqual(ctrl.getSnapshot().isInstalling, false);
    assert.strictEqual(ctrl.getSnapshot().isInstalled, true);
    assert.strictEqual(ctrl.getSnapshot().installState, PWA_INSTALL_STATES.INSTALLED);
    assert.strictEqual(ctrl.getSnapshot().canPromptInstall, false);

    ctrl.destroy();
  });

  it('handles dismissed outcome calmly and recovers cleanly if browser fires beforeinstallprompt again', async () => {
    const rt = createMockRuntime();
    const ctrl = createPwaInstallController({ win: rt.win, nav: rt.nav, doc: rt.doc });
    ctrl.init({ registerWorker: false });

    rt.dispatch('beforeinstallprompt', {
      preventDefault() {},
      prompt: async () => {},
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    });

    const outcome = await ctrl.triggerInstall();
    assert.strictEqual(outcome.outcome, 'dismissed');
    assert.strictEqual(ctrl.getSnapshot().installState, PWA_INSTALL_STATES.DISMISSED);
    assert.strictEqual(ctrl.getSnapshot().isInstalled, false);
    assert.strictEqual(ctrl.getSnapshot().canPromptInstall, false);

    // Subsequent trigger with no deferred prompt returns unavailable instead of faking install
    const retryWhenUnavailable = await ctrl.triggerInstall();
    assert.strictEqual(retryWhenUnavailable.outcome, 'unavailable');

    // If browser later makes a fresh prompt available, return to AVAILABLE cleanly
    rt.dispatch('beforeinstallprompt', {
      preventDefault() {},
      prompt: async () => {},
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    assert.strictEqual(ctrl.getSnapshot().installState, PWA_INSTALL_STATES.AVAILABLE);
    assert.strictEqual(ctrl.getSnapshot().canPromptInstall, true);

    ctrl.destroy();
  });

  it('updates state immediately upon appinstalled event', () => {
    const rt = createMockRuntime();
    const ctrl = createPwaInstallController({ win: rt.win, nav: rt.nav, doc: rt.doc });
    ctrl.init({ registerWorker: false });

    rt.dispatch('beforeinstallprompt', {
      preventDefault() {},
      prompt: async () => {},
      userChoice: new Promise(() => {}),
    });
    assert.strictEqual(ctrl.getSnapshot().installState, PWA_INSTALL_STATES.AVAILABLE);

    rt.dispatch('appinstalled');
    const snap = ctrl.getSnapshot();
    assert.strictEqual(snap.installState, PWA_INSTALL_STATES.INSTALLED);
    assert.strictEqual(snap.isInstalled, true);
    assert.strictEqual(snap.canPromptInstall, false);

    ctrl.destroy();
  });

  it('detects standalone installation across desktop display-mode, iOS standalone, and android-app referrer', () => {
    const desktopStandalone = createMockRuntime({ standaloneMedia: true });
    assert.strictEqual(
      isStandaloneDisplayMode(desktopStandalone.win, desktopStandalone.nav, desktopStandalone.doc),
      true
    );

    const iosStandalone = createMockRuntime({
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      navStandalone: true,
    });
    assert.strictEqual(
      isStandaloneDisplayMode(iosStandalone.win, iosStandalone.nav, iosStandalone.doc),
      true
    );

    const twaReferrer = createMockRuntime({ referrer: 'android-app://com.keyflow.app' });
    assert.strictEqual(
      isStandaloneDisplayMode(twaReferrer.win, twaReferrer.nav, twaReferrer.doc),
      true
    );
  });

  it('routes iOS Safari and iPadOS Safari without beforeinstallprompt to IOS_SAFARI, while Chromium with prompt goes to AVAILABLE', () => {
    const iphoneSafari = createMockRuntime({
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      supportsBeforeInstallPrompt: false,
    });
    const iphoneCaps = detectInstallCapabilities(iphoneSafari.win, iphoneSafari.nav);
    assert.strictEqual(iphoneCaps.isIos, true);
    assert.strictEqual(iphoneCaps.isSafari, true);
    assert.strictEqual(iphoneCaps.isIosNonSafari, false);
    assert.strictEqual(
      deriveInstallState({ isInstalled: false, canPromptInstall: false, promptOutcome: null, capabilities: iphoneCaps }),
      PWA_INSTALL_STATES.IOS_SAFARI
    );

    const ipadDesktopMode = createMockRuntime({
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      maxTouchPoints: 5,
      supportsBeforeInstallPrompt: false,
    });
    const ipadCaps = detectInstallCapabilities(ipadDesktopMode.win, ipadDesktopMode.nav);
    assert.strictEqual(ipadCaps.isIos, true);
    assert.strictEqual(ipadCaps.isMacOsSafari, false);

    const desktopSafari = createMockRuntime({
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      maxTouchPoints: 0,
      supportsBeforeInstallPrompt: false,
    });
    const macSafariCaps = detectInstallCapabilities(desktopSafari.win, desktopSafari.nav);
    assert.strictEqual(macSafariCaps.isIos, false);
    assert.strictEqual(macSafariCaps.isMacOsSafari, true);
    assert.strictEqual(
      deriveInstallState({ isInstalled: false, canPromptInstall: false, promptOutcome: null, capabilities: macSafariCaps }),
      PWA_INSTALL_STATES.UNAVAILABLE
    );
  });

  it('returns stable snapshot references when state has not changed', () => {
    const rt = createMockRuntime();
    const ctrl = createPwaInstallController({ win: rt.win, nav: rt.nav, doc: rt.doc });
    ctrl.init({ registerWorker: false });

    const s1 = ctrl.getSnapshot();
    const s2 = ctrl.getSnapshot();
    assert.strictEqual(s1, s2, 'Repeated getSnapshot calls without state transitions must keep referential equality');

    ctrl.destroy();
  });
});

describe('Phase 4 Settings Modal & UI Integration Contract', () => {
  it('integrates Install KEYFLOW App into existing TelemetryProfileModal without altering Navbar.jsx', () => {
    const modalSrc = fs.readFileSync(
      path.join(frontendDir, 'src/components/telemetry/TelemetryProfileModal.jsx'),
      'utf-8'
    );
    const sectionSrc = fs.readFileSync(
      path.join(frontendDir, 'src/components/telemetry/InstallAppSettingsSection.jsx'),
      'utf-8'
    );
    const mainSrc = fs.readFileSync(path.join(frontendDir, 'src/main.jsx'), 'utf-8');

    assert.ok(modalSrc.includes('InstallAppSettingsSection'));
    assert.ok(mainSrc.includes('initPwaInstall'));

    assert.ok(sectionSrc.includes('Install KEYFLOW App'));
    assert.ok(
      sectionSrc.includes(
        'Install KEYFLOW on your device for a faster, app-like typing experience. Open it directly from your home screen or desktop.'
      )
    );
    assert.ok(sectionSrc.includes('Install KEYFLOW'));
    assert.ok(sectionSrc.includes('KEYFLOW is installed.'));
    assert.ok(sectionSrc.includes('getInstallGuidance'));
    assert.ok(sectionSrc.includes('guidance.platformSummary'));
    assert.strictEqual(sectionSrc.includes('Supported on Desktop, Android & iOS'), false);

    const pwaInstallSrc = fs.readFileSync(
      path.join(frontendDir, 'src/utils/pwaInstall.js'),
      'utf-8'
    );
    const uiAndLogicSrc = `${sectionSrc}\n${pwaInstallSrc}`;

    // Exact 4 iOS steps
    assert.ok(uiAndLogicSrc.includes('Open KEYFLOW in Safari.'));
    assert.ok(uiAndLogicSrc.includes("Tap the browser's Share button."));
    assert.ok(uiAndLogicSrc.includes('Select "Add to Home Screen".'));
    assert.ok(uiAndLogicSrc.includes('Confirm by tapping "Add".'));

    // No fake APK URL or misleading APK download behavior
    assert.strictEqual(sectionSrc.toLowerCase().includes('.apk'), false);

    // Theme adaptation & accessibility
    assert.ok(sectionSrc.includes('var(--accent)'));
    assert.ok(sectionSrc.includes('var(--accent-fg)'));
    assert.ok(sectionSrc.includes('var(--ui-success)'));
    assert.ok(sectionSrc.includes('focus-visible:ring-2'));
    assert.ok(sectionSrc.includes('motion-reduce:'));
  });
});
