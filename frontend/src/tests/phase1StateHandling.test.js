/**
 * KEYFLOW Phase 1 State Handling Optimization Verification Suite
 * ==============================================================
 * Verifies state & effect stability optimizations across WorkstationPage,
 * LessonPlayer, KeyboardGuide, and HeroSection without breaking accuracy or UX contracts.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Phase 1: Typing Engine State & Effect Stability', () => {
  const workstationSrc = fs.readFileSync(path.resolve(__dirname, '../pages/WorkstationPage.jsx'), 'utf-8');
  const lessonPlayerSrc = fs.readFileSync(path.resolve(__dirname, '../components/academy/LessonPlayer.jsx'), 'utf-8');
  const keyboardGuideSrc = fs.readFileSync(path.resolve(__dirname, '../components/academy/KeyboardGuide.jsx'), 'utf-8');
  const heroSectionSrc = fs.readFileSync(path.resolve(__dirname, '../components/landing/HeroSection.jsx'), 'utf-8');

  it('WorkstationPage keeps 250ms timer interval and handleCompleteSession decoupled from per-keystroke state', () => {
    const completeEnd = workstationSrc.indexOf('const handleCompleteSessionRef');
    const completeStart = workstationSrc.indexOf('const handleCompleteSession = useCallback(');
    assert.ok(completeStart !== -1 && completeEnd !== -1, 'handleCompleteSession and ref must exist');
    const completeSlice = workstationSrc.slice(completeStart, completeEnd);
    assert.ok(completeSlice.includes('[navigate]'), 'handleCompleteSession dependencies should reduce to [navigate]');

    const timerStart = workstationSrc.indexOf('// Timed countdown & 1-second telemetry sampling effect');
    const timerEnd = workstationSrc.indexOf('// Clean up all active intervals');
    assert.ok(timerStart !== -1 && timerEnd !== -1);
    const timerSlice = workstationSrc.slice(timerStart, timerEnd);
    assert.ok(
      timerSlice.includes('}, [startTime, isCompleted, isPaused, mode, timeLimit, getActiveElapsedSeconds]);'),
      '250ms timer effect must NOT depend on typed, currentTargetText, or handleCompleteSession'
    );
  });

  it('WorkstationPage eliminates per-keystroke beforeunload listener churn', () => {
    const unloadStart = workstationSrc.indexOf('handleBeforeUnload');
    const unloadEnd = workstationSrc.indexOf('Focus on mount or mode change');
    const unloadSlice = workstationSrc.slice(unloadStart, unloadEnd);
    assert.ok(unloadSlice.includes('typedRef.current.length > 5'), 'beforeunload checks synchronous typedRef');
    assert.ok(
      unloadSlice.includes('}, [startTime, isCompleted]);'),
      'beforeunload effect must NOT recreate on typed.length changes'
    );
  });

  it('WorkstationPage eliminates broken WorkstationToolbar memo callbacks and dead per-keystroke scans', () => {
    assert.ok(workstationSrc.includes('onOpenSoundSystem={handleOpenSoundSystem}'));
    assert.ok(workstationSrc.includes('const toggleKeyboardGuide = useCallback('));
    assert.ok(workstationSrc.includes('const toggleHandGuide = useCallback('));
    assert.ok(
      workstationSrc.includes('}, [focusMode, syncInputCaret, focusInputAndSyncCaret]);'),
      'handleToggleFocusMode must remain stable during typing'
    );
    assert.ok(!workstationSrc.includes('const [mistakes, setMistakes]'));
    assert.ok(!workstationSrc.includes('const [correctKeystrokes, setCorrectKeystrokes]'));
    assert.ok(!workstationSrc.includes('const [backspaces, setBackspaces]'));
    assert.ok(!workstationSrc.includes('const [errorHistory, setErrorHistory]'));
    assert.ok(!workstationSrc.includes('const liveUncorrected'));
  });

  it('WorkstationPage guards async config/user preference effects against mid-typing reset', () => {
    assert.ok(
      workstationSrc.includes('if (config?.default_duration && !user?.id && !startTimeRef.current && typedRef.current.length === 0)'),
      'Config hydration must not reset an in-progress typing session'
    );
    assert.ok(
      workstationSrc.includes('if (user?.preferences && !startTimeRef.current && typedRef.current.length === 0)'),
      'User preferences hydration must not reset an in-progress typing session'
    );
  });

  it('LessonPlayer eliminates double keydown render, dead transient state, and ResizeObserver scrollLine churn', () => {
    const keydownStart = lessonPlayerSrc.indexOf('const handleInputKeyDown = useCallback(');
    const keydownEnd = lessonPlayerSrc.indexOf('const handleInputChange = useCallback(');
    const keydownSlice = lessonPlayerSrc.slice(keydownStart, keydownEnd);
    assert.ok(keydownSlice.includes('pendingKeystrokeRef.current'), 'Keydown stores physical key in ref');
    assert.ok(!keydownSlice.includes('setLastKeystroke('), 'Keydown must not trigger synchronous state re-render');

    assert.ok(lessonPlayerSrc.includes('lessonMetricsRef = useRef('));
    assert.ok(!lessonPlayerSrc.includes('const [totalStrokes, setTotalStrokes]'));
    assert.ok(!lessonPlayerSrc.includes('const [maxStreak, setMaxStreak]'));
    assert.ok(!lessonPlayerSrc.includes('const [backspaces, setBackspaces]'));
    assert.ok(
      lessonPlayerSrc.includes('}, [isCompleted, targetText, playClick, lesson]);'),
      'handleInputChange must not recreate per keystroke'
    );
    assert.ok(
      lessonPlayerSrc.includes('}, [targetText, measureVisualLines]);'),
      'ResizeObserver effect must not tear down and re-query DOM on every scrollLine transition'
    );
  });

  it('KeyboardGuide drives pressed key animation via DOM refs instead of React state setters', () => {
    assert.ok(keyboardGuideSrc.includes('activePressedKeyRef = useRef(null)'));
    assert.ok(keyboardGuideSrc.includes('keyGroupRefs = useRef({})'));
    assert.ok(!keyboardGuideSrc.includes('activePressedKeyId'));
    assert.ok(keyboardGuideSrc.includes('if (!isVisible)'), 'KeyboardGuide clears pressed ref when hidden');
  });

  it('WorkstationPage keeps startTimeRef synchronized across start, reset, and switch mode', () => {
    assert.ok(workstationSrc.includes('if (!startTimeRef.current && val.length > 0)'));
    assert.ok(workstationSrc.includes('startTimeRef.current = now;'));
    assert.ok(workstationSrc.includes('startTimeRef.current = null;'));
    assert.ok(workstationSrc.includes('startTimeRef.current = target.startTime;'));
    assert.ok(lessonPlayerSrc.includes('if (isCompleted || completionFiredRef.current || !targetText) return;'));
  });

  it('HeroSection uses ref-backed transient counters and batches keydown with pendingKeystrokeRef', () => {
    assert.ok(heroSectionSrc.includes('heroMetricsRef = useRef('));
    assert.ok(heroSectionSrc.includes('pendingKeystrokeRef = useRef(null)'));
    assert.ok(!heroSectionSrc.includes('const [backspaces, setBackspaces]'));
  });
});
