import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '../..');

const navbarSrc = fs.readFileSync(path.join(frontendDir, 'src/components/common/Navbar.jsx'), 'utf-8');
const installModalSrc = fs.readFileSync(
  path.join(frontendDir, 'src/components/telemetry/InstallAppModal.jsx'),
  'utf-8'
);
const settingsModalSrc = fs.readFileSync(
  path.join(frontendDir, 'src/components/telemetry/TelemetryProfileModal.jsx'),
  'utf-8'
);

describe('Phase 5 Top-Level Navbar Install KEYFLOW App Option', () => {
  it('places Install KEYFLOW App immediately after Security & Export Data and before the divider', () => {
    const idxSecurity = navbarSrc.indexOf('<span>Security & Export Data</span>');
    const idxInstall = navbarSrc.indexOf('<span>Install KEYFLOW App</span>');
    const idxDividerAfterGroup = navbarSrc.indexOf(
      '<div className="my-1 border-t border-[var(--border)]" />',
      idxSecurity
    );
    const idxTelemetry = navbarSrc.indexOf('<span>Telemetry Dashboard</span>');

    assert.ok(idxSecurity !== -1, 'Security & Export Data must remain in Navbar dropdown');
    assert.ok(idxInstall !== -1, 'Install KEYFLOW App must exist in Navbar dropdown');
    assert.ok(idxDividerAfterGroup !== -1, 'Group divider must follow Settings options');
    assert.ok(idxTelemetry !== -1, 'Telemetry Dashboard must follow the divider');

    assert.ok(
      idxSecurity < idxInstall && idxInstall < idxDividerAfterGroup && idxDividerAfterGroup < idxTelemetry,
      'Install KEYFLOW App must sit immediately after Security & Export Data and before the divider separating Telemetry Dashboard'
    );
  });

  it('matches exact sibling menu row styling and uses the Download icon', () => {
    const siblingRowClass =
      'w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer';
    const installIdx = navbarSrc.indexOf('data-testid="navbar-install-app-menu-item"');
    assert.ok(installIdx !== -1, 'Desktop dropdown item must have navbar-install-app-menu-item testid');
    const installButtonSnippet = navbarSrc.slice(Math.max(0, installIdx - 120), installIdx + 600);

    assert.ok(
      installButtonSnippet.includes(siblingRowClass),
      'Install KEYFLOW App row must match sibling menu row height, padding, hover, and typography'
    );
    assert.ok(
      installButtonSnippet.includes('w-4 h-4 shrink-0 flex items-center justify-center') &&
        installButtonSnippet.includes('<Download className="w-3.5 h-3.5'),
      'Install KEYFLOW App icon must match sibling 16px box & 14px SVG icon dimensions'
    );
  });

  it('reuses Phase 4 PWA controller/hook/UI without duplicate listeners or service workers', () => {
    assert.ok(navbarSrc.includes("import { usePwaInstall } from '../../hooks/usePwaInstall'"));
    assert.ok(navbarSrc.includes("import { PWA_INSTALL_STATES } from '../../utils/pwaInstall'"));
    assert.ok(navbarSrc.includes("import InstallAppModal from '../telemetry/InstallAppModal'"));

    assert.strictEqual(navbarSrc.includes('beforeinstallprompt'), false);
    assert.strictEqual(navbarSrc.includes('serviceWorker'), false);
    assert.strictEqual(installModalSrc.includes('beforeinstallprompt'), false);
    assert.strictEqual(installModalSrc.includes('serviceWorker'), false);
    assert.ok(installModalSrc.includes('<InstallAppSettingsSection compactHeader={true} />'));
  });

  it('triggers promptInstall directly when available and opens InstallAppModal when unavailable or installed', () => {
    const handlerStart = navbarSrc.indexOf('const handleInstallAppClick = () => {');
    const handlerEnd = navbarSrc.indexOf('const handleLogout = async () => {');
    assert.ok(handlerStart !== -1 && handlerEnd > handlerStart);
    const handlerSrc = navbarSrc.slice(handlerStart, handlerEnd);

    assert.ok(
      handlerSrc.includes('installState === PWA_INSTALL_STATES.AVAILABLE && canPromptInstall'),
      'Must check live install availability before invoking native prompt'
    );
    assert.ok(
      handlerSrc.includes('promptInstall()'),
      'Must trigger genuine browser prompt synchronously inside click handler'
    );
    assert.ok(
      handlerSrc.includes('setUserMenuOpen(false)') && handlerSrc.includes('setIsInstallModalOpen(true)'),
      'Must close menu and open focused InstallAppModal when fallback or installed status is needed'
    );
  });

  it('also exposes Install KEYFLOW App in the authenticated mobile drawer and separates Security tab in Settings', () => {
    assert.ok(
      navbarSrc.includes('data-testid="mobile-install-app-menu-item"'),
      'Mobile drawer should provide direct Install KEYFLOW App action'
    );
    assert.ok(
      navbarSrc.includes('max-h-[calc(100vh-5.5rem)] overflow-y-auto'),
      'Desktop dropdown must prevent bottom clipping on smaller screens'
    );

    // Confirm TelemetryProfileModal Security & Export Data tab no longer embeds InstallAppSettingsSection
    const secStart = settingsModalSrc.indexOf("{activeTab === 'security' && (");
    const tabEnd = settingsModalSrc.indexOf("{activeTab === 'install' &&", secStart);
    assert.ok(secStart !== -1 && tabEnd > secStart);
    const securityBlock = settingsModalSrc.slice(secStart, tabEnd);
    assert.strictEqual(
      securityBlock.includes('InstallAppSettingsSection'),
      false,
      'Install KEYFLOW App must not be embedded inside Security & Export Data'
    );
  });
});
