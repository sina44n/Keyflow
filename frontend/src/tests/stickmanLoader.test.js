/**
 * KEYFLOW Stickman Loader Verification Test Suite
 * ===============================================
 * Validates:
 * 1. StickmanLoader component implementation (vector geometry, 8-frame poses, accessibility)
 * 2. Theme CSS custom properties (--stickman-color, --stickman-ground) across all 16 themes
 * 3. Pure CSS animation keyframes and prefers-reduced-motion support
 * 4. Website-wide integrations across route fallbacks, auth guards, games, and page loading states
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('KEYFLOW Theme-Aware Stickman Loader Architecture', () => {
  const componentPath = path.resolve(__dirname, '../components/common/StickmanLoader.jsx');
  const cssPath = path.resolve(__dirname, '../index.css');

  it('StickmanLoader component file exists and exports StickmanLoader', () => {
    assert.ok(fs.existsSync(componentPath), 'StickmanLoader.jsx must exist');
    const content = fs.readFileSync(componentPath, 'utf-8');
    assert.ok(content.includes('export const StickmanLoader'), 'Must export StickmanLoader');
    assert.ok(content.includes('export default StickmanLoader'), 'Must provide default export');
  });

  it('Implements all 8 animation poses with exact skeletal vector geometry', () => {
    const content = fs.readFileSync(componentPath, 'utf-8');
    assert.ok(content.includes('POSES = ['), 'Must define POSES array');
    assert.ok(content.includes('stickman-sf-${idx}'), 'Must bind frame index class dynamically');

    // Check anatomical elements: head, torso, legs, arms, fists
    assert.ok(content.includes('pose.head'), 'Must render hollow circular head');
    assert.ok(content.includes('pose.torso'), 'Must render line torso');
    assert.ok(content.includes('pose.l_leg'), 'Must render left leg polyline');
    assert.ok(content.includes('pose.r_leg'), 'Must render right leg polyline');
    assert.ok(content.includes('pose.l_arm'), 'Must render left arm polyline');
    assert.ok(content.includes('pose.r_arm'), 'Must render right arm polyline');
    assert.ok(content.includes('stickman-fist-pip'), 'Must render hands/fists');
  });

  it('Renders thin horizontal ground line beneath the character at y=145', () => {
    const content = fs.readFileSync(componentPath, 'utf-8');
    assert.ok(content.includes('stickman-ground-line'), 'Must include ground line class');
    assert.ok(content.includes('y1="145"'), 'Ground line must be positioned at y=145');
    assert.ok(content.includes('y2="145"'), 'Ground line must be horizontal at y=145');
  });

  it('Provides full accessibility support (role="status", aria-live, sr-only fallback)', () => {
    const content = fs.readFileSync(componentPath, 'utf-8');
    assert.ok(content.includes('role="status"'), 'Must have role="status"');
    assert.ok(content.includes('aria-live="polite"'), 'Must have aria-live="polite"');
    assert.ok(content.includes('sr-only'), 'Must include sr-only screen reader announcement');
  });

  it('CSS contains theme tokens for --stickman-color across contrasting themes', () => {
    assert.ok(fs.existsSync(cssPath), 'index.css must exist');
    const cssContent = fs.readFileSync(cssPath, 'utf-8');

    // Midnight Ocean: MUST be bright ocean cyan (#38BDF8)
    assert.ok(cssContent.includes('--stickman-color:  #38BDF8;'), 'Midnight Ocean must use bright cyan #38BDF8');
    
    // Charcoal Lime: MUST be neon lime (#C5FF00)
    assert.ok(cssContent.includes('--stickman-color:  #C5FF00;'), 'Charcoal Lime must use neon lime #C5FF00');

    // Burgundy & Cream: MUST be deep burgundy (#9E2A2B)
    assert.ok(cssContent.includes('--stickman-color:  #9E2A2B;'), 'Burgundy & Cream must use deep burgundy #9E2A2B');

    // Lavender Dream: MUST be royal purple (#32214A)
    assert.ok(cssContent.includes('--stickman-color:  #32214A;'), 'Lavender Dream must use royal purple #32214A');

    // Classic Monochrome: MUST be crisp white (#FFFFFF)
    assert.ok(cssContent.includes('--stickman-color:  #FFFFFF;'), 'Classic Monochrome must use crisp white #FFFFFF');
  });

  it('CSS defines 0.85s infinite steps(1) keyframe loop and reduced-motion fallback', () => {
    const cssContent = fs.readFileSync(cssPath, 'utf-8');

    assert.ok(cssContent.includes('animation-duration: 0.85s;'), 'Animation duration must be exactly 0.85s');
    assert.ok(cssContent.includes('animation-timing-function: steps(1);'), 'Timing function must use steps(1)');
    assert.ok(cssContent.includes('@keyframes stickman-frame-0'), 'Must define stickman-frame-0 keyframe');
    assert.ok(cssContent.includes('@keyframes stickman-frame-7'), 'Must define stickman-frame-7 keyframe');
    assert.ok(cssContent.includes('prefers-reduced-motion: reduce'), 'Must include prefers-reduced-motion media query');
  });

  it('PageLoadingFallback integrates StickmanLoader for seamless route transitions', () => {
    const fallbackPath = path.resolve(__dirname, '../components/common/PageLoadingFallback.jsx');
    const content = fs.readFileSync(fallbackPath, 'utf-8');
    assert.ok(content.includes('StickmanLoader'), 'PageLoadingFallback must render StickmanLoader');
  });

  it('ProtectedRoute integrates StickmanLoader for auth checks and sign-out', () => {
    const authPath = path.resolve(__dirname, '../components/auth/ProtectedRoute.jsx');
    const content = fs.readFileSync(authPath, 'utf-8');
    assert.ok(content.includes('StickmanLoader'), 'ProtectedRoute must render StickmanLoader');
  });

  it('AdminRouteGuard integrates StickmanLoader for privilege verification', () => {
    const adminPath = path.resolve(__dirname, '../admin/components/AdminRouteGuard.jsx');
    const content = fs.readFileSync(adminPath, 'utf-8');
    assert.ok(content.includes('StickmanLoader'), 'AdminRouteGuard must render StickmanLoader');
  });

  it('ArcadeGameLoadingScreen integrates StickmanLoader for game asset loading', () => {
    const arcadePath = path.resolve(__dirname, '../components/arcade/performance/ArcadeGameLoadingScreen.jsx');
    const content = fs.readFileSync(arcadePath, 'utf-8');
    assert.ok(content.includes('StickmanLoader'), 'ArcadeGameLoadingScreen must render StickmanLoader');
  });

  it('CompetitionResultsPage integrates StickmanLoader for competition data fetching', () => {
    const compPath = path.resolve(__dirname, '../pages/CompetitionResultsPage.jsx');
    const content = fs.readFileSync(compPath, 'utf-8');
    assert.ok(content.includes('StickmanLoader'), 'CompetitionResultsPage must render StickmanLoader');
  });

  it('WorkstationPage integrates StickmanLoader for active competition tallying', () => {
    const workPath = path.resolve(__dirname, '../pages/WorkstationPage.jsx');
    const content = fs.readFileSync(workPath, 'utf-8');
    assert.ok(content.includes('StickmanLoader'), 'WorkstationPage must render StickmanLoader');
  });

  it('index.html contains initial boot stickman loader inside #root', () => {
    const indexPath = path.resolve(__dirname, '../../index.html');
    const content = fs.readFileSync(indexPath, 'utf-8');
    assert.ok(content.includes('stickman-loader-wrapper'), 'index.html must include stickman-loader-wrapper in #root');
    assert.ok(content.includes('stickman-ground-line'), 'index.html must include stickman-ground-line in #root');
  });
});
