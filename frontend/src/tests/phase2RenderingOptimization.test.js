import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  INITIAL_TEXT_WINDOW,
  TEXT_WINDOW_STEP,
  WINDOW_EXPAND_BUFFER,
  computeWordAlignedWindowEnd,
  getActiveSpanIndex,
  measureCaretGeometry,
  resolveSpanVisualState,
  syncCharacterSpanElement,
  syncCharacterSpanRange,
  positionCaretOverlay,
} from '../utils/typingDomRenderer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createMockSpan({ offsetLeft = 0, offsetTop = 0, offsetWidth = 10, offsetHeight = 36, isConnected = true } = {}) {
  let _className = 'char-untyped typing-char';
  let _color = '';
  let _charStatus = 'untyped';
  let classWrites = 0;
  let colorWrites = 0;
  let statusWrites = 0;
  let leftReads = 0;
  let topReads = 0;
  let widthReads = 0;
  let heightReads = 0;

  return {
    isConnected,
    get offsetLeft() {
      leftReads += 1;
      return offsetLeft;
    },
    get offsetTop() {
      topReads += 1;
      return offsetTop;
    },
    get offsetWidth() {
      widthReads += 1;
      return offsetWidth;
    },
    get offsetHeight() {
      heightReads += 1;
      return offsetHeight;
    },
    get className() {
      return _className;
    },
    set className(val) {
      classWrites += 1;
      _className = val;
    },
    style: {
      get color() {
        return _color;
      },
      set color(val) {
        colorWrites += 1;
        _color = val;
      },
    },
    dataset: {
      get charStatus() {
        return _charStatus;
      },
      set charStatus(val) {
        statusWrites += 1;
        _charStatus = val;
      },
    },
    get _stats() {
      return { classWrites, colorWrites, statusWrites, leftReads, topReads, widthReads, heightReads };
    },
  };
}

function createMockCaret() {
  return {
    style: {
      display: 'none',
      transition: '',
      width: '',
      height: '',
      transform: '',
    },
  };
}

