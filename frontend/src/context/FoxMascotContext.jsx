import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAuth } from './AuthContext';
import { FoxMascotContext, useFoxMascot } from './FoxMascotReactContext';
import * as telemetryStorage from '../utils/telemetryStorage';
import {
  analyzeUserActivity,
  getFoxMascotState,
  applyExpressionStability,
  getFoxLauncherIconState,
  DEFAULT_FOX_MASCOT_CONFIG,
} from '../utils/foxMascotStates';
import {
  loadFoxMascotPersistence,
  saveFoxMascotPersistence,
  markFoxEventHandled,
  hasFoxEventBeenHandled,
} from '../utils/foxMascotStorage';
import { updateBrowserFavicon } from '../utils/foxFaviconUpdater';

const SOUND_STORAGE_KEY = 'keyflow_keyboard_sound_settings_v1';

function readSoundAudibleSnapshot() {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem(SOUND_STORAGE_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw);
    const enabled = typeof parsed?.enabled === 'boolean' ? parsed.enabled : true;
    const profile = parsed?.profile || 'mechanical-blue';
    const volume = typeof parsed?.volume === 'number' && !Number.isNaN(parsed.volume) ? parsed.volume : 0.75;
    return Boolean(enabled && profile !== 'silent-office' && profile !== 'silent' && volume > 0);
  } catch {
    return true;
  }
}

const CONTEXTUAL_STABILITY_IDS = new Set(['N08', 'N03', 'N09', 'O05', 'N01']);

function safeGetMergedSessions(userId) {
  if (!userId) return [];
  return typeof telemetryStorage?.getAllMergedSessions === 'function'
    ? telemetryStorage.getAllMergedSessions(userId)
    : [];
}

function safeGetPracticeGoal(userId) {
  if (!userId) return 15;
  return typeof telemetryStorage?.getPracticeGoal === 'function'
    ? telemetryStorage.getPracticeGoal(userId)
    : 15;
}

