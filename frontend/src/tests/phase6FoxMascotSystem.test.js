import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FOX_EXPRESSIONS,
  FOX_EXPRESSION_LIST,
  FOX_LAUNCHER_ALLOWED_IDS,
  getFoxExpressionAsset,
} from '../utils/foxMascotAssets.js';
import {
  HOUR_MS,
  DAY_MS,
  MINUTE_MS,
  DEFAULT_FOX_MASCOT_CONFIG,
  isMeaningfulPracticeSession,
  analyzeUserActivity,
  resolveInactivityExpressionId,
  getFoxMascotState,
  applyExpressionStability,
  getFoxLauncherIconState,
} from '../utils/foxMascotStates.js';
import {
  getFoxMascotStorageKey,
  createEmptyMascotPersistence,
  loadFoxMascotPersistence,
  saveFoxMascotPersistence,
  markFoxEventHandled,
  hasFoxEventBeenHandled,
  clearTransientMascotState,
} from '../utils/foxMascotStorage.js';
import {
  HAPPY_FOX_FAVICON_SRC,
  updateBrowserFavicon,
  restoreDefaultFavicon,
  resetFaviconTrackerForTests,
} from '../utils/foxFaviconUpdater.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '../..');
const publicDir = path.join(frontendDir, 'public');

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(String(k), String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

function makeFakeLink(attrs = {}) {
  const map = new Map(Object.entries(attrs));
  return {
    getAttribute: (k) => (map.has(k) ? map.get(k) : null),
    setAttribute: (k, v) => {
      map.set(k, String(v));
    },
  };
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a', `${filePath} must be valid PNG`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function verifyWebpFile(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.slice(0, 4).toString('ascii'), 'RIFF', `${filePath} must start with RIFF`);
  assert.equal(buf.slice(8, 12).toString('ascii'), 'WEBP', `${filePath} must have WEBP signature`);
  assert.ok(buf.length > 2000, `${filePath} must contain image payload`);
}

function makeSession(timestamp, overrides = {}) {
  return {
    timestamp,
    totalChars: 120,
    totalKeystrokes: 120,
    durationSeconds: 30,
    netWpm: 65,
    rawAccuracy: 97,
    status: 'passed',
    source: 'workstation_a',
    ...overrides,
  };
}

describe('Phase 6: 21-Expression Fox Mascot & Intelligent App Icon System', () => {
  beforeEach(() => {
    resetFaviconTrackerForTests();
  });

  describe('Asset Integrity, Exact 12+9 Inventory & Phase 4/5 Preservation', () => {
    it('contains exactly 21 expressions: 12 from Source Image A + 9 unmarked from Source Image B', () => {
      assert.equal(FOX_EXPRESSION_LIST.length, 21);
      const fromA = FOX_EXPRESSION_LIST.filter((e) => e.sourceSheet === 'A');
      const fromB = FOX_EXPRESSION_LIST.filter((e) => e.sourceSheet === 'B');
      assert.equal(fromA.length, 12);
      assert.equal(fromB.length, 9);

      const ids = new Set(FOX_EXPRESSION_LIST.map((e) => e.id));
      const expectedIds = [
        'O01', 'O02', 'O03', 'O04', 'O05', 'O06', 'O07', 'O08', 'O09', 'O10', 'O11', 'O12',
        'N01', 'N02', 'N03', 'N04', 'N05', 'N06', 'N07', 'N08', 'N09',
      ];
      for (const id of expectedIds) {
        assert.ok(ids.has(id), `Missing expression ID ${id}`);
      }
    });

    it('verifies all 21 webp, original png, and 64x64 favicon png files exist on disk with clean dimensions', () => {
      for (const expr of FOX_EXPRESSION_LIST) {
        const webpPath = path.join(publicDir, expr.imageSrc.replace(/^\//, ''));
        const origPngPath = path.join(publicDir, expr.originalSrc.replace(/^\//, ''));
        const favPngPath = path.join(publicDir, expr.faviconSrc.replace(/^\//, ''));

        assert.ok(fs.existsSync(webpPath), `Missing webp asset: ${webpPath}`);
        assert.ok(fs.existsSync(origPngPath), `Missing original png: ${origPngPath}`);
        assert.ok(fs.existsSync(favPngPath), `Missing favicon png: ${favPngPath}`);

        verifyWebpFile(webpPath);
        const origDim = readPngDimensions(origPngPath);
        assert.ok(origDim.width >= 150 && origDim.height >= 150, `Unexpected original crop size ${origDim.width}x${origDim.height}`);
        const favDim = readPngDimensions(favPngPath);
        assert.equal(favDim.width, 64, `Favicon width must be 64px for ${expr.id}`);
        assert.equal(favDim.height, 64, `Favicon height must be 64px for ${expr.id}`);
      }

      const webpFiles = fs.readdirSync(path.join(publicDir, 'mascot')).filter((f) => f.endsWith('.webp'));
      assert.equal(webpFiles.length, 21, 'frontend/public/mascot/ must hold strictly 21 webp files');
    });

    it('restricts Level-1 launcher/favicon expressions strictly to the 6 core identities', () => {
      assert.deepEqual(FOX_LAUNCHER_ALLOWED_IDS, ['O01', 'O02', 'O07', 'O10', 'N02', 'O12']);

      const resolvedIds = new Set();
      for (const expr of FOX_EXPRESSION_LIST) {
        const launcher = getFoxLauncherIconState(expr);
        resolvedIds.add(launcher.id);
        if (FOX_LAUNCHER_ALLOWED_IDS.includes(expr.id)) {
          assert.equal(launcher.id, expr.id);
        } else {
          assert.equal(launcher.id, 'O01', `Non-launcher expression ${expr.id} must fall back to O01 on Level-1 icon`);
        }
      }
      assert.equal(resolvedIds.size, 6);
    });

    it('preserves Phase 4/5 original PWA files and manifest unchanged on disk', () => {
      const requiredPwaFiles = [
        'favicon.ico',
        'favicon.svg',
        'favicon-16x16.png',
        'favicon-32x32.png',
        'favicon-48x48.png',
        'favicon.png',
        'apple-touch-icon.png',
        'icon-192.png',
        'icon-512.png',
        'site.webmanifest',
        'sw.js',
      ];
      for (const rel of requiredPwaFiles) {
        assert.ok(fs.existsSync(path.join(publicDir, rel)), `Original PWA asset ${rel} must remain intact`);
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, 'site.webmanifest'), 'utf-8'));
      const iconSrcs = (manifest.icons || []).map((i) => i.src);
      assert.ok(iconSrcs.includes('/icon-192.png'), 'site.webmanifest must keep /icon-192.png');
      assert.ok(iconSrcs.includes('/icon-512.png'), 'site.webmanifest must keep /icon-512.png');
      assert.equal(iconSrcs.some((s) => s.includes('/mascot/')), false, 'Static PWA manifest must not hardcode mascot icon overrides');
    });

    it('enforces supportive non-shaming messaging across every expression', () => {
      const shamingPattern = /\b(shame|lazy|terrible|pathetic|failure|loser|disappointed|useless|quit)\b/i;
      for (const expr of FOX_EXPRESSION_LIST) {
        assert.equal(
          shamingPattern.test(`${expr.title} ${expr.supportiveMessage}`),
          false,
          `Shaming language detected in ${expr.id}: ${expr.supportiveMessage}`
        );
      }
      assert.equal(FOX_EXPRESSIONS.O06.supportiveMessage, 'Every new session is another chance to improve.');
    });
  });

  describe('28 Deterministic State Scenarios (Injected Clocks — Zero Real Waiting)', () => {
    const BASE_NOW = Date.UTC(2026, 5, 15, 14, 0, 0); // 2026-06-15T14:00:00Z

    it('Scenario 1: brand-new user and non-meaningful noise always resolve to O01 Happy (never angry/sleep/wave)', () => {
      const emptyAct = analyzeUserActivity([], { now: BASE_NOW });
      const res1 = getFoxMascotState({ now: BASE_NOW, activity: emptyAct, returnedFromInactivity: true });
      assert.equal(res1.id, 'O01');

      const noiseSessions = [
        { timestamp: BASE_NOW - 10 * DAY_MS, totalChars: 2, durationSeconds: 1, status: 'failed' },
        { timestamp: BASE_NOW - 5 * DAY_MS, totalChars: 0, durationSeconds: 120 },
      ];
      assert.equal(isMeaningfulPracticeSession(noiseSessions[0]), false);
      assert.equal(isMeaningfulPracticeSession(noiseSessions[1]), false);

      const noiseAct = analyzeUserActivity(noiseSessions, { now: BASE_NOW });
      assert.equal(noiseAct.hasPracticedBefore, false);
      const res2 = getFoxMascotState({ now: BASE_NOW, activity: noiseAct, returnedFromInactivity: true });
      assert.equal(res2.id, 'O01');
      assert.equal(getFoxLauncherIconState(res2).id, 'O01');
    });

    it('Scenarios 2-8: exact inactivity progression thresholds (0h, 23h59m, 24h, 47h59m, 48h, 7d, 14d)', () => {
      const checkGap = (gapMs, expectedId, expectedLauncherId) => {
        const lastTs = BASE_NOW - gapMs;
        const act = analyzeUserActivity([makeSession(lastTs)], { now: BASE_NOW });
        const state = getFoxMascotState({ now: BASE_NOW, activity: act, returnedFromInactivity: false });
        assert.equal(state.id, expectedId, `Gap ${gapMs}ms expected ${expectedId}, got ${state.id}`);
        assert.equal(getFoxLauncherIconState(state).id, expectedLauncherId);
        assert.equal(resolveInactivityExpressionId(gapMs, true), expectedId);
      };

      // 2. Active user < 24h (12h) -> O01 Happy
      checkGap(12 * HOUR_MS, 'O01', 'O01');
      // 3. Boundary 23h 59m 59s -> O01 Happy
      checkGap(24 * HOUR_MS - 1, 'O01', 'O01');
      // 4. Exact 24h -> O10 Angry (launcher updates to O10)
      checkGap(24 * HOUR_MS, 'O10', 'O10');
      // 5. Boundary 47h 59m 59s -> O10 Angry (launcher updates to O10)
      checkGap(48 * HOUR_MS - 1, 'O10', 'O10');
      // 6. Exact 48h -> N02 Deep Sleep (launcher updates to N02)
      checkGap(48 * HOUR_MS, 'N02', 'N02');
      // 7. Boundary 6d 23h 59m 59s -> N02 Deep Sleep
      checkGap(7 * DAY_MS - 1, 'N02', 'N02');
      // 8. Exact 7d & 14d -> N02 Deep Sleep (launcher updates to N02)
      checkGap(7 * DAY_MS, 'N02', 'N02');
      checkGap(14 * DAY_MS, 'N02', 'N02');
    });

    it('Scenarios 9-10: returning after >=24h (25h, 49h, 8d+) shows one-time O12 Wave then clears cleanly', () => {
      for (const gap of [25 * HOUR_MS, 49 * HOUR_MS, 8 * DAY_MS]) {
        const lastTs = BASE_NOW - gap;
        const act = analyzeUserActivity([makeSession(lastTs)], { now: BASE_NOW });

        const firstReturn = getFoxMascotState({
          now: BASE_NOW,
          activity: act,
          returnedFromInactivity: true,
          persistence: createEmptyMascotPersistence(),
        });
        assert.equal(firstReturn.id, 'O12');
        assert.equal(firstReturn.isTransient, true);
        assert.equal(getFoxLauncherIconState(firstReturn).id, 'O12');

        // Dismissing/handling that gap prevents looping O12 endlessly
        const afterDismiss = getFoxMascotState({
          now: BASE_NOW + 1000,
          activity: act,
          returnedFromInactivity: true,
          persistence: {
            ...createEmptyMascotPersistence(),
            dismissedWelcomeGapTs: lastTs,
          },
        });
        assert.notEqual(afterDismiss.id, 'O12');
      }
    });

    it('Scenarios 11-13: Daily goal (O02), rare/appreciation/streak/public/small wins (N05/O08/O03/N06/O11), and Personal Best (O07)', () => {
      const actToday = analyzeUserActivity(
        [makeSession(BASE_NOW - 10 * MINUTE_MS, { durationSeconds: 950 })],
        { now: BASE_NOW, dailyGoalMinutes: 15 }
      );
      assert.equal(actToday.dailyGoalMet, true);

      // 11. Daily goal completed -> O02 Excited (launcher eligible)
      const dailyRes = getFoxMascotState({
        now: BASE_NOW,
        activity: actToday,
        pendingEvents: { dailyGoalCompleted: true, dailyGoalEventId: 'dg_1' },
      });
      assert.equal(dailyRes.id, 'O02');
      assert.equal(getFoxLauncherIconState(dailyRes).id, 'O02');

      // 12a. Rare unlock -> N05 Shocked
      assert.equal(
        getFoxMascotState({ now: BASE_NOW, pendingEvents: { rareUnlock: true, rareUnlockEventId: 'u1' } }).id,
        'N05'
      );
      // 12b. Anniversary / 100th milestone -> O08 Love
      assert.equal(
        getFoxMascotState({ now: BASE_NOW, pendingEvents: { appreciationMilestone: true, appreciationEventId: 'a1' } }).id,
        'O08'
      );
      // 12c. First public leaderboard/competition -> N06 Shy
      assert.equal(
        getFoxMascotState({ now: BASE_NOW, pendingEvents: { firstPublicMilestone: true, firstPublicEventId: 'fp1' } }).id,
        'N06'
      );
      // 12d. Long streak / competition win -> O03 Cool
      assert.equal(
        getFoxMascotState({ now: BASE_NOW, pendingEvents: { streakMastery: true, streakMasteryEventId: 's7' } }).id,
        'O03'
      );
      // 12e. Clean small win -> O11 Wink
      assert.equal(
        getFoxMascotState({ now: BASE_NOW, pendingEvents: { smallSuccess: true, smallSuccessEventId: 'w1' } }).id,
        'O11'
      );

      // 13. New personal record -> O07 Surprised (launcher eligible)
      const pbRes = getFoxMascotState({
        now: BASE_NOW,
        activity: actToday,
        pendingEvents: { personalBest: true, personalBestEventId: 'pb_1' },
      });
      assert.equal(pbRes.id, 'O07');
      assert.equal(getFoxLauncherIconState(pbRes).id, 'O07');
    });

    it('Scenario 14: broken established streak (>=2 days) shows O06 Sad once with supportive message', () => {
      const brokenAct = analyzeUserActivity(
        [
          makeSession(BASE_NOW - 3 * DAY_MS),
          makeSession(BASE_NOW - 4 * DAY_MS),
          makeSession(BASE_NOW - 5 * DAY_MS),
        ],
        { now: BASE_NOW, timeZone: 'UTC' }
      );
      assert.equal(brokenAct.streakJustLost, true);
      assert.equal(brokenAct.previousStreakDays, 3);
      assert.ok(brokenAct.streakBreakDate);

      const sadRes = getFoxMascotState({
        now: BASE_NOW,
        activity: brokenAct,
        returnedFromInactivity: false,
      });
      assert.equal(sadRes.id, 'O06');
      assert.equal(sadRes.message, 'Every new session is another chance to improve.');

      const afterAck = getFoxMascotState({
        now: BASE_NOW,
        activity: brokenAct,
        returnedFromInactivity: false,
        persistence: {
          ...createEmptyMascotPersistence(),
          acknowledgedStreakBreakDate: brokenAct.streakBreakDate,
        },
      });
      assert.notEqual(afterAck.id, 'O06');
    });

    it('Scenarios 15-21: Hard focus (O05), Sound flow (N01), Lesson retries (N03/N09), Comp final <=10s (N04), Error burst (N08), Sustained mastery (N07), 45m break (O09)', () => {
      // 15. Hard / Accuracy focus mode -> O05 Focused
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activeSession: { isActive: true, isRunning: true, mode: 'accuracy', difficulty: 'hard' },
        }).id,
        'O05'
      );

      // 16. Sound-enabled active practice -> N01 Relaxed
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          soundEnabled: true,
          activeSession: { isActive: true, isRunning: true, mode: 'timed', difficulty: 'normal' },
        }).id,
        'N01'
      );

      // 17a. 3 repeated retries -> N03 Bored / Switch It Up
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activeSession: { isLesson: true, sameActivityRetriesWithoutProgress: 3 },
        }).id,
        'N03'
      );
      // 17b. 5+ repeated retries -> N09 Dizzy / Helpful Hint
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activeSession: { isLesson: true, isActive: true, sameActivityRetriesWithoutProgress: 5 },
        }).id,
        'N09'
      );

      // 18. Live competition final <=10s -> N04 Nervous (paused suppresses countdown panic)
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activeSession: { isActive: true, isRunning: true, isPaused: false, isCompetition: true, remainingSeconds: 9 },
        }).id,
        'N04'
      );
      assert.notEqual(
        getFoxMascotState({
          now: BASE_NOW,
          activeSession: { isActive: true, isRunning: false, isPaused: true, isCompetition: true, remainingSeconds: 9 },
        }).id,
        'N04'
      );

      // 19. Repeated typing error burst (>=5 errors) -> N08 Stressed
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activeSession: { isActive: true, isRunning: true, recentErrorBurstCount: 5 },
        }).id,
        'N08'
      );

      // 20. Sustained mastery improvement across >=6 sessions -> N07 Confident
      const masterySessions = [
        makeSession(BASE_NOW - 10 * MINUTE_MS, { netWpm: 72, rawAccuracy: 98 }),
        makeSession(BASE_NOW - 20 * MINUTE_MS, { netWpm: 70, rawAccuracy: 97 }),
        makeSession(BASE_NOW - 30 * MINUTE_MS, { netWpm: 69, rawAccuracy: 96 }),
        makeSession(BASE_NOW - DAY_MS, { netWpm: 54, rawAccuracy: 92 }),
        makeSession(BASE_NOW - 2 * DAY_MS, { netWpm: 52, rawAccuracy: 91 }),
        makeSession(BASE_NOW - 3 * DAY_MS, { netWpm: 50, rawAccuracy: 90 }),
      ];
      const masteryAct = analyzeUserActivity(masterySessions, { now: BASE_NOW });
      assert.equal(masteryAct.recentMasteryAchieved, true);
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activity: masteryAct,
          pendingEvents: { masteryAchieved: true, masteryEventId: 'm_6' },
        }).id,
        'N07'
      );

      // 21. Extended continuous active typing >=45m -> O09 Sleepy break suggestion
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activeSession: { isActive: true, isRunning: true, isPaused: false, continuousPracticeMs: 45 * MINUTE_MS },
        }).id,
        'O09'
      );
    });

    it('Scenarios 22-25: account isolation A -> B, sign-out/re-login, reload expiry & event deduplication', () => {
      const storage = makeMemoryStorage();
      assert.equal(getFoxMascotStorageKey('alice'), 'keyflow_fox_mascot_state_v1_u_alice');
      assert.equal(getFoxMascotStorageKey('bob'), 'keyflow_fox_mascot_state_v1_u_bob');
      assert.equal(getFoxMascotStorageKey(null), 'keyflow_fox_mascot_state_v1_guest');

      // 22 & 23: Alice's handled/transient state never leaks to Bob or Guest
      let aliceState = markFoxEventHandled(createEmptyMascotPersistence(), 'pb_100');
      aliceState.dismissedWelcomeGapTs = BASE_NOW - 50 * HOUR_MS;
      aliceState.activeTransientEvent = {
        expressionId: 'O07',
        eventId: 'pb_100',
        reason: 'personal_best',
        startedAt: BASE_NOW,
        expiresAt: BASE_NOW + 10000,
      };
      saveFoxMascotPersistence('alice', aliceState, storage);

      const bobLoaded = loadFoxMascotPersistence('bob', storage);
      const guestLoaded = loadFoxMascotPersistence(null, storage);
      assert.equal(hasFoxEventBeenHandled(bobLoaded, 'pb_100'), false);
      assert.equal(bobLoaded.dismissedWelcomeGapTs, null);
      assert.equal(bobLoaded.activeTransientEvent, null);
      assert.equal(hasFoxEventBeenHandled(guestLoaded, 'pb_100'), false);

      // Re-login as Alice restores exact state
      const aliceReloaded = loadFoxMascotPersistence('alice', storage);
      assert.equal(hasFoxEventBeenHandled(aliceReloaded, 'pb_100'), true);

      // 24: Reload DURING transient window preserves O07; reload AFTER expiry drops cleanly back to O01
      const duringWindow = getFoxMascotState({
        now: BASE_NOW + 4000,
        persistence: aliceReloaded,
      });
      assert.equal(duringWindow.id, 'O07');

      const afterWindow = getFoxMascotState({
        now: BASE_NOW + 12000,
        persistence: aliceReloaded,
      });
      assert.equal(afterWindow.id, 'O01');

      // 25: Already handled event ID cannot re-trigger
      const repeatPb = getFoxMascotState({
        now: BASE_NOW + 15000,
        pendingEvents: { personalBest: true, personalBestEventId: 'pb_100' },
        persistence: aliceReloaded,
      });
      assert.equal(repeatPb.id, 'O01');

      clearTransientMascotState('alice', storage);
      assert.equal(loadFoxMascotPersistence('alice', storage).activeTransientEvent, null);
    });

    it('Scenario 26: resolves simultaneous conflicting triggers cleanly by strict priority', () => {
      const oldTs = BASE_NOW - 8 * DAY_MS;
      const oldAct = analyzeUserActivity([makeSession(oldTs)], { now: BASE_NOW });

      // Arrival after >=24h without a higher achievement shows Welcome-back O12 Wave (overrides stale N02 inactivity)
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activity: oldAct,
          returnedFromInactivity: true,
        }).id,
        'O12'
      );

      // Earned achievements (O07 Personal Best) beat Welcome-back O12 so celebrations are never suppressed
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activity: oldAct,
          returnedFromInactivity: true,
          pendingEvents: { personalBest: true, personalBestEventId: 'pb_new', dailyGoalCompleted: true, dailyGoalEventId: 'dg_new' },
        }).id,
        'O07'
      );

      // Active typing session overrides idle Welcome-back O12 too
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activity: oldAct,
          returnedFromInactivity: true,
          activeSession: { isActive: true, isRunning: true, difficulty: 'hard' },
        }).id,
        'O05'
      );

      // Once welcome-back acknowledged, Personal Best (O07) beats Daily Goal (O02), Unlock (N05), and Small Win (O11)
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          activity: oldAct,
          returnedFromInactivity: false,
          pendingEvents: {
            smallSuccess: true,
            dailyGoalCompleted: true,
            rareUnlock: true,
            personalBest: true,
            personalBestEventId: 'pb_combo',
          },
        }).id,
        'O07'
      );

      // Active competition <=10s (N04) beats 45m break (O09), error burst (N08), hard focus (O05), and sound (N01)
      assert.equal(
        getFoxMascotState({
          now: BASE_NOW,
          soundEnabled: true,
          activeSession: {
            isActive: true,
            isRunning: true,
            isCompetition: true,
            remainingSeconds: 6,
            continuousPracticeMs: 50 * MINUTE_MS,
            recentErrorBurstCount: 8,
            difficulty: 'hard',
          },
        }).id,
        'N04'
      );
    });
  });

  describe('Browser Favicon Updater, Fallback Behavior & UI Integration Checks', () => {
    it('Scenarios 27-28: updates existing favicon cleanly without duplicates, degrades gracefully, and enforces reduced motion', () => {
      const primaryLink = makeFakeLink({ rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' });
      const fallbackLink = makeFakeLink({ rel: 'icon', type: 'image/png', href: '/favicon-96x96.png' });
      let createCount = 0;

      const fakeDoc = {
        querySelectorAll: (sel) => (sel === 'link[rel="icon"]' ? [primaryLink, fallbackLink] : []),
        createElement: () => {
          createCount += 1;
          return makeFakeLink();
        },
      };

      const changed = updateBrowserFavicon(FOX_EXPRESSIONS.O10, fakeDoc);
      assert.equal(changed, true);
      assert.equal(primaryLink.getAttribute('href'), '/mascot/favicon/fox-10-angry.png');
      assert.equal(primaryLink.getAttribute('type'), 'image/png');
      assert.equal(fallbackLink.getAttribute('href'), '/mascot/favicon/fox-10-angry.png');
      assert.equal(createCount, 0, 'Must never append duplicate link tags');

      // Duplicate call for same state skips unnecessary DOM write
      assert.equal(updateBrowserFavicon(FOX_EXPRESSIONS.O10, fakeDoc), false);

      // Restore defaults cleanly
      assert.equal(restoreDefaultFavicon(fakeDoc), true);
      assert.equal(primaryLink.getAttribute('href'), '/favicon.svg');
      assert.equal(primaryLink.getAttribute('type'), 'image/svg+xml');
      assert.equal(fallbackLink.getAttribute('href'), '/favicon-96x96.png');

      // Unsupported / headless environment without DOM never throws
      assert.equal(updateBrowserFavicon(FOX_EXPRESSIONS.O01, null), false);
      assert.equal(updateBrowserFavicon(FOX_EXPRESSIONS.O01, { querySelectorAll: () => [] }), false);

      // Reduced motion classes verified on UI components
      const foxCompSrc = fs.readFileSync(path.join(frontendDir, 'src/components/common/FoxMascot.jsx'), 'utf-8');
      const bannerSrc = fs.readFileSync(path.join(frontendDir, 'src/components/common/FoxMascotWelcomeBanner.jsx'), 'utf-8');
      assert.ok(foxCompSrc.includes('motion-reduce:transition-none'));
      assert.ok(bannerSrc.includes('motion-reduce:transition-none'));
    });

    it('verifies FoxMascot context & UI integrations across App, Workstation, Results, Academy, Telemetry, and Leaderboard', () => {
      const filesMustContain = [
        ['src/App.jsx', ['FoxMascotProvider', 'FoxMascotWelcomeBanner']],
        ['src/pages/WorkstationPage.jsx', ['useFoxMascot', 'FoxMascot', 'notifySessionCompleted', 'clearPracticeContext']],
        ['src/components/workstation/DedicatedResultsScreen.jsx', ['useFoxMascot', 'FoxMascot']],
        ['src/components/academy/LessonPlayer.jsx', ['useFoxMascot', 'FoxMascot', 'getLessonRecord', 'notifySessionCompleted']],
        ['src/components/academy/AcademyResultsScreen.jsx', ['useFoxMascot', 'FoxMascot']],
        ['src/components/telemetry/ReportHeader.jsx', ['useFoxMascot', 'FoxMascot']],
        ['src/components/telemetry/TelemetryProfileModal.jsx', ['useFoxMascot', 'FoxMascot']],
        ['src/components/academy/AcademyHero.jsx', ['useFoxMascot', 'FoxMascot']],
        ['src/pages/LeaderboardPage.jsx', ['useFoxMascot', 'FoxMascot', 'first_leaderboard_']],
      ];
      for (const [rel, tokens] of filesMustContain) {
        const src = fs.readFileSync(path.join(frontendDir, rel), 'utf-8');
        for (const token of tokens) {
          assert.ok(src.includes(token), `${rel} missing expected integration token: ${token}`);
        }
      }

      // Homepage HeroSection layout lock preserved cleanly
      const heroSrc = fs.readFileSync(path.join(frontendDir, 'src/components/landing/HeroSection.jsx'), 'utf-8');
      assert.equal(heroSrc.includes('FoxMascot'), false, 'HeroSection must remain uncrowded and unmodified');

      // Asset alias lookup sanity
      assert.equal(getFoxExpressionAsset('O09').id, 'O09');
      assert.equal(getFoxExpressionAsset('nervous').id, 'N04');
      assert.equal(getFoxExpressionAsset('unknown').id, 'O01');
      assert.equal(DEFAULT_FOX_MASCOT_CONFIG.inactivityAngryMs, 24 * HOUR_MS);
      assert.equal(DEFAULT_FOX_MASCOT_CONFIG.inactivityDeepSleepMs, 48 * HOUR_MS);
    });
  });

  describe('Phase C: Auth Safety, Cooldown Anti-Flicker, Performance Signals & Fallback Verification', () => {
    const BASE_NOW = new Date('2026-06-15T12:00:00Z').getTime();

    it('enforces signed-out O01 safe default and disables guest storage reads/writes', () => {
      const storage = makeMemoryStorage();
      assert.equal(getFoxMascotStorageKey(null), 'keyflow_fox_mascot_state_v1_guest');

      const savedGuest = saveFoxMascotPersistence(
        null,
        { lastAppOpenAt: BASE_NOW, handledEventIds: ['pb_guest'] },
        storage
      );
      assert.equal(savedGuest.lastAppOpenAt, null);
      assert.equal(savedGuest.handledEventIds.length, 0);
      assert.equal(storage.getItem('keyflow_fox_mascot_state_v1_guest'), null);

      const loadedGuest = loadFoxMascotPersistence('', storage);
      assert.equal(loadedGuest.handledEventIds.length, 0);

      const staleAct = analyzeUserActivity([makeSession(BASE_NOW - 10 * DAY_MS)], { now: BASE_NOW });
      const signedOutState = getFoxMascotState({
        now: BASE_NOW,
        isAuthenticated: false,
        activity: staleAct,
        returnedFromInactivity: true,
        pendingEvents: { personalBest: true, personalBestEventId: 'pb_should_not_fire' },
        activeSession: { isActive: true, isRunning: true, difficulty: 'hard' },
      });
      assert.equal(signedOutState.id, 'O01');
      assert.equal(signedOutState.reason, 'signed_out_default');
    });

    it('persists lastAppOpenAt, lastMeaningfulPracticeAt, and cooldownUntil per account safely', () => {
      const storage = makeMemoryStorage();
      const saved = saveFoxMascotPersistence(
        'user_42',
        {
          lastAppOpenAt: BASE_NOW - 5000,
          lastMeaningfulPracticeAt: BASE_NOW - 2 * DAY_MS,
          cooldownUntil: BASE_NOW + 8000,
        },
        storage
      );
      assert.equal(saved.lastAppOpenAt, BASE_NOW - 5000);
      assert.equal(saved.lastMeaningfulPracticeAt, BASE_NOW - 2 * DAY_MS);
      assert.equal(saved.cooldownUntil, BASE_NOW + 8000);

      const loaded = loadFoxMascotPersistence('user_42', storage);
      assert.equal(loaded.lastAppOpenAt, BASE_NOW - 5000);
      assert.equal(loaded.lastMeaningfulPracticeAt, BASE_NOW - 2 * DAY_MS);
      assert.equal(loaded.cooldownUntil, BASE_NOW + 8000);
    });

    it('surfaces N08 on significant accuracy drop / low floor and O09 on long >=20m completed session', () => {
      const sessions = [
        makeSession(BASE_NOW - 4 * HOUR_MS, { accuracy: 96, wpm: 72 }),
        makeSession(BASE_NOW - 2 * HOUR_MS, { accuracy: 94, wpm: 74 }),
      ];
      const act = analyzeUserActivity(sessions, { now: BASE_NOW });
      assert.ok(act.baselineAccuracy >= 94);

      const accDropState = getFoxMascotState({
        now: BASE_NOW,
        activity: act,
        pendingEvents: { accuracyDrop: true, accuracyDropEventId: 'acc_drop_1' },
      });
      assert.equal(accDropState.id, 'N08');
      assert.equal(accDropState.isTransient, true);

      const activeAccDropState = getFoxMascotState({
        now: BASE_NOW,
        activity: act,
        activeSession: { isActive: true, isRunning: true, hasAccuracyDrop: true },
      });
      assert.equal(activeAccDropState.id, 'N08');

      const longCompletedState = getFoxMascotState({
        now: BASE_NOW,
        activity: act,
        pendingEvents: { longSessionCompleted: true, longSessionEventId: 'long_20m_1' },
      });
      assert.equal(longCompletedState.id, 'O09');
      assert.equal(longCompletedState.isTransient, true);
    });

    it('enforces 4s min contextual hold and 8s cooldown while allowing priority <= 4 immediate switches', () => {
      const focused = getFoxMascotState({
        now: BASE_NOW,
        activeSession: { isActive: true, isRunning: true, difficulty: 'hard' },
      });
      const flow = getFoxMascotState({
        now: BASE_NOW + 1000,
        soundEnabled: true,
        activeSession: { isActive: true, isRunning: true, difficulty: 'normal' },
      });
      assert.equal(focused.id, 'O05');
      assert.equal(flow.id, 'N01');

      // Within 4s min hold -> equal-priority contextual switch is held on O05
      const held = applyExpressionStability(flow, { state: focused, sinceMs: BASE_NOW }, BASE_NOW + 2500);
      assert.equal(held.id, 'O05');

      // After 4s hold expires -> transitions cleanly to N01
      const transitioned = applyExpressionStability(flow, { state: focused, sinceMs: BASE_NOW }, BASE_NOW + 4500);
      assert.equal(transitioned.id, 'N01');

      // Active cooldownUntil holds non-urgent equal/lower switches
      const cooled = applyExpressionStability(
        focused,
        { state: flow, sinceMs: BASE_NOW, cooldownUntil: BASE_NOW + 12000 },
        BASE_NOW + 6000
      );
      assert.equal(cooled.id, 'N01');

      // Priority <= 4 achievement bypasses hold and cooldown immediately
      const pb = getFoxMascotState({
        now: BASE_NOW + 1500,
        pendingEvents: { personalBest: true, personalBestEventId: 'pb_urgent_1' },
      });
      const urgentSwitch = applyExpressionStability(
        pb,
        { state: focused, sinceMs: BASE_NOW, cooldownUntil: BASE_NOW + 12000 },
        BASE_NOW + 1500
      );
      assert.equal(urgentSwitch.id, 'O07');
    });

    it('verifies FoxMascot fallback chain, Settings companion explanation, Workstation/Academy args, and sw.js isolation', () => {
      const foxSrc = fs.readFileSync(path.join(frontendDir, 'src/components/common/FoxMascot.jsx'), 'utf-8');
      assert.ok(foxSrc.includes("'/mascot/fox-01-happy.webp'"));
      assert.ok(foxSrc.includes("'/icon-192.png?v=4'"));
      assert.ok(foxSrc.includes('FoxSilhouetteSvgFallback'));
      assert.ok(foxSrc.includes('onError={handleImageError}'));

      const profileModalSrc = fs.readFileSync(
        path.join(frontendDir, 'src/components/telemetry/TelemetryProfileModal.jsx'),
        'utf-8'
      );
      assert.ok(
        profileModalSrc.includes(
          'The KEYFLOW Fox reacts to your practice activity, achievements, progress, and return visits. Its expressions change to celebrate your wins and encourage you as you improve.'
        )
      );

      const wsSrc = fs.readFileSync(path.join(frontendDir, 'src/pages/WorkstationPage.jsx'), 'utf-8');
      assert.ok(wsSrc.includes('durationSeconds: testDurationSec'));
      assert.ok(wsSrc.includes('totalChars: totalValidEntries'));

      const lessonSrc = fs.readFileSync(path.join(frontendDir, 'src/components/academy/LessonPlayer.jsx'), 'utf-8');
      assert.ok(lessonSrc.includes('durationSeconds: finalDuration'));
      assert.ok(lessonSrc.includes('totalChars: finalTotalValid'));

      const swSrc = fs.readFileSync(path.join(frontendDir, 'public/sw.js'), 'utf-8');
      assert.equal(swSrc.includes('respondWith'), false, 'sw.js must not intercept requests with respondWith');
    });
  });

  describe('Phase D: Dynamic Browser Favicon Sync Across All 21 Expressions & Failure Fallback', () => {
    it('supports all 21 expressions, cancels stale async probes, falls back to happy fox on error, and self-heals after DOM drift', () => {
      resetFaviconTrackerForTests();
      const iconA = makeFakeLink({ rel: 'icon', type: 'image/png', href: '/favicon-32x32.png?v=4' });
      const iconB = makeFakeLink({ rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg?v=4' });
      const manifestLink = makeFakeLink({ rel: 'manifest', href: '/site.webmanifest?v=4' });

      const fakeDoc = {
        querySelectorAll: (sel) => (sel === 'link[rel="icon"]' ? [iconA, iconB] : []),
      };

      // 1. All 21 expressions update browser favicon cleanly in non-Image runtime without touching manifest link
      for (const expr of FOX_EXPRESSION_LIST) {
        updateBrowserFavicon(expr, fakeDoc, { createImage: null });
        assert.equal(iconA.getAttribute('href'), expr.faviconSrc);
        assert.equal(iconB.getAttribute('href'), expr.faviconSrc);
        assert.equal(iconB.getAttribute('type'), 'image/png');
        assert.equal(manifestLink.getAttribute('href'), '/site.webmanifest?v=4');
      }

      // 2. Signed-out O01 restores HAPPY_FOX_FAVICON_SRC immediately
      updateBrowserFavicon(FOX_EXPRESSIONS.O01, fakeDoc, { createImage: null });
      assert.equal(iconA.getAttribute('href'), HAPPY_FOX_FAVICON_SRC);

      // 3. External DOM drift between navigations self-heals on re-sync
      iconA.setAttribute('href', '/favicon-32x32.png?v=4');
      assert.equal(updateBrowserFavicon(FOX_EXPRESSIONS.O01, fakeDoc, { createImage: null }), true);
      assert.equal(iconA.getAttribute('href'), HAPPY_FOX_FAVICON_SRC);

      // 4. Async browser Image probe: stale request never overwrites newer request, and failed load falls back to happy fox
      resetFaviconTrackerForTests();
      const createdImages = [];
      const makeProbe = () => {
        const probe = { onload: null, onerror: null, src: '' };
        createdImages.push(probe);
        return probe;
      };

      updateBrowserFavicon(FOX_EXPRESSIONS.N08, fakeDoc, { createImage: makeProbe });
      updateBrowserFavicon(FOX_EXPRESSIONS.O07, fakeDoc, { createImage: makeProbe });
      assert.equal(createdImages.length, 2);

      // Finish O07 first, then resolve stale N08 -> favicon must stay on O07 (no flicker/race)
      createdImages[1].onload();
      assert.equal(iconA.getAttribute('href'), FOX_EXPRESSIONS.O07.faviconSrc);
      createdImages[0].onload();
      assert.equal(iconA.getAttribute('href'), FOX_EXPRESSIONS.O07.faviconSrc);

      // Broken expression favicon falls back gracefully to HAPPY_FOX_FAVICON_SRC
      updateBrowserFavicon(
        { id: 'O05', faviconSrc: '/mascot/favicon/broken-missing.png' },
        fakeDoc,
        { createImage: makeProbe }
      );
      createdImages[2].onerror();
      assert.equal(iconA.getAttribute('href'), HAPPY_FOX_FAVICON_SRC);
      assert.equal(iconB.getAttribute('href'), HAPPY_FOX_FAVICON_SRC);

      // FoxMascotContext passes mascotState (all 21 expressions) rather than clamped launcherState
      const ctxSrc = fs.readFileSync(path.join(frontendDir, 'src/context/FoxMascotContext.jsx'), 'utf-8');
      assert.ok(ctxSrc.includes('updateBrowserFavicon(mascotState)'));
    });
  });
});
