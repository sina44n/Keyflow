import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useImperativeHandle, forwardRef } from 'react';
import {
  RotateCcw, ArrowLeft,
  Keyboard, Hand,
  Zap, Target, Flame, Clock, ChevronDown,
} from 'lucide-react';
import { Button } from '../common/Button';
import { KeyboardGuide } from './KeyboardGuide';
import { AcademyResultsScreen } from './AcademyResultsScreen';
import { ThemeSwitcher } from '../common/ThemeSwitcher';
import { CapsLockNotification } from '../common/CapsLockNotification';
import { StickmanLoader } from '../common/StickmanLoader';
import {
  loadStageCurriculum,
  getLessonCached,
  prefetchStageCurriculum,
} from '../../data/curriculumLoader';
import {
  recordLessonResult, calculateStars,
  getGuidePreferences, saveGuidePreferences,
  getCurrentUserId, getLessonRecord,
} from '../../utils/lessonProgress';
import { useFoxMascot } from '../../context/FoxMascotReactContext';
import { FoxMascot } from '../common/FoxMascot';
import { recordTelemetrySession } from '../../utils/telemetryStorage';
import { practiceAPI } from '../../utils/api';
import { getAuthoritativeFingerForChar } from '../../utils/touchTypingMap';
import { SoundSelector } from '../common/SoundSelector';
import { useKeyboardSound } from '../../context/SoundContext';
import {
  countCorrectChars,
  calculateGrossWpm,
  calculateRawAccuracy,
  calculateFinalTextAccuracy,
  calculateNetWpm,
  countUncorrectedErrors,
} from '../../utils/typingFeedback';
import { useI18n } from '../../i18n/I18nContext';
import {
  calculateViewportScroll,
  calculateTotalVisualLines,
  calculateActiveRow,
  isReducedMotionPreferred,
} from '../../utils/fourLineScroll';
import { useUniversalTypingFocus } from '../../utils/useUniversalTypingFocus';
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
} from '../../utils/typingDomRenderer';

const LESSON_WORD_BASE_CLASS = 'inline-block px-1 py-0.5 -my-0.5 rounded-md border';
const LESSON_WORD_IDLE_CLASS = `${LESSON_WORD_BASE_CLASS} border-transparent`;
const LESSON_WORD_ACTIVE_CLASS = `${LESSON_WORD_BASE_CLASS} border-[var(--accent,#FF1744)]/60 bg-[color-mix(in_srgb,var(--accent,#FF1744)_15%,transparent)]`;

const LessonCharSpan = React.memo(function LessonCharSpan({
  index,
  char,
  className,
  isCurrent,
  status,
  registerSpanRef,
}) {
  const bindRef = useCallback(
    (el) => {
      registerSpanRef(index, el);
    },
    [index, registerSpanRef]
  );

  return (
    <span
      ref={bindRef}
      className={className}
      style={isCurrent ? { color: 'var(--text-primary)' } : undefined}
      data-char-status={status}
    >
      {char}
    </span>
  );
});

// ── MEMOIZED WORD COMPONENT (Single DOM span per char, zero geometry shifts, imperative O(1) active state) ──
const LessonWord = React.memo(
  function LessonWord({
    word,
    snapshotTyped,
    targetText,
    isCompleted,
    snapshotCorrectedIndices,
    registerSpanRef,
    registerWordRef,
  }) {
    const bindWord = useCallback(
      (el) => {
        if (!word.isSpace) {
          registerWordRef(word.tokenIdx, el);
        }
      },
      [word.isSpace, word.tokenIdx, registerWordRef]
    );

    if (word.isSpace) {
      return (
        <span className="inline">
          {word.chars.map((sp, spIdx) => {
            const absoluteIdx = word.startIndex + spIdx;
            const visual = resolveSpanVisualState(
              absoluteIdx,
              snapshotTyped,
              targetText,
              isCompleted,
              snapshotCorrectedIndices,
              true
            );
            return (
              <LessonCharSpan
                key={absoluteIdx}
                index={absoluteIdx}
                char={sp === ' ' ? ' ' : sp}
                className={visual.className}
                isCurrent={visual.isCurrent}
                status={visual.status}
                registerSpanRef={registerSpanRef}
              />
            );
          })}
        </span>
      );
    }

    const currentTypedIndex = snapshotTyped.length;
    const isCurrentWord =
      currentTypedIndex >= word.startIndex &&
      currentTypedIndex <= word.endIndex &&
      !isCompleted;

    return (
      <span
        ref={bindWord}
        data-lesson-word="true"
        className={isCurrentWord ? LESSON_WORD_ACTIVE_CLASS : LESSON_WORD_IDLE_CLASS}
      >
        {word.chars.map((char, charIdx) => {
          const charAbsoluteIdx = word.startIndex + charIdx;
          const visual = resolveSpanVisualState(
            charAbsoluteIdx,
            snapshotTyped,
            targetText,
            isCompleted,
            snapshotCorrectedIndices,
            false
          );
          return (
            <LessonCharSpan
              key={charAbsoluteIdx}
              index={charAbsoluteIdx}
              char={char}
              className={visual.className}
              isCurrent={visual.isCurrent}
              status={visual.status}
              registerSpanRef={registerSpanRef}
            />
          );
        })}
      </span>
    );
  }
);