function safeToLocalDateString(dateObj) {
  if (typeof telemetryStorage?.toLocalDateString === 'function') {
    return telemetryStorage.toLocalDateString(dateObj);
  }
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export { useFoxMascot };

export const FoxMascotProvider = ({ children }) => {
  const { user, isAuthenticated } = useAuth();
  const [isAudible, setIsAudible] = useState(() => readSoundAudibleSnapshot());

  const userId = isAuthenticated && user?.id ? String(user.id) : null;
  const userDateJoined = user?.date_joined || null;
  const userTimeZone = user?.profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const [persistence, setPersistence] = useState(() => loadFoxMascotPersistence(userId));
  const [activeSession, setActiveSessionState] = useState(null);
  const [pendingEvents, setPendingEvents] = useState(null);
  const [returnedFromInactivity, setReturnedFromInactivity] = useState(() => Boolean(userId));
  const [evaluationTick, setEvaluationTick] = useState(0);
  const [stabilityRecord, setStabilityRecord] = useState({ state: null, sinceMs: 0, cooldownUntil: null });
  const [activitySnapshot, setActivitySnapshot] = useState(() => {
    const sessions = safeGetMergedSessions(userId);
    const goalMinutes = safeGetPracticeGoal(userId);
    return analyzeUserActivity(sessions, {
      timeZone: userTimeZone,
      dailyGoalMinutes: goalMinutes,
      userDateJoined,
    });
  });

  const prevUserIdRef = useRef(userId);
  const prevActivityRef = useRef(activitySnapshot);

  // Record foreground app open timestamp strictly for authenticated users (never from service worker)
  const recordForegroundAppOpen = useCallback((uid) => {
    if (!uid) return;
    const nowMs = Date.now();
    const cur = loadFoxMascotPersistence(uid);
    const saved = saveFoxMascotPersistence(uid, {
      ...cur,
      lastAppOpenAt: nowMs,
    });
    setPersistence(saved);
  }, []);

  // Sync strictly when switching accounts or signing in/out
  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      setActiveSessionState(null);
      setPendingEvents(null);
      setPersistence(loadFoxMascotPersistence(userId));
      setReturnedFromInactivity(Boolean(userId));
      setStabilityRecord({ state: null, sinceMs: 0, cooldownUntil: null });
    }

    const sessions = safeGetMergedSessions(userId);
    const goalMinutes = safeGetPracticeGoal(userId);
    const freshActivity = analyzeUserActivity(sessions, {
      timeZone: userTimeZone,
      dailyGoalMinutes: goalMinutes,
      userDateJoined,
    });
    prevActivityRef.current = freshActivity;
    setActivitySnapshot(freshActivity);

    if (userId && evaluationTick === 0) {
      const cur = loadFoxMascotPersistence(userId);
      const nextPayload = {
        ...cur,
        lastAppOpenAt: Date.now(),
      };
      if (!cur.lastMeaningfulPracticeAt && freshActivity.lastPracticeTimestampMs) {
        nextPayload.lastMeaningfulPracticeAt = freshActivity.lastPracticeTimestampMs;
      }
      setPersistence(saveFoxMascotPersistence(userId, nextPayload));
    }
  }, [userId, userDateJoined, userTimeZone, evaluationTick]);

  // Refresh foreground open timestamp when user returns to an authenticated tab
  useEffect(() => {
    if (!userId || typeof document === 'undefined') return undefined;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        recordForegroundAppOpen(userId);
        setEvaluationTick((n) => n + 1);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [userId, recordForegroundAppOpen]);

  // Listen to genuine telemetry, lesson, sound, and visibility lifecycle events (zero polling loops)
  useEffect(() => {
    const refreshActivity = () => setEvaluationTick((n) => n + 1);
    const refreshSound = () => setIsAudible(readSoundAudibleSnapshot());
    const handleStorage = (e) => {
      if (e?.key === SOUND_STORAGE_KEY) {
        refreshSound();
      }
    };
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        setReturnedFromInactivity(true);
        refreshActivity();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('keyflow-telemetry-updated', refreshActivity);
      window.addEventListener('keyflow-lesson-progress-updated', refreshActivity);
      window.addEventListener('keyflow-sound-sync', refreshSound);
      window.addEventListener('keyflow-sound-settings-updated', refreshSound);
      window.addEventListener('storage', handleStorage);
      document?.addEventListener('visibilitychange', handleVisibility);
      return () => {
        window.removeEventListener('keyflow-telemetry-updated', refreshActivity);
        window.removeEventListener('keyflow-lesson-progress-updated', refreshActivity);
        window.removeEventListener('keyflow-sound-sync', refreshSound);
        window.removeEventListener('keyflow-sound-settings-updated', refreshSound);
        window.removeEventListener('storage', handleStorage);
        document?.removeEventListener('visibilitychange', handleVisibility);
      };
    }
    return undefined;
  }, []);

  const rawCandidateState = useMemo(() => {
    return getFoxMascotState({
      now: Date.now(),
      isAuthenticated: Boolean(userId),
      activity: activitySnapshot,
      activeSession,
      soundEnabled: Boolean(isAudible),
      pendingEvents,
      persistence,
      returnedFromInactivity,
    });
  }, [userId, activitySnapshot, activeSession, isAudible, pendingEvents, persistence, returnedFromInactivity]);

  const mascotState = useMemo(() => {
    if (!userId) return rawCandidateState;
    return applyExpressionStability(
      rawCandidateState,
      {
        state: stabilityRecord.state,
        sinceMs: stabilityRecord.sinceMs,
        cooldownUntil: stabilityRecord.cooldownUntil ?? persistence?.cooldownUntil ?? null,
      },
      Date.now()
    );
  }, [userId, rawCandidateState, stabilityRecord, persistence?.cooldownUntil]);

  // Track anti-flicker hold & cooldown transitions + schedule one wake-up if a transition is being held
  useEffect(() => {
    if (!userId) {
      if (stabilityRecord.state !== null) {
        setStabilityRecord({ state: null, sinceMs: 0, cooldownUntil: null });
      }
      return undefined;
    }

    const nowMs = Date.now();
    if (stabilityRecord.state?.id !== mascotState.id) {
      const prev = stabilityRecord.state;
      let nextCooldown = stabilityRecord.cooldownUntil ?? persistence?.cooldownUntil ?? null;
      if (prev && CONTEXTUAL_STABILITY_IDS.has(prev.id) && mascotState.priority > 4) {
        nextCooldown = nowMs + DEFAULT_FOX_MASCOT_CONFIG.contextualCooldownMs;
        const cur = loadFoxMascotPersistence(userId);
        if (cur.cooldownUntil !== nextCooldown) {
          setPersistence(saveFoxMascotPersistence(userId, { ...cur, cooldownUntil: nextCooldown }));
        }
      } else if (nextCooldown && nowMs >= nextCooldown) {
        nextCooldown = null;
      }
      setStabilityRecord({
        state: mascotState,
        sinceMs: nowMs,
        cooldownUntil: nextCooldown,
      });
    }

    if (rawCandidateState.id !== mascotState.id) {
      const holdUntil = (stabilityRecord.sinceMs || nowMs) + DEFAULT_FOX_MASCOT_CONFIG.contextualMinHoldMs;
      const cooldownUntil = stabilityRecord.cooldownUntil ?? persistence?.cooldownUntil ?? 0;
      const targetWake = Math.max(holdUntil, cooldownUntil);
      const waitMs = Math.max(100, targetWake - nowMs + 50);
      const timerId = setTimeout(() => {
        setEvaluationTick((n) => n + 1);
      }, waitMs);
      return () => clearTimeout(timerId);
    }
    return undefined;
  }, [
    userId,
    mascotState,
    rawCandidateState.id,
    stabilityRecord.state,
    stabilityRecord.sinceMs,
    stabilityRecord.cooldownUntil,
    persistence?.cooldownUntil,
  ]);

  const launcherState = useMemo(() => {
    return getFoxLauncherIconState(mascotState);
  }, [mascotState]);

  // Persist non-welcome transient achievements once triggered (O12 welcome-back commits upon dismiss/timeout/practice)
  useEffect(() => {
    if (!mascotState?.isTransient || !mascotState?.eventId) return;
    if (mascotState.id === 'N04') return;

    if (mascotState.id === 'O12') {
      return;
    }

    const alreadyStored =
      persistence?.activeTransientEvent?.eventId === mascotState.eventId &&
      hasFoxEventBeenHandled(persistence, mascotState.eventId);

    if (!alreadyStored && mascotState.expiresAt) {
      let next = markFoxEventHandled(persistence, mascotState.eventId);

      if (mascotState.id === 'O06' && mascotState.streakBreakDate) {
        next = {
          ...next,
          acknowledgedStreakBreakDate: mascotState.streakBreakDate,
        };
      }
      next = {
        ...next,
        activeTransientEvent: {
          expressionId: mascotState.id,
          eventId: mascotState.eventId,
          reason: mascotState.reason,
          message: mascotState.message,
          startedAt: Date.now(),
          expiresAt: mascotState.expiresAt,
        },
      };
      const saved = saveFoxMascotPersistence(userId, next);
      setPersistence(saved);
      setPendingEvents(null);
    }
  }, [mascotState, persistence, userId]);

  // Single non-polling expiration timer ONLY when an active transient expression has an expiresAt
  useEffect(() => {
    const expiresAt = mascotState?.expiresAt;
    if (!expiresAt) return undefined;
    const delayMs = Math.max(100, expiresAt - Date.now() + 50);
    const timerId = setTimeout(() => {
      const cur = loadFoxMascotPersistence(userId);
      const nextPayload = {
        ...cur,
        activeTransientEvent: null,
      };
      if (mascotState?.id === 'O12') {
        const gapTs = mascotState?.lastPracticeGapTs || activitySnapshot?.lastPracticeTimestampMs;
        if (gapTs) nextPayload.dismissedWelcomeGapTs = gapTs;
        setReturnedFromInactivity(false);
      }
      const cleaned = saveFoxMascotPersistence(userId, nextPayload);
      setPersistence(cleaned);
      setPendingEvents(null);
      setEvaluationTick((n) => n + 1);
    }, delayMs);
    return () => clearTimeout(timerId);
  }, [mascotState?.id, mascotState?.expiresAt, mascotState?.eventId, mascotState?.lastPracticeGapTs, activitySnapshot?.lastPracticeTimestampMs, userId]);

  // Sync browser tab favicon cleanly with currently selected fox expression (all 21 expressions + O01 signed-out default)
  useEffect(() => {
    updateBrowserFavicon(mascotState);
  }, [mascotState]);

  const setPracticeContext = useCallback((ctx) => {
    setActiveSessionState((prev) => {
      if (!ctx) return null;
      const merged = prev ? { ...prev, ...ctx } : { ...ctx };
      if (
        prev &&
        prev.isActive === merged.isActive &&
        prev.isRunning === merged.isRunning &&
        prev.isPaused === merged.isPaused &&
        prev.difficulty === merged.difficulty &&
        prev.mode === merged.mode &&
        prev.isCompetition === merged.isCompetition &&
        prev.remainingSeconds === merged.remainingSeconds &&
        prev.recentErrorBurstCount === merged.recentErrorBurstCount &&
        prev.hasAccuracyDrop === merged.hasAccuracyDrop &&
        prev.sameActivityRetriesWithoutProgress === merged.sameActivityRetriesWithoutProgress &&
        prev.continuousPracticeMs === merged.continuousPracticeMs &&
        prev.isFocusChallenge === merged.isFocusChallenge &&
        prev.isLesson === merged.isLesson &&
        prev.soundEnabled === merged.soundEnabled
      ) {
        return prev;
      }
      return merged;
    });
  }, []);

  const clearPracticeContext = useCallback(() => {
    setActiveSessionState(null);
  }, []);

  const triggerFoxEvent = useCallback(
    (eventPayload) => {
      if (!userId || !eventPayload || typeof eventPayload !== 'object') return;
      setPendingEvents((prev) => ({ ...(prev || {}), ...eventPayload }));
    },
    [userId]
  );

  /**
   * Evaluates authentic post-session achievements cleanly against prior activity snapshot.
   */
  const notifySessionCompleted = useCallback(
    ({
      wpm = 0,
      accuracy = 0,
      durationSeconds = 0,
      totalChars = 0,
      passed = true,
      rareUnlock = false,
      rareUnlockId = null,
      competitionWin = false,
      firstPublicMilestone = false,
      firstPublicEventId = null,
      prevBaseline = null,
    } = {}) => {
      if (!userId) return;
      const prior = prevBaseline || prevActivityRef.current;
      const sessions = safeGetMergedSessions(userId);
      const goalMinutes = safeGetPracticeGoal(userId);
      const nowMs = Date.now();
      const updated = analyzeUserActivity(sessions, {
        now: nowMs,
        timeZone: userTimeZone,
        dailyGoalMinutes: goalMinutes,
        userDateJoined,
      });
      prevActivityRef.current = updated;
      setActivitySnapshot(updated);

      const todayStr = safeToLocalDateString(new Date(nowMs));
      const nextEvents = {};

      // Personal best check against genuine prior baseline (>= 1 prior meaningful session)
      const isNewPersonalBest = Boolean(
        prior?.hasPracticedBefore &&
          passed &&
          ((wpm > prior.highestWpm && wpm > 0) || (accuracy > prior.bestAccuracy && prior.bestAccuracy > 0))
      );

      if (isNewPersonalBest) {
        nextEvents.personalBest = true;
        nextEvents.personalBestEventId = `pb_${todayStr}_${wpm}_${accuracy}`;
      }

      if (rareUnlock) {
        nextEvents.rareUnlock = true;
        nextEvents.rareUnlockEventId = rareUnlockId || `unlock_${todayStr}_${updated.meaningfulSessionCount}`;
      }

      if (!prior?.dailyGoalMet && updated.dailyGoalMet) {
        nextEvents.dailyGoalCompleted = true;
        nextEvents.dailyGoalEventId = `daily_goal_${todayStr}`;
      }

      if (updated.isAccountAnniversary) {
        nextEvents.appreciationMilestone = true;
        nextEvents.appreciationEventId = `anniversary_${todayStr.slice(0, 4)}`;
      } else if (updated.meaningfulSessionCount > 0 && updated.meaningfulSessionCount % 100 === 0) {
        nextEvents.appreciationMilestone = true;
        nextEvents.appreciationEventId = `milestone_sessions_${updated.meaningfulSessionCount}`;
      }

      if (firstPublicMilestone) {
        nextEvents.firstPublicMilestone = true;
        nextEvents.firstPublicEventId = firstPublicEventId || `first_public_${userId}`;
      }

      if (competitionWin || updated.currentStreakDays >= DEFAULT_FOX_MASCOT_CONFIG.longStreakDays) {
        nextEvents.streakMastery = updated.currentStreakDays >= DEFAULT_FOX_MASCOT_CONFIG.longStreakDays;
        nextEvents.competitionWin = Boolean(competitionWin);
        nextEvents.streakMasteryEventId = competitionWin
          ? `comp_win_${nowMs}`
          : `streak_${updated.currentStreakDays}_${todayStr}`;
      }

      if (updated.recentMasteryAchieved) {
        nextEvents.masteryAchieved = true;
        nextEvents.masteryEventId = `mastery_${updated.meaningfulSessionCount}`;
      }

      const baselineAcc = prior?.baselineAccuracy ?? 92;
      const isQualifyingSession = passed || totalChars >= 20 || durationSeconds >= 10;
      const significantAccuracyDrop =
        isQualifyingSession &&
        accuracy > 0 &&
        !isNewPersonalBest &&
        !rareUnlock &&
        !competitionWin &&
        ((baselineAcc >= 85 && accuracy <= baselineAcc - DEFAULT_FOX_MASCOT_CONFIG.accuracyDropDelta) ||
          accuracy < DEFAULT_FOX_MASCOT_CONFIG.accuracyDropFloor);

      const isLongSession = durationSeconds >= DEFAULT_FOX_MASCOT_CONFIG.longSessionCompletedSec;

      if (isLongSession) {
        nextEvents.longSessionCompleted = true;
        nextEvents.longSessionEventId = `long_session_${nowMs}`;
      }

      if (significantAccuracyDrop) {
        nextEvents.accuracyDrop = true;
        nextEvents.accuracyDropEventId = `acc_drop_${nowMs}`;
      }

      if (passed && !significantAccuracyDrop && !isLongSession) {
        nextEvents.smallSuccess = true;
        nextEvents.smallSuccessEventId = `session_ok_${nowMs}`;
      }

      // Meaningful practice resumes active flow and acknowledges any pending welcome-back gap
      const persisted = loadFoxMascotPersistence(userId);
      const saved = saveFoxMascotPersistence(userId, {
        ...persisted,
        lastMeaningfulPracticeAt: nowMs,
        ...(prior?.lastPracticeTimestampMs ? { dismissedWelcomeGapTs: prior.lastPracticeTimestampMs } : {}),
      });
      setPersistence(saved);
      setReturnedFromInactivity(false);
      setPendingEvents(nextEvents);
    },
    [userId, userTimeZone, userDateJoined]
  );

  const dismissWelcomeBack = useCallback(() => {
    const persisted = loadFoxMascotPersistence(userId);
    const gapTs = mascotState?.lastPracticeGapTs || activitySnapshot?.lastPracticeTimestampMs;
    const saved = saveFoxMascotPersistence(userId, {
      ...persisted,
      dismissedWelcomeGapTs: gapTs || persisted.dismissedWelcomeGapTs,
      activeTransientEvent: null,
    });
    setPersistence(saved);
    setReturnedFromInactivity(false);
  }, [userId, mascotState?.lastPracticeGapTs, activitySnapshot?.lastPracticeTimestampMs]);

  const dismissTransient = useCallback(() => {
    if (mascotState?.id === 'O12') {
      dismissWelcomeBack();
      return;
    }
    const persisted = loadFoxMascotPersistence(userId);
    const next = markFoxEventHandled(persisted, mascotState?.eventId);
    const saved = saveFoxMascotPersistence(userId, {
      ...next,
      activeTransientEvent: null,
    });
    setPersistence(saved);
    setPendingEvents(null);
  }, [mascotState?.id, mascotState?.eventId, userId, dismissWelcomeBack]);

  const acknowledgeStreakLoss = useCallback(() => {
    if (!activitySnapshot?.streakBreakDate) return;
    const persisted = loadFoxMascotPersistence(userId);
    const next = markFoxEventHandled(persisted, `streak_lost_${activitySnapshot.streakBreakDate}`);
    const saved = saveFoxMascotPersistence(userId, {
      ...next,
      acknowledgedStreakBreakDate: activitySnapshot.streakBreakDate,
      activeTransientEvent: null,
    });
    setPersistence(saved);
  }, [userId, activitySnapshot?.streakBreakDate]);

  const value = useMemo(
    () => ({
      mascotState,
      launcherState,
      activitySummary: activitySnapshot,
      activeSession,
      triggerFoxEvent,
      notifySessionCompleted,
      setPracticeContext,
      clearPracticeContext,
      dismissWelcomeBack,
      dismissTransient,
      acknowledgeStreakLoss,
    }),
    [
      mascotState,
      launcherState,
      activitySnapshot,
      activeSession,
      triggerFoxEvent,
      notifySessionCompleted,
      setPracticeContext,
      clearPracticeContext,
      dismissWelcomeBack,
      dismissTransient,
      acknowledgeStreakLoss,
    ]
  );

  return <FoxMascotContext.Provider value={value}>{children}</FoxMascotContext.Provider>;
};
