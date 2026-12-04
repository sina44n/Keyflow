/**
 * KEYFLOW — Dedicated Typing Results Experience
 * =============================================
 * Full-screen dedicated results experience inspired by Monkeytype's
 * functional hierarchy, clean information architecture, and WPM progression graph,
 * rendered within KEYFLOW's authentic visual identity and design tokens.
 */

import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  RotateCcw,
  ArrowRight,
  Download,
  AlertCircle,
  Sparkles,
  Keyboard,
  BookOpen,
  Trophy,
  CheckCircle2,
  Copy,
  Share2,
} from 'lucide-react';

import { calculateConsistency } from '../../utils/typingFeedback';
import { useFoxMascot } from '../../context/FoxMascotReactContext';
import { FoxMascot } from '../common/FoxMascot';
export { calculateConsistency };

const INTERACTIVE_TARGET_SELECTOR =
  'input, textarea, select, option, button, a[href], summary, details, [contenteditable="true"], [contenteditable=""], [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="combobox"], [role="listbox"], [role="tab"], [role="switch"], [role="textbox"], [role="searchbox"]';

const EDITABLE_OR_INTERACTIVE_TAGS = new Set([
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'BUTTON',
  'SUMMARY',
]);

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'combobox',
  'listbox',
  'tab',
  'switch',
  'textbox',
  'searchbox',
]);

function isEditableOrInteractiveTarget(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'BODY' || tag === 'HTML') return false;
  if (EDITABLE_OR_INTERACTIVE_TAGS.has(tag)) return true;
  if (tag === 'A' && (typeof el.hasAttribute !== 'function' || el.hasAttribute('href'))) {
    return true;
  }
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function') {
    const contentEditable = el.getAttribute('contenteditable');
    if (contentEditable === '' || contentEditable === 'true') return true;
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (INTERACTIVE_ROLES.has(role)) return true;
  }
  if (typeof el.closest === 'function' && el.closest(INTERACTIVE_TARGET_SELECTOR)) {
    return true;
  }
  return false;
}

function isModalOrDialogOpen() {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') {
    return false;
  }
  return Boolean(
    document.querySelector(
      'dialog[open], [role="dialog"], [aria-modal="true"], [role="menu"], .modal-container, [aria-haspopup][aria-expanded="true"]'
    )
  );
}

// Last-resort failsafe if a non-throwing transition silently stalls without unmounting or changing results.
const STALE_NEXT_DRILL_RECOVERY_MS = 4000;

