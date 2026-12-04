import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { THEMES } from '../context/themes.js';
import {
  buildLandingPalette,
  contrastRatio,
  relativeLuminance,
} from '../utils/landingThemePalette.js';
import {
  HERO_MODE_OPTIONS,
  HERO_DIFFICULTY_OPTIONS,
  getHeroPracticePrompt,
  getVerifiedHeroPlatformCounts,
} from '../data/heroPracticeData.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('KEYFLOW — Premium Homepage Theme-Adaptive Palette & Real Typing Data', () => {
  it('supports every single one of all 16 KEYFLOW studio themes with high-contrast light mechanical keys', () => {
    assert.strictEqual(THEMES.length, 16, 'Must test all 16 registered themes');

    for (const theme of THEMES) {
      const palette = buildLandingPalette(theme);
      assert.strictEqual(palette.themeId, theme.id);

      // Alphanumeric keycap surface must always remain crisp light ivory/white even on dark themes
      const alphaDishLum = relativeLuminance(palette.keyboard.alphaDishBottom);
      assert.ok(
        alphaDishLum >= 0.80,
        `${theme.id}: alphanumeric keycap luminance (${alphaDishLum.toFixed(2)}) must stay bright/light (>= 0.80)`
      );

      // Outer modifier keycaps must stay pastel light (never near-black slab)
      const modDishLum = relativeLuminance(palette.keyboard.modDishBottom);
      assert.ok(
        modDishLum >= 0.58,
        `${theme.id}: modifier keycap luminance (${modDishLum.toFixed(2)}) must stay light/tactile (>= 0.58)`
      );

      // Legend ink contrast on alphanumeric caps must be sharp (>= 4.5:1)
      const legendContrast = contrastRatio(palette.keyboard.keyLegendInk, palette.keyboard.alphaDishBottom);
      assert.ok(
        legendContrast >= 7.0,
        `${theme.id}: legend contrast (${legendContrast.toFixed(2)}) must be crystal clear (>= 7.0)`
      );

      // Target key highlight text contrast must meet accessible contrast
      const targetContrast = contrastRatio(palette.keyboard.targetInk, palette.keyboard.targetDishBottom);
      assert.ok(
        targetContrast >= 4.2,
        `${theme.id}: target key ink contrast (${targetContrast.toFixed(2)}) must be >= 4.2`
      );

      // Primary CTA pill text contrast must meet accessible contrast
      const btnContrast = contrastRatio(palette.buttonTextColor, palette.buttonGradEnd);
      assert.ok(
        btnContrast >= 4.2,
        `${theme.id}: primary button text contrast (${btnContrast.toFixed(2)}) must be >= 4.2`
      );

      // Display headline accent against theme background mode must remain visible
      const bgRef = palette.isDarkTheme ? '#050608' : '#FFFFFF';
      const displayContrast = contrastRatio(palette.displayGradientEnd, bgRef);
      assert.ok(
        displayContrast >= 3.2,
        `${theme.id}: headline display accent contrast (${displayContrast.toFixed(2)}) against ${bgRef} must be >= 3.2`
      );
    }
  });

  it('provides verified mode and difficulty prompts rooted in KEYFLOW curriculum & vocabulary', () => {
    const defaultPrompt = getHeroPracticePrompt('time', 'easy');
    assert.strictEqual(
      defaultPrompt,
      'The quick brown fox jumps over the lazy dog and flows with speed'
    );

    const seenByModeAndDiff = new Set();
    for (const m of HERO_MODE_OPTIONS) {
      for (const d of HERO_DIFFICULTY_OPTIONS) {
        const prompt = getHeroPracticePrompt(m.id, d.id);
        assert.strictEqual(typeof prompt, 'string');
        assert.ok(prompt.trim().length >= 30, `${m.id}/${d.id} prompt should be meaningful typing text`);
        seenByModeAndDiff.add(`${m.id}:${d.id}:${prompt}`);
      }
    }
    assert.strictEqual(seenByModeAndDiff.size, HERO_MODE_OPTIONS.length * HERO_DIFFICULTY_OPTIONS.length);
  });

  it('derives authentic hero badge statistics dynamically from real platform data modules', () => {
    const counts = getVerifiedHeroPlatformCounts();
    assert.strictEqual(counts.totalStages, 10);
    assert.strictEqual(counts.totalLevels, 7000);
    assert.ok(counts.totalPracticeModes >= 11, '4 Workstation modes + 7 Arcade modes >= 11');
  });

  it('preserves Navbar component completely and renders HeroSection with light-adaptive keyboard & realistic hands', () => {
    const navbarSrc = fs.readFileSync(
      path.resolve(__dirname, '../components/common/Navbar.jsx'),
      'utf-8'
    );
    const heroSrc = fs.readFileSync(
      path.resolve(__dirname, '../components/landing/HeroSection.jsx'),
      'utf-8'
    );

    assert.ok(navbarSrc.includes('KEYFLOW'), 'Navbar must remain intact');
    assert.ok(heroSrc.includes('surfaceVariant="light-adaptive"'), 'HeroSection must enable light-adaptive keyboard mode');
    assert.ok(heroSrc.includes('handGuideVisible={true}'), 'HeroSection must keep existing 3D/SVG hand guide active');
    assert.ok(!heroSrc.includes('hero-feature-strip'), 'HeroSection must not render removed bottom feature strip');
    assert.ok(!heroSrc.includes('Smooth & Lag-Free'), 'Removed feature strip copy must be completely absent');
    assert.ok(heroSrc.includes('data-testid="hero-difficulty-btn"'), 'HeroSection must include real difficulty selector');
    assert.ok(heroSrc.includes('data-testid="hero-reset-btn"'), 'HeroSection must include real Reset control');
  });
});
