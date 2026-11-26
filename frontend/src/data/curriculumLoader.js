/**
 * Stage-by-Stage Async Academy Curriculum Loader
 * ==============================================
 * Dynamically imports individual stage datasets on demand so browser initial
 * loads and non-Academy routes never download or parse all 7,000 lessons.
 *
 * Guarantees:
 * - Only requested stage chunks are fetched via explicit switch() dynamic imports
 * - Concurrent calls for the same stage share one in-flight Promise
 * - Successfully resolved stage arrays are cached in memory for zero-latency reuse
 * - Rejected/failed loads are never cached so explicit retries always refetch
 */

import {
  STAGE_COUNT,
  parseLessonReference,
  buildLessonMeta,
  getNextLessonId,
  getPrevLessonId,
} from './lessonNavigation.js';
import { getStageUnitsFromIndex } from './stageUnitsIndex.js';

function defaultImportStageModule(stageId) {
  switch (stageId) {
    case 1:
      return import('./curriculum/stage1Data.js').then((m) => m.STAGE_1_LESSONS);
    case 2:
      return import('./curriculum/stage2Data.js').then((m) => m.STAGE_2_LESSONS);
    case 3:
      return import('./curriculum/stage3Data.js').then((m) => m.STAGE_3_LESSONS);
    case 4:
      return import('./curriculum/stage4Data.js').then((m) => m.STAGE_4_LESSONS);
    case 5:
      return import('./curriculum/stage5Data.js').then((m) => m.STAGE_5_LESSONS);
    case 6:
      return import('./curriculum/stage6Data.js').then((m) => m.STAGE_6_LESSONS);
    case 7:
      return import('./curriculum/stage7Data.js').then((m) => m.STAGE_7_LESSONS);
    case 8:
      return import('./curriculum/stage8Data.js').then((m) => m.STAGE_8_LESSONS);
    case 9:
      return import('./curriculum/stage9Data.js').then((m) => m.STAGE_9_LESSONS);
    case 10:
      return import('./curriculum/stage10Data.js').then((m) => m.STAGE_10_LESSONS);
    default:
      return Promise.reject(new RangeError(`Invalid curriculum stageId: ${stageId}`));
  }
}

let stageImporter = defaultImportStageModule;
const stageCache = new Map();
const inFlightLoads = new Map();

function normalizeStageId(stageId) {
  const parsed = parseInt(stageId, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > STAGE_COUNT) {
    return null;
  }
  return parsed;
}

/**
 * Synchronously read a stage's cached lesson array if already loaded, else null.
 */
export function getStageCurriculumCached(stageId) {
  const sId = normalizeStageId(stageId);
  return sId ? (stageCache.get(sId) || null) : null;
}

/**
 * Synchronously resolve a single cached lesson (without triggering network loads).
 */
export function getLessonCached(stageId, lessonNum) {
  const { stageId: rawStageId, lessonNum: lNum } = parseLessonReference(stageId, lessonNum);
  const lessons = getStageCurriculumCached(rawStageId);
  if (!lessons || lNum < 1) return null;
  return lessons[lNum - 1] || null;
}

/**
 * Synchronously resolve cached lesson metadata (without triggering network loads).
 */
export function getLessonMetaCached(stageId, lessonNum) {
  return buildLessonMeta(getLessonCached(stageId, lessonNum));
}

/**
 * Load all lessons for a single stage on demand with in-flight deduplication.
 * Resolved stage arrays are cached in memory; failures never poison cache.
 */
export function loadStageCurriculum(stageId) {
  const sId = normalizeStageId(stageId);
  if (!sId) {
    return Promise.reject(new RangeError(`Invalid curriculum stageId: ${stageId}`));
  }

  if (stageCache.has(sId)) {
    return Promise.resolve(stageCache.get(sId));
  }

  if (inFlightLoads.has(sId)) {
    return inFlightLoads.get(sId);
  }

  let rawImport;
  try {
    rawImport = Promise.resolve(stageImporter(sId));
  } catch (syncErr) {
    return Promise.reject(syncErr);
  }

  const loadPromise = rawImport
    .then((lessons) => {
      inFlightLoads.delete(sId);
      if (!Array.isArray(lessons) || lessons.length === 0) {
        throw new Error(`Invalid or empty curriculum payload for Stage ${sId}`);
      }
      stageCache.set(sId, lessons);
      return lessons;
    })
    .catch((err) => {
      inFlightLoads.delete(sId);
      throw err;
    });

  inFlightLoads.set(sId, loadPromise);
  return loadPromise;
}

/**
 * Conservative opt-in prefetch for a specific stage (e.g., near stage boundary).
 * Never throws or poisons cache on failure.
 */
export function prefetchStageCurriculum(stageId) {
  const sId = normalizeStageId(stageId);
  if (!sId || stageCache.has(sId) || inFlightLoads.has(sId)) {
    return;
  }
  loadStageCurriculum(sId).catch(() => {
    // Silent best-effort prefetch
  });
}

/**
 * Resolve all 70 unit descriptors for a stage using the lightweight units index.
 */
export async function getStageUnitsAsync(stageId) {
  return getStageUnitsFromIndex(stageId);
}

/**
 * Load only the required stage chunk and return the requested full lesson object.
 */
export async function getLessonAsync(stageId, lessonNum) {
  const { stageId: rawStageId, lessonNum: lNum } = parseLessonReference(stageId, lessonNum);
  const sId = normalizeStageId(rawStageId);
  if (!sId || lNum < 1) return null;

  const lessons = await loadStageCurriculum(sId);
  return lessons[lNum - 1] || null;
}

/**
 * Load only the required stage chunk and return lightweight lesson metadata.
 */
export async function getLessonMetaAsync(stageId, lessonNum) {
  const lesson = await getLessonAsync(stageId, lessonNum);
  return buildLessonMeta(lesson);
}

/**
 * @internal Testing hook to inject a deterministic stage importer without module mocking.
 */
export function __setStageImporterForTests(customImporter) {
  stageImporter = typeof customImporter === 'function' ? customImporter : defaultImportStageModule;
}

/**
 * @internal Testing hook to reset cached stages, in-flight loads, and importer.
 */
export function __resetCurriculumLoaderForTests() {
  stageCache.clear();
  inFlightLoads.clear();
  stageImporter = defaultImportStageModule;
}

export { getStageUnitsFromIndex, buildLessonMeta, getNextLessonId, getPrevLessonId, parseLessonReference };