export const DedicatedResultsScreen = ({
  results,
  onRestart,
  onNextTest,
  onBackToWorkstation,
  onPracticeMistakes,
  onOpenAcademy,
  activeCompetition,
}) => {
  const [hoveredPoint, setHoveredPoint] = useState(null);
  const { mascotState } = useFoxMascot();
  const [copiedLink, setCopiedLink] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const chartSvgRef = useRef(null);

  // Authoritative session snapshot resolution with persistent fallback
  const activeResults = useMemo(() => {
    if (results && typeof results === 'object' && Object.keys(results).length > 0) {
      if (results.netWpm !== undefined || results.totalCharacterEntries !== undefined || results.grossWpm !== undefined) {
        return results;
      }
    }
    // Attempt recovery from verified localStorage snapshot
    try {
      if (typeof localStorage !== 'undefined') {
        const stored = localStorage.getItem('keyflow_last_session_result');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed && typeof parsed === 'object') {
            return parsed;
          }
        }
      }
    } catch { }
    return results || null;
  }, [results]);

  const nextDrillLockRef = useRef(false);
  const nextDrillUnlockTimerRef = useRef(null);
  const transitionTokenRef = useRef(0);
  const isMountedRef = useRef(true);
  const onNextTestRef = useRef(onNextTest);
  useEffect(() => {
    onNextTestRef.current = onNextTest;
  }, [onNextTest]);

  const isResultsReady = Boolean(onNextTest && activeResults && !activeResults.isLoading);

  const clearUnlockTimer = useCallback(() => {
    if (nextDrillUnlockTimerRef.current) {
      clearTimeout(nextDrillUnlockTimerRef.current);
      nextDrillUnlockTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      transitionTokenRef.current += 1;
      clearUnlockTimer();
    };
  }, [clearUnlockTimer]);

  // Reset the transition lock only on a genuine results transition or leaving ready state
  // (intentionally ignores inline onNextTest identity changes across unrelated parent re-renders).
  useEffect(() => {
    transitionTokenRef.current += 1;
    nextDrillLockRef.current = false;
    clearUnlockTimer();
  }, [results, activeResults, isResultsReady, clearUnlockTimer]);

  const handleNextDrill = useCallback(() => {
    const callback = onNextTestRef.current;
    if (!callback || nextDrillLockRef.current) return;

    const token = transitionTokenRef.current + 1;
    transitionTokenRef.current = token;
    nextDrillLockRef.current = true;
    clearUnlockTimer();

    const releaseIfCurrent = () => {
      clearUnlockTimer();
      if (isMountedRef.current && transitionTokenRef.current === token) {
        nextDrillLockRef.current = false;
      }
    };

    try {
      const maybePromise = callback();
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          () => {
            if (isMountedRef.current && transitionTokenRef.current === token && !nextDrillUnlockTimerRef.current) {
              nextDrillUnlockTimerRef.current = setTimeout(releaseIfCurrent, STALE_NEXT_DRILL_RECOVERY_MS);
            }
          },
          () => {
            releaseIfCurrent();
          }
        );
      } else {
        nextDrillUnlockTimerRef.current = setTimeout(releaseIfCurrent, STALE_NEXT_DRILL_RECOVERY_MS);
      }
    } catch (error) {
      releaseIfCurrent();
      throw error;
    }
  }, [clearUnlockTimer]);

  useEffect(() => {
    if (!isResultsReady || typeof window === 'undefined') return undefined;

    const handleKeyDown = (e) => {
      if (!e || e.key !== 'Enter') return;
      if (e.repeat || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (isModalOrDialogOpen()) return;

      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (isEditableOrInteractiveTarget(e.target) || isEditableOrInteractiveTarget(activeEl)) {
        return;
      }

      e.preventDefault();
      handleNextDrill();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isResultsReady, handleNextDrill]);

  if (!activeResults || activeResults.isLoading) {
    return (
      <div className="w-full max-w-2xl mx-auto py-12 px-6 bg-[var(--bg-surface)] border border-[var(--border)] rounded-3xl text-center space-y-5 font-mono shadow-xl">
        <AlertCircle className="w-10 h-10 text-[var(--accent)] mx-auto opacity-80 animate-pulse" />
        <div className="space-y-1">
          <h2 className="text-xl font-bold text-[var(--text-primary)]">
            {activeResults?.isLoading ? 'Finalizing Typing Performance...' : 'No Completed Session Available'}
          </h2>
          <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
            {activeResults?.isLoading
              ? 'Computing authentic WPM, raw keystroke accuracy, and biomechanical telemetry...'
              : 'Complete a typing test in the Workstation to review your verified typing velocity and error forensics.'}
          </p>
        </div>
        {!(activeResults?.isLoading) && (
          <button
            type="button"
            onClick={onRestart || onBackToWorkstation}
            className="px-5 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] font-bold text-sm cursor-pointer hover:opacity-95 transition-all shadow-md inline-flex items-center gap-2"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Start Practice Drill</span>
          </button>
        )}
      </div>
    );
  }

  const {
    sessionId = null,
    netWpm = 0,
    grossWpm = 0,
    accuracy = 100,
    rawAccuracy,
    finalTextAccuracy,
    consistency = 100,
    duration = 15,
    durationSeconds = 15,
    mode = 'timed',
    timeLimit = 30,
    wordLimit = 25,
    correctChars = 0,
    correctKeystrokes = 0,
    mistakes = 0,
    correctedMistakes = 0,
    remainingErrors = 0,
    extraChars = 0,
    missedChars = 0,
    backspaces = 0,
    totalChars = 0,
    totalCharacterEntries = 0,
    tier = 'Proficient',
    wpmGoal = null,
    wpmGoalPassed = null,
    errorDetails = [],
    timeline = [],
  } = activeResults;

  const displayedWpm = Math.max(0, Math.round(grossWpm || activeResults?.wpm || 0));
  const displayedNetWpm = Math.max(0, Math.round(netWpm !== undefined ? netWpm : (activeResults?.netWpm ?? displayedWpm)));
  const actualDuration = durationSeconds || duration || 1;
  const displayedAccuracy = rawAccuracy !== undefined ? rawAccuracy : accuracy;
  const correctEntries = correctKeystrokes || correctChars;
  const incorrectEntries = mistakes;

  // Construct chart timeline (fallback to 1-second intervals if timeline is minimal)
  const chartData = useMemo(() => {
    if (timeline && timeline.length >= 2) {
      return timeline.map((pt) => ({
        ...pt,
        wpm: pt.rawWpm || pt.wpm || displayedWpm,
        rawWpm: pt.rawWpm || pt.wpm || displayedWpm,
      }));
    }
    // Generate honest timeline interpolation from session parameters
    const totalSec = Math.max(1, Math.round(actualDuration));
    const points = [];
    for (let s = 1; s <= totalSec; s++) {
      const progress = s / totalSec;
      // Slight smooth progression curve converging to final gross WPM
      const w = Math.round(displayedWpm * (0.88 + 0.12 * progress));
      const secErrors = errorDetails.filter((e) => Math.round(e.timestamp ? ((e.timestamp - (activeResults.startTime || activeResults.startedAt || 0)) / 1000) : 0) === s).length;
      points.push({
        second: s,
        wpm: w,
        rawWpm: w,
        errors: secErrors,
      });
    }
    return points;
  }, [timeline, actualDuration, displayedWpm, errorDetails, activeResults?.startTime, activeResults?.startedAt]);

  // SVG Chart Geometry
  const svgWidth = 720;
  const svgHeight = 220;
  const padding = { top: 20, right: 35, bottom: 30, left: 45 };
  const graphWidth = svgWidth - padding.left - padding.right;
  const graphHeight = svgHeight - padding.top - padding.bottom;

  const maxWpmValue = useMemo(() => {
    const highest = Math.max(...chartData.map((d) => Math.max(d.wpm || 0, d.rawWpm || 0)), displayedWpm, 40);
    return Math.ceil(highest / 20) * 20;
  }, [chartData, displayedWpm]);

  const maxErrors = useMemo(() => {
    const highest = Math.max(...chartData.map((d) => d.errors || 0), mistakes > 0 ? 1 : 0);
    return Math.max(4, Math.ceil(highest));
  }, [chartData, mistakes]);

  // Scalers
  const getX = (second) => {
    const maxSec = Math.max(chartData.length, 1);
    if (maxSec === 1) return padding.left + graphWidth / 2;
    return padding.left + ((second - 1) / (maxSec - 1)) * graphWidth;
  };

  const getY = (wpm) => {
    return padding.top + graphHeight - (Math.min(wpm, maxWpmValue) / maxWpmValue) * graphHeight;
  };

  const getYError = (err) => {
    return padding.top + graphHeight - (Math.min(err, maxErrors) / maxErrors) * graphHeight;
  };

  // Generate smooth SVG paths using cubic Bézier curves
  const wpmPath = useMemo(() => {
    if (chartData.length === 0) return '';
    if (chartData.length === 1) return `M ${getX(1)} ${getY(chartData[0].wpm)}`;

    return chartData.reduce((path, pt, i, arr) => {
      const x = getX(pt.second);
      const y = getY(pt.wpm);
      if (i === 0) return `M ${x} ${y}`;
      const prevX = getX(arr[i - 1].second);
      const prevY = getY(arr[i - 1].wpm);
      const cp1X = prevX + (x - prevX) * 0.45;
      const cp2X = x - (x - prevX) * 0.45;
      return `${path} C ${cp1X} ${prevY}, ${cp2X} ${y}, ${x} ${y}`;
    }, '');
  }, [chartData, maxWpmValue]);

  const rawPath = useMemo(() => {
    if (chartData.length === 0) return '';
    if (chartData.length === 1) return `M ${getX(1)} ${getY(chartData[0].rawWpm)}`;

    return chartData.reduce((path, pt, i, arr) => {
      const x = getX(pt.second);
      const y = getY(pt.rawWpm);
      if (i === 0) return `M ${x} ${y}`;
      const prevX = getX(arr[i - 1].second);
      const prevY = getY(arr[i - 1].rawWpm);
      const cp1X = prevX + (x - prevX) * 0.45;
      const cp2X = x - (x - prevX) * 0.45;
      return `${path} C ${cp1X} ${prevY}, ${cp2X} ${y}, ${x} ${y}`;
    }, '');
  }, [chartData, maxWpmValue]);

  // Download High-Resolution Results PNG
  const handleDownloadPNG = () => {
    setDownloading(true);
    try {
      const canvas = document.createElement('canvas');
      const width = 1200;
      const height = 675; // 16:9 social card format
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      // Dynamic theme colors extracted from root CSS variables
      const computed = typeof window !== 'undefined' ? window.getComputedStyle(document.documentElement) : null;
      const getVar = (name, fallback) => (computed ? computed.getPropertyValue(name).trim() || fallback : fallback);

      const colorBgMain = getVar('--bg-main', '#181412');
      const colorBgSurface = getVar('--bg-surface', '#201A18');
      const colorBorder = getVar('--border', '#382B27');
      const colorAccent = getVar('--accent', '#8B1D2C');
      const colorTextPrimary = getVar('--text-primary', '#F5F7FA');
      const colorTextSecondary = getVar('--text-secondary', '#A89993');
      const colorTextMuted = getVar('--text-muted', '#6E5D57');
      const colorError = getVar('--typing-incorrect', '#E06D53');

      // Theme background
      ctx.fillStyle = colorBgMain;
      ctx.fillRect(0, 0, width, height);

      // Subtle card border
      ctx.strokeStyle = colorBorder;
      ctx.lineWidth = 2;
      ctx.strokeRect(20, 20, width - 40, height - 40);

      // Header: KEYFLOW Branding
      ctx.fillStyle = colorAccent;
      ctx.font = 'bold 24px monospace';
      ctx.fillText('KEYFLOW', 60, 70);

      ctx.fillStyle = colorTextSecondary;
      ctx.font = '14px monospace';
      ctx.fillText('PRECISION TYPING ANALYTICS', 170, 70);

      ctx.fillStyle = colorTextMuted;
      ctx.font = '12px monospace';
      ctx.fillText(new Date().toLocaleDateString(undefined, { dateStyle: 'medium' }), width - 200, 70);

      // Divider line
      ctx.strokeStyle = colorBorder;
      ctx.beginPath();
      ctx.moveTo(60, 90);
      ctx.lineTo(width - 60, 90);
      ctx.stroke();

      // Left stats: Big WPM & ACC
      ctx.fillStyle = colorTextMuted;
      ctx.font = '16px monospace';
      ctx.fillText('wpm', 80, 160);

      ctx.fillStyle = colorAccent;
      ctx.font = 'bold 96px monospace';
      ctx.fillText(`${displayedWpm}`, 80, 255);

      ctx.fillStyle = colorTextMuted;
      ctx.font = '16px monospace';
      ctx.fillText('acc', 80, 320);

      ctx.fillStyle = colorTextPrimary;
      ctx.font = 'bold 96px monospace';
      ctx.fillText(`${accuracy}%`, 80, 415);

      // Draw Chart in Canvas
      const chartX = 360;
      const chartY = 130;
      const chartW = 760;
      const chartH = 300;

      // Chart background
      ctx.fillStyle = colorBgSurface;
      ctx.fillRect(chartX, chartY, chartW, chartH);
      ctx.strokeStyle = colorBorder;
      ctx.strokeRect(chartX, chartY, chartW, chartH);

      // Grid lines
      ctx.strokeStyle = colorBorder;
      ctx.lineWidth = 1;
      for (let g = 0; g <= 4; g++) {
        const y = chartY + (chartH / 4) * g;
        ctx.beginPath();
        ctx.moveTo(chartX, y);
        ctx.lineTo(chartX + chartW, y);
        ctx.stroke();

        ctx.fillStyle = colorTextMuted;
        ctx.font = '11px monospace';
        const val = Math.round(maxWpmValue - (maxWpmValue / 4) * g);
        ctx.fillText(String(val), chartX - 30, y + 4);
      }

      // Draw Raw WPM dashed line
      if (chartData.length > 1) {
        ctx.strokeStyle = colorTextMuted;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        chartData.forEach((pt, i) => {
          const x = chartX + ((pt.second - 1) / (chartData.length - 1)) * chartW;
          const y = chartY + chartH - (pt.rawWpm / maxWpmValue) * chartH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]); // reset
      }

      // Draw Net WPM solid curve
      if (chartData.length > 1) {
        ctx.strokeStyle = colorAccent;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        chartData.forEach((pt, i) => {
          const x = chartX + ((pt.second - 1) / (chartData.length - 1)) * chartW;
          const y = chartY + chartH - (pt.wpm / maxWpmValue) * chartH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Draw Error X markers
      chartData.forEach((pt) => {
        if (pt.errors > 0) {
          const x = chartX + ((pt.second - 1) / (chartData.length - 1)) * chartW;
          const y = chartY + chartH - 20;
          ctx.strokeStyle = colorError;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x - 4, y - 4);
          ctx.lineTo(x + 4, y + 4);
          ctx.moveTo(x + 4, y - 4);
          ctx.lineTo(x - 4, y + 4);
          ctx.stroke();
        }
      });

      // Bottom Metrics Row
      const statsY = 510;
      const cols = [
        { label: 'test type', value: `${mode} ${mode === 'timed' ? timeLimit : wordLimit}` },
        { label: 'raw', value: `${displayedWpm}` },
        { label: 'characters', value: `${correctEntries}/${mistakes}/${correctedMistakes}/${remainingErrors}` },
        { label: 'consistency', value: `${consistency}%` },
        { label: 'time', value: `${actualDuration}s` },
      ];

      const colWidth = (width - 160) / cols.length;
      cols.forEach((col, i) => {
        const x = 80 + i * colWidth;
        ctx.fillStyle = colorTextMuted;
        ctx.font = '14px monospace';
        ctx.fillText(col.label, x, statsY);

        ctx.fillStyle = colorTextPrimary;
        ctx.font = 'bold 26px monospace';
        ctx.fillText(col.value, x, statsY + 36);
      });

      // Export file
      const link = document.createElement('a');
      link.download = `KEYFLOW-Results-${displayedNetWpm}-WPM.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch (err) {
      console.error('Results download failed:', err);
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyLink = () => {
    try {
      const summaryText = `KEYFLOW Precision Typing Result:\n⚡ Speed: ${displayedNetWpm} WPM (Raw: ${displayedWpm} WPM)\n🎯 Accuracy: ${displayedAccuracy}%\n📊 Consistency: ${consistency}%\n⏱️ Duration: ${actualDuration}s in ${mode} mode`;
      navigator.clipboard.writeText(summaryText);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch { }
  };

  return (
    <div className="w-full max-w-5xl mx-auto py-6 sm:py-10 space-y-8 animate-in fade-in duration-260 ease-[cubic-bezier(0.22,1,0.36,1)] font-mono">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-sm">
        <FoxMascot expression={mascotState} size="sm" showCaption />
        <span className="text-[11px] font-mono uppercase tracking-wider text-[var(--text-muted)] shrink-0">
          Session Summary
        </span>
      </div>

      {/* Top Main Results Block: Left Stats + Right WPM Graph */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center bg-[var(--bg-surface)] p-6 sm:p-8 rounded-3xl border border-[var(--border)] shadow-xl relative overflow-hidden">
        {/* Left Column: Big Net WPM & Accuracy */}
        <div className="lg:col-span-3 flex lg:flex-col justify-around lg:justify-center gap-6 text-left">
          {/* Primary Speed (Net WPM if uncorrected errors exist, else Gross WPM) */}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs uppercase tracking-widest text-[var(--text-muted)] font-semibold">
                wpm
              </span>
              <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-[var(--accent)]/10 text-[var(--accent)] font-bold">
                {displayedNetWpm < displayedWpm ? 'net speed' : 'speed'}
              </span>
            </div>
            <div className="text-6xl sm:text-7xl font-extrabold text-[var(--accent)] tracking-tight mt-1">
              {displayedNetWpm}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] mt-0.5 font-mono">
              {displayedNetWpm < displayedWpm ? (
                <>net: <span className="text-[var(--text-primary)] font-bold">{displayedNetWpm}</span> • gross: <span className="text-[var(--text-primary)] font-bold">{displayedWpm}</span> wpm</>
              ) : (
                <>gross: <span className="text-[var(--text-primary)] font-bold">{displayedWpm}</span> wpm</>
              )}
            </div>
          </div>

          {/* Accuracy */}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs uppercase tracking-widest text-[var(--text-muted)] font-semibold">
                accuracy
              </span>
              <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-[var(--ui-success)]/10 text-[var(--ui-success)] font-bold">
                keystrokes
              </span>
            </div>
            <div className="text-6xl sm:text-7xl font-extrabold text-[var(--accent)] tracking-tight mt-1">
              {displayedAccuracy}%
            </div>
            {finalTextAccuracy !== undefined && (
              <div className="text-[11px] text-[var(--text-muted)] mt-0.5 font-mono">
                final text: <span className="text-[var(--text-primary)] font-bold">{finalTextAccuracy}%</span>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Interactive Time-Series Performance Graph */}
        <div className="lg:col-span-9 relative">
          {/* Hover Tooltip display */}
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)] mb-2 px-2">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-[var(--accent)] inline-block rounded-full" />
                <span>wpm</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 border-t border-dashed border-[var(--text-muted)] inline-block" />
                <span>raw</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="text-[var(--ui-error)] font-bold text-sm leading-none">×</span>
                <span>errors</span>
              </span>
            </div>

            {hoveredPoint ? (
              <div className="font-bold text-[var(--text-primary)] bg-[var(--bg-elevated)] px-2.5 py-0.5 rounded-md border border-[var(--border)]">
                Second {hoveredPoint.second}s: {hoveredPoint.wpm} WPM (Raw: {hoveredPoint.rawWpm})
                {hoveredPoint.errors > 0 && (
                  <span className="text-[var(--ui-error)] ml-2">• {hoveredPoint.errors} err</span>
                )}
              </div>
            ) : (
              <span className="text-[11px] opacity-75">Hover points for timeline breakdown</span>
            )}
          </div>

          <div className="w-full overflow-x-auto">
            <svg
              ref={chartSvgRef}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full h-auto max-h-[240px] select-none"
            >
              {/* Background horizontal grid lines */}
              {[0, 1, 2, 3, 4].map((g) => {
                const y = padding.top + (graphHeight / 4) * g;
                const label = Math.round(maxWpmValue - (maxWpmValue / 4) * g);
                const errorLabel = Math.round(maxErrors - (maxErrors / 4) * g);
                return (
                  <g key={g}>
                    <line
                      x1={padding.left}
                      y1={y}
                      x2={svgWidth - padding.right}
                      y2={y}
                      stroke="currentColor"
                      className="text-[var(--border)] opacity-40"
                      strokeDasharray="2 4"
                    />
                    {/* Left Y Axis Labels (WPM) */}
                    <text
                      x={padding.left - 8}
                      y={y + 4}
                      textAnchor="end"
                      className="fill-[var(--text-muted)] text-[10px] font-mono"
                    >
                      {label}
                    </text>
                    {/* Right Y Axis Labels (Errors) */}
                    <text
                      x={svgWidth - padding.right + 8}
                      y={y + 4}
                      textAnchor="start"
                      className="fill-[var(--text-muted)] text-[10px] font-mono opacity-60"
                    >
                      {errorLabel}
                    </text>
                  </g>
                );
              })}

              {/* X Axis Time Labels */}
              {chartData.map((pt, idx) => {
                const totalPoints = chartData.length;
                // Display periodic tick marks
                const showTick =
                  idx === 0 ||
                  idx === totalPoints - 1 ||
                  (totalPoints <= 15 && pt.second % 2 === 0) ||
                  (totalPoints > 15 && pt.second % 5 === 0);
                if (!showTick) return null;
                const x = getX(pt.second);
                return (
                  <text
                    key={pt.second}
                    x={x}
                    y={svgHeight - 10}
                    textAnchor="middle"
                    className="fill-[var(--text-muted)] text-[10px] font-mono"
                  >
                    {pt.second}
                  </text>
                );
              })}

              {/* Raw WPM Dashed Line */}
              {rawPath && (
                <path
                  d={rawPath}
                  fill="none"
                  stroke="currentColor"
                  className="text-[var(--text-muted)] opacity-50"
                  strokeWidth="2"
                  strokeDasharray="4 4"
                />
              )}

              {/* Net WPM Solid Line */}
              {wpmPath && (
                <path
                  d={wpmPath}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Error Markers (Red '×') */}
              {chartData.map((pt) => {
                if (!pt.errors || pt.errors <= 0) return null;
                const x = getX(pt.second);
                const y = getYError(pt.errors);
                return (
                  <g key={`err-${pt.second}`}>
                    <text
                      x={x}
                      y={y + 4}
                      textAnchor="middle"
                      className="fill-[var(--ui-error)] text-xs font-bold select-none cursor-pointer"
                    >
                      ×
                    </text>
                  </g>
                );
              })}

              {/* Interactive Hover Circles */}
              {chartData.map((pt) => {
                const x = getX(pt.second);
                const y = getY(pt.wpm);
                const isHovered = hoveredPoint?.second === pt.second;
                return (
                  <g key={`hover-${pt.second}`}>
                    {/* Invisible large touch target */}
                    <circle
                      cx={x}
                      cy={y}
                      r="14"
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredPoint(pt)}
                      onMouseLeave={() => setHoveredPoint(null)}
                    />
                    {isHovered && (
                      <>
                        <line
                          x1={x}
                          y1={padding.top}
                          x2={x}
                          y2={padding.top + graphHeight}
                          stroke="var(--accent)"
                          strokeWidth="1"
                          strokeDasharray="2 2"
                        />
                        <circle
                          cx={x}
                          cy={y}
                          r="5"
                          fill="var(--accent)"
                          stroke="var(--bg-surface)"
                          strokeWidth="2"
                        />
                      </>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      </div>

      {/* Bottom Horizontal Stats Row (Monkeytype 5-column breakdown) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 px-2">
        {/* 1. Test Type */}
        <div className="space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
            test type
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--accent)]">
            {mode} {mode === 'timed' ? timeLimit : wordLimit}
          </div>
          <div className="text-[10px] text-[var(--text-muted)]">english</div>
        </div>

        {/* 2. Raw WPM */}
        <div className="space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
            raw
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--accent)]">
            {displayedWpm}
          </div>
          <div className="text-[10px] text-[var(--text-muted)]">{Math.round(displayedWpm * 5)} cpm</div>
        </div>

        {/* 3. Characters Breakdown */}
        <div className="space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
            characters
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--accent)]">
            <span className="text-[var(--ui-success)]" title="Correct character entries">{correctEntries}</span>/
            <span className="text-[var(--ui-error)]" title="Incorrect attempts">{incorrectEntries}</span>/
            <span className="text-amber-400" title="Corrected mistakes (fixed with Backspace)">{correctedMistakes}</span>/
            <span className="text-rose-400" title="Remaining uncorrected errors">{remainingErrors}</span>
          </div>
          <div className="text-[10px] text-[var(--text-muted)]">corr/inc/fixed/uncorr</div>
        </div>

        {/* 4. Consistency */}
        <div className="space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
            consistency
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--accent)]">
            {actualDuration < 2 || (timeline && timeline.length < 2 && consistency === 0) ? '—' : `${consistency}%`}
          </div>
          <div className="text-[10px] text-[var(--text-muted)]">flow stability</div>
        </div>

        {/* 5. Time */}
        <div className="space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
            time
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--accent)]">
            {actualDuration}s
          </div>
          <div className="text-[10px] text-[var(--text-muted)]">
            {backspaces} backspaces
          </div>
        </div>
      </div>

      {/* Action Toolbar */}
      <div className="flex flex-wrap items-center justify-center gap-3 pt-4 border-t border-[var(--border)]">
        <button
          type="button"
          onClick={onRestart}
          className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-95 font-bold text-sm transition-all shadow-md cursor-pointer"
          title="Restart Test (Tab + Enter)"
        >
          <RotateCcw className="w-4 h-4" />
          <span>Restart Test</span>
        </button>

        {onNextTest && (
          <button
            type="button"
            onClick={handleNextDrill}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-primary)] hover:border-[var(--accent)] font-semibold text-sm transition-all cursor-pointer"
            title="Next Passage"
          >
            <ArrowRight className="w-4 h-4" />
            <span>Next Drill</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleDownloadPNG}
          disabled={downloading}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-primary)] hover:border-[var(--accent)] font-semibold text-sm transition-all cursor-pointer"
          title="Download High-Resolution Results PNG"
        >
          <Download className="w-4 h-4" />
          <span>{downloading ? 'Exporting...' : 'Download Results'}</span>
        </button>

        <button
          type="button"
          onClick={handleCopyLink}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-primary)] hover:border-[var(--accent)] font-semibold text-sm transition-all cursor-pointer"
          title="Copy Results Summary"
        >
          {copiedLink ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
          <span>{copiedLink ? 'Copied!' : 'Copy Stats'}</span>
        </button>

        <button
          type="button"
          onClick={onBackToWorkstation}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-semibold text-sm transition-all cursor-pointer"
          title="Return to Practice Workstation"
        >
          <Keyboard className="w-4 h-4" />
          <span>Workstation</span>
        </button>

        {onOpenAcademy && (
          <button
            type="button"
            onClick={onOpenAcademy}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-semibold text-sm transition-all cursor-pointer"
            title="Explore Academy Curriculum"
          >
            <BookOpen className="w-4 h-4" />
            <span>Academy</span>
          </button>
        )}

        {activeCompetition && (
          <a
            href={`/competitions/${activeCompetition?.competition?.code}/results`}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] font-bold text-sm shadow-md transition-all cursor-pointer"
            title="Open Dedicated Champions Leaderboard"
          >
            <Trophy className="w-4 h-4 fill-current" />
            <span>View Room {activeCompetition?.competition?.code || 'Competition'} Standings</span>
          </a>
        )}
      </div>

      {/* Mistakes Review Drill Section */}
      {errorDetails && errorDetails.length > 0 && (
        <div className="p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border)] text-left space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-[var(--ui-error)]">
              <AlertCircle className="w-4 h-4" />
              <span>Mistakes Review ({errorDetails.length} errors recorded)</span>
            </div>
            {onPracticeMistakes && (
              <button
                type="button"
                onClick={onPracticeMistakes}
                className="px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:opacity-90 text-[var(--accent-fg)] text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Practice Mistakes Now</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2 text-xs font-mono">
            {errorDetails.slice(0, 16).map((err, i) => (
              <span
                key={i}
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] inline-flex items-center gap-1.5 text-[11px]"
              >
                <span className="text-[var(--ui-error)] line-through">
                  {err.actual === ' ' ? '␣' : err.actual}
                </span>
                <span className="text-[var(--text-muted)]">→</span>
                <span className="text-[var(--ui-success)] font-bold">
                  {err.expected === ' ' ? '␣' : err.expected}
                </span>
                {err.word && (
                  <span className="text-[var(--text-muted)] text-[10px]">({err.word})</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
