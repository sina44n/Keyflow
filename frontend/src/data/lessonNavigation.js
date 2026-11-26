/**
 * Pure Stage & Lesson Navigation Helpers
 * ======================================
 * Zero-payload math and shape helpers shared across the stage index,
 * async curriculum loader, and Academy UI without pulling stage data chunks.
 */

import { STAGE_META } from './stageMeta.js';

export const STAGE_COUNT = STAGE_META.length || 10;
export const LESSONS_PER_STAGE = 700;
export const UNITS_PER_STAGE = 70;
export const LESSONS_PER_UNIT = 10;

/**
 * Parse either `(stageId, lessonNum)` numbers or `'S3-L610'` compound IDs.
 */
export function parseLessonReference(stageId, lessonNum) {
  if (typeof stageId === 'string') {
    const sMatch = stageId.match(/^S(\d+)-L(\d+)$/i);
    if (sMatch) {
      return {
        stageId: parseInt(sMatch[1], 10),
        lessonNum: parseInt(sMatch[2], 10),
      };
    }
  }

  return {
    stageId: parseInt(stageId, 10) || 1,
    lessonNum: parseInt(lessonNum, 10) || 1,
  };
}

/**
 * Build lightweight lesson card metadata from a resolved stage lesson object.
 */
export function buildLessonMeta(lesson) {
  if (!lesson) return null;
  return {
    id: lesson.id,
    levelNumber: lesson.levelNumber,
    lessonNum: lesson.levelNumber,
    stageId: lesson.stageId,
    title: lesson.title,
    unitLabel: lesson.unitLabel,
    unit: lesson.unitNumber,
    objective: lesson.objective,
    isAssessment: lesson.isAssessment,
    isMilestone: lesson.isMilestone,
    badge: STAGE_META[lesson.stageId - 1]?.badge || 'Typist',
    targetWpm: lesson.targetWpm,
    targetAccuracy: lesson.targetAccuracy,
    estimatedMinutes: String(Math.ceil((lesson.estimatedSeconds || 60) / 60)),
  };
}

/**
 * Compute next lesson coordinate synchronously without loading stage lesson chunks.
 */
export function getNextLessonId(stageId, lessonNum) {
  const sId = parseInt(stageId, 10) || 1;
  const lNum = parseInt(lessonNum, 10) || 1;

  if (lNum < LESSONS_PER_STAGE) {
    const nextNum = lNum + 1;
    return {
      stageId: sId,
      lessonNum: nextNum,
      levelNumber: nextNum,
      id: `S${sId}-L${String(nextNum).padStart(3, '0')}`,
    };
  }

  if (lNum >= LESSONS_PER_STAGE && sId < STAGE_COUNT) {
    return {
      stageId: sId + 1,
      lessonNum: 1,
      levelNumber: 1,
      id: `S${sId + 1}-L001`,
    };
  }

  return null;
}

/**
 * Compute previous lesson coordinate synchronously without loading stage lesson chunks.
 */
export function getPrevLessonId(stageId, lessonNum) {
  const sId = parseInt(stageId, 10) || 1;
  const lNum = parseInt(lessonNum, 10) || 1;

  if (lNum > 1) {
    const prevNum = lNum - 1;
    return {
      stageId: sId,
      lessonNum: prevNum,
      levelNumber: prevNum,
      id: `S${sId}-L${String(prevNum).padStart(3, '0')}`,
    };
  }

  if (lNum <= 1 && sId > 1) {
    return {
      stageId: sId - 1,
      lessonNum: LESSONS_PER_STAGE,
      levelNumber: LESSONS_PER_STAGE,
      id: `S${sId - 1}-L${LESSONS_PER_STAGE}`,
    };
  }

  return null;
}
