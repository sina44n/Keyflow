import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Play,
  ArrowRight,
  GraduationCap,
  Zap,
  Users,
  Trophy,
  Clock,
  FileText,
  BookOpen,
  Target,
  ChevronDown,
  BarChart2,
  TrendingUp,
  Check,
} from 'lucide-react';
import KeyboardGuide from '../academy/KeyboardGuide';
import { SoundSelector } from '../common/SoundSelector';
import CapsLockNotification from '../common/CapsLockNotification';
import { useTheme } from '../../context/ThemeContext';
import { useI18n } from '../../i18n/I18nContext';
import { useKeyboardSound } from '../../context/SoundContext';
import { useUniversalTypingFocus } from '../../utils/useUniversalTypingFocus';
import { STAGE_META } from '../../data/curriculumEngine';
import { getCharacterFeedback } from '../../utils/typingFeedback';
import { buildLandingPalette } from '../../utils/landingThemePalette';
import {
  HERO_MODE_OPTIONS,
  HERO_DIFFICULTY_OPTIONS,
  getHeroPracticePrompt,
  getVerifiedHeroPlatformCounts,
} from '../../data/heroPracticeData';

const MODE_ICON_MAP = {
  time: Clock,
  words: FileText,
  passage: BookOpen,
  accuracy: Target,
};

