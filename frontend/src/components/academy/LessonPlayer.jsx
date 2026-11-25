import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  RotateCcw, ArrowRight, ArrowLeft,
  Keyboard, Hand,
  Zap, Target, Flame, Clock, ChevronDown,
} from 'lucide-react';
import { Button } from '../common/Button';
import { KeyboardGuide } from './KeyboardGuide';
import { AcademyResultsScreen } from './AcademyResultsScreen';
import { ThemeSwitcher } from '../common/ThemeSwitcher';
import { CapsLockNotification } from '../common/CapsLockNotification';
import { getLesson } from '../../data/curriculumEngine';
import {
  recordLessonResult, calculateStars,
  getGuidePreferences, saveGuidePreferences,
  getCurrentUserId,
} from '../../utils/lessonProgress';
import { recordTelemetrySession } from '../../utils/telemetryStorage';
import { practiceAPI } from '../../utils/api';
import { getAuthoritativeFingerForChar } from '../../utils/touchTypingMap';
import { SoundSelector } from '../common/SoundSelector';
import { useKeyboardSound } from '../../context/SoundContext';
import {
  getCharacterFeedback,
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

// ── MEMOIZED WORD COMPONENT (Isolates 98% of passage from per-keystroke reconciliation) ──
const LessonWord = React.memo(
  function LessonWord({
    word,
    typed,
    targetText,
    isCompleted,
    correctedIndices,
    activeCharSpanRef,
  }) {
    const currentTypedIndex = typed.length;
    const isCurrentWord =
      currentTypedIndex >= word.startIndex &&
      currentTypedIndex <= word.endIndex &&
      !isCompleted;

    if (word.isSpace) {
      return (
        <span className="inline">
          {word.text.split('').map((sp, spIdx) => {
            const absoluteIdx = word.startIndex + spIdx;
            const feedback = getCharacterFeedback(absoluteIdx, typed, targetText, isCompleted, correctedIndices);
            const isCurrent = absoluteIdx === currentTypedIndex && !isCompleted;
            let spCls = 'char-untyped opacity-40';
            if (feedback.isTyped) {
              spCls = feedback.className;
            }
            return (
              <span
                key={spIdx}
                ref={isCurrent ? activeCharSpanRef : null}
                className={`inline ${spCls} typing-char`}
              >
                {' '}
              </span>
            );
          })}
        </span>
      );
    }

    return (
      <span
        className={`inline-block relative rounded-md transition-all duration-100 ${
          isCurrentWord
            ? 'px-1.5 py-0.5 -my-0.5 mx-0.5 border border-[var(--accent,#FF1744)]/50 bg-[color-mix(in_srgb,var(--accent,#FF1744)_15%,transparent)] shadow-[0_0_16px_rgba(255,23,68,0.3)]'
            : 'border border-transparent'
        }`}
      >
        {word.text.split('').map((char, charIdx) => {
          const charAbsoluteIdx = word.startIndex + charIdx;
          const feedback = getCharacterFeedback(charAbsoluteIdx, typed, targetText, isCompleted, correctedIndices);
          const isAtCaret = feedback.isCurrent;
          const isCurrent =
            (charAbsoluteIdx === currentTypedIndex && !isCompleted) ||
            (charAbsoluteIdx === targetText.length - 1 && currentTypedIndex >= targetText.length);

          return (
            <span
              key={charIdx}
              ref={isCurrent ? activeCharSpanRef : null}
              className="relative inline typing-char"
            >
              {/* Blinking vertical cursor */}
              {isAtCaret && (
                <span
                  className="absolute -left-[1px] top-[10%] bottom-[10%] w-[2px] rounded-full animate-pulse z-10"
                  style={{
                    background: 'var(--accent, #FF1744)',
                    boxShadow: '0 0 8px var(--accent, #FF1744)',
                  }}
                />
              )}
              <span
                className={feedback.className}
                style={{
                  fontWeight: feedback.isTyped || isCurrentWord ? '500' : '400',
                }}
              >
                {char}
              </span>
            </span>
          );
        })}
        {/* Blinking cursor at end of word if completely typed */}
        {currentTypedIndex === word.endIndex && isCurrentWord && (
          <span
            className="inline-block w-[2px] h-[1.2em] align-middle ml-0.5 rounded-full animate-pulse"
            style={{
              background: 'var(--accent, #FF1744)',
              boxShadow: '0 0 8px var(--accent, #FF1744)',
            }}
          />
        )}
      </span>
    );
  },
  (prev, next) => {
    // If targetText, completion state, or active ref identity changes, re-render
    if (prev.targetText !== next.targetText) return false;
    if (prev.isCompleted !== next.isCompleted) return false;
    if (prev.word !== next.word) return false;
    if (prev.activeCharSpanRef !== next.activeCharSpanRef) return false;

    const start = prev.word.startIndex;
    const end = prev.word.endIndex;
    const prevLen = prev.typed.length;
    const nextLen = next.typed.length;

    // Boundary buffer for active caret & word highlight transitions
    const buffer = 1;
    const isPrevNear = prevLen >= start - buffer && prevLen <= end + buffer;
    const isNextNear = nextLen >= start - buffer && nextLen <= end + buffer;

    // Re-render word if typing was in or has moved into this word
    if (isPrevNear || isNextNear) return false;

    // Both positions strictly before this word (still completely untyped) -> skip
    if (prevLen < start - buffer && nextLen < start - buffer) {
      return true;
    }

    // Both positions strictly after this word (completed in past)
    if (prevLen > end + buffer && nextLen > end + buffer) {
      if (prev.typed.slice(start, end) !== next.typed.slice(start, end)) {
        return false;
      }
      if (prev.correctedIndices !== next.correctedIndices) {
        for (let i = start; i < end; i++) {
          if (prev.correctedIndices?.has(i) !== next.correctedIndices?.has(i)) {
            return false;
          }
        }
      }
      return true;
    }

    return false;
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

// ── MEMOIZED PROGRESS BAR ────────────────────────────────────────────────────
const LessonProgressBar = React.memo(function LessonProgressBar({
  stageId,
  lessonNum,
  lessonId,
  unitLabel,
  progressPercent,
}) {
  return (
    <div className="w-full mb-6 sm:mb-8">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] font-mono tracking-widest uppercase font-semibold text-[var(--text-muted,#64748b)]">
          STAGE {stageId || 1} · LEVEL {lessonNum} ({lessonId}) · {unitLabel || 'WORD ACCURACY'}
        </span>
        <span className="text-xs font-mono font-bold text-[var(--accent,#FF1744)]">
          {progressPercent}%
        </span>
      </div>

      <div
        className="w-full rounded-full overflow-hidden bg-[color-mix(in_srgb,var(--border,#1e293b)_70%,transparent)]"
        style={{ height: '3px' }}
      >
        <div
          className="h-full rounded-full transition-all duration-150"
          style={{
            width: `${progressPercent}%`,
            background: 'var(--accent, #FF1744)',
            boxShadow: progressPercent > 0 ? '0 0 10px var(--accent, #FF1744)' : 'none',
          }}
        />
      </div>
    </div>
  );
});

// ── MEMOIZED 4-STAT METRIC ROW ───────────────────────────────────────────────
const LessonMetricStrip = React.memo(function LessonMetricStrip({
  wpm,
  accuracy,
  streak,
  timeDisplay,
  t,
}) {
  const stats = [
    {
      icon: Zap,
      label: t('common.wpm'),
      value: wpm,
      color: 'var(--text-primary)',
      iconColor: 'var(--accent, #FF1744)',
    },
    {
      icon: Target,
      label: t('common.accuracy'),
      value: `${accuracy}%`,
      color: 'var(--text-primary)',
      iconColor: '#F59E0B',
    },
    {
      icon: Flame,
      label: t('common.streak'),
      value: streak,
      color: 'var(--text-primary)',
      iconColor: '#F97316',
    },
    {
      icon: Clock,
      label: t('common.time'),
      value: timeDisplay,
      color: 'var(--text-primary)',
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
            <div className="text-lg sm:text-2xl md:text-3xl font-mono font-medium tracking-tight text-[var(--text-primary)]">
              {stat.value}
            </div>
          </div>
        );
      })}
    </div>
  );
});

// ── MEMOIZED KEYBOARD + HAND GUIDE SECTION ───────────────────────────────────
const LessonKeyboardSection = React.memo(function LessonKeyboardSection({
  targetChar,
  lastKeystroke,
  keyboardGuideOn,
  handGuideOn,
}) {
  return (
    <div className="w-full min-w-0 flex items-center justify-center">
      <div className="relative w-full max-w-[820px]">
        <CapsLockNotification
          className="left-1 sm:left-2 -top-8 sm:-top-9"
          id="lesson-capslock-notification"
          data-testid="lesson-capslock-notification"
        />
        <KeyboardGuide
          targetChar={targetChar}
          lastKeystroke={lastKeystroke}
          isVisible={keyboardGuideOn}
          handGuideVisible={handGuideOn}
        />
      </div>
    </div>
  );
});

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
  // ── Resolve lesson data ──────────────────────────────────────────────────
  const lesson = useMemo(() => {
    if (stageId && lessonNum) {
      try { return getLesson(stageId, lessonNum); } catch { /* fallback */ }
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

  // ── Guide preferences ────────────────────────────────────────────────────
  const [keyboardGuideOn, setKeyboardGuideOn] = useState(() => getGuidePreferences().keyboardGuide);
  const keyboardGuideOnRef = useRef(keyboardGuideOn);
  keyboardGuideOnRef.current = keyboardGuideOn;
  const [handGuideOn, setHandGuideOn] = useState(() => getGuidePreferences().handGuide);
  const handGuideOnRef = useRef(handGuideOn);
  handGuideOnRef.current = handGuideOn;

  // ── Typing state (transient per-keystroke metrics kept in refs to avoid multi-setter render churn) ──
  const [typed, setTyped] = useState('');
  const [startTime, setStartTime] = useState(null);
  const startTimeRef = useRef(null);
  startTimeRef.current = startTime;
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [correctedIndices, setCorrectedIndices] = useState(() => new Set());
  const correctedIndicesRef = useRef(new Set());
  const [isCompleted, setIsCompleted] = useState(false);
  const { playClick } = useKeyboardSound();
  const [completedResult, setCompletedResult] = useState(null);
  const [lastKeystroke, setLastKeystroke] = useState(null);

  const viewportRef = useRef(null);
  const textTrackRef = useRef(null);
  const activeCharSpanRef = useRef(null);
  const [scrollLine, setScrollLine] = useState(0);
  const scrollLineRef = useRef(0);
  scrollLineRef.current = scrollLine;
  const [scrollOffsetPx, setScrollOffsetPx] = useState(0);
  const [isMultiLine, setIsMultiLine] = useState(false);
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
  const typedRef = useRef(typed);
  typedRef.current = typed;
  const pendingKeystrokeRef = useRef(null);

  // Authoritative active typing duration tracking (excludes idle periods & tab blur)
  const totalActiveMsRef = useRef(0);
  const runningSegmentStartRef = useRef(null);
  const lastTypingActionRef = useRef(null);

  const targetText = lesson?.exerciseText ?? '';

  // ── Derived metrics ──────────────────────────────────────────────────────
  const currentTargetChar = useMemo(() => {
    if (!targetText || typed.length >= targetText.length) return null;
    return targetText[typed.length];
  }, [typed.length, targetText]);

  const metricsSnap = lessonMetricsRef.current;
  const totalValidStrokes = (metricsSnap.correctStrokes + metricsSnap.mistakes) > 0
    ? (metricsSnap.correctStrokes + metricsSnap.mistakes)
    : (metricsSnap.totalStrokes || 0);
  const currentWpm = startTime && elapsedSeconds >= 0.5 ? calculateGrossWpm(totalValidStrokes, elapsedSeconds) : 0;
  // Live Raw Keystroke Accuracy: Correct Entries / (Correct Entries + Incorrect Entries) * 100
  // Backspace does NOT reset or erase mistakes from this calculation!
  const currentAccuracy = (metricsSnap.correctStrokes + metricsSnap.mistakes) > 0
    ? calculateRawAccuracy(metricsSnap.correctStrokes, metricsSnap.mistakes)
    : 100;
  const currentStreak = metricsSnap.streak;
  const progressPercent = targetText ? Math.min(100, Math.round((typed.length / targetText.length) * 100)) : 0;

  const timeDisplay = `${String(Math.floor(elapsedSeconds / 60)).padStart(2, '0')}:${String(elapsedSeconds % 60).padStart(2, '0')}`;

  // ── Reset ────────────────────────────────────────────────────────────────
  const handleReset = useCallback(() => {
    typedRef.current = '';
    setTyped('');
    setStartTime(null);
    startTimeRef.current = null;
    setElapsedSeconds(0);
    lessonMetricsRef.current = {
      totalStrokes: 0,
      correctStrokes: 0,
      mistakes: 0,
      backspaces: 0,
      streak: 0,
      maxStreak: 0,
    };
    correctedIndicesRef.current = new Set();
    setCorrectedIndices(new Set());
    streakRef.current = 0;
    charStatsRef.current = {};
    lastKeystrokeTimeRef.current = null;
    setIsCompleted(false);
    setCompletedResult(null);
    setLastKeystroke(null);
    pendingKeystrokeRef.current = null;
    setScrollLine(0);
    setScrollOffsetPx(0);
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
    setTimeout(() => { if (inputRef.current) inputRef.current.focus(); }, 50);
  }, []);

  // Universal Typing Input Focus: immediate typing readiness without requiring a click
  useUniversalTypingFocus({
    inputRef,
    isActive: !isCompleted && !completedResult,
    disabled: isCompleted || Boolean(completedResult),
    onKeystroke: (k) => {
      if (keyboardGuideOnRef.current || handGuideOnRef.current) {
        setLastKeystroke(k);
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

  // ── Timer ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (startTime && !isCompleted) {
      timerRef.current = setInterval(() => {
        const runningMs = runningSegmentStartRef.current ? (Date.now() - runningSegmentStartRef.current) : 0;
        const totalMs = totalActiveMsRef.current + runningMs;
        setElapsedSeconds(Math.max(1, Math.floor(totalMs / 1000)));
      }, 500);
    } else {
      clearInterval(timerRef.current);
    }
    return () => clearInterval(timerRef.current);
  }, [startTime, isCompleted]);

  useEffect(() => {
    if (inputRef.current) inputRef.current.focus();
  }, []);

  // Measure total visual lines when text loads or container resizes
  const measureVisualLines = useCallback(() => {
    if (!viewportRef.current || !textTrackRef.current) return;
    cachedLineHeightRef.current = null;
    cachedBaseOffsetTopRef.current = null;
    lastActiveOffsetTopRef.current = null;
    lastActiveRowRef.current = null;

    const computedLineHeight =
      parseFloat(window.getComputedStyle(viewportRef.current).lineHeight) ||
      44;
    cachedLineHeightRef.current = computedLineHeight;

    const allChars = textTrackRef.current.querySelectorAll('.typing-char');
    let totalLines = 1;
    if (allChars.length > 0) {
      const first = allChars[0].getBoundingClientRect();
      const last = allChars[allChars.length - 1].getBoundingClientRect();
      totalLines = calculateTotalVisualLines(first, last, computedLineHeight);
    }

    setIsMultiLine(totalLines > 4);
  }, []);

  useEffect(() => {
    measureVisualLines();
    if (!textTrackRef.current) return;

    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measureVisualLines();
      });
      resizeObserver.observe(textTrackRef.current);
    }

    const handleResize = () => {
      measureVisualLines();
      if (cachedLineHeightRef.current) {
        setScrollOffsetPx(scrollLineRef.current * cachedLineHeightRef.current);
      }
    };

    window.addEventListener('resize', handleResize);
    return () => {
      if (resizeObserver) resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
    };
  }, [targetText, measureVisualLines]);

  // ── Precision 4-Line Rendered-Line Auto-Scrolling (Workstation Reused) ────
  // Viewport strictly displays exactly 4 visual lines when text exceeds 4 lines.
  // When active typing progresses into the 3rd visible line (lineIndex >= 2),
  // smoothly translate the text track upward by exactly 1 line height so the active
  // line moves to the 2nd visible position (index 1), revealing the next upcoming line.
  useEffect(() => {
    if (!viewportRef.current || !textTrackRef.current) return;

    if (!isMultiLine || isCompleted) {
      if (!isMultiLine && (scrollLine !== 0 || scrollOffsetPx !== 0)) {
        setScrollLine(0);
        setScrollOffsetPx(0);
        lastActiveRowRef.current = 0;
      }
      return;
    }

    if (typed.length === 0) {
      lastActiveOffsetTopRef.current = null;
      lastActiveRowRef.current = 0;
      if (scrollLine !== 0 || scrollOffsetPx !== 0) {
        setScrollLine(0);
        setScrollOffsetPx(0);
      }
      if (viewportRef.current.scrollTop !== 0) {
        viewportRef.current.scrollTop = 0;
      }
      return;
    }

    const activeSpan = activeCharSpanRef.current;
    if (!activeSpan) return;

    const firstCharSpan = textTrackRef.current.querySelector('.typing-char') || textTrackRef.current.firstElementChild;
    if (!firstCharSpan) return;

    if (cachedLineHeightRef.current === null) {
      cachedLineHeightRef.current =
        parseFloat(window.getComputedStyle(viewportRef.current).lineHeight) ||
        activeSpan.offsetHeight ||
        44;
    }
    const computedLineHeight = cachedLineHeightRef.current;

    // Invariant coordinate difference across nested inline-block words
    const activeRect = activeSpan.getBoundingClientRect();
    const firstRect = firstCharSpan.getBoundingClientRect();

    const activeRow = calculateActiveRow(activeRect, firstRect, computedLineHeight);

    // Fast-path: if active character has not moved to a new row, skip redundant calculations
    if (lastActiveRowRef.current !== null && activeRow === lastActiveRowRef.current) {
      return;
    }

    lastActiveRowRef.current = activeRow;
    lastActiveOffsetTopRef.current = activeSpan.offsetTop;

    const { targetScrollTop, scrollLine: targetLine } = calculateViewportScroll(activeRow, computedLineHeight);

    if (targetLine !== scrollLine || targetScrollTop !== scrollOffsetPx) {
      setScrollLine(targetLine);
      setScrollOffsetPx(targetScrollTop);
    }

    if (viewportRef.current.scrollTop !== 0) {
      viewportRef.current.scrollTop = 0;
    }
  }, [typed.length, isCompleted, scrollLine, scrollOffsetPx, isMultiLine]);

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

    if (value.length < currentTyped.length) {
      // Backspace pressed: removes character, does NOT clear previous mistakes or alter error count
      const count = currentTyped.length - value.length;
      typedRef.current = value;
      setTyped(value);
      playClick(false);
      lastKeystrokeTimeRef.current = performance.now();
      streakRef.current = 0;
      lessonMetricsRef.current.streak = 0;
      lessonMetricsRef.current.backspaces += count;
      const strokeToSet = pendingKeystrokeRef.current && pendingKeystrokeRef.current.key === 'Backspace'
        ? pendingKeystrokeRef.current
        : { key: 'backspace', code: 'Backspace', id: performance.now() };
      pendingKeystrokeRef.current = null;
      if (keyboardGuideOnRef.current || handGuideOnRef.current) {
        setLastKeystroke(strokeToSet);
      }
      return;
    }

    let runningCorrectStrokes = lessonMetricsRef.current.correctStrokes;
    let runningMistakes = lessonMetricsRef.current.mistakes;
    let addedStrokes = 0;
    let lastKey = '';
    const newMistakeIndices = [];
    const isBulkInput = (value.length - currentTyped.length) > 2;

    for (let i = currentTyped.length; i < value.length; i++) {
      const char = value[i];
      const expected = targetText[i];
      const isMatch = char === expected;
      lastKey = char;
      addedStrokes += 1;

      // Authentic per-character performance & interval tracking
      const charKey = expected === ' ' ? 'space' : expected.toLowerCase();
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
        if (!correctedIndicesRef.current.has(i)) {
          correctedIndicesRef.current.add(i);
          newMistakeIndices.push(i);
        }
        if (!isBulkInput) playClick(true);
      }
    }
    if (isBulkInput && addedStrokes > 0) {
      playClick(runningMistakes > lessonMetricsRef.current.mistakes);
    }

    if (newMistakeIndices.length > 0) {
      setCorrectedIndices(prev => {
        const next = new Set(prev);
        newMistakeIndices.forEach(idx => next.add(idx));
        return next;
      });
    }

    const currentStreakVal = streakRef.current;
    lessonMetricsRef.current.streak = currentStreakVal;
    lessonMetricsRef.current.maxStreak = Math.max(lessonMetricsRef.current.maxStreak, currentStreakVal);
    lessonMetricsRef.current.totalStrokes += addedStrokes;
    lessonMetricsRef.current.correctStrokes = runningCorrectStrokes;
    lessonMetricsRef.current.mistakes = runningMistakes;

    typedRef.current = value;
    setTyped(value);

    const strokeToSet = pendingKeystrokeRef.current &&
      (pendingKeystrokeRef.current.key === lastKey || pendingKeystrokeRef.current.key?.toLowerCase() === lastKey?.toLowerCase())
      ? pendingKeystrokeRef.current
      : (addedStrokes > 0 ? { key: lastKey, code: '', id: performance.now() } : null);
    pendingKeystrokeRef.current = null;
    if (strokeToSet && (keyboardGuideOnRef.current || handGuideOnRef.current)) {
      setLastKeystroke(strokeToSet);
    }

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

  // ── Parse words for reference-matched passage rendering ──────────────────
  const words = useMemo(() => {
    if (!targetText) return [];
    const tokens = [];
    let currentIndex = 0;
    const parts = targetText.split(/(\s+)/);

    parts.forEach((part) => {
      if (!part) return;
      const startIndex = currentIndex;
      const endIndex = startIndex + part.length;
      tokens.push({
        text: part,
        isSpace: /^\s+$/.test(part),
        startIndex,
        endIndex,
        key: `${startIndex}-${part}`,
      });
      currentIndex = endIndex;
    });
    return tokens;
  }, [targetText]);

  if (!lesson) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] gap-4">
        <p className="text-sm font-mono text-[var(--text-muted)]">{t('common.loading')}</p>
        {onBack && <Button variant="secondary" onClick={onBack}>{t('lesson.backToAcademy')}</Button>}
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

  const currentTypedIndex = typed.length;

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
          progressPercent={progressPercent}
        />

        {/* ── SEAMLESS FLOATING PASSAGE CANVAS (Active Word Highlight) ── */}
        <div
          onClick={() => inputRef.current && inputRef.current.focus()}
          className={`relative w-full cursor-text mb-8 sm:mb-10 select-none transition-all duration-150 min-h-[140px] flex ${
            isMultiLine ? 'items-start' : 'items-center'
          } justify-start text-left`}
          role="region"
          aria-label="Typing practice canvas"
        >
          {/* Monospace floating text viewport */}
          <div
            ref={viewportRef}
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
              data-testid="academy-text-track"
              className={isMultiLine ? 'will-change-transform' : ''}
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
              {words.map((word) => (
                <LessonWord
                  key={word.key}
                  word={word}
                  typed={typed}
                  targetText={targetText}
                  isCompleted={isCompleted}
                  correctedIndices={correctedIndices}
                  activeCharSpanRef={activeCharSpanRef}
                />
              ))}
            </div>
          </div>

          {/* Hidden real input */}
          <input
            ref={inputRef}
            type="text"
            value={typed}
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
          wpm={currentWpm}
          accuracy={currentAccuracy}
          streak={currentStreak}
          timeDisplay={timeDisplay}
          t={t}
        />

        {/* ── PRECISION ANSI 60% KEYBOARD + INTEGRATED HUMAN HANDS ──── */}
        <LessonKeyboardSection
          targetChar={currentTargetChar}
          lastKeystroke={lastKeystroke}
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