// ── MEMOIZED NAVBAR (Zero re-renders during active typing) ───────────────────
const LessonNavbar = React.memo(function LessonNavbar({
  onBack,
  stageId,
  lessonNum,
  lessonId,
  lessonTitle,
  handleReset,
  toggleKeyboardGuide,
  keyboardGuideOn,
  toggleHandGuide,
  handGuideOn,
}) {
  return (
    <nav
      className="w-full relative z-30 border-b border-[var(--border,#1e293b)] backdrop-blur-md shrink-0"
      style={{
        background: 'color-mix(in srgb, var(--bg-surface, #0c1322) 80%, transparent)',
      }}
    >
      <div className="w-full px-2.5 sm:px-8 h-14 sm:h-16 flex items-center justify-between relative">
        {/* Left: Brand & Breadcrumb */}
        <div className="flex items-center gap-2 sm:gap-4 z-10 shrink-0">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="flex items-center gap-1.5 transition-colors cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              aria-label="Back to Academy"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}

          {/* KEYFLOW Logo */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            <div
              className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center shadow-xs"
              style={{ background: 'var(--accent, #FF1744)' }}
            >
              <Keyboard className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-white" />
            </div>
            <span className="font-mono text-sm font-extrabold tracking-wider hidden sm:inline text-[var(--text-primary)]">
              KEY<span style={{ color: 'var(--accent, #FF1744)' }}>FLOW</span>
            </span>
          </div>

          {/* Breadcrumb: Academy / Stage 1 / Level 1 (S1-L001) */}
          <div className="flex items-center gap-1.5 text-xs font-mono text-[var(--text-muted)]">
            <span className="opacity-40 hidden sm:inline">/</span>
            <span className="hidden sm:inline">Stage {stageId || 1}</span>
            <span className="opacity-40">/</span>
            <span className="font-semibold text-[var(--accent,#FF1744)]">
              Level {lessonNum} <span className="opacity-60 hidden md:inline">({lessonId})</span>
            </span>
          </div>
        </div>

        {/* Center: Lesson Title */}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none hidden lg:block max-w-[360px] truncate text-center">
          <span className="text-[15px] font-medium text-[var(--text-primary)] tracking-wide pointer-events-auto">
            {lessonTitle}
          </span>
        </div>

        {/* Right: Controls & Profile */}
        <div className="flex items-center gap-0.5 sm:gap-2 z-10 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            title="Restart lesson (Esc)"
            aria-label="Restart lesson"
            className="p-1.5 sm:p-2 rounded-lg transition-colors cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>

          <button
            type="button"
            onClick={toggleKeyboardGuide}
            title={`Keyboard Guide: ${keyboardGuideOn ? 'ON' : 'OFF'}`}
            aria-label={`Keyboard Guide ${keyboardGuideOn ? 'on' : 'off'}`}
            className="p-1.5 sm:p-2 rounded-lg transition-colors cursor-pointer"
            style={{ color: keyboardGuideOn ? 'var(--accent, #FF1744)' : 'var(--text-muted)' }}
          >
            <Keyboard className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>

          <button
            type="button"
            onClick={toggleHandGuide}
            title={`Hand Guide: ${handGuideOn ? 'ON' : 'OFF'}`}
            aria-label={`Hand Guide ${handGuideOn ? 'on' : 'off'}`}
            className="p-1.5 sm:p-2 rounded-lg transition-colors cursor-pointer"
            style={{ color: handGuideOn ? 'var(--accent, #FF1744)' : 'var(--text-muted)' }}
          >
            <Hand className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>

          <SoundSelector variant="navbar" />
          <div className="hidden sm:block w-px h-5 mx-1 bg-[var(--border,#1e293b)]" />
          <ThemeSwitcher compact={true} />

          <div
            className="hidden sm:flex items-center gap-1.5 pl-2 py-1 pr-1.5 rounded-full cursor-pointer transition-colors border border-[var(--border,#1e293b)] bg-[var(--bg-elevated,#131d31)]"
            title="User Account"
          >
            <div
              className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold font-mono text-white shadow-xs"
              style={{ background: 'var(--accent, #FF1744)' }}
            >
              S
            </div>
            <span className="hidden md:inline text-[11px] font-mono font-semibold tracking-wider px-1 text-[var(--text-primary)]">
              SINAN
            </span>
            <ChevronDown className="w-3 h-3 opacity-60 text-[var(--text-muted)]" />
          </div>
        </div>
      </div>
    </nav>
  );
});

// ── MEMOIZED PROGRESS BAR (Ref-updated width/percentage on keystrokes -> zero React re-renders) ──
const LessonProgressBar = React.memo(function LessonProgressBar({
  stageId,
  lessonNum,
  lessonId,
  unitLabel,
  progressTextRef,
  progressFillRef,
  mascotState,
}) {
  return (
    <div className="w-full mb-6 sm:mb-8">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] font-mono tracking-widest uppercase font-semibold text-[var(--text-muted,#64748b)]">
          STAGE {stageId || 1} · LEVEL {lessonNum} ({lessonId}) · {unitLabel || 'WORD ACCURACY'}
        </span>
        <div className="flex items-center gap-2.5 shrink-0">
          {mascotState && <FoxMascot expression={mascotState} size="xs" className="shrink-0" />}
          <span
            ref={progressTextRef}
            data-no-transition="true"
            className="text-xs font-mono font-bold text-[var(--accent,#FF1744)]"
          />
        </div>
      </div>

      <div
        className="w-full rounded-full overflow-hidden bg-[color-mix(in_srgb,var(--border,#1e293b)_70%,transparent)]"
        style={{ height: '3px' }}
      >
        <div
          ref={progressFillRef}
          data-no-transition="true"
          className="h-full w-full rounded-full will-change-transform"
          style={{
            transformOrigin: 'left center',
            transform: 'scaleX(0)',
            background: 'var(--accent, #FF1744)',
          }}
        />
      </div>
    </div>
  );
});

// ── MEMOIZED 4-STAT METRIC ROW (Zero per-keystroke React commits) ────────────
const LessonMetricStrip = React.memo(function LessonMetricStrip({
  wpmRef,
  accuracyRef,
  streakRef,
  timeRef,
  t,
}) {
  const stats = [
    {
      icon: Zap,
      label: t('common.wpm'),
      valueRef: wpmRef,
      iconColor: 'var(--accent, #FF1744)',
    },
    {
      icon: Target,
      label: t('common.accuracy'),
      valueRef: accuracyRef,
      iconColor: '#F59E0B',
    },
    {
      icon: Flame,
      label: t('common.streak'),
      valueRef: streakRef,
      iconColor: '#F97316',
    },
    {
      icon: Clock,
      label: t('common.time'),
      valueRef: timeRef,
      iconColor: '#38BDF8',
    },
  ];

  return (
    <div className="w-full grid grid-cols-4 gap-0 mb-8 sm:mb-10 items-center justify-between">
      {stats.map((stat, i) => {
        const Icon = stat.icon;
        return (
          <div
            key={stat.label}
            className="flex flex-col items-center justify-center py-2 px-0.5 sm:px-1 relative min-w-0"
          >
            {i > 0 && (
              <div className="absolute left-0 top-1/2 -translate-y-1/2 w-px h-8 bg-[var(--border,#1e293b)] opacity-60" />
            )}
            <div className="flex items-center gap-1 sm:gap-1.5 mb-1 sm:mb-1.5">
              <Icon className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0" style={{ color: stat.iconColor }} aria-hidden="true" />
              <span className="text-[9px] sm:text-[11px] font-mono uppercase tracking-widest text-[var(--text-muted,#64748b)]">
                {stat.label}
              </span>
            </div>
            <div
              ref={stat.valueRef}
              data-no-transition="true"
              className="text-lg sm:text-2xl md:text-3xl font-mono font-medium tracking-tight text-[var(--text-primary)]"
            />
          </div>
        );
      })}
    </div>
  );
});

// ── ISOLATED KEYBOARD + HAND GUIDE BRIDGE (Zero per-keystroke React commits) ──
const LessonKeyboardSection = React.memo(
  forwardRef(function LessonKeyboardSection({ initialTargetChar, keyboardGuideOn, handGuideOn }, ref) {
    const innerBridgeRef = useRef(null);

    const handleBridgeReady = useCallback((api) => {
      innerBridgeRef.current = api;
    }, []);

    const sync = useCallback((targetChar, lastKeystroke = null) => {
      innerBridgeRef.current?.sync(targetChar, lastKeystroke);
    }, []);

    useImperativeHandle(ref, () => ({ sync }), [sync]);

    return (
      <div className="w-full min-w-0 flex items-center justify-center">
        <div className="relative w-full max-w-[820px]">
          <CapsLockNotification
            className="left-1 sm:left-2 -top-8 sm:-top-9"
            id="lesson-capslock-notification"
            data-testid="lesson-capslock-notification"
          />
          <KeyboardGuide
            targetChar={initialTargetChar}
            lastKeystroke={null}
            isVisible={keyboardGuideOn}
            handGuideVisible={handGuideOn}
            onBridgeReady={handleBridgeReady}
          />
        </div>
      </div>
    );
  })
);

// ── MEMOIZED DUAL PILL GUIDE TOGGLES & MOTIVATIONAL FOOTER ───────────────────
const LessonFooterToggles = React.memo(function LessonFooterToggles({
  keyboardGuideOn,
  handGuideOn,
  toggleKeyboardGuide,
  toggleHandGuide,
}) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-4 mt-6 max-w-full px-2">
        {/* Keyboard Guide Toggle */}
        <button
          type="button"
          onClick={toggleKeyboardGuide}
          aria-pressed={keyboardGuideOn}
          aria-label={`Keyboard guide ${keyboardGuideOn ? 'on' : 'off'}`}
          className="flex items-center gap-1.5 sm:gap-2.5 px-2.5 py-1 sm:px-4 sm:py-2 rounded-full border border-[var(--border,#1e293b)] bg-[color-mix(in_srgb,var(--bg-surface,#0c1322)_70%,transparent)] backdrop-blur-xs cursor-pointer transition-all duration-150 hover:border-[var(--text-muted)] shrink-0"
        >
          <Keyboard className="w-3.5 h-3.5 text-[var(--text-muted)]" aria-hidden="true" />
          <span className="text-[11px] sm:text-xs font-mono text-[var(--text-secondary)]">
            Keyboard guide
          </span>
          <span
            className="text-[11px] sm:text-xs font-bold font-mono"
            style={{ color: keyboardGuideOn ? 'var(--accent, #FF1744)' : 'var(--text-muted)' }}
          >
            {keyboardGuideOn ? 'ON' : 'OFF'}
          </span>
          <div
            className="relative rounded-full transition-colors ml-1"
            style={{
              width: '32px',
              height: '18px',
              background: keyboardGuideOn ? 'var(--accent, #FF1744)' : 'var(--bg-elevated, #1e293b)',
              border: '1px solid',
              borderColor: keyboardGuideOn ? 'var(--accent, #FF1744)' : 'var(--border, #334155)',
            }}
          >
            <div
              className="absolute rounded-full transition-all"
              style={{
                width: '12px',
                height: '12px',
                top: '2px',
                left: keyboardGuideOn ? '16px' : '2px',
                background: keyboardGuideOn ? '#ffffff' : 'var(--text-muted)',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                transition: 'left 150ms ease, background 150ms ease',
              }}
            />
          </div>
        </button>

        {/* Hand Guide Toggle */}
        <button
          type="button"
          onClick={toggleHandGuide}
          aria-pressed={handGuideOn}
          aria-label={`Hand guide ${handGuideOn ? 'on' : 'off'}`}
          className="flex items-center gap-1.5 sm:gap-2.5 px-2.5 py-1 sm:px-4 sm:py-2 rounded-full border border-[var(--border,#1e293b)] bg-[color-mix(in_srgb,var(--bg-surface,#0c1322)_70%,transparent)] backdrop-blur-xs cursor-pointer transition-all duration-150 hover:border-[var(--text-muted)] shrink-0"
        >
          <Hand className="w-3.5 h-3.5 text-[var(--text-muted)]" aria-hidden="true" />
          <span className="text-[11px] sm:text-xs font-mono text-[var(--text-secondary)]">
            Hand guide
          </span>
          <span
            className="text-[11px] sm:text-xs font-bold font-mono"
            style={{ color: handGuideOn ? 'var(--accent, #FF1744)' : 'var(--text-muted)' }}
          >
            {handGuideOn ? 'ON' : 'OFF'}
          </span>
          <div
            className="relative rounded-full transition-colors ml-1"
            style={{
              width: '32px',
              height: '18px',
              background: handGuideOn ? 'var(--accent, #FF1744)' : 'var(--bg-elevated, #1e293b)',
              border: '1px solid',
              borderColor: handGuideOn ? 'var(--accent, #FF1744)' : 'var(--border, #334155)',
            }}
          >
            <div
              className="absolute rounded-full transition-all"
              style={{
                width: '12px',
                height: '12px',
                top: '2px',
                left: handGuideOn ? '16px' : '2px',
                background: handGuideOn ? '#ffffff' : 'var(--text-muted)',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                transition: 'left 150ms ease, background 150ms ease',
              }}
            />
          </div>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 mt-6 sm:mt-8 text-[11px] sm:text-xs font-mono text-[var(--text-muted,#64748b)] text-center px-4">
        <div className="hidden sm:block w-12 sm:w-16 h-px bg-[var(--border,#1e293b)] opacity-60" />
        <span>Keep your eyes on the text</span>
        <span className="opacity-40">•</span>
        <span>Relax your hands</span>
        <div className="hidden sm:block w-12 sm:w-16 h-px bg-[var(--border,#1e293b)] opacity-60" />
      </div>
    </>
  );
});

/**
 * LessonPlayer — Masterpiece Typing Workstation matching the reference design.
 * 
 * Symmetrical, centered 780px content column aligning:
 * 1. Slim glowing progress bar & subtitle header
 * 2. Floating monospace passage with active-word focus pill & blinking caret
 * 3. 4-stat metric strip with vertical dividers
 * 4. Precision ANSI 60% Virtual Keyboard with Realistic Human Hand Guide
 * 5. Lower guide toggles and motivational footer
 */
export const LessonPlayer = ({
  stageId,
  lessonNum = 1,
  onBack,
  onNextLesson,
  onNextStage,
  hasNextLesson = true,
  hasNextStage = false,
  stage: legacyStage,
}) => {
  const { t } = useI18n();
  // ── Resolve lesson data from stage cache or async stage chunk ───────────
  const requestKey = `${stageId || ''}:${lessonNum || ''}`;
  const syncLesson = useMemo(() => {
    if (stageId && lessonNum) {
      const cached = getLessonCached(stageId, lessonNum);
      if (cached) return cached;
    }
    if (legacyStage) {
      return {
        id: `stage-${legacyStage.id}-lesson-001`,
        stageId: legacyStage.id, lessonNum: 1,
        stageTitle: legacyStage.title, title: legacyStage.title,
        unitLabel: legacyStage.subtitle || '', unit: 1,
        objective: legacyStage.objective, badge: legacyStage.badge,
        targetKeys: legacyStage.keys, homeKeys: legacyStage.homeKeys,
        exerciseText: legacyStage.exercise, difficulty: 'beginner',
        targetWpm: legacyStage.targetWpm, targetAccuracy: legacyStage.targetAccuracy,
        estimatedSeconds: legacyStage.estimatedSeconds,
        isAssessment: false, isMilestone: false, guidance: legacyStage.guidance,
      };
    }
    return null;
  }, [stageId, lessonNum, legacyStage]);

  const [asyncLessonState, setAsyncLessonState] = useState({
    key: null,
    lesson: null,
    error: null,
  });
  const [loadRetryNonce, setLoadRetryNonce] = useState(0);
  const lessonLoadSeqRef = useRef(0);

  const lesson = syncLesson || (asyncLessonState.key === requestKey ? asyncLessonState.lesson : null);
  const lessonLoadError = !lesson && asyncLessonState.key === requestKey ? asyncLessonState.error : null;

  useEffect(() => {
    if (syncLesson || !stageId || !lessonNum) return undefined;

    const reqSeq = ++lessonLoadSeqRef.current;
    let cancelled = false;

    loadStageCurriculum(stageId)
      .then((stageLessons) => {
        if (cancelled || reqSeq !== lessonLoadSeqRef.current) return;
        const idx = (parseInt(lessonNum, 10) || 1) - 1;
        const resolved = stageLessons[idx] || null;
        if (!resolved) {
          setAsyncLessonState({
            key: requestKey,
            lesson: null,
            error: `Lesson S${stageId}-L${String(lessonNum).padStart(3, '0')} could not be found.`,
          });
          return;
        }
        setAsyncLessonState({
          key: requestKey,
          lesson: resolved,
          error: null,
        });
      })
      .catch((err) => {
        if (cancelled || reqSeq !== lessonLoadSeqRef.current) return;
        setAsyncLessonState({
          key: requestKey,
          lesson: null,
          error: err?.message || `Failed to load Stage ${stageId} curriculum.`,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [syncLesson, stageId, lessonNum, requestKey, loadRetryNonce]);

  // Conservative boundary prefetch only near the end of a stage
  useEffect(() => {
    const sId = parseInt(stageId, 10);
    const lNum = parseInt(lessonNum, 10);
    if (sId >= 1 && sId < 10 && lNum >= 690) {
      prefetchStageCurriculum(sId + 1);
    }
  }, [stageId, lessonNum]);

  // ── Guide preferences ────────────────────────────────────────────────────
  const [keyboardGuideOn, setKeyboardGuideOn] = useState(() => getGuidePreferences().keyboardGuide);
  const keyboardGuideOnRef = useRef(keyboardGuideOn);
  const [handGuideOn, setHandGuideOn] = useState(() => getGuidePreferences().handGuide);
  const handGuideOnRef = useRef(handGuideOn);

  // ── Typing state & DOM refs (decoupled per-keystroke updates; zero full-page commits while typing) ──
  const [startTime, setStartTime] = useState(null);
  const startTimeRef = useRef(null);
  const elapsedSecondsRef = useRef(0);
  const correctedIndicesRef = useRef(new Set());
  const [isCompleted, setIsCompleted] = useState(false);
  const isCompletedRef = useRef(false);
  const { playClick } = useKeyboardSound();
  const [completedResult, setCompletedResult] = useState(null);

  const {
    mascotState,
    setPracticeContext,
    clearPracticeContext,
    notifySessionCompleted,
  } = useFoxMascot();
  const setPracticeContextRef = useRef(setPracticeContext);
  setPracticeContextRef.current = setPracticeContext;
  const clearPracticeContextRef = useRef(clearPracticeContext);
  clearPracticeContextRef.current = clearPracticeContext;
  const notifySessionCompletedRef = useRef(notifySessionCompleted);
  notifySessionCompletedRef.current = notifySessionCompleted;
  const lessonErrorTimestampsRef = useRef([]);
  const lessonBurstTriggeredRef = useRef(false);
  const lessonBreakTriggeredRef = useRef(false);
  const lessonAccumulatedActiveMsRef = useRef(0);

  const viewportRef = useRef(null);
  const textTrackRef = useRef(null);
  const activeCharSpanRef = useRef(null);
  const spanRefs = useRef([]);
  const wordElRefs = useRef([]);
  const caretRef = useRef(null);
  const charGeomCacheRef = useRef({});
  const lastActiveWordIdxRef = useRef(-1);
  const renderedLengthRef = useRef(0);

  const progressTextRef = useRef(null);
  const progressFillRef = useRef(null);
  const wpmMetricRef = useRef(null);
  const accuracyMetricRef = useRef(null);
  const streakMetricRef = useRef(null);
  const timeMetricRef = useRef(null);
  const guideBridgeRef = useRef(null);

  const [scrollLine, setScrollLine] = useState(0);
  const scrollLineRef = useRef(0);
  const [scrollOffsetPx, setScrollOffsetPx] = useState(0);
  const scrollOffsetPxRef = useRef(0);
  const [isMultiLine, setIsMultiLine] = useState(false);
  const isMultiLineRef = useRef(false);
  const cachedLineHeightRef = useRef(null);
  const cachedBaseOffsetTopRef = useRef(null);
  const lastActiveOffsetTopRef = useRef(null);
  const lastActiveRowRef = useRef(null);

  const inputRef = useRef(null);
  const timerRef = useRef(null);
  const completionFiredRef = useRef(false);
  const streakRef = useRef(0);
  const lessonMetricsRef = useRef({
    totalStrokes: 0,
    correctStrokes: 0,
    mistakes: 0,
    backspaces: 0,
    streak: 0,
    maxStreak: 0,
  });
  const charStatsRef = useRef({});
  const lastKeystrokeTimeRef = useRef(null);
  const typedRef = useRef('');
  const pendingKeystrokeRef = useRef(null);

  const [trackRenderState, setTrackRenderState] = useState(() => ({
    version: 0,
    snapshotTyped: '',
    snapshotCorrectedIndices: new Set(),
  }));
  const [windowState, setWindowState] = useState(() => ({
    text: '',
    end: INITIAL_TEXT_WINDOW,
  }));

  // Authoritative active typing duration tracking (excludes idle periods & tab blur)
  const totalActiveMsRef = useRef(0);
  const runningSegmentStartRef = useRef(null);
  const lastTypingActionRef = useRef(null);

  const targetText = lesson?.exerciseText ?? '';
  const targetTextRef = useRef(targetText);
  const lessonDomHelpersRef = useRef({
    syncActiveWordHighlight: () => {},
    syncLessonScrollForTop: () => {},
    updateLessonHudDom: () => {},
    syncFullLessonDom: () => {},
  });

  const updateLessonHudDom = useCallback(() => {
    const m = lessonMetricsRef.current;
    const totalValid = (m.correctStrokes + m.mistakes) > 0
      ? (m.correctStrokes + m.mistakes)
      : (m.totalStrokes || 0);
    const secs = elapsedSecondsRef.current;
    const wpmVal = startTimeRef.current && secs >= 0.5 ? calculateGrossWpm(totalValid, secs) : 0;
    const accVal = (m.correctStrokes + m.mistakes) > 0
      ? calculateRawAccuracy(m.correctStrokes, m.mistakes)
      : 100;
    const tText = targetTextRef.current;
    const pct = tText ? Math.min(100, Math.round((typedRef.current.length / tText.length) * 100)) : 0;
    const timeStr = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;

    if (wpmMetricRef.current) wpmMetricRef.current.textContent = String(wpmVal);
    if (accuracyMetricRef.current) accuracyMetricRef.current.textContent = `${accVal}%`;
    if (streakMetricRef.current) streakMetricRef.current.textContent = String(m.streak);
    if (timeMetricRef.current) timeMetricRef.current.textContent = timeStr;
    if (progressTextRef.current) progressTextRef.current.textContent = `${pct}%`;
    if (progressFillRef.current) {
      progressFillRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, pct / 100))})`;
    }
  }, []);

  // ── Reset ────────────────────────────────────────────────────────────────
  const handleReset = useCallback(() => {
    typedRef.current = '';
    if (inputRef.current) {
      inputRef.current.value = '';
    }
    setStartTime(null);
    startTimeRef.current = null;
    elapsedSecondsRef.current = 0;
    lessonMetricsRef.current = {
      totalStrokes: 0,
      correctStrokes: 0,
      mistakes: 0,
      backspaces: 0,
      streak: 0,
      maxStreak: 0,
    };
    correctedIndicesRef.current = new Set();
    streakRef.current = 0;
    charStatsRef.current = {};
    lastKeystrokeTimeRef.current = null;
    isCompletedRef.current = false;
    setIsCompleted(false);
    setCompletedResult(null);
    pendingKeystrokeRef.current = null;
    scrollLineRef.current = 0;
    scrollOffsetPxRef.current = 0;
    setScrollLine(0);
    setScrollOffsetPx(0);
    charGeomCacheRef.current = {};
    lastActiveWordIdxRef.current = -1;
    cachedLineHeightRef.current = null;
    cachedBaseOffsetTopRef.current = null;
    lastActiveOffsetTopRef.current = null;
    lastActiveRowRef.current = null;
    totalActiveMsRef.current = 0;
    runningSegmentStartRef.current = null;
    lastTypingActionRef.current = null;
    if (viewportRef.current) {
      viewportRef.current.scrollTo({ top: 0, behavior: 'instant' });
      viewportRef.current.scrollTop = 0;
    }
    completionFiredRef.current = false;
    clearInterval(timerRef.current);
    lessonErrorTimestampsRef.current = [];
    lessonBurstTriggeredRef.current = false;

    const tText = targetTextRef.current;
    setWindowState({
      text: tText,
      end: computeWordAlignedWindowEnd(tText, INITIAL_TEXT_WINDOW),
    });
    setTrackRenderState((prev) => ({
      version: prev.version + 1,
      snapshotTyped: '',
      snapshotCorrectedIndices: new Set(),
    }));
    guideBridgeRef.current?.sync(tText[0] ?? null, null);
    updateLessonHudDom();
    setTimeout(() => { if (inputRef.current) inputRef.current.focus(); }, 50);
  }, [updateLessonHudDom]);

  // Universal Typing Input Focus: immediate typing readiness without requiring a click
  useUniversalTypingFocus({
    inputRef,
    isActive: Boolean(lesson) && !isCompleted && !completedResult,
    disabled: isCompleted || Boolean(completedResult) || !lesson,
    onKeystroke: (k) => {
      if (keyboardGuideOnRef.current || handGuideOnRef.current) {
        guideBridgeRef.current?.sync(targetTextRef.current[typedRef.current.length] ?? null, k);
      }
    },
    onDirectInput: (val) => handleInputChange({ target: { value: val } }),
  });

  useEffect(() => { handleReset(); }, [lesson?.id, handleReset]);

  // Tab visibility changes: pause active timing segment immediately when tab loses focus
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) {
        if (runningSegmentStartRef.current) {
          totalActiveMsRef.current += Date.now() - runningSegmentStartRef.current;
          runningSegmentStartRef.current = null;
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Visual QA & Dev Preview Hook for Results Screen
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.search.includes('dev_results=true')) {
      const mockResult = window.__KEYFLOW_MOCK_LESSON_RESULT__ || {
        wpm: 48,
        grossWpm: 48,
        accuracy: 100,
        rawAccuracy: 100,
        finalTextAccuracy: 100,
        mistakes: 0,
        duration: 8,
        stars: 5,
        passed: true,
        netWpm: 48,
      };
      setCompletedResult(mockResult);
      setIsCompleted(true);
    }
  }, []);

  // ── Parse words & O(1) index tables for fixed-geometry passage rendering ─
  const { words, charToWordIdx, isSpaceChar } = useMemo(() => {
    if (!targetText) return { words: [], charToWordIdx: [], isSpaceChar: [] };
    const tokens = [];
    const wordMap = new Int32Array(targetText.length);
    wordMap.fill(-1);
    const spaceFlags = new Uint8Array(targetText.length);
    let currentIndex = 0;
    const parts = targetText.split(/(\s+)/);

    parts.forEach((part) => {
      if (!part) return;
      const isSpace = /^\s+$/.test(part);
      const startIndex = currentIndex;
      const endIndex = startIndex + part.length;
      const tokenIdx = tokens.length;
      tokens.push({
        text: part,
        chars: part.split(''),
        isSpace,
        tokenIdx,
        startIndex,
        endIndex,
        key: `${startIndex}-${part}`,
      });
      for (let i = startIndex; i < endIndex; i++) {
        wordMap[i] = isSpace ? -1 : tokenIdx;
        if (isSpace) spaceFlags[i] = 1;
      }
      if (isSpace && tokenIdx > 0 && !tokens[tokenIdx - 1].isSpace) {
        wordMap[startIndex] = tokenIdx - 1;
      }
      currentIndex = endIndex;
    });
    return { words: tokens, charToWordIdx: wordMap, isSpaceChar: spaceFlags };
  }, [targetText]);

  const activeWindowEnd =
    windowState.text === targetText
      ? windowState.end
      : computeWordAlignedWindowEnd(targetText, INITIAL_TEXT_WINDOW);

  const renderedWords = useMemo(() => {
    if (activeWindowEnd >= targetText.length) return words;
    return words.filter((w) => w.startIndex < activeWindowEnd);
  }, [words, activeWindowEnd, targetText.length]);

  const renderedTextLength = renderedWords.length
    ? renderedWords[renderedWords.length - 1].endIndex
    : 0;

  const wordLayoutRef = useRef({ charToWordIdx: [], isSpaceChar: [] });

  const registerSpanRef = useCallback((idx, el) => {
    spanRefs.current[idx] = el || null;
  }, []);

  const registerWordRef = useCallback((wordIdx, el) => {
    wordElRefs.current[wordIdx] = el || null;
  }, []);

  const syncActiveWordHighlight = useCallback((cursorIdx, completed) => {
    const nextWordIdx = !completed && cursorIdx >= 0 && cursorIdx < wordLayoutRef.current.charToWordIdx.length
      ? wordLayoutRef.current.charToWordIdx[cursorIdx]
      : -1;
    const prevWordIdx = lastActiveWordIdxRef.current;
    if (prevWordIdx !== nextWordIdx) {
      if (prevWordIdx >= 0 && wordElRefs.current[prevWordIdx]) {
        wordElRefs.current[prevWordIdx].className = LESSON_WORD_IDLE_CLASS;
      }
      if (nextWordIdx >= 0 && wordElRefs.current[nextWordIdx]) {
        wordElRefs.current[nextWordIdx].className = LESSON_WORD_ACTIVE_CLASS;
      }
      lastActiveWordIdxRef.current = nextWordIdx;
    }
  }, []);

  const syncLessonScrollForTop = useCallback((activeSpanTop, typedLen, prefersReduced) => {
    void prefersReduced;
    if (!viewportRef.current || !textTrackRef.current) return;

    if (!isMultiLineRef.current || isCompletedRef.current) {
      if (!isMultiLineRef.current && (scrollLineRef.current !== 0 || scrollOffsetPxRef.current !== 0)) {
        scrollLineRef.current = 0;
        scrollOffsetPxRef.current = 0;
        setScrollLine(0);
        setScrollOffsetPx(0);
        lastActiveRowRef.current = 0;
      }
      return;
    }

    if (typedLen === 0) {
      lastActiveOffsetTopRef.current = null;
      lastActiveRowRef.current = 0;
      if (scrollLineRef.current !== 0 || scrollOffsetPxRef.current !== 0) {
        scrollLineRef.current = 0;
        scrollOffsetPxRef.current = 0;
        setScrollLine(0);
        setScrollOffsetPx(0);
      }
      if (viewportRef.current.scrollTop !== 0) {
        viewportRef.current.scrollTop = 0;
      }
      return;
    }

    if (activeSpanTop === null || activeSpanTop === undefined) return;
    if (lastActiveOffsetTopRef.current !== null && activeSpanTop === lastActiveOffsetTopRef.current) {
      return;
    }

    const firstCharSpan = spanRefs.current[0] || textTrackRef.current.querySelector('.typing-char') || textTrackRef.current.firstElementChild;
    if (!firstCharSpan) return;

    if (cachedLineHeightRef.current === null) {
      cachedLineHeightRef.current =
        parseFloat(window.getComputedStyle(viewportRef.current).lineHeight) ||
        firstCharSpan.offsetHeight ||
        44;
    }
    const computedLineHeight = cachedLineHeightRef.current;

    if (cachedBaseOffsetTopRef.current === null) {
      cachedBaseOffsetTopRef.current = firstCharSpan.offsetTop;
    }
    const baseTop = cachedBaseOffsetTopRef.current;
    const activeRow = calculateActiveRow({ top: activeSpanTop }, { top: baseTop }, computedLineHeight);
    lastActiveOffsetTopRef.current = activeSpanTop;

    if (lastActiveRowRef.current !== null && activeRow === lastActiveRowRef.current) {
      return;
    }

    lastActiveRowRef.current = activeRow;
    const { targetScrollTop, scrollLine: targetLine } = calculateViewportScroll(activeRow, computedLineHeight);

    if (targetLine !== scrollLineRef.current || targetScrollTop !== scrollOffsetPxRef.current) {
      scrollLineRef.current = targetLine;
      scrollOffsetPxRef.current = targetScrollTop;
      setScrollLine(targetLine);
      setScrollOffsetPx(targetScrollTop);
    }

    if (viewportRef.current.scrollTop !== 0) {
      viewportRef.current.scrollTop = 0;
    }
  }, []);

  const syncFullLessonDom = useCallback(
    (animateCaret = false) => {
      const tText = targetTextRef.current;
      const renderedLen = renderedLengthRef.current;
      const curTyped = typedRef.current;
      const completed = isCompletedRef.current;
      const spans = spanRefs.current;
      const spaceFlags = wordLayoutRef.current.isSpaceChar;

      const activeIdx = getActiveSpanIndex(curTyped.length, tText.length);
      const canShowCaret = !completed && renderedLen > 0 && activeIdx >= 0 && activeIdx < renderedLen;
      const caretGeom = canShowCaret
        ? measureCaretGeometry({
            spanRefs: spans,
            charGeomCache: charGeomCacheRef.current,
            caretIdx: activeIdx,
            targetText: tText,
            preferPrevWordEdge: true,
            fallbackLineHeight: cachedLineHeightRef.current || 44,
          })
        : null;

      for (let i = 0; i < renderedLen; i++) {
        syncCharacterSpanElement(
          spans[i],
          i,
          curTyped,
          tText,
          completed,
          correctedIndicesRef.current,
          Boolean(spaceFlags[i])
        );
      }
      activeCharSpanRef.current = activeIdx >= 0 ? spans[activeIdx] || null : null;
      syncActiveWordHighlight(curTyped.length, completed);
      positionCaretOverlay(
        caretRef.current,
        caretGeom,
        'bar',
        canShowCaret,
        animateCaret && !isReducedMotionPreferred()
      );
      syncLessonScrollForTop(caretGeom ? caretGeom.spanTop : null, curTyped.length, isReducedMotionPreferred());
      updateLessonHudDom();
    },
    [syncActiveWordHighlight, syncLessonScrollForTop, updateLessonHudDom]
  );

  useLayoutEffect(() => {
    keyboardGuideOnRef.current = keyboardGuideOn;
    handGuideOnRef.current = handGuideOn;
    startTimeRef.current = startTime;
    isCompletedRef.current = isCompleted;
    scrollLineRef.current = scrollLine;
    scrollOffsetPxRef.current = scrollOffsetPx;
    isMultiLineRef.current = isMultiLine;
    targetTextRef.current = targetText;
    renderedLengthRef.current = renderedTextLength;
    wordLayoutRef.current = { charToWordIdx, isSpaceChar };
    lessonDomHelpersRef.current = {
      syncActiveWordHighlight,
      syncLessonScrollForTop,
      updateLessonHudDom,
      syncFullLessonDom,
    };

    if (spanRefs.current.length > renderedTextLength) {
      spanRefs.current.length = renderedTextLength;
    }

    if (!isCompleted) {
      syncFullLessonDom(false);
    } else {
      positionCaretOverlay(caretRef.current, null, 'bar', false, false);
    }

    if (keyboardGuideOn || handGuideOn) {
      guideBridgeRef.current?.sync(targetText[typedRef.current.length] ?? null, null);
    }
  }, [
    keyboardGuideOn,
    handGuideOn,
    startTime,
    isCompleted,
    scrollLine,
    scrollOffsetPx,
    isMultiLine,
    targetText,
    renderedTextLength,
    charToWordIdx,
    isSpaceChar,
    trackRenderState,
    syncActiveWordHighlight,
    syncLessonScrollForTop,
    updateLessonHudDom,
    syncFullLessonDom,
  ]);

  useEffect(() => {
    if (!lesson || isCompleted) {
      lessonErrorTimestampsRef.current = [];
      lessonBurstTriggeredRef.current = false;
      clearPracticeContextRef.current?.();
      return;
    }
    const sIdNum = Number(lesson.stageId || stageId || 1);
    const lNumInt = Number(lesson.lessonNum || lesson.levelNumber || lessonNum || 1);
    const existingRecord = getLessonRecord(sIdNum, lNumInt);
    const retriesWithoutPass = existingRecord && !existingRecord.completed ? Number(existingRecord.attempts || 0) : 0;
    const isHardStage = sIdNum >= 7 || Boolean(lesson.isAssessment) || lesson.difficulty === 'hard';

    setPracticeContextRef.current?.({
      isLesson: true,
      isActive: Boolean(startTime && !isCompleted),
      isRunning: Boolean(startTime && !isCompleted),
      isPaused: false,
      mode: 'lesson',
      difficulty: isHardStage ? 'hard' : 'normal',
      isFocusChallenge: Boolean(isHardStage),
      sameActivityRetriesWithoutProgress: retriesWithoutPass,
    });
  }, [lesson, stageId, lessonNum, startTime, isCompleted]);

  useEffect(() => {
    return () => {
      clearPracticeContextRef.current?.();
    };
  }, []);

  // ── Timer ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (startTime && !isCompleted) {
      timerRef.current = setInterval(() => {
        const runningMs = runningSegmentStartRef.current ? (Date.now() - runningSegmentStartRef.current) : 0;
        const totalMs = totalActiveMsRef.current + runningMs;
        const nextElapsed = Math.max(1, Math.floor(totalMs / 1000));
        if (nextElapsed !== elapsedSecondsRef.current) {
          elapsedSecondsRef.current = nextElapsed;
          updateLessonHudDom();
        }
        if (!lessonBreakTriggeredRef.current) {
          const cumulativeMs = lessonAccumulatedActiveMsRef.current + totalMs;
          if (cumulativeMs >= 45 * 60 * 1000) {
            lessonBreakTriggeredRef.current = true;
            setPracticeContextRef.current?.({ continuousPracticeMs: cumulativeMs });
          }
        }
        if (lessonBurstTriggeredRef.current) {
          const lastErrTs = lessonErrorTimestampsRef.current[lessonErrorTimestampsRef.current.length - 1] || 0;
          if (Date.now() - lastErrTs > 15000) {
            lessonBurstTriggeredRef.current = false;
            lessonErrorTimestampsRef.current = [];
            setPracticeContextRef.current?.({ recentErrorBurstCount: 0 });
          }
        }
      }, 500);
    } else {
      clearInterval(timerRef.current);
    }
    return () => clearInterval(timerRef.current);
  }, [startTime, isCompleted, updateLessonHudDom]);

  useEffect(() => {
    if (inputRef.current) inputRef.current.focus();
  }, []);

  // Measure total visual lines when text loads or container resizes (O(1) endpoint reads)
  const measureVisualLines = useCallback(() => {
    if (!viewportRef.current || !textTrackRef.current) return;
    charGeomCacheRef.current = {};
    cachedLineHeightRef.current = null;
    cachedBaseOffsetTopRef.current = null;
    lastActiveOffsetTopRef.current = null;
    lastActiveRowRef.current = null;

    const computedLineHeight =
      parseFloat(window.getComputedStyle(viewportRef.current).lineHeight) ||
      44;
    cachedLineHeightRef.current = computedLineHeight;

    const firstEl = spanRefs.current[0];
    const lastIdx = renderedLengthRef.current - 1;
    const lastEl = lastIdx >= 0 ? spanRefs.current[lastIdx] : null;
    let totalLines = 1;
    if (firstEl && lastEl) {
      totalLines = calculateTotalVisualLines(
        { top: firstEl.offsetTop },
        { top: lastEl.offsetTop },
        computedLineHeight
      );
    } else {
      const allChars = textTrackRef.current.querySelectorAll('.typing-char');
      if (allChars.length > 0) {
        const first = allChars[0].getBoundingClientRect();
        const last = allChars[allChars.length - 1].getBoundingClientRect();
        totalLines = calculateTotalVisualLines(first, last, computedLineHeight);
      }
    }

    const nextMultiLine = totalLines > 4;
    isMultiLineRef.current = nextMultiLine;
    setIsMultiLine(nextMultiLine);
  }, []);

  useEffect(() => {
    measureVisualLines();
    if (!textTrackRef.current) return;

    const handleResize = () => {
      measureVisualLines();
      lessonDomHelpersRef.current.syncFullLessonDom(false);
    };

    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(textTrackRef.current);
    }

    window.addEventListener('resize', handleResize);
    return () => {
      if (resizeObserver) resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
    };
  }, [targetText, measureVisualLines]);

  // ── Input handler (batched via refs to avoid double-render on keydown + per-keystroke closure recreation) ──
  const handleInputKeyDown = useCallback((e) => {
    if (isCompleted) return;
    if (e.key === 'Escape') return;
    if (e.key === 'Tab') {
      if (targetText && targetText[typedRef.current.length] === '\t') {
        e.preventDefault();
      } else {
        return;
      }
    }
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) {
      return;
    }
    pendingKeystrokeRef.current = { key: e.key, code: e.code, id: performance.now() };
  }, [isCompleted, targetText]);

  const handleInputChange = useCallback((e) => {
    if (isCompleted || completionFiredRef.current || !targetText) return;
    const value = e.target.value;
    const currentTyped = typedRef.current;
    const now = Date.now();
    const spaceFlags = wordLayoutRef.current.isSpaceChar;

    if (!startTimeRef.current && value.length > 0) {
      startTimeRef.current = now;
      setStartTime(now);
      runningSegmentStartRef.current = now;
      lastTypingActionRef.current = now;
      lastKeystrokeTimeRef.current = performance.now();
      charStatsRef.current = {};
    } else if (startTimeRef.current && !runningSegmentStartRef.current && value.length > 0) {
      runningSegmentStartRef.current = now;
      lastTypingActionRef.current = now;
    } else {
      lastTypingActionRef.current = now;
    }

    const willComplete = value.length >= targetText.length;
    const nextCaretIdx = getActiveSpanIndex(value.length, targetText.length);

    // STRICT READ-BEFORE-WRITE: measure next caret position before mutating any span/word class
    const caretGeom = !willComplete && nextCaretIdx >= 0 && nextCaretIdx < renderedLengthRef.current
      ? measureCaretGeometry({
          spanRefs: spanRefs.current,
          charGeomCache: charGeomCacheRef.current,
          caretIdx: nextCaretIdx,
          targetText,
          preferPrevWordEdge: true,
          fallbackLineHeight: cachedLineHeightRef.current || 44,
        })
      : null;

    const applyVisualTransition = (prevLen, nextVal, completedFlag, guideStroke) => {
      typedRef.current = nextVal;

      if (
        !completedFlag &&
        nextVal.length >= renderedLengthRef.current - WINDOW_EXPAND_BUFFER &&
        renderedLengthRef.current < targetText.length
      ) {
        const nextEnd = computeWordAlignedWindowEnd(targetText, nextVal.length + TEXT_WINDOW_STEP);
        setWindowState({ text: targetText, end: nextEnd });
      }

      syncCharacterSpanRange({
        spanRefs: spanRefs.current,
        prevLen,
        nextTyped: nextVal,
        targetText,
        renderedLen: renderedLengthRef.current,
        isCompleted: completedFlag,
        correctedIndices: correctedIndicesRef.current,
        isSpaceFn: (idx) => Boolean(spaceFlags[idx]),
      });
      activeCharSpanRef.current = nextCaretIdx >= 0 ? spanRefs.current[nextCaretIdx] || null : null;
      lessonDomHelpersRef.current.syncActiveWordHighlight(nextVal.length, completedFlag);
      const reducedMotion = isReducedMotionPreferred();
      positionCaretOverlay(
        caretRef.current,
        caretGeom,
        'bar',
        !completedFlag,
        !reducedMotion
      );
      lessonDomHelpersRef.current.syncLessonScrollForTop(caretGeom ? caretGeom.spanTop : null, nextVal.length, reducedMotion);
      lessonDomHelpersRef.current.updateLessonHudDom();

      if (guideStroke && (keyboardGuideOnRef.current || handGuideOnRef.current)) {
        guideBridgeRef.current?.sync(targetText[nextVal.length] ?? null, guideStroke);
      }
    };

    if (value.length < currentTyped.length) {
      // Backspace pressed: removes character, does NOT clear previous mistakes or alter error count
      const count = currentTyped.length - value.length;
      playClick(false);
      lastKeystrokeTimeRef.current = performance.now();
      streakRef.current = 0;
      lessonMetricsRef.current.streak = 0;
      lessonMetricsRef.current.backspaces += count;
      const strokeToSet = pendingKeystrokeRef.current && pendingKeystrokeRef.current.key === 'Backspace'
        ? pendingKeystrokeRef.current
        : { key: 'backspace', code: 'Backspace', id: performance.now() };
      pendingKeystrokeRef.current = null;
      applyVisualTransition(currentTyped.length, value, false, strokeToSet);
      return;
    }

    let runningCorrectStrokes = lessonMetricsRef.current.correctStrokes;
    let runningMistakes = lessonMetricsRef.current.mistakes;
    let addedStrokes = 0;
    let lastKey = '';
    const isBulkInput = (value.length - currentTyped.length) > 2;

    for (let i = currentTyped.length; i < value.length && i < targetText.length; i++) {
      const char = value[i];
      const expected = targetText[i];
      const isMatch = char === expected;
      lastKey = char;
      addedStrokes += 1;

      // Authentic per-character performance & interval tracking
      const charKey = expected === ' ' ? 'space' : (expected || '').toLowerCase();
      if (!charStatsRef.current[charKey]) {
        charStatsRef.current[charKey] = {
          char: expected,
          total: 0,
          correct: 0,
          incorrect: 0,
          intervalSumMs: 0,
          intervalCount: 0,
        };
      }
      const cEntry = charStatsRef.current[charKey];
      cEntry.total += 1;

      const nowPerf = performance.now();
      if (lastKeystrokeTimeRef.current) {
        const delta = Math.min(2500, Math.max(15, nowPerf - lastKeystrokeTimeRef.current));
        cEntry.intervalSumMs += delta;
        cEntry.intervalCount += 1;
      }
      lastKeystrokeTimeRef.current = nowPerf;

      if (isMatch) {
        cEntry.correct += 1;
        runningCorrectStrokes += 1;
        streakRef.current += 1;
        if (!isBulkInput) playClick(false);
      } else {
        cEntry.incorrect += 1;
        streakRef.current = 0;
        runningMistakes += 1;
        correctedIndicesRef.current.add(i);
        if (!isBulkInput) playClick(true);
        const errTs = Date.now();
        const errList = lessonErrorTimestampsRef.current;
        errList.push(errTs);
        while (errList.length > 0 && errTs - errList[0] > 15000) {
          errList.shift();
        }
        if (!lessonBurstTriggeredRef.current && errList.length >= 5) {
          lessonBurstTriggeredRef.current = true;
          setPracticeContextRef.current?.({ recentErrorBurstCount: errList.length });
        }
      }
    }
    if (isBulkInput && addedStrokes > 0) {
      playClick(runningMistakes > lessonMetricsRef.current.mistakes);
    }

    const currentStreakVal = streakRef.current;
    lessonMetricsRef.current.streak = currentStreakVal;
    lessonMetricsRef.current.maxStreak = Math.max(lessonMetricsRef.current.maxStreak, currentStreakVal);
    lessonMetricsRef.current.totalStrokes += addedStrokes;
    lessonMetricsRef.current.correctStrokes = runningCorrectStrokes;
    lessonMetricsRef.current.mistakes = runningMistakes;

    const strokeToSet = pendingKeystrokeRef.current &&
      (pendingKeystrokeRef.current.key === lastKey || pendingKeystrokeRef.current.key?.toLowerCase() === lastKey?.toLowerCase())
      ? pendingKeystrokeRef.current
      : (addedStrokes > 0 ? { key: lastKey, code: '', id: performance.now() } : null);
    pendingKeystrokeRef.current = null;
    applyVisualTransition(currentTyped.length, value, willComplete, strokeToSet);

    // Completion check
    if (value.length >= targetText.length && !completionFiredRef.current) {
      completionFiredRef.current = true;
      setIsCompleted(true);
      clearInterval(timerRef.current);

      if (runningSegmentStartRef.current) {
        totalActiveMsRef.current += Date.now() - runningSegmentStartRef.current;
        runningSegmentStartRef.current = null;
      }
      const finalDuration = Math.max(1, Math.round(totalActiveMsRef.current / 1000));
      const finalStrokes = lessonMetricsRef.current.totalStrokes;
      const finalCorrectStrokes = runningCorrectStrokes;
      const finalMistakes = runningMistakes;
      const finalTotalValid = (finalCorrectStrokes + finalMistakes) > 0 ? (finalCorrectStrokes + finalMistakes) : (finalStrokes || countCorrectChars(value, targetText));
      const finalWpm = calculateGrossWpm(finalTotalValid, finalDuration);
      const finalAccuracy = calculateRawAccuracy(finalCorrectStrokes, finalMistakes);
      const finalTextAccuracy = calculateFinalTextAccuracy(value, targetText);
      const remainingErrors = countUncorrectedErrors(value, targetText);
      const finalNetWpm = calculateNetWpm(finalWpm, remainingErrors, finalDuration);
      const finalStars = calculateStars(finalAccuracy, lesson?.targetAccuracy || 90, finalWpm, lesson?.targetWpm || 20);
      const passed = finalWpm >= (lesson?.targetWpm || 20) && finalAccuracy >= (lesson?.targetAccuracy || 90);

      const result = {
        wpm: finalWpm,
        grossWpm: finalWpm,
        netWpm: finalNetWpm,
        uncorrectedErrors: remainingErrors,
        accuracy: finalAccuracy,
        rawAccuracy: finalAccuracy,
        finalTextAccuracy,
        mistakes: finalMistakes,
        duration: finalDuration,
        stars: finalStars,
        passed,
        maxStreak: lessonMetricsRef.current.maxStreak,
        totalStrokes: finalStrokes,
        totalKeystrokes: finalTotalValid,
        correctStrokes: finalCorrectStrokes,
      };
      setCompletedResult(result);

      // Compute authentic per-character performance metrics (CPM, WPM, accuracy)
      const finalCharStats = {};
      for (const [key, s] of Object.entries(charStatsRef.current || {})) {
        if (!key || !s) continue;
        const total = Number(s.total || 0);
        const correct = Number(s.correct || 0);
        const incorrect = Number(s.incorrect || 0);
        const avgIntervalMs = s.intervalCount > 0 ? (s.intervalSumMs / s.intervalCount) : 0;
        const cpm = avgIntervalMs > 0 ? Math.round(60000 / avgIntervalMs) : Math.round(finalWpm * 5);
        const wpm = Math.round(cpm / 5);
        const acc = total > 0 ? Math.round((correct / total) * 100) : 100;
        finalCharStats[key] = {
          char: s.char || (key === 'space' ? ' ' : key),
          total,
          correct,
          incorrect,
          cpm,
          wpm,
          accuracy: acc,
        };
      }

      // Compute authentic per-finger performance metrics for lesson
      const fingerBuckets = {
        'left-pinky': { id: 'left-pinky', name: 'Pinky', hand: 'Left', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'left-ring': { id: 'left-ring', name: 'Ring', hand: 'Left', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'left-middle': { id: 'left-middle', name: 'Middle', hand: 'Left', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'left-index': { id: 'left-index', name: 'Index', hand: 'Left', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'right-index': { id: 'right-index', name: 'Index', hand: 'Right', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'right-middle': { id: 'right-middle', name: 'Middle', hand: 'Right', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'right-ring': { id: 'right-ring', name: 'Ring', hand: 'Right', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'right-pinky': { id: 'right-pinky', name: 'Pinky', hand: 'Right', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
        'thumb': { id: 'thumb', name: 'Thumbs', hand: 'Thumbs', total: 0, correct: 0, incorrect: 0, wpmSum: 0, count: 0 },
      };

      for (const [key, stat] of Object.entries(finalCharStats)) {
        const fingerId = getAuthoritativeFingerForChar(stat.char || key);
        if (fingerId && fingerBuckets[fingerId]) {
          const b = fingerBuckets[fingerId];
          b.total += stat.total;
          b.correct += stat.correct;
          b.incorrect += stat.incorrect;
          if (stat.wpm > 0) {
            b.wpmSum += stat.wpm * stat.total;
            b.count += stat.total;
          }
        }
      }

      const finalFingerStats = {};
      for (const [fId, b] of Object.entries(fingerBuckets)) {
        if (b.total > 0) {
          const speed = b.count > 0 ? Math.round(b.wpmSum / b.count) : finalWpm;
          const acc = Math.round((b.correct / b.total) * 100);
          finalFingerStats[fId] = {
            id: fId,
            speed,
            wpm: speed,
            accuracy: acc,
            total: b.total,
            totalKeystrokes: b.total,
            correct: b.correct,
            incorrect: b.incorrect,
            hasData: b.total >= 3,
          };
        }
      }

      // Record in scientific telemetry engine
      const sId = lesson?.stageId || 1;
      const lNum = lesson?.lessonNum || lesson?.levelNumber || 1;
      const lessonKey = `S${sId}-L${lNum}`;
      const canonicalSessionId = `lesson_${sId}_${lNum}_${Date.now()}`;

      try {
        const currentUid = getCurrentUserId ? getCurrentUserId() : null;
        recordTelemetrySession({
          userId: currentUid,
          id: canonicalSessionId,
          sessionId: canonicalSessionId,
          clientSessionId: canonicalSessionId,
          source: 'academy',
          sourceEnvironment: 'academy',
          environment: 'academy',
          stageId: sId,
          levelNumber: lNum,
          lessonKey,
          lessonId: lesson?.id || lessonKey,
          wpm: finalWpm,
          netWpm: finalNetWpm,
          grossWpm: finalWpm,
          accuracy: finalAccuracy,
          rawAccuracy: finalAccuracy,
          finalTextAccuracy,
          durationSeconds: finalDuration,
          totalKeystrokes: finalTotalValid,
          totalChars: finalTotalValid,
          correctKeystrokes: finalCorrectStrokes,
          incorrectKeystrokes: finalMistakes,
          mistakes: finalMistakes,
          correctedMistakes: Math.max(0, finalMistakes - remainingErrors),
          remainingErrors,
          backspaces: lessonMetricsRef.current.backspaces,
          status: passed ? 'passed' : 'failed',
          sessionType: 'lesson',
          mode: 'lesson',
          typedText: value,
          characterStats: finalCharStats,
          fingerStats: finalFingerStats,
        });

        // Async backend sync via practiceAPI with idempotency key
        practiceAPI
          .recordSession({
            session_id: canonicalSessionId,
            session_type: 'lesson',
            source: 'academy',
            source_environment: 'academy',
            stage_id: sId,
            level_number: lNum,
            duration_seconds: finalDuration,
            total_chars: finalTotalValid,
            correct_chars: finalCorrectStrokes,
            incorrect_chars: finalMistakes,
            gross_wpm: finalWpm,
            net_wpm: finalNetWpm,
            accuracy: finalAccuracy,
            error_count: remainingErrors,
            character_stats: {
              ...finalCharStats,
              _meta: { source: 'academy', stageId: sId, levelNumber: lNum, lessonKey },
            },
            finger_stats: finalFingerStats,
          })
          .catch(() => {});
      } catch { /* storage fallback */ }

      if (lesson) {
        try {
          recordLessonResult(sId, lNum, {
            wpm: finalWpm,
            accuracy: finalAccuracy,
            rawAccuracy: finalAccuracy,
            finalTextAccuracy,
            stars: finalStars,
            passed,
            mistakes: finalMistakes,
            duration: finalDuration,
            completedAt: new Date().toISOString(),
          });
        } catch { /* storage fallback */ }
      }
      lessonAccumulatedActiveMsRef.current += Math.round(totalActiveMsRef.current || (finalDuration * 1000));
      notifySessionCompletedRef.current?.({
        wpm: finalWpm,
        accuracy: finalAccuracy,
        durationSeconds: finalDuration,
        totalChars: finalTotalValid,
        passed,
        rareUnlock: Boolean(passed && lNum >= 700),
        rareUnlockId: passed && lNum >= 700 ? `stage_unlock_${sId}_${lNum}` : null,
      });
    }
  }, [isCompleted, targetText, playClick, lesson]);

  // ── Guide toggles (stable callbacks via refs) ─────────────────────────────
  const toggleKeyboardGuide = useCallback(() => {
    setKeyboardGuideOn(prev => {
      const next = !prev;
      keyboardGuideOnRef.current = next;
      saveGuidePreferences(next, handGuideOnRef.current);
      return next;
    });
  }, []);

  const toggleHandGuide = useCallback(() => {
    setHandGuideOn(prev => {
      const next = !prev;
      handGuideOnRef.current = next;
      saveGuidePreferences(keyboardGuideOnRef.current, next);
      return next;
    });
  }, []);

  // ── Keyboard shortcuts ───────────────────────────────────────────────────
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if (e.key === 'Escape') {
        handleReset();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [handleReset]);

  // Prevent accidental tab closure while active exercise is in progress
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (startTime && !isCompleted && typedRef.current.length > 5) {
        e.preventDefault();
        e.returnValue = '';
        return '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [startTime, isCompleted]);

  if (!lesson) {
    return (
      <div
        data-testid={lessonLoadError ? 'lesson-load-error' : 'lesson-loading-state'}
        className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--bg-main,#0b1120)] text-[var(--text-primary)] p-6 gap-5"
      >
        {lessonLoadError ? (
          <div className="flex flex-col items-center gap-4 text-center max-w-md">
            <p className="text-sm font-mono font-bold text-[var(--text-primary)]">
              Unable to load Stage {stageId || 1} Lesson {lessonNum}
            </p>
            <p className="text-xs font-mono text-[var(--text-muted)]">{lessonLoadError}</p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Button variant="primary" onClick={() => setLoadRetryNonce((n) => n + 1)}>
                Retry
              </Button>
              {onBack && <Button variant="secondary" onClick={onBack}>{t('lesson.backToAcademy')}</Button>}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4">
            <StickmanLoader
              size="md"
              message={`Loading Stage ${stageId || 1} Lesson ${lessonNum}...`}
              submessage={t('common.loading')}
            />
            {onBack && <Button variant="secondary" onClick={onBack}>{t('lesson.backToAcademy')}</Button>}
          </div>
        )}
      </div>
    );
  }

  // ── Dedicated Full-Page Performance Result Dashboard ─────────────────────
  if (isCompleted && completedResult) {
    return (
      <AcademyResultsScreen
        lesson={lesson}
        result={completedResult}
        onRetry={handleReset}
        onBack={onBack}
        onNext={
          completedResult.passed
            ? hasNextLesson
              ? onNextLesson
              : hasNextStage
              ? onNextStage
              : undefined
            : undefined
        }
        hasNextLesson={hasNextLesson}
        hasNextStage={hasNextStage}
      />
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center bg-[var(--bg-main,#0b1120)] text-[var(--text-primary)] overflow-y-auto overflow-x-hidden selection:bg-[var(--accent)] selection:text-black"
      style={{
        fontFamily: 'Inter, system-ui, sans-serif',
      }}
    >
      {/* ── AMBIENT CYANO-FLOW BACKGROUND CURVES (Reference Match) ─────── */}
      <svg
        className="fixed inset-0 w-full h-full pointer-events-none opacity-20"
        preserveAspectRatio="none"
        viewBox="0 0 1440 900"
        aria-hidden="true"
      >
        <path d="M -80 180 C 180 320, 80 620, -40 820" stroke="var(--accent, #FF1744)" strokeWidth="1.2" fill="none" opacity="0.4" />
        <path d="M -60 130 C 220 290, 120 670, -10 870" stroke="var(--accent, #FF1744)" strokeWidth="0.8" fill="none" opacity="0.25" />
        <path d="M 1520 180 C 1260 320, 1360 620, 1480 820" stroke="var(--accent, #FF1744)" strokeWidth="1.2" fill="none" opacity="0.4" />
        <path d="M 1500 130 C 1220 290, 1320 670, 1450 870" stroke="var(--accent, #FF1744)" strokeWidth="0.8" fill="none" opacity="0.25" />
      </svg>

      {/* ── TOP NAVIGATION BAR (Reference Match) ───────────────────────── */}
      <LessonNavbar
        onBack={onBack}
        stageId={lesson.stageId}
        lessonNum={lesson.lessonNum || lesson.levelNumber}
        lessonId={lesson.id || `S${lesson.stageId || 1}-L${String(lesson.lessonNum || 1).padStart(3, '0')}`}
        lessonTitle={lesson.title || `Lesson ${lesson.lessonNum || lesson.levelNumber}`}
        handleReset={handleReset}
        toggleKeyboardGuide={toggleKeyboardGuide}
        keyboardGuideOn={keyboardGuideOn}
        toggleHandGuide={toggleHandGuide}
        handGuideOn={handGuideOn}
      />

      {/* ── UNIFIED CENTERED CONTENT COLUMN (780px Design Target) ────── */}
      <main
        className="flex-1 min-w-0 flex flex-col justify-center items-center relative z-10 w-full max-w-[820px] mx-auto px-2 sm:px-6 py-4 sm:py-6"
      >
        {/* ── LESSON SUBTITLE & GLOWING PROGRESS BAR ─────────────────── */}
        <LessonProgressBar
          stageId={lesson.stageId}
          lessonNum={lesson.lessonNum || lesson.levelNumber}
          lessonId={lesson.id}
          unitLabel={lesson.unitLabel}
          progressTextRef={progressTextRef}
          progressFillRef={progressFillRef}
          mascotState={mascotState}
        />

        {/* ── SEAMLESS FLOATING PASSAGE CANVAS (Fixed-Geometry Pill + Single Compositor Caret) ── */}
        <div
          onClick={() => inputRef.current && inputRef.current.focus()}
          data-typing-surface="true"
          className={`relative w-full cursor-text mb-8 sm:mb-10 select-none min-h-[140px] flex ${
            isMultiLine ? 'items-start' : 'items-center'
          } justify-start text-left`}
          role="region"
          aria-label="Typing practice canvas"
        >
          {/* Monospace floating text viewport */}
          <div
            ref={viewportRef}
            data-typing-viewport="true"
            data-testid="academy-text-viewport"
            className={`font-mono leading-[2.2] tracking-wide break-words text-xl sm:text-2xl text-left w-full ${
              isMultiLine ? 'overflow-hidden relative' : ''
            }`}
            style={
              isMultiLine
                ? {
                    height: 'calc(4 * 2.2em)',
                    maxHeight: 'calc(4 * 2.2em)',
                    scrollBehavior: 'smooth',
                  }
                : undefined
            }
            aria-hidden="true"
          >
            {/* Moving Text Layer with GPU-accelerated translation */}
            <div
              ref={textTrackRef}
              data-scroll-track="true"
              data-testid="academy-text-track"
              className={isMultiLine ? 'relative will-change-transform' : 'relative'}
              style={
                isMultiLine
                  ? {
                      transform: `translate3d(0, -${scrollOffsetPx}px, 0)`,
                      transition: isReducedMotionPreferred()
                        ? 'none'
                        : 'transform 200ms cubic-bezier(0.2, 0, 0, 1)',
                    }
                  : undefined
              }
            >
              {/* Single GPU-composited vertical caret overlay (eliminates per-char DOM create/destroy + word push) */}
              <span
                ref={caretRef}
                data-testid="academy-caret"
                data-no-transition="true"
                className="absolute top-0 left-0 w-[2px] rounded-full pointer-events-none z-10"
                style={{
                  display: 'none',
                  background: 'var(--accent, #FF1744)',
                  willChange: 'transform, opacity',
                }}
                aria-hidden="true"
              />

              {renderedWords.map((word) => (
                <LessonWord
                  key={word.key}
                  word={word}
                  snapshotTyped={trackRenderState.snapshotTyped}
                  targetText={targetText}
                  isCompleted={isCompleted}
                  snapshotCorrectedIndices={trackRenderState.snapshotCorrectedIndices}
                  registerSpanRef={registerSpanRef}
                  registerWordRef={registerWordRef}
                />
              ))}
            </div>
          </div>

          {/* Hidden real input */}
          <input
            ref={inputRef}
            type="text"
            defaultValue=""
            onChange={handleInputChange}
            onKeyDown={handleInputKeyDown}
            disabled={isCompleted}
            onPaste={(e) => e.preventDefault()}
            className="absolute inset-0 opacity-0 w-full h-full cursor-default"
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label="Type the exercise text here"
          />
        </div>

        {/* ── 4-STAT METRIC ROW (Matching Reference Layout) ──────────── */}
        <LessonMetricStrip
          wpmRef={wpmMetricRef}
          accuracyRef={accuracyMetricRef}
          streakRef={streakMetricRef}
          timeRef={timeMetricRef}
          t={t}
        />

        {/* ── PRECISION ANSI 60% KEYBOARD + INTEGRATED HUMAN HANDS ──── */}
        <LessonKeyboardSection
          ref={guideBridgeRef}
          initialTargetChar={null}
          keyboardGuideOn={keyboardGuideOn}
          handGuideOn={handGuideOn}
        />

        {/* ── DUAL PILL GUIDE TOGGLES & MOTIVATIONAL FOOTER ──────────── */}
        <LessonFooterToggles
          keyboardGuideOn={keyboardGuideOn}
          handGuideOn={handGuideOn}
          toggleKeyboardGuide={toggleKeyboardGuide}
          toggleHandGuide={toggleHandGuide}
        />
      </main>
    </div>
  );
};