function formatHeroTimer(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function HeroStopwatchIcon({ color }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="w-[22px] h-[22px] shrink-0">
      <path d="M9.5 2.5h5M12 2.5v2.6" stroke={color} strokeWidth="2.1" strokeLinecap="round" />
      <path d="M18.2 6.6l1.7-1.7" stroke={color} strokeWidth="2.1" strokeLinecap="round" />
      <circle cx="12" cy="13.5" r="7.5" stroke={color} strokeWidth="2.1" />
      <path d="M12 9.4v4.2l2.6 1.5" stroke={color} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function HeroSpeedometerIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="w-[22px] h-[22px] shrink-0">
      <path
        d="M3.6 15.8A8.6 8.6 0 0 1 12 6a8.6 8.6 0 0 1 8.4 9.8"
        fill="#DBEAFE"
        stroke="#0EA5E9"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M5.6 14.5a6.6 6.6 0 0 1 6.4-6.5"
        stroke="#38BDF8"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.7"
      />
      <path d="M12 15l3.8-4.4" stroke="#0284C7" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="15.2" r="1.8" fill="#0284C7" />
      <path d="M6.2 15.8h1.4M16.4 15.8h1.4M12 7.6v1.4" stroke="#0284C7" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function HeroBullseyeIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="w-[22px] h-[22px] shrink-0">
      <circle cx="11.2" cy="12.8" r="8.2" stroke="#16A34A" strokeWidth="1.9" />
      <circle cx="11.2" cy="12.8" r="5" stroke="#16A34A" strokeWidth="1.8" />
      <circle cx="11.2" cy="12.8" r="2.1" fill="#16A34A" />
      <path d="M11.6 12.4L19.4 4.6" stroke="#15803D" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M16.5 4.4l3.1.1.1 3.1" stroke="#15803D" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function HeroResetArrowIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="w-[20px] h-[20px] shrink-0 transition-transform duration-200 group-hover:-rotate-45">
      <path
        d="M4.8 11.2a7.4 7.4 0 1 1 2.1 5.9"
        stroke="#F97316"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <path
        d="M17.8 4.4l2 3.3-3.7.7"
        stroke="#F97316"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function HeroSection() {
  const { currentThemeObj } = useTheme();
  const { t } = useI18n();
  const { playClick } = useKeyboardSound();

  const palette = useMemo(() => buildLandingPalette(currentThemeObj), [currentThemeObj]);

  const totalStages = STAGE_META?.length ?? 0;
  const { totalLevels, totalPracticeModes } = useMemo(() => getVerifiedHeroPlatformCounts(), []);

  const [mode, setMode] = useState('time');
  const [difficulty, setDifficulty] = useState('easy');
  const [isDifficultyOpen, setIsDifficultyOpen] = useState(false);

  const [inputVal, setInputVal] = useState('');
  const [correctedIndices, setCorrectedIndices] = useState(() => new Set());
  const [startTime, setStartTime] = useState(null);
  const [timeDisplaySec, setTimeDisplaySec] = useState(60);
  const [wpm, setWpm] = useState(0);
  const [accuracy, setAccuracy] = useState(100);
  const [isCompleted, setIsCompleted] = useState(false);
  const [isCapsLock, setIsCapsLock] = useState(false);

  const heroMetricsRef = useRef({ wpm: 0, accuracy: 100, backspaces: 0, totalKeystrokes: 0, errorKeystrokes: 0 });
  const pendingKeystrokeRef = useRef(null);
  const everErroredRef = useRef(new Set());
  const inputRef = useRef(null);
  const diffDropdownRef = useRef(null);
  const kbGuideBridgeRef = useRef(null);
  const SAMPLE_TEXT = useMemo(() => getHeroPracticePrompt(mode, difficulty), [mode, difficulty]);
  const stateRef = useRef({
    inputVal: '',
    startTime: null,
    isCompleted: false,
    mode: 'time',
    sampleText: SAMPLE_TEXT,
  });

  useLayoutEffect(() => {
    stateRef.current = {
      inputVal,
      startTime,
      isCompleted,
      mode,
      sampleText: SAMPLE_TEXT,
    };
  }, [inputVal, startTime, isCompleted, mode, SAMPLE_TEXT]);

  // Close difficulty menu when clicking outside
  useEffect(() => {
    if (!isDifficultyOpen) return undefined;
    const handleOutsideClick = (event) => {
      if (diffDropdownRef.current && !diffDropdownRef.current.contains(event.target)) {
        setIsDifficultyOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isDifficultyOpen]);

  const computeLiveMetrics = useCallback((nextVal, activeStart) => {
    if (!activeStart) {
      return { nextWpm: 0, nextAcc: 100 };
    }
    const elapsedMin = Math.max(1 / 60, (Date.now() - activeStart) / 60000);
    let correctChars = 0;
    const target = stateRef.current.sampleText;
    for (let i = 0; i < nextVal.length; i++) {
      if (nextVal[i] === target[i]) {
        correctChars += 1;
      }
    }
    const totalTyped = Math.max(nextVal.length, heroMetricsRef.current.totalKeystrokes);
    const errors = heroMetricsRef.current.errorKeystrokes;
    const computedWpm = nextVal.length > 0 ? Math.round((correctChars / 5) / elapsedMin) : 0;
    const computedAcc = totalTyped > 0 ? Math.max(0, Math.min(100, Math.round(((totalTyped - errors) / totalTyped) * 100))) : 100;
    return {
      nextWpm: Number.isFinite(computedWpm) ? Math.min(260, computedWpm) : 0,
      nextAcc: Number.isFinite(computedAcc) ? computedAcc : 100,
    };
  }, []);

  // Periodic live clock & WPM update during an active sprint
  useEffect(() => {
    if (!startTime || isCompleted) return undefined;
    const timerId = setInterval(() => {
      const elapsedSec = (Date.now() - startTime) / 1000;
      if (mode === 'time') {
        const remaining = Math.max(0, Math.ceil(60 - elapsedSec));
        setTimeDisplaySec((prev) => (prev === remaining ? prev : remaining));
        if (elapsedSec >= 60) {
          setIsCompleted(true);
        }
      } else {
        const elapsedWhole = Math.floor(elapsedSec);
        setTimeDisplaySec((prev) => (prev === elapsedWhole ? prev : elapsedWhole));
      }
      const { nextWpm } = computeLiveMetrics(stateRef.current.inputVal, startTime);
      heroMetricsRef.current.wpm = nextWpm;
      setWpm((prev) => (prev === nextWpm ? prev : nextWpm));
    }, 250);
    return () => clearInterval(timerId);
  }, [startTime, isCompleted, mode, computeLiveMetrics]);

  const resetSprintState = useCallback((nextMode = stateRef.current.mode, nextSampleText = stateRef.current.sampleText) => {
    setInputVal('');
    setCorrectedIndices(new Set());
    everErroredRef.current = new Set();
    heroMetricsRef.current = { wpm: 0, accuracy: 100, backspaces: 0, totalKeystrokes: 0, errorKeystrokes: 0 };
    pendingKeystrokeRef.current = null;
    setStartTime(null);
    setTimeDisplaySec(nextMode === 'time' ? 60 : 0);
    setWpm(0);
    setAccuracy(100);
    setIsCompleted(false);
    kbGuideBridgeRef.current?.reset();
    kbGuideBridgeRef.current?.sync(nextSampleText[0] || null);
  }, []);

  const handleReset = useCallback(() => {
    resetSprintState(stateRef.current.mode, stateRef.current.sampleText);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  }, [resetSprintState]);

  const handleModeChange = useCallback(
    (nextMode) => {
      if (nextMode === mode) return;
      const nextText = getHeroPracticePrompt(nextMode, difficulty);
      setMode(nextMode);
      resetSprintState(nextMode, nextText);
      setTimeout(() => {
        inputRef.current?.focus();
      }, 0);
    },
    [mode, difficulty, resetSprintState]
  );

  const handleDifficultySelect = useCallback(
    (nextDiff) => {
      setIsDifficultyOpen(false);
      if (nextDiff === difficulty) return;
      const nextText = getHeroPracticePrompt(mode, nextDiff);
      setDifficulty(nextDiff);
      resetSprintState(stateRef.current.mode, nextText);
      setTimeout(() => {
        inputRef.current?.focus();
      }, 0);
    },
    [difficulty, mode, resetSprintState]
  );

  const processCharacterInsertion = useCallback(
    (insertedStr, strokeMeta = null) => {
      const snap = stateRef.current;
      if (snap.isCompleted || !insertedStr) return;

      const now = Date.now();
      const effectiveStart = snap.startTime || now;
      if (!snap.startTime) {
        setStartTime(effectiveStart);
      }

      const maxLen = snap.sampleText.length;
      const room = Math.max(0, maxLen - snap.inputVal.length);
      if (room === 0) return;

      const accepted = insertedStr.slice(0, room);
      const nextVal = snap.inputVal + accepted;
      let correctedChanged = false;
      const nextCorrected = new Set(correctedIndices);

      let addedMistakes = 0;
      for (let offset = 0; offset < accepted.length; offset++) {
        const charIdx = snap.inputVal.length + offset;
        const typedCh = accepted[offset];
        const expectedCh = snap.sampleText[charIdx];
        heroMetricsRef.current.totalKeystrokes += 1;
        if (typedCh !== expectedCh) {
          addedMistakes += 1;
          heroMetricsRef.current.errorKeystrokes += 1;
          everErroredRef.current.add(charIdx);
          if (nextCorrected.has(charIdx)) {
            nextCorrected.delete(charIdx);
            correctedChanged = true;
          }
        } else if (everErroredRef.current.has(charIdx) && !nextCorrected.has(charIdx)) {
          nextCorrected.add(charIdx);
          correctedChanged = true;
        }
      }

      if (correctedChanged) {
        setCorrectedIndices(nextCorrected);
      }

      playClick(addedMistakes > 0);

      const { nextWpm, nextAcc } = computeLiveMetrics(nextVal, effectiveStart);
      heroMetricsRef.current.wpm = nextWpm;
      heroMetricsRef.current.accuracy = nextAcc;
      stateRef.current.inputVal = nextVal;
      stateRef.current.startTime = effectiveStart;
      if (nextVal.length >= maxLen) {
        stateRef.current.isCompleted = true;
      }

      setInputVal(nextVal);
      setWpm(nextWpm);
      setAccuracy(nextAcc);

      const nextTargetChar = nextVal.length < maxLen ? snap.sampleText[nextVal.length] : null;
      const strokePayload = strokeMeta
        ? { ...strokeMeta, ts: now }
        : { key: accepted[accepted.length - 1], code: accepted[accepted.length - 1] === ' ' ? 'Space' : '', ts: now };

      if (strokeMeta) {
        pendingKeystrokeRef.current = strokeMeta;
      }
      kbGuideBridgeRef.current?.sync(nextTargetChar, strokePayload);

      if (nextVal.length >= maxLen) {
        setIsCompleted(true);
      }
    },
    [correctedIndices, computeLiveMetrics, playClick]
  );

  const processBackspace = useCallback(() => {
    const snap = stateRef.current;
    if (snap.isCompleted || snap.inputVal.length === 0) return;
    heroMetricsRef.current.backspaces += 1;
    playClick(false);
    const nextVal = snap.inputVal.slice(0, -1);
    const { nextWpm, nextAcc } = computeLiveMetrics(nextVal, snap.startTime);
    heroMetricsRef.current.wpm = nextWpm;
    heroMetricsRef.current.accuracy = nextAcc;
    stateRef.current.inputVal = nextVal;
    setInputVal(nextVal);
    setWpm(nextWpm);
    setAccuracy(nextAcc);
    const nextTargetChar = snap.sampleText[nextVal.length] || null;
    kbGuideBridgeRef.current?.sync(nextTargetChar, { key: 'Backspace', code: 'Backspace', ts: Date.now() });
  }, [computeLiveMetrics, playClick]);

  // Capture global typing directly onto the hero typing surface
  useUniversalTypingFocus({
    inputRef,
    isActive: !isCompleted,
    disabled: isCompleted,
    onKeystroke: (e) => {
      const caps = typeof e.getModifierState === 'function' ? e.getModifierState('CapsLock') : false;
      setIsCapsLock((prev) => (prev === caps ? prev : caps));

      if (e.key === 'Backspace') {
        processBackspace();
        return true;
      }
      if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        processCharacterInsertion(e.key, { key: e.key, code: e.code || '' });
        return true;
      }
      return false;
    },
    onDirectInput: (inserted) => {
      if (typeof inserted === 'string' && inserted.length > 0) {
        processCharacterInsertion(inserted);
      }
    },
  });

  const handleTypingInputKeyDown = useCallback(
    (e) => {
      const caps = typeof e.getModifierState === 'function' ? e.getModifierState('CapsLock') : false;
      setIsCapsLock((prev) => (prev === caps ? prev : caps));

      if (e.key === 'Backspace') {
        e.preventDefault();
        processBackspace();
        return;
      }
      if (e.key === 'Tab') {
        return;
      }
      if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        processCharacterInsertion(e.key, { key: e.key, code: e.code || '' });
      }
    },
    [processBackspace, processCharacterInsertion]
  );

  const handleTypingInputChange = useCallback(
    (e) => {
      const val = e.target.value;
      if (val) {
        processCharacterInsertion(val);
        e.target.value = '';
      }
    },
    [processCharacterInsertion]
  );

  const handleKbBridgeReady = useCallback((bridge) => {
    kbGuideBridgeRef.current = bridge;
    if (bridge) {
      const snap = stateRef.current;
      const currentChar = !snap.isCompleted && snap.inputVal.length < snap.sampleText.length
        ? snap.sampleText[snap.inputVal.length]
        : null;
      bridge.sync(currentChar);
    }
  }, []);

  const initialTargetChar = SAMPLE_TEXT[0] || null;
  const activeDifficultyLabel =
    HERO_DIFFICULTY_OPTIONS.find((d) => d.id === difficulty)?.label || 'Easy';

  const renderedChars = useMemo(() => {
    const chars = [];
    for (let idx = 0; idx < SAMPLE_TEXT.length; idx++) {
      const ch = SAMPLE_TEXT[idx];
      const fb = getCharacterFeedback(idx, inputVal, SAMPLE_TEXT, false, correctedIndices);
      chars.push(
        <span
          key={idx}
          data-char-status={fb.status}
          className={`typing-char ${fb.className}`}
        >
          {ch}
        </span>
      );
    }
    return chars;
  }, [SAMPLE_TEXT, inputVal, correctedIndices]);

  return (
    <section
      aria-label="KEYFLOW Hero"
      className="relative w-full overflow-hidden pt-5 sm:pt-7 pb-10 sm:pb-14 lg:py-10 lg:min-h-[calc(100vh-82px)] lg:flex lg:items-center"
    >
      {/* Subtle Ambient Multi-Theme Hero Atmosphere & Curved Bottom Wave */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden select-none">
        <div
          className="absolute -top-24 -left-24 w-[480px] h-[480px] rounded-full blur-3xl opacity-75"
          style={{ background: palette.heroGlowSoft }}
        />
        <div
          className="absolute top-[6%] right-[4%] w-[640px] h-[560px] rounded-full blur-3xl opacity-85"
          style={{ background: palette.heroGlowSoft }}
        />
        <div
          className="absolute bottom-[10%] left-[32%] w-[420px] h-[280px] rounded-full blur-3xl opacity-55"
          style={{ background: palette.heroGlowSecondary }}
        />
        <svg
          viewBox="0 0 1440 240"
          preserveAspectRatio="none"
          className="absolute bottom-0 left-0 w-full h-[145px] sm:h-[185px]"
        >
          <path
            d="M0,120 C240,210 520,220 790,145 C1040,75 1260,55 1440,115 L1440,240 L0,240 Z"
            fill={palette.heroWaveFill}
          />
        </svg>
      </div>

      <div className="relative z-10 w-full max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-10">
        {/* Main Two-Column Hero Grid (items-start prevents any vertical layout shift) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 xl:gap-12 items-start pt-1 lg:pt-2 xl:pt-4">
          {/* ── LEFT COLUMN: Messaging, Curved Underline, Dual Pill CTAs, Verified Stats ── */}
          <div className="lg:col-span-5 space-y-5 xl:space-y-6 text-left pt-1 lg:pt-5 xl:pt-9">
            {/* Pill Badge */}
            <div
              className="inline-flex items-center gap-2.5 px-4 py-1.5 rounded-full border text-[13px] font-medium shadow-sm backdrop-blur-sm"
              style={{
                backgroundColor: palette.pillBadgeBg,
                borderColor: palette.pillBadgeBorder,
                color: palette.pillBadgeText,
              }}
            >
              <BarChart2 className="w-3.5 h-3.5 shrink-0" style={{ color: palette.displayGradientStart }} />
              <span>{t('hero.badge', 'Improve Your Typing Skills')}</span>
              <TrendingUp className="w-3.5 h-3.5 shrink-0 opacity-75" style={{ color: palette.displayGradientEnd }} />
            </div>

            {/* 2-Line Display Headline + Curved Tapered Underline */}
            <h1 className="text-[2.5rem] sm:text-[3.3rem] lg:text-[3.55rem] xl:text-[4.15rem] font-extrabold tracking-[-0.03em] leading-[1.06]">
              <span className="block" style={{ color: palette.headlineInk }}>
                {t('hero.title', 'Type Faster,')}
              </span>
              <span className="relative inline-block pb-3 mt-0.5">
                <span
                  className="bg-clip-text text-transparent"
                  style={{
                    backgroundImage: `linear-gradient(135deg, ${palette.displayGradientStart} 0%, ${palette.displayGradientEnd} 100%)`,
                  }}
                >
                  {t('hero.titleAccent', 'Achieve More')}
                </span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 320 20"
                  fill="none"
                  className="pointer-events-none select-none absolute left-1 right-0 -bottom-1 w-[98%] h-[16px] overflow-visible"
                >
                  <path
                    d="M 4 14.5 C 88 1.5, 224 1.5, 316 12.2 C 228 8.2, 88 8.8, 4 14.5 Z"
                    fill={palette.underlineColor}
                    opacity="0.94"
                  />
                </svg>
              </span>
            </h1>

            {/* Subtitle */}
            <p className="text-[15.5px] sm:text-[17px] leading-[1.65] max-w-[465px] text-secondary">
              {t('hero.subtitle', 'A modern, beautiful and powerful typing platform to help you practice, learn and master your typing skills with fun and precision.')}
            </p>

            {/* Primary & Secondary Pill CTAs */}
            <div className="flex flex-wrap items-center gap-3.5 sm:gap-4 pt-1">
              <Link
                to="/workstation"
                className="group inline-flex items-center gap-3 rounded-full px-6 sm:px-7 h-[50px] sm:h-[52px] text-[15px] font-semibold transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0"
                style={{
                  backgroundImage: `linear-gradient(135deg, ${palette.buttonGradStart} 0%, ${palette.buttonGradEnd} 100%)`,
                  color: palette.buttonTextColor,
                  boxShadow: palette.buttonGlowShadow,
                }}
              >
                <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                <span>{t('hero.launchWorkstation', 'Start Typing Now')}</span>
                <ArrowRight className="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" />
              </Link>

              <Link
                to="/academy"
                className="inline-flex items-center gap-2.5 rounded-full px-6 h-[50px] sm:h-[52px] text-[15px] font-semibold border shadow-sm backdrop-blur-sm transition-all duration-200 hover:-translate-y-0.5"
                style={{
                  backgroundColor: palette.secondaryCtaBg,
                  borderColor: palette.secondaryCtaBorder,
                  color: palette.secondaryCtaText,
                }}
                aria-label={`Explore ${totalStages}-Stage Academy`}
              >
                <GraduationCap className="w-4 h-4 shrink-0" />
                <span>{t('hero.exploreAcademy', 'Explore Academy')}</span>
              </Link>
            </div>

            {/* Verified 3-Column Platform Highlights Row */}
            <div className="flex flex-wrap items-center gap-5 sm:gap-6 pt-3">
              <div className="flex items-center gap-2.5">
                <Zap className="w-5 h-5 shrink-0" style={{ color: palette.displayGradientStart }} />
                <div>
                  <div className="text-[15.5px] font-bold leading-tight text-primary">
                    {totalPracticeModes >= 10 ? '10+' : totalPracticeModes}
                  </div>
                  <div className="text-[12.5px] leading-tight text-secondary">Practice Modes</div>
                </div>
              </div>

              <div
                aria-hidden="true"
                className="hidden sm:block h-8 w-px"
                style={{ backgroundColor: palette.statsDivider }}
              />

              <div
                className="flex items-center gap-2.5"
                title={`${totalLevels.toLocaleString()} verified levels across ${totalStages} Academy stages`}
              >
                <Users className="w-5 h-5 shrink-0" style={{ color: palette.displayGradientStart }} />
                <div>
                  <div className="text-[15.5px] font-bold leading-tight text-primary">
                    {totalLevels >= 600 ? '600+' : totalLevels}
                  </div>
                  <div className="text-[12.5px] leading-tight text-secondary">Levels</div>
                </div>
              </div>

              <div
                aria-hidden="true"
                className="hidden sm:block h-8 w-px"
                style={{ backgroundColor: palette.statsDivider }}
              />

              <div className="flex items-center gap-2.5">
                <Trophy className="w-5 h-5 shrink-0" style={{ color: palette.displayGradientStart }} />
                <div>
                  <div className="text-[15.5px] font-bold leading-tight text-primary">Real-Time</div>
                  <div className="text-[12.5px] leading-tight text-secondary">Leaderboard</div>
                </div>
              </div>
            </div>
          </div>

          {/* ── RIGHT COLUMN: Floating Translucent K Keycap, Orbital SVG Loops & Flush Platform ── */}
          <div className="lg:col-span-7 relative w-full max-w-[705px] mx-auto lg:ml-auto lg:mr-0 pt-2 sm:pt-3 lg:pt-4">
            {/* Decorative Background Orbital Loops */}
            <svg
              aria-hidden="true"
              viewBox="0 0 820 560"
              fill="none"
              className="pointer-events-none select-none hidden sm:block absolute -inset-x-14 -top-6 w-[calc(100%+7rem)] h-[calc(100%+2rem)] z-0 overflow-visible"
            >
              <path
                d="M 105 260 C -45 315, -40 445, 130 475"
                stroke={palette.orbitalStroke}
                strokeWidth="2"
                strokeLinecap="round"
              />
              <path
                d="M 745 130 C 858 170, 855 310, 725 352"
                stroke={palette.orbitalStroke}
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>

            {/* Floating Tilted Translucent 3D 'K' Keycap Badge (Positioned Outside Upper-Left Corner) */}
            <div
              aria-hidden="true"
              className="pointer-events-none select-none hidden sm:flex flex-col items-center justify-center absolute sm:-top-9 md:-top-9 lg:-top-5 sm:-left-3 md:-left-4 lg:-left-16 xl:-left-[72px] w-[58px] h-[58px] rounded-[15px] z-20 -rotate-[14deg] p-[5px] pb-[9px] border"
              style={{
                background: `linear-gradient(155deg, ${palette.kBadgeBgStart} 0%, ${palette.kBadgeBgEnd} 100%)`,
                borderColor: palette.kBadgeBorder,
                boxShadow: `0 18px 34px -6px ${palette.kBadgeShadow}, inset 0 2px 5px rgba(255,255,255,0.72), inset 0 -4px 8px rgba(0,0,0,0.20)`,
              }}
            >
              <div
                className="w-full h-full rounded-[10px] flex items-center justify-center border"
                style={{
                  background: `linear-gradient(145deg, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.06) 100%)`,
                  borderColor: 'rgba(255,255,255,0.45)',
                }}
              >
                <span className="text-[22px] font-extrabold text-white tracking-tight drop-shadow-sm">
                  K
                </span>
              </div>
            </div>

            {/* Upper-Right Diverging Decorative Accent Sparks (Placed Behind Panel Corner) */}
            <svg
              aria-hidden="true"
              viewBox="0 0 32 32"
              fill="none"
              className="pointer-events-none select-none hidden sm:block absolute sm:-top-4 lg:-top-1 -right-2 lg:-right-6 w-[28px] h-[28px] rotate-[8deg] z-0 overflow-visible"
            >
              <path
                d="M 7 20 L 14 5"
                stroke={palette.displayGradientStart}
                strokeWidth="4.2"
                strokeLinecap="round"
              />
              <path
                d="M 13 24 L 26 16"
                stroke={palette.displayGradientEnd}
                strokeWidth="4.2"
                strokeLinecap="round"
              />
            </svg>

            {/* Floating Light Interactive Platform Panel */}
            <div
              id="sandbox"
              onClick={() => inputRef.current?.focus()}
              className="hero-floating-platform relative z-10 rounded-[26px] sm:rounded-[30px] px-3.5 pt-3.5 pb-2.5 sm:px-5 sm:pt-4.5 sm:pb-3.5 border-[1.5px] cursor-text overflow-visible"
              style={{
                background: palette.panelSurface,
                borderColor: palette.panelBorder,
                borderBottomWidth: '8px',
                borderRightWidth: '5px',
                borderBottomColor: palette.panelLipColor,
                borderRightColor: palette.panelLipColor,
                boxShadow: `${palette.panelShadow}, inset 0 2px 3px rgba(255,255,255,0.92)`,
                '--bg-main': '#FFFFFF',
                '--bg-surface': '#FFFFFF',
                '--bg-elevated': palette.modePillInactiveBg,
                '--border': palette.panelBorder,
                '--text-primary': palette.panelTextPrimary,
                '--text-secondary': palette.panelTextMuted,
                '--text-muted': '#5B5675',
                '--accent': palette.uiAccent,
                '--typing-untyped': '#252142',
                '--typing-correct': '#15803D',
                '--typing-corrected': '#CA8A04',
                '--typing-incorrect': '#DC2626',
                '--typing-caret': 'transparent',
                '--hero-caret-color': palette.buttonGradEnd,
              }}
            >
              {/* Top Controls Row: 4 Practice Modes + Sound + Easy Difficulty Dropdown */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 pb-3 sm:pb-3.5"
                onClick={(e) => e.stopPropagation()}
              >
                <div role="group" aria-label="Practice modes" className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  {HERO_MODE_OPTIONS.map((item) => {
                    const ModeIcon = MODE_ICON_MAP[item.id] || Clock;
                    const isActive = mode === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`hero-mode-${item.id}`}
                        aria-pressed={isActive}
                        onClick={() => handleModeChange(item.id)}
                        className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-full text-[12.5px] sm:text-[13px] font-semibold border transition-all duration-150 cursor-pointer"
                        style={
                          isActive
                            ? {
                                backgroundImage: `linear-gradient(135deg, ${palette.buttonGradStart} 0%, ${palette.buttonGradEnd} 100%)`,
                                borderColor: 'transparent',
                                color: palette.buttonTextColor,
                                boxShadow: `0 6px 14px -4px ${palette.kBadgeShadow}`,
                              }
                            : {
                                backgroundColor: palette.modePillInactiveBg,
                                borderColor: palette.modePillInactiveBorder,
                                color: palette.modePillInactiveText,
                              }
                        }
                      >
                        <ModeIcon className="w-3.5 h-3.5 shrink-0" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Right Controls: Compact Sound Studio + Difficulty Dropdown */}
                <div className="flex items-center gap-1.5 sm:gap-2 relative">
                  <SoundSelector variant="compact" align="auto" className="!rounded-full !border-transparent !bg-transparent hover:!bg-black/[0.04] !py-1.5 !px-2 !text-[11.5px] !font-sans opacity-75 hover:opacity-100" />

                  <div ref={diffDropdownRef} className="relative">
                    <button
                      type="button"
                      data-testid="hero-difficulty-btn"
                      aria-haspopup="listbox"
                      aria-expanded={isDifficultyOpen}
                      onClick={() => setIsDifficultyOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-full text-[12.5px] sm:text-[13px] font-semibold border shadow-xs cursor-pointer transition-colors"
                      style={{
                        backgroundColor: palette.modePillInactiveBg,
                        borderColor: palette.modePillInactiveBorder,
                        color: palette.panelTextPrimary,
                      }}
                    >
                      <span>{activeDifficultyLabel}</span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform duration-150 ${
                          isDifficultyOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {isDifficultyOpen && (
                      <div
                        role="listbox"
                        aria-label="Select difficulty"
                        className="absolute right-0 mt-2 w-36 rounded-2xl border p-1.5 shadow-xl z-40"
                        style={{
                          backgroundColor: '#FFFFFF',
                          borderColor: palette.panelBorder,
                        }}
                      >
                        {HERO_DIFFICULTY_OPTIONS.map((opt) => {
                          const selected = opt.id === difficulty;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              onClick={() => handleDifficultySelect(opt.id)}
                              className="w-full flex items-center justify-between px-3 py-1.5 rounded-xl text-[13px] font-medium cursor-pointer transition-colors hover:bg-slate-50"
                              style={{
                                color: selected ? palette.uiAccent : palette.panelTextPrimary,
                                fontWeight: selected ? 700 : 500,
                              }}
                            >
                              <span>{opt.label}</span>
                              {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Typing Prompt Surface */}
              <div
                data-typing-surface="true"
                data-hero-typing="true"
                className="relative rounded-[18px] px-4 py-3 sm:px-6 sm:py-4 border"
                style={{
                  backgroundColor: palette.typingBoxBg,
                  borderColor: palette.typingBoxBorder,
                  boxShadow: 'inset 0 1px 3px rgba(15, 23, 42, 0.04)',
                }}
              >
                <input
                  ref={inputRef}
                  type="text"
                  aria-label="Hero typing input"
                  value=""
                  onKeyDown={handleTypingInputKeyDown}
                  onChange={handleTypingInputChange}
                  onCompositionStart={() => {}}
                  onCompositionEnd={() => {}}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="sr-only"
                />

                <div
                  data-typing-viewport="true"
                  className="font-mono text-[15.5px] sm:text-[18.5px] lg:text-[20px] xl:text-[21px] leading-[1.6] tracking-[-0.015em] select-none min-h-[64px]"
                  style={{ color: palette.panelTextPrimary }}
                >
                  {renderedChars}
                </div>

                {isCompleted && (
                  <div
                    className="mt-2.5 pt-2.5 border-t flex flex-wrap items-center justify-between gap-2 text-[13px]"
                    style={{ borderColor: palette.panelDivider, color: palette.panelTextPrimary }}
                  >
                    <span className="font-semibold">
                      {t('hero.sampleComplete', 'Nice sprint! Ready to dive deeper?')}{' '}
                      <span style={{ color: palette.uiAccent }}>
                        {wpm} WPM • {accuracy}%
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleReset();
                      }}
                      className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                      style={{
                        backgroundImage: `linear-gradient(135deg, ${palette.buttonGradStart} 0%, ${palette.buttonGradEnd} 100%)`,
                        color: palette.buttonTextColor,
                      }}
                    >
                      Try Again
                    </button>
                  </div>
                )}
              </div>

              {/* 4-Column Live Metrics & Reset Bar */}
              <div
                data-hero-metrics="true"
                className="grid grid-cols-4 items-center py-2.5 sm:py-3 my-0.5 select-none"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Time Metric */}
                <div className="flex items-center justify-center gap-2 sm:gap-2.5 px-1">
                  <HeroStopwatchIcon color={palette.buttonGradStart} />
                  <div className="leading-tight">
                    <div
                      data-testid="hero-time"
                      className="text-[14px] sm:text-[16px] font-bold tabular-nums"
                      style={{ color: palette.panelTextPrimary }}
                    >
                      {formatHeroTimer(timeDisplaySec)}
                    </div>
                    <div
                      data-testid="hero-time-label"
                      className="text-[11px] font-medium"
                      style={{ color: palette.panelTextMuted }}
                    >
                      Time
                    </div>
                  </div>
                </div>

                {/* WPM Metric */}
                <div
                  className="flex items-center justify-center gap-2 sm:gap-2.5 px-1 border-l"
                  style={{ borderColor: palette.panelDivider }}
                >
                  <HeroSpeedometerIcon />
                  <div className="leading-tight">
                    <div
                      data-testid="hero-wpm"
                      className="text-[14px] sm:text-[16px] font-bold tabular-nums"
                      style={{ color: palette.panelTextPrimary }}
                    >
                      {wpm}
                    </div>
                    <div className="text-[11px] font-medium" style={{ color: palette.panelTextMuted }}>
                      WPM
                    </div>
                  </div>
                </div>

                {/* Accuracy Metric */}
                <div
                  className="flex items-center justify-center gap-2 sm:gap-2.5 px-1 border-l"
                  style={{ borderColor: palette.panelDivider }}
                >
                  <HeroBullseyeIcon />
                  <div className="leading-tight">
                    <div
                      data-testid="hero-accuracy"
                      className="text-[14px] sm:text-[16px] font-bold tabular-nums"
                      style={{ color: palette.panelTextPrimary }}
                    >
                      {accuracy}%
                    </div>
                    <div className="text-[11px] font-medium" style={{ color: palette.panelTextMuted }}>
                      Accuracy
                    </div>
                  </div>
                </div>

                {/* Reset Control */}
                <div
                  className="flex items-center justify-center px-1 border-l"
                  style={{ borderColor: palette.panelDivider }}
                >
                  <button
                    type="button"
                    data-testid="hero-reset-btn"
                    onClick={handleReset}
                    className="group inline-flex flex-col items-center justify-center gap-0.5 px-3 py-1 rounded-xl cursor-pointer transition-colors hover:bg-amber-50/70"
                    title="Reset typing sprint"
                  >
                    <HeroResetArrowIcon />
                    <span
                      className="text-[11px] font-semibold leading-tight"
                      style={{ color: palette.panelTextPrimary }}
                    >
                      {t('hero.reset', 'Reset')}
                    </span>
                  </button>
                </div>
              </div>

              {/* Flush Recessed Mechanical Keyboard + Authentic KEYFLOW 3D Realistic Hands */}
              <div className="relative w-full -mb-2 sm:-mb-3.5 overflow-hidden rounded-b-[18px]">
                <div
                  id="hero-capslock-notification"
                  className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-30"
                >
                  <CapsLockNotification isCapsLock={isCapsLock} />
                </div>
                <KeyboardGuide
                  targetChar={initialTargetChar}
                  lastKeystroke={null}
                  isVisible={true}
                  handGuideVisible={true}
                  onBridgeReady={handleKbBridgeReady}
                  surfaceVariant="light-adaptive"
                  lightPalette={palette.keyboard}
                  maxWidthClass="max-w-full"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default HeroSection;
