/**
 * KEYFLOW Fox Mascot Deterministic State Engine
 * ==============================================
 * Evaluates all 21 mascot expressions + 6 Level-1 stable launcher icon identities
 * deterministically from real user activity, streaks, achievements, and practice context.
 * Pure, side-effect-free, and clock-injectable for testing.
 */

import {
  FOX_EXPRESSIONS,
  FOX_LAUNCHER_ALLOWED_IDS,
  getFoxExpressionAsset,
} from './foxMascotAssets.js';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const MINUTE_MS = 60 * 1000;

export const DEFAULT_FOX_MASCOT_CONFIG = Object.freeze({
  inactivityAngryMs: 24 * HOUR_MS,
  inactivityDeepSleepMs: 48 * HOUR_MS,
  continuousPracticeBreakMs: 45 * MINUTE_MS,
  longSessionCompletedSec: 20 * MINUTE_MS / 1000,
  accuracyDropDelta: 8,
  accuracyDropFloor: 85,
  lessonRetryThreshold: 3,
  lessonHelpThreshold: 5,
  practiceErrorBurstThreshold: 5,
  competitionFinalSeconds: 10,
  longStreakDays: 7,
  smallDurationMs: 7000,
  majorDurationMs: 10000,
  welcomeBackDurationMs: 12000,
  contextualMinHoldMs: 4000,
  contextualCooldownMs: 8000,
  meaningfulMinChars: 5,
  meaningfulMinDurationSec: 3,
});

export function mergeMascotConfig(overrides = null) {
  if (!overrides || typeof overrides !== 'object') return DEFAULT_FOX_MASCOT_CONFIG;
  return { ...DEFAULT_FOX_MASCOT_CONFIG, ...overrides };
}

/**
 * Formats an epoch timestamp (ms) into YYYY-MM-DD in the user's IANA timezone (default UTC)
 * so DST shifts never distort calendar-day streak logic.
 */
export function formatDateInTimezone(timestampMs, timeZone = 'UTC') {
  const ts = Number(timestampMs);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const formatted = formatter.format(new Date(ts));
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted;
  } catch {
    // Invalid IANA timezone falls back cleanly to UTC ISO date
  }
  return new Date(ts).toISOString().slice(0, 10);
}

export function shiftIsoCalendarDate(dateStr, deltaDays) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return utc.toISOString().slice(0, 10);
}

/**
 * Verifies whether a recorded telemetry/lesson entry reflects real typing activity
 * rather than page visits, logins, background sync, or zero-input resets.
 */
