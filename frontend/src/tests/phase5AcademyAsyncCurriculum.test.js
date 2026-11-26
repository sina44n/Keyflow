import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STAGE_META as STAGE_META_LITE } from '../data/stageMeta.js';
import {
  STAGE_CURRICULA,
  STAGE_META as STAGE_META_ENGINE,
  getLesson as getLessonEngine,
  getLessonMeta as getLessonMetaEngine,
  getStageUnits as getStageUnitsEngine,
  getNextLessonId as getNextLessonIdEngine,
  getPrevLessonId as getPrevLessonIdEngine,
} from '../data/curriculumEngine.js';
import { getStageUnitsFromIndex } from '../data/stageUnitsIndex.js';
import {
  parseLessonReference,
  buildLessonMeta,
  getNextLessonId,
  getPrevLessonId,
} from '../data/lessonNavigation.js';
import {
  loadStageCurriculum,
  prefetchStageCurriculum,
  getStageCurriculumCached,
  getLessonCached,
  getLessonMetaCached,
  getStageUnitsAsync,
  getLessonAsync,
  getLessonMetaAsync,
  __setStageImporterForTests,
  __resetCurriculumLoaderForTests,
} from '../data/curriculumLoader.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(srcRoot, '..');

describe('Phase 5.1: Academy Stage-by-Stage Async Curriculum Loading', () => {
  beforeEach(() => {
    __resetCurriculumLoaderForTests();
  });

  afterEach(() => {
    __resetCurriculumLoaderForTests();
  });

  it('preserves exact unit index equality across all 10 stages (700 units) without importing stage payloads', () => {
    assert.strictEqual(STAGE_META_LITE.length, STAGE_META_ENGINE.length);

    for (let s = 1; s <= 10; s++) {
      const indexUnits = getStageUnitsFromIndex(s);
      const engineUnits = getStageUnitsEngine(s);
      assert.strictEqual(indexUnits.length, 70, `Stage ${s} must contain 70 units`);
      assert.deepStrictEqual(indexUnits, engineUnits, `Stage ${s} units index must match curriculumEngine`);
    }

    // String coercion and fallback bounds
    assert.deepStrictEqual(getStageUnitsFromIndex('3'), getStageUnitsEngine('3'));
    assert.deepStrictEqual(getStageUnitsFromIndex(0), getStageUnitsEngine(0));
  });

  it('preserves pure navigation math across intra-stage and cross-stage transitions (S1-L700 -> S2-L001)', () => {
    const cases = [
      [1, 0],
      [1, 1],
      [1, 699],
      [1, 700],
      [1, 701],
      [2, 1],
      [10, 700],
      ['2', '5'],
    ];

    for (const [s, l] of cases) {
      assert.deepStrictEqual(getNextLessonId(s, l), getNextLessonIdEngine(s, l), `getNextLessonId(${s}, ${l})`);
      assert.deepStrictEqual(getPrevLessonId(s, l), getPrevLessonIdEngine(s, l), `getPrevLessonId(${s}, ${l})`);
    }

    assert.deepStrictEqual(getNextLessonId(1, 700), {
      stageId: 2,
      lessonNum: 1,
      levelNumber: 1,
      id: 'S2-L001',
    });
    assert.strictEqual(getNextLessonId(10, 700), null);
    assert.deepStrictEqual(parseLessonReference('S3-L610'), { stageId: 3, lessonNum: 610 });
  });

  it('isolates stage loading so opening Stage 3 never loads or resolves Stages 1, 2, or 4-10', async () => {
    const importedStages = [];
    __setStageImporterForTests(async (stageId) => {
      importedStages.push(stageId);
      return STAGE_CURRICULA[stageId];
    });

    const stage3 = await loadStageCurriculum(3);
    assert.strictEqual(stage3.length, 700);
    assert.deepStrictEqual(importedStages, [3], 'Only Stage 3 must be requested');
    assert.strictEqual(getStageCurriculumCached(1), null);
    assert.strictEqual(getStageCurriculumCached(2), null);
    assert.strictEqual(getStageCurriculumCached(3), STAGE_CURRICULA[3]);
    assert.strictEqual(getStageCurriculumCached(4), null);

    // Cached reads must not trigger extra imports
    const cachedLesson = getLessonCached(3, 610);
    assert.strictEqual(cachedLesson.id, 'S3-L610');
    assert.strictEqual(getLessonMetaCached(3, 610).id, 'S3-L610');
    assert.deepStrictEqual(importedStages, [3]);
  });

  it('deduplicates concurrent loads for the same stage and shares cached memory cleanly', async () => {
    let importCalls = 0;
    let releaseStage5;
    const gate = new Promise((resolve) => {
      releaseStage5 = resolve;
    });

    __setStageImporterForTests(async (stageId) => {
      importCalls += 1;
      await gate;
      return STAGE_CURRICULA[stageId];
    });

    const p1 = loadStageCurriculum(5);
    const p2 = loadStageCurriculum(5);
    const p3 = getLessonAsync(5, 42);
    const p4 = getLessonMetaAsync(5, 42);

    assert.strictEqual(importCalls, 1, 'Concurrent calls for Stage 5 must share one importer call');
    releaseStage5();

    const [s5a, s5b, l42, m42] = await Promise.all([p1, p2, p3, p4]);
    assert.strictEqual(s5a, s5b);
    assert.strictEqual(l42.id, 'S5-L042');
    assert.deepStrictEqual(m42, getLessonMetaEngine(5, 42));

    // Subsequent calls resolve from memory without hitting importer again
    const l42Again = await getLessonAsync(5, 42);
    assert.strictEqual(l42Again, l42);
    assert.strictEqual(importCalls, 1);
  });

  it('never caches rejected stage loads so retries recover cleanly without stale errors', async () => {
    let attempt = 0;
    __setStageImporterForTests(async (stageId) => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error(`Simulated chunk fetch failure for stage ${stageId}`);
      }
      return STAGE_CURRICULA[stageId];
    });

    await assert.rejects(
      () => loadStageCurriculum(4),
      /Simulated chunk fetch failure for stage 4/
    );
    assert.strictEqual(getStageCurriculumCached(4), null, 'Failed load must not poison cache');

    const recovered = await loadStageCurriculum(4);
    assert.strictEqual(recovered.length, 700);
    assert.strictEqual(attempt, 2);
    assert.strictEqual(getStageCurriculumCached(4), STAGE_CURRICULA[4]);
  });

  it('handles out-of-range inputs and getStageUnitsAsync cleanly', async () => {
    let importerCalled = false;
    __setStageImporterForTests(async () => {
      importerCalled = true;
      return [];
    });

    await assert.rejects(() => loadStageCurriculum(0), /Invalid curriculum stageId/);
    await assert.rejects(() => loadStageCurriculum(11), /Invalid curriculum stageId/);
    assert.strictEqual(await getLessonAsync(99, 1), null);
    assert.strictEqual(importerCalled, false);

    const units = await getStageUnitsAsync(7);
    assert.strictEqual(units.length, 70);
    assert.strictEqual(units[0].stageId, 7);
    assert.strictEqual(importerCalled, false, 'Unit index resolution must not fetch stage data');
  });

  it('loads real stage modules via default importer and preserves all 7,000 lessons + metadata', async () => {
    for (let s = 1; s <= 10; s++) {
      const stageLessons = await loadStageCurriculum(s);
      assert.strictEqual(stageLessons.length, 700, `Stage ${s} must load all 700 lessons`);

      for (let l = 1; l <= 700; l++) {
        const asyncLesson = await getLessonAsync(s, l);
        const engineLesson = getLessonEngine(s, l);
        assert.strictEqual(asyncLesson, engineLesson, `Lesson reference mismatch at S${s}-L${l}`);
        assert.deepStrictEqual(
          buildLessonMeta(asyncLesson),
          getLessonMetaEngine(s, l),
          `Lesson metadata mismatch at S${s}-L${l}`
        );
      }
    }

    // Compound ID deep link resolution
    const deepLinked = await getLessonAsync('S3-L610');
    assert.deepStrictEqual(deepLinked, getLessonEngine('S3-L610'));
    assert.deepStrictEqual(await getLessonMetaAsync('S3-L610'), getLessonMetaEngine('S3-L610'));
  });

  it('supports conservative boundary prefetch without throwing on transient errors', async () => {
    const requested = [];
    __setStageImporterForTests(async (stageId) => {
      requested.push(stageId);
      if (stageId === 2) {
        throw new Error('Offline prefetch');
      }
      return STAGE_CURRICULA[stageId];
    });

    assert.doesNotThrow(() => prefetchStageCurriculum(2));
    assert.doesNotThrow(() => prefetchStageCurriculum(99));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepStrictEqual(requested, [2]);
    assert.strictEqual(getStageCurriculumCached(2), null);
  });

  it('keeps browser Academy entrypoints decoupled from synchronous curriculumEngine imports', () => {
    const academySrc = fs.readFileSync(path.join(srcRoot, 'pages/AcademyPage.jsx'), 'utf8');
    const lessonPlayerSrc = fs.readFileSync(path.join(srcRoot, 'components/academy/LessonPlayer.jsx'), 'utf8');
    const lessonMapSrc = fs.readFileSync(path.join(srcRoot, 'components/academy/LessonMap.jsx'), 'utf8');
    const loaderSrc = fs.readFileSync(path.join(srcRoot, 'data/curriculumLoader.js'), 'utf8');
    const unitsIdxSrc = fs.readFileSync(path.join(srcRoot, 'data/stageUnitsIndex.js'), 'utf8');
    const viteConfigSrc = fs.readFileSync(path.join(frontendRoot, 'vite.config.js'), 'utf8');

    assert.strictEqual(academySrc.includes('curriculumEngine'), false, 'AcademyPage must not import curriculumEngine');
    assert.strictEqual(lessonPlayerSrc.includes('curriculumEngine'), false, 'LessonPlayer must not import curriculumEngine');
    assert.strictEqual(loaderSrc.includes('curriculumEngine'), false, 'curriculumLoader must not import curriculumEngine');
    assert.strictEqual(unitsIdxSrc.includes('curriculumEngine'), false, 'stageUnitsIndex must not import curriculumEngine');
    assert.strictEqual(/stage\d+Data\.js/.test(unitsIdxSrc), false, 'stageUnitsIndex must not import stage data payloads');

    // Race protection & retry UX checks
    assert.ok(academySrc.includes('stageLoadSeqRef'), 'AcademyPage must guard against out-of-order stage loads');
    assert.ok(academySrc.includes('getStageUnitsFromIndex'), 'AcademyPage must render 70 units from stageUnitsIndex');
    assert.ok(lessonPlayerSrc.includes('lessonLoadSeqRef'), 'LessonPlayer must guard against out-of-order lesson loads');
    assert.ok(lessonPlayerSrc.includes('lNum >= 690'), 'LessonPlayer prefetch must stay conservative near stage boundaries');
    assert.ok(lessonPlayerSrc.includes('StickmanLoader'), 'LessonPlayer must render loading state while fetching stage chunk');
    assert.ok(lessonMapSrc.includes('StickmanLoader'), 'LessonMap must render loading state while fetching stage chunk');

    // Per-stage chunking configuration in vite.config.js
    assert.ok(viteConfigSrc.includes('academy-stage-'), 'vite.config.js must configure per-stage output chunks');
    assert.ok(viteConfigSrc.includes('stage-units-index'), 'vite.config.js must configure stage-units-index chunk');
  });

  it('produces 10 independent stage chunks in production build without preloading stage chunks on index.html', () => {
    const distAssetsDir = path.join(frontendRoot, 'dist/assets');
    const distHtmlPath = path.join(frontendRoot, 'dist/index.html');
    if (!fs.existsSync(distAssetsDir) || !fs.existsSync(distHtmlPath)) {
      return;
    }

    const assetFiles = fs.readdirSync(distAssetsDir);
    for (let s = 1; s <= 10; s++) {
      const prefix = `academy-stage-${s}-`;
      const matches = assetFiles.filter((f) => f.startsWith(prefix) && f.endsWith('.js'));
      assert.strictEqual(matches.length, 1, `Expected exactly 1 chunk matching ${prefix}*.js`);
    }

    const monolithic = assetFiles.filter((f) => f.startsWith('academy-curriculum-') && f.endsWith('.js'));
    assert.strictEqual(monolithic.length, 0, 'Monolithic academy-curriculum chunk must not exist in browser dist');

    const distHtml = fs.readFileSync(distHtmlPath, 'utf8');
    assert.strictEqual(distHtml.includes('academy-stage-'), false, 'index.html must not preload stage curriculum chunks');
    assert.strictEqual(distHtml.includes('stage-units-index'), false, 'index.html must not preload stage-units-index');
  });
});