describe('Phase 2: Character Rendering & DOM Optimization', () => {
  const workstationSrc = fs.readFileSync(
    path.resolve(__dirname, '../pages/WorkstationPage.jsx'),
    'utf-8'
  );
  const lessonPlayerSrc = fs.readFileSync(
    path.resolve(__dirname, '../components/academy/LessonPlayer.jsx'),
    'utf-8'
  );

  describe('typingDomRenderer — Text Windowing & Word Alignment', () => {
    it('exports tuned Phase 2 progressive window constants', () => {
      assert.equal(INITIAL_TEXT_WINDOW, 600);
      assert.equal(TEXT_WINDOW_STEP, 450);
      assert.equal(WINDOW_EXPAND_BUFFER, 220);
    });

    it('computeWordAlignedWindowEnd returns full length for short strings and empty safely', () => {
      assert.equal(computeWordAlignedWindowEnd('', 600), 0);
      assert.equal(computeWordAlignedWindowEnd(null, 600), 0);
      assert.equal(computeWordAlignedWindowEnd('hello world', 600), 11);
    });

    it('computeWordAlignedWindowEnd aligns strictly at delimiter boundaries to preserve wrapping', () => {
      const sample = 'alpha beta gamma delta epsilon';
      // Index 7 sits inside "beta" (6..9); delimiter space is at index 10 -> slice end 11
      const end = computeWordAlignedWindowEnd(sample, 7);
      assert.equal(end, 11);
      assert.equal(sample.slice(0, end), 'alpha beta ');

      const withNewline = 'firstline\nsecondline';
      assert.equal(computeWordAlignedWindowEnd(withNewline, 6), 10);
      assert.equal(withNewline.slice(0, 10), 'firstline\n');
    });

    it('computeWordAlignedWindowEnd respects maxSlack on unbroken continuous strings', () => {
      const token = 'a'.repeat(100);
      assert.equal(computeWordAlignedWindowEnd(token, 20, 10), 20);
    });

    it('getActiveSpanIndex clamps safely for empty, active, and completed lengths', () => {
      assert.equal(getActiveSpanIndex(0, 0), -1);
      assert.equal(getActiveSpanIndex(0, 10), 0);
      assert.equal(getActiveSpanIndex(4, 10), 4);
      assert.equal(getActiveSpanIndex(10, 10), 9);
      assert.equal(getActiveSpanIndex(14, 10), 9);
    });
  });

  describe('typingDomRenderer — Character Visual State & Incremental Range Sync', () => {
    it('distinguishes correct, incorrect, corrected (backspace), untouched, active cursor, and space opacity', () => {
      const target = 'abc d';
      const corrected = new Set([2]);
      const typed = 'axc';

      const s0 = resolveSpanVisualState(0, typed, target, false, corrected, false);
      assert.equal(s0.className, 'char-correct typing-char');
      assert.equal(s0.isCurrent, false);
      assert.equal(s0.status, 'correct');

      const s1 = resolveSpanVisualState(1, typed, target, false, corrected, false);
      assert.equal(s1.className, 'char-incorrect typing-char');
      assert.equal(s1.isCurrent, false);
      assert.equal(s1.status, 'incorrect');

      const s2 = resolveSpanVisualState(2, typed, target, false, corrected, false);
      assert.equal(s2.className, 'char-corrected typing-char');
      assert.equal(s2.isCurrent, false);
      assert.equal(s2.status, 'corrected');

      const s3 = resolveSpanVisualState(3, typed, target, false, corrected, true);
      assert.equal(s3.className, 'char-untyped opacity-40 typing-char');
      assert.equal(s3.isCurrent, true);
      assert.equal(s3.status, 'current');

      const s4 = resolveSpanVisualState(4, typed, target, false, corrected, false);
      assert.equal(s4.className, 'char-untyped typing-char');
      assert.equal(s4.isCurrent, false);
      assert.equal(s4.status, 'untyped');
    });

    it('syncCharacterSpanElement avoids redundant DOM writes when visual state is unchanged', () => {
      const span = createMockSpan();
      const target = 'hello';
      syncCharacterSpanElement(span, 0, 'h', target, false, new Set(), false);
      assert.equal(span.className, 'char-correct typing-char');
      assert.equal(span.dataset.charStatus, 'correct');
      const afterFirst = span._stats;

      // Sync same state again -> zero writes
      syncCharacterSpanElement(span, 0, 'h', target, false, new Set(), false);
      assert.deepEqual(span._stats, afterFirst);
    });

    it('syncCharacterSpanRange handles rapid keystrokes, backspaces, and completion cleanly', () => {
      const target = 'hi world';
      const spans = Array.from({ length: target.length }, (_, i) =>
        createMockSpan({ offsetLeft: i * 10 })
      );
      const corrected = new Set();

      // Forward: '' -> 'h'
      syncCharacterSpanRange({
        spanRefs: spans,
        prevLen: 0,
        nextTyped: 'h',
        targetText: target,
        renderedLen: target.length,
        isCompleted: false,
        correctedIndices: corrected,
      });
      assert.equal(spans[0].className, 'char-correct typing-char');
      assert.equal(spans[1].dataset.charStatus, 'current');
      assert.equal(spans[1].style.color, '');
      assert.equal(spans[2].dataset.charStatus, 'untyped');
      const cssSrc = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf-8');
      assert.ok(cssSrc.includes('.typing-char[data-char-status="current"] { color: var(--text-primary); }'));

      // Wrong key + backspace + corrected key
      corrected.add(1);
      syncCharacterSpanRange({
        spanRefs: spans,
        prevLen: 1,
        nextTyped: 'hx',
        targetText: target,
        renderedLen: target.length,
        isCompleted: false,
        correctedIndices: corrected,
      });
      assert.equal(spans[1].className, 'char-incorrect typing-char');
      assert.equal(spans[2].dataset.charStatus, 'current');

      // Backspace 'hx' -> 'h'
      syncCharacterSpanRange({
        spanRefs: spans,
        prevLen: 2,
        nextTyped: 'h',
        targetText: target,
        renderedLen: target.length,
        isCompleted: false,
        correctedIndices: corrected,
      });
      assert.equal(spans[1].dataset.charStatus, 'current');
      assert.equal(spans[1].className, 'char-untyped typing-char');
      assert.equal(spans[2].dataset.charStatus, 'untyped');
      assert.equal(spans[2].style.color, '');

      // Re-type correct 'i' -> should render corrected yellow
      syncCharacterSpanRange({
        spanRefs: spans,
        prevLen: 1,
        nextTyped: 'hi',
        targetText: target,
        renderedLen: target.length,
        isCompleted: false,
        correctedIndices: corrected,
      });
      assert.equal(spans[1].className, 'char-corrected typing-char');
      assert.equal(spans[2].dataset.charStatus, 'current');

      // Complete passage at target.length
      syncCharacterSpanRange({
        spanRefs: spans,
        prevLen: 7,
        nextTyped: target,
        targetText: target,
        renderedLen: target.length,
        isCompleted: true,
        correctedIndices: corrected,
      });
      assert.equal(spans[7].className, 'char-correct typing-char');
      assert.equal(spans[7].style.color, '');
    });
  });

  describe('typingDomRenderer — Read-Before-Write Geometry Caching & Caret Overlay', () => {
    it('measureCaretGeometry caches DOM offset reads across repeated lookups', () => {
      const spans = [
        createMockSpan({ offsetLeft: 12, offsetTop: 40, offsetWidth: 9, offsetHeight: 36 }),
        createMockSpan({ offsetLeft: 21, offsetTop: 40, offsetWidth: 9, offsetHeight: 36 }),
      ];
      const cache = {};
      const g1 = measureCaretGeometry({
        spanRefs: spans,
        charGeomCache: cache,
        caretIdx: 1,
        targetText: 'ab',
      });
      assert.deepEqual(g1, { left: 21, top: 40, width: 9, height: 36, spanTop: 40 });
      assert.equal(spans[1]._stats.leftReads, 1);

      const g2 = measureCaretGeometry({
        spanRefs: spans,
        charGeomCache: cache,
        caretIdx: 1,
        targetText: 'ab',
      });
      assert.deepEqual(g2, g1);
      // Zero additional DOM offset reads on cached hit
      assert.equal(spans[1]._stats.leftReads, 1);
      assert.equal(spans[1]._stats.topReads, 1);
    });

    it('measureCaretGeometry places word-end bar caret cleanly when waiting on space', () => {
      const target = 'hi world';
      const spans = Array.from({ length: target.length }, (_, i) =>
        createMockSpan({ offsetLeft: i * 11, offsetTop: 20, offsetWidth: 10, offsetHeight: 40 })
      );
      const cache = {};
      const geom = measureCaretGeometry({
        spanRefs: spans,
        charGeomCache: cache,
        caretIdx: 2,
        targetText: target,
        preferPrevWordEdge: true,
      });
      // Right edge of char index 1 ('i') at 11 + 10 + 1 = 22
      assert.deepEqual(geom, {
        left: 22,
        top: 20,
        width: 2,
        height: 40,
        spanTop: 20,
      });
    });

    it('measureCaretGeometry handles collapsed whitespace at line wrap and disconnected spans safely', () => {
      const disconnected = createMockSpan({ isConnected: false });
      assert.equal(
        measureCaretGeometry({
          spanRefs: [disconnected],
          charGeomCache: {},
          caretIdx: 0,
          targetText: 'a',
        }),
        null
      );

      const wrappedSpans = [
        createMockSpan({ offsetLeft: 420, offsetTop: 10, offsetWidth: 10, offsetHeight: 36 }),
        createMockSpan({ offsetLeft: 0, offsetTop: 46, offsetWidth: 0, offsetHeight: 36 }),
      ];
      const wrappedGeom = measureCaretGeometry({
        spanRefs: wrappedSpans,
        charGeomCache: {},
        caretIdx: 1,
        targetText: 'a ',
      });
      assert.equal(wrappedGeom.left, 431);
      assert.equal(wrappedGeom.top, 10);
      assert.ok(wrappedGeom.width >= 8);
    });

    it('positionCaretOverlay moves single GPU-composited caret in underline and bar modes', () => {
      const caret = createMockCaret();
      positionCaretOverlay(
        caret,
        { left: 50, top: 80, width: 11.4, height: 38 },
        'underline',
        true,
        true
      );
      assert.equal(caret.style.display, 'block');
      assert.equal(caret.style.width, '11px');
      assert.equal(caret.style.transform, 'translate3d(50px, 116px, 0)');
      assert.ok(caret.style.transition.includes('transform 55ms'));

      positionCaretOverlay(
        caret,
        { left: 75, top: 80, width: 2, height: 40 },
        'bar',
        true,
        false
      );
      assert.equal(caret.style.transition, 'none');
      assert.equal(caret.style.height, '31px');
      assert.equal(caret.style.transform, 'translate3d(74px, 85px, 0)');

      positionCaretOverlay(caret, null, 'bar', false, false);
      assert.equal(caret.style.display, 'none');
    });
  });

  describe('WorkstationPage (Page A & Page B) — Phase 2 Optimization Contracts', () => {
    it('mounts chunked WorkstationTextTrack with single GPU-composited caret overlay and isolated WorkstationGuideSection', () => {
      assert.ok(workstationSrc.includes('const WorkstationCharacterSpan = React.memo('));
      assert.ok(workstationSrc.includes('const CHUNK_SIZE = 50;'));
      assert.ok(workstationSrc.includes('const WorkstationChunk = React.memo('));
      assert.ok(workstationSrc.includes('const WorkstationTextTrack = React.memo('));
      assert.ok(workstationSrc.includes('const WorkstationGuideSection = React.memo('));
      assert.ok(workstationSrc.includes('data-testid="workstation-caret"'));
      assert.ok(workstationSrc.includes('data-no-transition="true"'));
      assert.ok(workstationSrc.includes("willChange: 'transform, opacity'"));
      assert.ok(workstationSrc.includes('<WorkstationGuideSection'));
    });

    it('uses progressive text windowing and preserves minEnd across Switch Mode (Page A <-> Page B)', () => {
      assert.ok(workstationSrc.includes('computeWordAlignedWindowEnd(currentTargetText, baseWindowTarget)'));
      assert.ok(workstationSrc.includes('minEnd: target.typed ? target.typed.length + TEXT_WINDOW_STEP : 0'));
      assert.ok(workstationSrc.includes('typedRef.current = target.typed;'));
    });

    it('eliminates per-keystroke React state and updates HUD via direct DOM refs + Read-Before-Write', () => {
      assert.equal(workstationSrc.includes('const [typed, setTyped]'), false);
      assert.ok(workstationSrc.includes('defaultValue=""'));
      for (const refName of [
        'liveWpmValueRef',
        'liveAccValueRef',
        'stdRemainingTimeRef',
        'switchRemainingTimeRef',
        'stdCharCountRef',
        'switchCharCountRef',
        'switchWordCountRef',
      ]) {
        assert.ok(workstationSrc.includes(refName), `WorkstationPage must use HUD DOM ref ${refName}`);
      }
      assert.ok(workstationSrc.includes('updateHudDomRef.current = updateHudDom;'));
    });

    it('invalidates cached character geometry on resize, passage/font/mode switch, and reset', () => {
      const resizeIdx = workstationSrc.indexOf('const handleResize = () => {');
      assert.ok(resizeIdx !== -1);
      const resizeSlice = workstationSrc.slice(resizeIdx, resizeIdx + 400);
      assert.ok(resizeSlice.includes('charGeomCacheRef.current = {};'));
      assert.ok(resizeSlice.includes('cachedLineHeightRef.current = null;'));
      assert.ok(resizeSlice.includes('cachedBaseOffsetTopRef.current = null;'));
      assert.ok(resizeSlice.includes('syncFullTrackDom(false);'));
    });
  });

  describe('Academy LessonPlayer — Phase 2 Optimization Contracts', () => {
    it('uses single span per character, fixed-geometry word pills, single GPU caret, and isolated guide section', () => {
      assert.ok(lessonPlayerSrc.includes('const LessonCharSpan = React.memo('));
      assert.ok(lessonPlayerSrc.includes('LESSON_WORD_IDLE_CLASS'));
      assert.ok(lessonPlayerSrc.includes('LESSON_WORD_ACTIVE_CLASS'));
      assert.ok(lessonPlayerSrc.includes('syncActiveWordHighlight'));
      assert.ok(lessonPlayerSrc.includes('const LessonKeyboardSection = React.memo('));
      assert.ok(lessonPlayerSrc.includes('data-testid="academy-caret"'));
      assert.ok(lessonPlayerSrc.includes('renderedWords.map((word)'));
      assert.ok(lessonPlayerSrc.includes('defaultValue=""'));
    });

    it('performs strict Read-Before-Write in handleInputChange before span/word/caret/scroll DOM writes', () => {
      const handlerStart = lessonPlayerSrc.indexOf('const handleInputChange = useCallback(');
      const handlerEnd = lessonPlayerSrc.indexOf('if (value.length < currentTyped.length)', handlerStart);
      assert.ok(handlerStart !== -1 && handlerEnd > handlerStart);
      const readSection = lessonPlayerSrc.slice(handlerStart, handlerEnd);
      const measurePos = readSection.indexOf('measureCaretGeometry(');
      const syncRangePos = readSection.indexOf('syncCharacterSpanRange(');
      const caretPos = readSection.indexOf('positionCaretOverlay(');
      assert.ok(measurePos !== -1 && syncRangePos > measurePos && caretPos > syncRangePos);
    });

    it('uses direct HUD DOM refs and keeps ResizeObserver free of scrollLine churn', () => {
      for (const refName of [
        'progressTextRef',
        'progressFillRef',
        'wpmMetricRef',
        'accuracyMetricRef',
        'streakMetricRef',
        'timeMetricRef',
      ]) {
        assert.ok(lessonPlayerSrc.includes(refName), `LessonPlayer must use HUD DOM ref ${refName}`);
      }
      assert.ok(lessonPlayerSrc.includes('}, [targetText, measureVisualLines]);'));
      assert.ok(lessonPlayerSrc.includes('lessonDomHelpersRef.current.syncFullLessonDom(false)'));
    });
  });
});