export function isMeaningfulPracticeSession(session, config = DEFAULT_FOX_MASCOT_CONFIG) {
  if (!session || typeof session !== 'object') return false;
  const ts = Number(session.timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return false;

  const totalChars = Number(
    session.totalChars ?? session.totalKeystrokes ?? session.correctChars ?? session.correctKeystrokes ?? 0
  );
  const durationSec = Number(session.durationSeconds ?? session.duration ?? 0);
  const isLesson = session.source === 'academy' || session.sessionType === 'lesson' || session.mode === 'lesson';

  if (totalChars >= config.meaningfulMinChars && (durationSec >= config.meaningfulMinDurationSec || totalChars >= 15)) {
    return true;
  }
  if (isLesson && session.status === 'passed' && durationSec >= 1) {
    return true;
  }
  return false;
}

/**
 * Derives authentic inactivity, streak, today goal progress, and historical personal bests
 * from real practice session records without mutating or inventing history.
 */
export function analyzeUserActivity(
  sessions = [],
  {
    now = Date.now(),
    timeZone = 'UTC',
    dailyGoalMinutes = 15,
    userDateJoined = null,
    config: customConfig = null,
  } = {}
) {
  const config = mergeMascotConfig(customConfig);
  const currentTime = Number.isFinite(now) ? now : Date.now();
  const safeSessions = Array.isArray(sessions) ? sessions : [];

  const meaningful = safeSessions
    .filter((s) => isMeaningfulPracticeSession(s, config) && Number(s.timestamp) <= currentTime)
    .sort((a, b) => Number(b.timestamp) - Number(a.timestamp));

  if (meaningful.length === 0) {
    return {
      hasPracticedBefore: false,
      meaningfulSessionCount: 0,
      lastPracticeTimestampMs: null,
      lastPracticeDateStr: null,
      elapsedSinceLastMs: null,
      currentStreakDays: 0,
      previousStreakDays: 0,
      streakJustLost: false,
      streakBreakDate: null,
      todayPracticeSeconds: 0,
      dailyGoalMet: false,
      highestWpm: 0,
      bestAccuracy: 0,
      baselineAccuracy: 0,
      recentMasteryAchieved: false,
      isAccountAnniversary: checkAccountAnniversary(userDateJoined, currentTime, timeZone),
      activeDates: [],
    };
  }

  const lastPracticeTimestampMs = Number(meaningful[0].timestamp);
  const elapsedSinceLastMs = Math.max(0, currentTime - lastPracticeTimestampMs);
  const todayStr = formatDateInTimezone(currentTime, timeZone);
  const yesterdayStr = shiftIsoCalendarDate(todayStr, -1);

  const activeDateSet = new Set();
  let todayPracticeSeconds = 0;
  let highestWpm = 0;
  let bestAccuracy = 0;
  let baselineAccSum = 0;
  let baselineAccCount = 0;

  for (let idx = 0; idx < meaningful.length; idx += 1) {
    const s = meaningful[idx];
    const ts = Number(s.timestamp);
    const dStr = formatDateInTimezone(ts, timeZone) || (typeof s.date === 'string' ? s.date : null);
    if (dStr) activeDateSet.add(dStr);
    if (dStr === todayStr) {
      todayPracticeSeconds += Math.max(0, Number(s.durationSeconds ?? s.duration ?? 0));
    }
    const wpm = Number(s.netWpm ?? s.wpm ?? s.grossWpm ?? 0);
    const acc = Number(s.rawAccuracy ?? s.accuracy ?? s.realAccuracy ?? 0);
    if (wpm > highestWpm) highestWpm = wpm;
    if (acc > bestAccuracy) bestAccuracy = acc;
    if (idx < 10 && acc > 0) {
      baselineAccSum += acc;
      baselineAccCount += 1;
    }
  }
  const baselineAccuracy = baselineAccCount > 0 ? Math.round((baselineAccSum / baselineAccCount) * 10) / 10 : 0;

  // Current streak counts consecutive days ending today or yesterday
  let currentStreakDays = 0;
  const streakAnchor = activeDateSet.has(todayStr)
    ? todayStr
    : activeDateSet.has(yesterdayStr)
      ? yesterdayStr
      : null;

  if (streakAnchor) {
    let cursor = streakAnchor;
    while (cursor && activeDateSet.has(cursor)) {
      currentStreakDays += 1;
      cursor = shiftIsoCalendarDate(cursor, -1);
    }
  }

  // If no current streak (gap >= 1 missed calendar day after last active day), inspect prior streak length
  const lastPracticeDateStr = formatDateInTimezone(lastPracticeTimestampMs, timeZone);
  let previousStreakDays = currentStreakDays;
  let streakJustLost = false;
  let streakBreakDate = null;

  if (!streakAnchor && lastPracticeDateStr && activeDateSet.size >= 2) {
    let prevLen = 0;
    let cursor = lastPracticeDateStr;
    while (cursor && activeDateSet.has(cursor)) {
      prevLen += 1;
      cursor = shiftIsoCalendarDate(cursor, -1);
    }
    previousStreakDays = prevLen;
    // Established streak (2+ consecutive days) broken cleanly by missing yesterday
    if (prevLen >= 2 && lastPracticeDateStr < yesterdayStr) {
      streakJustLost = true;
      streakBreakDate = lastPracticeDateStr;
    }
  }

  // Verified sustained mastery: at least 6 sessions, last 3 avg WPM & accuracy beat earlier 3 with >=95% acc
  let recentMasteryAchieved = false;
  if (meaningful.length >= 6) {
    const recent3 = meaningful.slice(0, 3);
    const baseline3 = meaningful.slice(3, 6);
    const avg = (list, fn) => list.reduce((sum, item) => sum + fn(item), 0) / list.length;
    const recentWpm = avg(recent3, (s) => Number(s.netWpm ?? s.wpm ?? s.grossWpm ?? 0));
    const baseWpm = avg(baseline3, (s) => Number(s.netWpm ?? s.wpm ?? s.grossWpm ?? 0));
    const recentAcc = avg(recent3, (s) => Number(s.rawAccuracy ?? s.accuracy ?? 0));
    if (recentWpm >= baseWpm + 5 && recentAcc >= 95 && recentWpm >= 45) {
      recentMasteryAchieved = true;
    }
  }

  const dailyGoalMet =
    dailyGoalMinutes > 0 && todayPracticeSeconds >= Number(dailyGoalMinutes) * 60;

  return {
    hasPracticedBefore: true,
    meaningfulSessionCount: meaningful.length,
    lastPracticeTimestampMs,
    lastPracticeDateStr,
    elapsedSinceLastMs,
    currentStreakDays,
    previousStreakDays,
    streakJustLost,
    streakBreakDate,
    todayPracticeSeconds,
    dailyGoalMet,
    highestWpm,
    bestAccuracy,
    baselineAccuracy,
    recentMasteryAchieved,
    isAccountAnniversary: checkAccountAnniversary(userDateJoined, currentTime, timeZone),
    activeDates: Array.from(activeDateSet).sort().reverse(),
  };
}

function checkAccountAnniversary(userDateJoined, nowMs, timeZone = 'UTC') {
  if (!userDateJoined) return false;
  const joinedMs = typeof userDateJoined === 'number' ? userDateJoined : Date.parse(String(userDateJoined));
  if (!Number.isFinite(joinedMs) || joinedMs <= 0 || joinedMs >= nowMs) return false;
  const ageDays = (nowMs - joinedMs) / DAY_MS;
  if (ageDays < 360) return false;
  const joinedStr = formatDateInTimezone(joinedMs, timeZone);
  const todayStr = formatDateInTimezone(nowMs, timeZone);
  if (!joinedStr || !todayStr) return false;
  return joinedStr.slice(5) === todayStr.slice(5);
}

/**
 * Classifies inactivity stage deterministically without overlapping states:
 * - < 24h: O01 Happy (normal)
 * - 24h to < 48h: O10 Angry
 * - >= 48h: N02 Deep Sleep
 */
export function resolveInactivityExpressionId(elapsedMs, hasPracticedBefore, config = DEFAULT_FOX_MASCOT_CONFIG) {
  if (!hasPracticedBefore || elapsedMs === null || elapsedMs === undefined) {
    return 'O01';
  }
  if (elapsedMs >= config.inactivityDeepSleepMs) {
    return 'N02';
  }
  if (elapsedMs >= config.inactivityAngryMs) {
    return 'O10';
  }
  return 'O01';
}

function buildResult(expressionId, reason, extras = {}) {
  const asset = getFoxExpressionAsset(expressionId);
  return {
    ...asset,
    reason,
    message: extras.message || asset.supportiveMessage,
    priority: extras.priority ?? 8,
    isTransient: Boolean(extras.isTransient),
    eventId: extras.eventId || null,
    expiresAt: extras.expiresAt ?? null,
    streakBreakDate: extras.streakBreakDate || null,
    lastPracticeGapTs: extras.lastPracticeGapTs || null,
  };
}

/**
 * Selects the highest-priority valid achievement / milestone expression when multiple occur together.
 * Order: O07 Personal Best > N05 Shocked Unlock > O02 Daily Goal / Celebration > O08 Love >
 *        N06 Shy First Public > O03 Cool Streak/Win > N07 Confident Mastery > O11 Wink Small Win > O06 Sad Lost
 */
function resolveAchievementCandidate(events = {}, handledSet = new Set(), now = Date.now(), config = DEFAULT_FOX_MASCOT_CONFIG) {
  const checks = [
    {
      flag: events.personalBest,
      id: 'O07',
      reason: 'personal_best',
      durationMs: config.majorDurationMs,
      eventId: events.personalBestEventId || null,
      message: events.personalBestMessage || null,
    },
    {
      flag: events.rareUnlock,
      id: 'N05',
      reason: 'rare_unlock',
      durationMs: config.majorDurationMs,
      eventId: events.rareUnlockEventId || null,
      message: events.rareUnlockMessage || null,
    },
    {
      flag: events.majorCelebration || events.dailyGoalCompleted,
      id: 'O02',
      reason: events.dailyGoalCompleted ? 'daily_goal_completed' : 'major_celebration',
      durationMs: config.majorDurationMs,
      eventId: events.majorCelebrationEventId || events.dailyGoalEventId || null,
      message: events.majorCelebrationMessage || null,
    },
    {
      flag: events.appreciationMilestone,
      id: 'O08',
      reason: 'appreciation_milestone',
      durationMs: config.majorDurationMs,
      eventId: events.appreciationEventId || null,
      message: events.appreciationMessage || null,
    },
    {
      flag: events.firstPublicMilestone,
      id: 'N06',
      reason: 'first_public_milestone',
      durationMs: config.majorDurationMs,
      eventId: events.firstPublicEventId || null,
      message: events.firstPublicMessage || null,
    },
    {
      flag: events.streakMastery || events.competitionWin,
      id: 'O03',
      reason: events.competitionWin ? 'competition_win' : 'streak_mastery',
      durationMs: config.majorDurationMs,
      eventId: events.streakMasteryEventId || events.competitionWinEventId || null,
      message: events.streakMasteryMessage || null,
    },
    {
      flag: events.masteryAchieved,
      id: 'N07',
      reason: 'mastery_achieved',
      durationMs: config.majorDurationMs,
      eventId: events.masteryEventId || null,
      message: events.masteryMessage || null,
    },
    {
      flag: events.smallSuccess,
      id: 'O11',
      reason: 'small_success',
      durationMs: config.smallDurationMs,
      eventId: events.smallSuccessEventId || null,
      message: events.smallSuccessMessage || null,
    },
    {
      flag: events.streakLost,
      id: 'O06',
      reason: 'streak_lost',
      durationMs: config.majorDurationMs,
      eventId: events.streakLostEventId || null,
      message: FOX_EXPRESSIONS.O06.supportiveMessage,
    },
  ];

  for (const c of checks) {
    if (!c.flag) continue;
    if (c.eventId && handledSet.has(c.eventId)) continue;
    return {
      expressionId: c.id,
      reason: c.reason,
      eventId: c.eventId || `${c.reason}_${now}`,
      startedAt: now,
      expiresAt: now + c.durationMs,
      message: c.message,
    };
  }
  return null;
}

/**
 * Central Deterministic Mascot State Resolver (21 Expressions).
 *
 * Strict Precedence:
 * 1. Signed-out / guest users -> O01 Happy
 * 2. Verified achievements / personal best / daily goal / session completion / streak loss
 * 3. Returning welcome-back greeting -> O12 Wave (once per >= 24h inactivity gap)
 * 4. Competition final countdown <= 10s -> N04 Nervous
 * 5. Long active session (>= 45m) or post-long-session completion (>= 20m) -> O09 Sleepy
 * 6. Performance feedback: N09 (>=5 retries) > N08 (accuracy drop / error burst) > N03 (>=3 retries)
 * 7. Active concentration (O05 Focused) or Sound flow (N01 Relaxed)
 * 8. Inactivity progression: >= 48h -> N02 Deep Sleep, 24h..48h -> O10 Angry
 * 9. Default Happy (O01)
 */
export function getFoxMascotState(context = {}) {
  const {
    now = Date.now(),
    isAuthenticated = true,
    activity = null,
    activeSession = null,
    soundEnabled = false,
    pendingEvents = null,
    persistence = null,
    returnedFromInactivity = false,
    config: customConfig = null,
  } = context;

  const config = mergeMascotConfig(customConfig);
  const currentTime = Number.isFinite(now) ? now : Date.now();

  // 1. Signed-out safety contract -> always friendly O01 default
  if (!isAuthenticated) {
    return buildResult('O01', 'signed_out_default', { priority: 1 });
  }

  const act = activity || {
    hasPracticedBefore: false,
    elapsedSinceLastMs: null,
    currentStreakDays: 0,
    streakJustLost: false,
    streakBreakDate: null,
    dailyGoalMet: false,
    isAccountAnniversary: false,
    recentMasteryAchieved: false,
    baselineAccuracy: 0,
  };
  const handledSet = new Set(Array.isArray(persistence?.handledEventIds) ? persistence.handledEventIds : []);
  const isPracticingNow = Boolean(activeSession?.isActive || activeSession?.isRunning);
  const qualifiedGap =
    Boolean(act.hasPracticedBefore) &&
    typeof act.elapsedSinceLastMs === 'number' &&
    act.elapsedSinceLastMs >= config.inactivityAngryMs;

  // 2a. Verified achievement / milestone / completion / genuine streak loss
  const effectiveEvents = { ...(pendingEvents || {}) };
  if (
    act.streakJustLost &&
    act.streakBreakDate &&
    persistence?.acknowledgedStreakBreakDate !== act.streakBreakDate &&
    !handledSet.has(`streak_lost_${act.streakBreakDate}`) &&
    !effectiveEvents.streakLost
  ) {
    effectiveEvents.streakLost = true;
    effectiveEvents.streakLostEventId = `streak_lost_${act.streakBreakDate}`;
  }

  const candidateAchievement = resolveAchievementCandidate(effectiveEvents, handledSet, currentTime, config);
  if (candidateAchievement) {
    return buildResult(candidateAchievement.expressionId, candidateAchievement.reason, {
      priority: 2,
      isTransient: true,
      eventId: candidateAchievement.eventId,
      expiresAt: candidateAchievement.expiresAt,
      message: candidateAchievement.message,
      streakBreakDate: candidateAchievement.expressionId === 'O06' ? act.streakBreakDate : null,
    });
  }

  // 2b. Existing non-expired transient event (persists cleanly across reload until expiry)
  const storedTransient = persistence?.activeTransientEvent;
  if (storedTransient && storedTransient.expiresAt > currentTime) {
    return buildResult(storedTransient.expressionId, storedTransient.reason || 'transient_event', {
      priority: storedTransient.priority ?? 2,
      isTransient: true,
      eventId: storedTransient.eventId || null,
      expiresAt: storedTransient.expiresAt,
      message: storedTransient.message || null,
    });
  }

  // 3. One-time returning welcome-back greeting after >= 24h inactivity gap (O12 Wave)
  if (
    !isPracticingNow &&
    returnedFromInactivity &&
    qualifiedGap &&
    persistence?.dismissedWelcomeGapTs !== act.lastPracticeTimestampMs
  ) {
    return buildResult('O12', 'welcome_back', {
      priority: 3,
      isTransient: true,
      eventId: `welcome_back_${act.lastPracticeTimestampMs || 0}`,
      expiresAt: currentTime + config.welcomeBackDurationMs,
      lastPracticeGapTs: act.lastPracticeTimestampMs || null,
    });
  }

  // 4. Live timed competition final countdown (N04 Nervous)
  if (
    activeSession?.isCompetition &&
    activeSession?.isRunning &&
    !activeSession?.isPaused &&
    typeof activeSession?.remainingSeconds === 'number' &&
    activeSession.remainingSeconds > 0 &&
    activeSession.remainingSeconds <= config.competitionFinalSeconds
  ) {
    return buildResult('N04', 'competition_final_seconds', {
      priority: 4,
      isTransient: true,
    });
  }

  // 5. Long continuous active practice (>= 45m) or post-long-session completion (>= 20m -> O09 Sleepy)
  if (
    isPracticingNow &&
    !activeSession?.isPaused &&
    typeof activeSession?.continuousPracticeMs === 'number' &&
    activeSession.continuousPracticeMs >= config.continuousPracticeBreakMs
  ) {
    return buildResult('O09', 'continuous_practice_break', {
      priority: 5,
    });
  }
  if (effectiveEvents.longSessionCompleted && !handledSet.has(effectiveEvents.longSessionEventId || '')) {
    return buildResult('O09', 'long_session_completed', {
      priority: 5,
      isTransient: true,
      eventId: effectiveEvents.longSessionEventId || `long_session_${currentTime}`,
      expiresAt: currentTime + config.majorDurationMs,
    });
  }

  // 6. Performance feedback: N09 (>=5 retries) > N08 (accuracy drop / error burst) > N03 (>=3 retries)
  if (activeSession?.isLesson || isPracticingNow) {
    const retries = Number(activeSession?.sameActivityRetriesWithoutProgress ?? 0);
    if (retries >= config.lessonHelpThreshold) {
      return buildResult('N09', 'repeated_lesson_struggle', { priority: 6 });
    }
    const recentErrors = Number(activeSession?.recentErrorBurstCount ?? 0);
    const hasActiveAccDrop = Boolean(activeSession?.hasAccuracyDrop);
    if (isPracticingNow && (hasActiveAccDrop || recentErrors >= config.practiceErrorBurstThreshold)) {
      return buildResult('N08', hasActiveAccDrop ? 'accuracy_drop_support' : 'error_burst_support', { priority: 6 });
    }
    if (retries >= config.lessonRetryThreshold) {
      return buildResult('N03', 'repeated_retries', { priority: 6 });
    }
  }
  if (effectiveEvents.accuracyDrop && !handledSet.has(effectiveEvents.accuracyDropEventId || '')) {
    return buildResult('N08', 'session_accuracy_drop', {
      priority: 6,
      isTransient: true,
      eventId: effectiveEvents.accuracyDropEventId || `acc_drop_${currentTime}`,
      expiresAt: currentTime + config.smallDurationMs,
    });
  }

  // 7. Active challenging practice (O05 Focused) or real sound-enabled flow (N01 Relaxed)
  if (isPracticingNow) {
    const isHardOrFocused =
      activeSession?.difficulty === 'hard' ||
      activeSession?.mode === 'accuracy' ||
      activeSession?.mode === 'custom' ||
      Boolean(activeSession?.isFocusChallenge);
    if (isHardOrFocused) {
      return buildResult('O05', 'challenging_practice', { priority: 7 });
    }
    if (soundEnabled || activeSession?.soundEnabled) {
      return buildResult('N01', 'sound_flow_practice', { priority: 7 });
    }
  }

  // 8. Meaningful-practice inactivity progression (never overrides active session or completion)
  if (!isPracticingNow) {
    const inactivityId = resolveInactivityExpressionId(
      act.elapsedSinceLastMs,
      act.hasPracticedBefore,
      config
    );
    if (inactivityId !== 'O01') {
      return buildResult(inactivityId, `inactivity_${inactivityId.toLowerCase()}`, {
        priority: 8,
      });
    }
  }

  // 9. Default Happy fallback (O01)
  return buildResult('O01', 'default_active', { priority: 9 });
}

const CONTEXTUAL_STABILITY_IDS = new Set(['N08', 'N03', 'N09', 'O05', 'N01']);

/**
 * Pure anti-flicker cooldown filter preventing rapid ping-ponging across contextual expressions.
 * Urgent transitions (priority <= 4, O01 signed-out reset, or post-session events) switch immediately.
 */
export function applyExpressionStability(
  candidateState,
  prevRecord = null,
  now = Date.now(),
  customConfig = null
) {
  if (!candidateState) return buildResult('O01', 'default_active', { priority: 9 });
  const config = mergeMascotConfig(customConfig);
  const currentTime = Number.isFinite(now) ? now : Date.now();
  const prev = prevRecord?.state || null;

  if (!prev || prev.id === candidateState.id) {
    return candidateState;
  }

  // Urgent overrides (signed-out, achievements/completions, welcome-back, competition final, manual reset)
  if (candidateState.priority <= 4 || candidateState.reason === 'signed_out_default') {
    return candidateState;
  }

  // Enforce minimum contextual hold duration before stepping to equal/lower priority
  if (
    CONTEXTUAL_STABILITY_IDS.has(prev.id) &&
    Number.isFinite(prevRecord?.sinceMs) &&
    currentTime < prevRecord.sinceMs + config.contextualMinHoldMs &&
    candidateState.priority >= prev.priority
  ) {
    return prev;
  }

  // Enforce cooldown window after leaving a contextual state before entering another non-urgent state
  if (
    Number.isFinite(prevRecord?.cooldownUntil) &&
    currentTime < prevRecord.cooldownUntil &&
    candidateState.priority >= prev.priority &&
    candidateState.id !== 'O01'
  ) {
    return prev;
  }

  return candidateState;
}

/**
 * Maps any resolved 21-expression mascot state down to the strict Level-1 set of stable
 * app launcher / favicon identities: O01, O02, O07, O10, N02, O12.
 */
export function getFoxLauncherIconState(mascotState) {
  const id = mascotState?.id || 'O01';
  if (FOX_LAUNCHER_ALLOWED_IDS.includes(id)) {
    return getFoxExpressionAsset(id);
  }
  return FOX_EXPRESSIONS.O01;
}
