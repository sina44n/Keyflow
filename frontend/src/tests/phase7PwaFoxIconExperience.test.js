import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  PWA_INSTALL_STATES,
  detectInstallCapabilities,
  createPwaInstallController,
  getInstallGuidance,
} from '../utils/pwaInstall.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '../..');
const publicDir = path.join(frontendDir, 'public');

// Legacy K-keycap icon SHA-256 prefixes recorded before Phase 7 replacement
const LEGACY_K_SHA_PREFIXES = new Set([
  '77a9875fa859', // old icon-192.png
  'fa72a4337b55', // old icon-512.png / favicon.png
  'cd023d533721', // old apple-touch-icon.png
  '57a342b5eeb9', // old favicon-48x48.png
  '2ba4cdb55b93', // old favicon-32x32.png
  'dd5d177091e8', // old favicon-16x16.png
  '7d08a7108ae9', // old favicon.ico
]);

function sha12(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 12);
}

describe('Phase 7: Browser-Aware PWA Install Experience & Happy Fox App Icons', () => {
  describe('Happy Fox (O01) App Icon Replacement & Manifest Integrity', () => {
    it('replaces all legacy K-keycap icons on disk with Happy Fox artwork at exact required dimensions', () => {
      const expectedSizes = [
        ['favicon-16x16.png', 16],
        ['favicon-32x32.png', 32],
        ['favicon-48x48.png', 48],
        ['apple-touch-icon.png', 180],
        ['icon-192.png', 192],
        ['icon-512.png', 512],
        ['favicon.png', 512],
        ['icon-maskable-192.png', 192],
        ['icon-maskable-512.png', 512],
      ];

      for (const [filename, size] of expectedSizes) {
        const full = path.join(publicDir, filename);
        assert.ok(fs.existsSync(full), `Expected fox icon file ${filename}`);
        const hash = sha12(full);
        assert.equal(LEGACY_K_SHA_PREFIXES.has(hash), false, `${filename} must not still contain legacy K icon (${hash})`);

        const png = PNG.sync.read(fs.readFileSync(full));
        assert.equal(png.width, size, `${filename} width mismatch`);
        assert.equal(png.height, size, `${filename} height mismatch`);

        // Inspect center pixel to ensure purple/white fox tones exist (not blank/all-white)
        const centerIdx = (Math.floor(size / 2) * size + Math.floor(size / 2)) * 4;
        const r = png.data[centerIdx];
        const g = png.data[centerIdx + 1];
        const b = png.data[centerIdx + 2];
        const a = png.data[centerIdx + 3];
        assert.ok(a > 200, `${filename} center must be opaque`);
        assert.ok(r > 0 || g > 0 || b > 0, `${filename} must contain artwork pixels`);
      }

      const icoPath = path.join(publicDir, 'favicon.ico');
      assert.ok(fs.existsSync(icoPath));
      assert.equal(LEGACY_K_SHA_PREFIXES.has(sha12(icoPath)), false, 'favicon.ico must replace legacy K icon');

      // Ensure opaque corner fill on Apple touch icon & dedicated maskable icons (no black iOS corners or mask holes)
      for (const opaqueFile of ['apple-touch-icon.png', 'icon-maskable-192.png', 'icon-maskable-512.png']) {
        const png = PNG.sync.read(fs.readFileSync(path.join(publicDir, opaqueFile)));
        const corners = [
          0,
          (png.width - 1) * 4,
          ((png.height - 1) * png.width) * 4,
          ((png.height - 1) * png.width + (png.width - 1)) * 4,
        ];
        for (const idx of corners) {
          assert.equal(png.data[idx + 3], 255, `${opaqueFile} corner alpha must be 255`);
          // Lavender bleed background: blue channel dominates green/red
          assert.ok(png.data[idx + 2] >= 240, `${opaqueFile} corner bleed must match lavender fox tile border`);
        }
      }

      // Ensure favicon.svg was updated away from legacy 512x512 K-keycap wrapper
      const svgText = fs.readFileSync(path.join(publicDir, 'favicon.svg'), 'utf-8');
      assert.ok(svgText.includes('viewBox="0 0 256 256"'), 'favicon.svg should contain updated 256x256 fox SVG wrapper');
      assert.equal(svgText.includes('iVBORw0KGgoAAAANSUhEUgAAAgAAAAIACAYAAAD0eNT6AAAQAElEQVR4Aey9B4Ad'), false);
    });

    it('declares separate any and maskable Happy Fox icons in site.webmanifest & cache-busted ?v=4 links in index.html', () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, 'site.webmanifest'), 'utf-8'));
      const anyIcons = manifest.icons.filter((i) => i.purpose === 'any');
      const maskableIcons = manifest.icons.filter((i) => i.purpose === 'maskable');

      assert.ok(anyIcons.some((i) => i.src === '/icon-192.png' && i.sizes === '192x192'));
      assert.ok(anyIcons.some((i) => i.src === '/icon-512.png' && i.sizes === '512x512'));
      assert.ok(anyIcons.some((i) => i.src === '/apple-touch-icon.png' && i.sizes === '180x180'));
      assert.ok(maskableIcons.some((i) => i.src === '/icon-maskable-192.png' && i.sizes === '192x192'));
      assert.ok(maskableIcons.some((i) => i.src === '/icon-maskable-512.png' && i.sizes === '512x512'));

      const html = fs.readFileSync(path.join(frontendDir, 'index.html'), 'utf-8');
      assert.ok(html.includes('/site.webmanifest?v=4'));
      assert.ok(html.includes('/apple-touch-icon.png?v=4'));
      assert.ok(html.includes('/favicon-32x32.png?v=4'));
      assert.ok(html.includes('__KEYFLOW_DEFERRED_PWA_PROMPT__'), 'Early beforeinstallprompt capture script must be wired');
    });
  });

  describe('Browser-Specific Capability Detection & Actionable Install Guidance', () => {
    it('adopts early window.__KEYFLOW_DEFERRED_PWA_PROMPT__ captured before React boots', () => {
      const earlyPrompt = {
        preventDefault() {},
        prompt() {
          return Promise.resolve();
        },
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      };
      const win = {
        isSecureContext: true,
        chrome: {},
        onbeforeinstallprompt: null,
        __KEYFLOW_DEFERRED_PWA_PROMPT__: earlyPrompt,
        addEventListener() {},
        removeEventListener() {},
      };
      const nav = {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36 Edg/136.0.0.0',
      };
      const ctrl = createPwaInstallController({ win, nav, doc: {} });
      ctrl.init({ registerWorker: false });

      const snap = ctrl.getSnapshot();
      assert.equal(snap.installState, PWA_INSTALL_STATES.AVAILABLE);
      assert.equal(snap.canPromptInstall, true);
      assert.equal(win.__KEYFLOW_DEFERRED_PWA_PROMPT__, null);
      ctrl.destroy();
    });

    it('provides Edge-specific menu steps for Microsoft Edge desktop when direct prompt is unavailable', () => {
      const edgeCaps = detectInstallCapabilities(
        { isSecureContext: true, chrome: {}, onbeforeinstallprompt: null },
        { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36 Edg/136.0.0.0' }
      );
      assert.equal(edgeCaps.isEdge, true);
      assert.equal(edgeCaps.isChrome, false);

      const guidance = getInstallGuidance({
        installState: PWA_INSTALL_STATES.UNAVAILABLE,
        canPromptInstall: false,
        capabilities: edgeCaps,
      });
      assert.equal(guidance.mode, 'browser_menu');
      assert.equal(guidance.badge, 'Edge Menu Install');
      assert.ok(guidance.heading.includes('Microsoft Edge'));
      assert.ok(guidance.steps.some((s) => s.includes('Install this site as an app')));
      assert.equal(guidance.steps.join(' ').includes('Cast, save, and share'), false);
    });

    it('provides Chrome-specific Cast, save, and share steps for Google Chrome desktop', () => {
      const chromeCaps = detectInstallCapabilities(
        { isSecureContext: true, chrome: {}, onbeforeinstallprompt: null },
        { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36' }
      );
      assert.equal(chromeCaps.isChrome, true);
      assert.equal(chromeCaps.isEdge, false);

      const guidance = getInstallGuidance({
        installState: PWA_INSTALL_STATES.UNAVAILABLE,
        canPromptInstall: false,
        capabilities: chromeCaps,
      });
      assert.equal(guidance.mode, 'browser_menu');
      assert.equal(guidance.badge, 'Chrome Menu Install');
      assert.ok(guidance.heading.includes('Google Chrome'));
      assert.ok(guidance.steps.some((s) => s.includes('Cast, save, and share')));
    });

    it('provides Android menu guidance without fake APK files and accurate iOS Safari / macOS Safari steps', () => {
      const androidCaps = detectInstallCapabilities(
        { isSecureContext: true, chrome: {}, onbeforeinstallprompt: null },
        { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/136.0.0.0 Mobile Safari/537.36' }
      );
      const androidGuidance = getInstallGuidance({
        installState: PWA_INSTALL_STATES.UNAVAILABLE,
        canPromptInstall: false,
        capabilities: androidCaps,
      });
      assert.equal(androidGuidance.mode, 'browser_menu');
      assert.ok(androidGuidance.steps.some((s) => s.includes('Add to Home screen')));
      assert.equal(androidGuidance.steps.join(' ').toLowerCase().includes('.apk'), false);

      const iosSafariCaps = detectInstallCapabilities(
        { isSecureContext: true },
        { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1' }
      );
      const iosGuidance = getInstallGuidance({
        installState: PWA_INSTALL_STATES.IOS_SAFARI,
        canPromptInstall: false,
        capabilities: iosSafariCaps,
      });
      assert.equal(iosGuidance.mode, 'ios_safari');
      assert.deepEqual(iosGuidance.steps, [
        'Open KEYFLOW in Safari.',
        "Tap the browser's Share button.",
        'Select "Add to Home Screen".',
        'Confirm by tapping "Add".',
      ]);

      const macSafariCaps = detectInstallCapabilities(
        { isSecureContext: true },
        { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', maxTouchPoints: 0 }
      );
      const macGuidance = getInstallGuidance({
        installState: PWA_INSTALL_STATES.UNAVAILABLE,
        canPromptInstall: false,
        capabilities: macSafariCaps,
      });
      assert.equal(macGuidance.badge, 'macOS Add to Dock');
      assert.ok(macGuidance.steps.some((s) => s.includes('Add to Dock')));
    });

    it('clearly explains genuinely unsupported desktop browsers (Firefox / insecure HTTP) and keeps modal UI updated', () => {
      const firefoxCaps = detectInstallCapabilities(
        { isSecureContext: true },
        { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0' }
      );
      const firefoxGuidance = getInstallGuidance({
        installState: PWA_INSTALL_STATES.UNAVAILABLE,
        canPromptInstall: false,
        capabilities: firefoxCaps,
      });
      assert.equal(firefoxGuidance.mode, 'unsupported');
      assert.equal(firefoxGuidance.badge, 'Unsupported Browser');
      assert.ok(firefoxGuidance.steps.some((s) => s.includes('Google Chrome or Microsoft Edge')));

      const insecureGuidance = getInstallGuidance({
        installState: PWA_INSTALL_STATES.UNAVAILABLE,
        canPromptInstall: false,
        capabilities: { ...firefoxCaps, isSecureContext: false },
      });
      assert.equal(insecureGuidance.mode, 'unsupported');
      assert.equal(insecureGuidance.badge, 'HTTPS Required');

      const modalSrc = fs.readFileSync(
        path.join(frontendDir, 'src/components/telemetry/InstallAppModal.jsx'),
        'utf-8'
      );
      const sectionSrc = fs.readFileSync(
        path.join(frontendDir, 'src/components/telemetry/InstallAppSettingsSection.jsx'),
        'utf-8'
      );
      assert.ok(modalSrc.includes('/icon-192.png?v=4'));
      assert.ok(sectionSrc.includes('/icon-192.png?v=4'));
      assert.equal(modalSrc.includes('Supported on Desktop, Android &amp; iOS'), false);
      assert.equal(modalSrc.includes('Supported on Desktop, Android & iOS'), false);
      assert.equal(sectionSrc.includes('Supported on Desktop, Android &amp; iOS'), false);
      assert.equal(sectionSrc.includes('Direct installation is not currently available in this browser.'), false);
    });
  });
});
