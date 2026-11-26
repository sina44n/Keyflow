import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  resolveSpanVisualState,
  positionCaretOverlay,
} from '../utils/typingDomRenderer.js';
import { resolveKeyToFinger } from '../utils/touchTypingMap.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Phase 3: CSS, Paint & Guide Rendering Optimization', () => {
  const indexCssSrc = fs.readFileSync(
    path.resolve(__dirname, '../index.css'),
    'utf-8'
  );
  const keyboardGuideSrc = fs.readFileSync(
    path.resolve(__dirname, '../components/academy/KeyboardGuide.jsx'),
    'utf-8'
  );
  const handGuideSrc = fs.readFileSync(
    path.resolve(__dirname, '../components/academy/HandGuide.jsx'),
    'utf-8'
  );
  const hand3dSrc = fs.readFileSync(
    path.resolve(__dirname, '../components/academy/Hand3DGuide.jsx'),
    'utf-8'
  );
  const workstationSrc = fs.readFileSync(
    path.resolve(__dirname, '../pages/WorkstationPage.jsx'),
    'utf-8'
  );
  const lessonPlayerSrc = fs.readFileSync(
    path.resolve(__dirname, '../components/academy/LessonPlayer.jsx'),
    'utf-8'
  );
  const heroSectionSrc = fs.readFileSync(
    path.resolve(__dirname, '../components/landing/HeroSection.jsx'),
    'utf-8'
  );

  describe('A. Global CSS Transitions & Immediate Typing Surface Feedback', () => {
    it('preserves global UI transitions while disabling 240ms transition stacking on typing and guide surfaces', () => {
      assert.ok(indexCssSrc.includes('*:not([data-no-transition])'));
      assert.ok(indexCssSrc.includes('transition-duration: 240ms'));

      assert.ok(indexCssSrc.includes('[data-typing-surface]'));
      assert.ok(indexCssSrc.includes('[data-guide-surface]'));
      assert.ok(indexCssSrc.includes('.typing-char'));
      assert.ok(indexCssSrc.includes('transition-duration: 0s !important'));

      // Smooth GPU-composited scroll track & caret slides stay excluded
      assert.ok(indexCssSrc.includes(':not([data-scroll-track])'));
      assert.ok(indexCssSrc.includes(':not([data-testid="workstation-caret"])'));
      assert.ok(indexCssSrc.includes(':not([data-testid="academy-caret"])'));
    });

    it('isolates typing viewport layout/style containment and preserves reduced-motion + StickmanLoader tokens', () => {
      assert.ok(indexCssSrc.includes('[data-typing-viewport]'));
      assert.ok(indexCssSrc.includes('contain: layout style;'));
      assert.ok(indexCssSrc.includes('@media (prefers-reduced-motion: reduce)'));
      assert.ok(indexCssSrc.includes('[data-reduced-motion="true"]'));
      assert.ok(indexCssSrc.includes('.reduced-motion'));
      assert.ok(indexCssSrc.includes('--stickman-color'));
      assert.ok(indexCssSrc.includes('@keyframes caretPulse'));
    });

    it('resolves immediate correct, incorrect, and corrected character feedback without animated color states', () => {
      const target = 'flow';
      assert.equal(resolveSpanVisualState(0, 'f', target, false, new Set()).className, 'char-correct typing-char');
      assert.equal(resolveSpanVisualState(1, 'fx', target, false, new Set()).className, 'char-incorrect typing-char');
      assert.equal(resolveSpanVisualState(1, 'fl', target, false, new Set([1])).className, 'char-corrected typing-char');
    });
  });

  describe('B & C. Caret Composition & Academy Active-Word Fixed Geometry', () => {
    it('positionCaretOverlay skips redundant transform writes on matching geometry', () => {
      let transformWrites = 0;
      let widthWrites = 0;
      let _transform = '';
      let _width = '';
      const mockCaret = {
        style: {
          display: 'none',
          transition: '',
          height: '',
          get width() {
            return _width;
          },
          set width(v) {
            widthWrites += 1;
            _width = v;
          },
          get transform() {
            return _transform;
          },
          set transform(v) {
            transformWrites += 1;
            _transform = v;
          },
        },
      };

      positionCaretOverlay(mockCaret, { left: 40, top: 80, width: 10, height: 36 }, 'underline', true, true);
      assert.equal(transformWrites, 1);
      assert.equal(widthWrites, 1);

      positionCaretOverlay(mockCaret, { left: 40, top: 80, width: 10, height: 36 }, 'underline', true, true);
      assert.equal(transformWrites, 1, 'identical caret transform must not cause extra DOM style writes');
      assert.equal(widthWrites, 1);
    });

    it('Workstation, Academy, and Hero typing containers opt into immediate zero-transition surface attributes', () => {
      assert.ok(workstationSrc.includes('data-typing-surface="true"'));
      assert.ok(workstationSrc.includes('data-typing-viewport="true"'));
      assert.ok(workstationSrc.includes('data-scroll-track="true"'));
      assert.ok(!workstationSrc.includes('data-testid="workstation-caret"\n        data-no-transition="true"\n        className="absolute top-0 left-0 h-[2px] pointer-events-none z-10 animate-pulse"'));

      assert.ok(lessonPlayerSrc.includes('data-typing-surface="true"'));
      assert.ok(lessonPlayerSrc.includes('data-typing-viewport="true"'));
      assert.ok(lessonPlayerSrc.includes('data-scroll-track="true"'));
      assert.ok(lessonPlayerSrc.includes('data-lesson-word="true"'));

      assert.ok(heroSectionSrc.includes('data-typing-surface="true"'));
    });

    it('Academy active word pill preserves fixed geometry and removes 16px blurred box-shadow + width progress reflows', () => {
      assert.ok(lessonPlayerSrc.includes("const LESSON_WORD_BASE_CLASS = 'inline-block px-1 py-0.5 -my-0.5 rounded-md border';"));
      assert.equal(lessonPlayerSrc.includes('shadow-[0_0_16px'), false);
      assert.ok(lessonPlayerSrc.includes("transformOrigin: 'left center'"));
      assert.ok(lessonPlayerSrc.includes('scaleX('));
      assert.equal(lessonPlayerSrc.includes('progressFillRef.current.style.width'), false);
    });
  });

  describe('D. KeyboardGuide & HandGuide Filter Removal & O(1) Imperative Sync', () => {
    it('eliminates SVG feDropShadow filters and outer SVG drop-shadow blur passes', () => {
      assert.equal(keyboardGuideSrc.includes('<filter'), false);
      assert.equal(keyboardGuideSrc.includes('<feDropShadow'), false);
      assert.equal(keyboardGuideSrc.includes('url(#keyContactShadow'), false);
      assert.equal(keyboardGuideSrc.includes("filter: 'drop-shadow"), false);
      assert.ok(keyboardGuideSrc.includes('data-guide-surface="true"'));
      assert.ok(keyboardGuideSrc.includes('data-key-group="true"'));
    });

    it('updates key highlight and keystroke displacement imperatively via DOM refs without render-body ref reads', () => {
      assert.ok(keyboardGuideSrc.includes('applyKeyHighlightVisual'));
      assert.ok(keyboardGuideSrc.includes('syncTargetCharVisual'));
      assert.ok(keyboardGuideSrc.includes('syncStrokeImpulse'));
      assert.ok(keyboardGuideSrc.includes('onBridgeReady'));
      assert.equal(keyboardGuideSrc.includes('activePressedKeyRef.current\n'), false);

      // Zero React setGuideState commits in typing bridges
      assert.equal(workstationSrc.includes('setGuideState'), false);
      assert.equal(lessonPlayerSrc.includes('setGuideState'), false);

      // HandGuide uses fixed reusable fingertip pool with zero per-keystroke React DOM node rebuilds
      assert.ok(handGuideSrc.includes('tipGroupRefs'));
      assert.ok(handGuideSrc.includes('onBridgeReady'));
      assert.equal(handGuideSrc.includes('transition-all duration-150'), false);

      // Mapping integrity preserved
      assert.equal(resolveKeyToFinger('f').finger, 'left-index');
      assert.equal(resolveKeyToFinger('j').finger, 'right-index');
      assert.equal(resolveKeyToFinger(' ').keyId, 'space');
    });
  });

  describe('E. Hand3DGuide WebGL Render Efficiency, Reduced Motion & Resource Cleanup', () => {
    it('removes per-frame CSS drop-shadow blur filter on WebGL canvas and preserves wrist fade mask', () => {
      assert.equal(hand3dSrc.includes('drop-shadow('), false);
      assert.ok(hand3dSrc.includes('maskImage:'));
      assert.ok(hand3dSrc.includes('WebkitMaskImage:'));
    });

    it('implements reduced-motion skipping, visibility pause, DPR cap, context-lost guards, and late texture disposal', () => {
      assert.ok(hand3dSrc.includes('isReducedMotionPreferred'));
      assert.ok(hand3dSrc.includes("document.addEventListener('visibilitychange'"));
      assert.ok(hand3dSrc.includes('webglcontextlost'));
      assert.ok(hand3dSrc.includes('isDisposed'));
      assert.ok(hand3dSrc.includes('texture.dispose()'));
      assert.ok(hand3dSrc.includes('Math.min(window.devicePixelRatio || 1, 1.5)'));
      assert.ok(hand3dSrc.includes('onBridgeReady'));
    });
  });
});
