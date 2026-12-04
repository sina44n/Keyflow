import { CONTINUOUS_PASSAGE_LIBRARY } from '../utils/continuousPassageEngine.js';
import { ARCADE_VOCABULARY } from '../utils/arcadeVocabulary.js';
import { ARCADE_GAMES } from './arcadeGamesData.js';
import { STAGE_META } from './stageMeta.js';

export const HERO_MODE_OPTIONS = [
  { id: 'time', label: 'Time', defaultDurationSec: 60 },
  { id: 'words', label: 'Words', wordTarget: 14 },
  { id: 'passage', label: 'Passage' },
  { id: 'accuracy', label: 'Accuracy' },
];

export const HERO_DIFFICULTY_OPTIONS = [
  { id: 'easy', label: 'Easy' },
  { id: 'medium', label: 'Medium' },
  { id: 'hard', label: 'Hard' },
];

const HERO_WORDS_BY_DIFFICULTY = {
  easy: ARCADE_VOCABULARY.beginnerShort.slice(0, 14),
  medium: ARCADE_VOCABULARY.commonEveryday.slice(0, 12),
  hard: ARCADE_VOCABULARY.commonEveryday.slice(24, 36),
};

export function getHeroPracticePrompt(mode = 'time', difficulty = 'easy') {
  const safeMode = HERO_MODE_OPTIONS.some((m) => m.id === mode) ? mode : 'time';
  const safeDiff = HERO_DIFFICULTY_OPTIONS.some((d) => d.id === difficulty) ? difficulty : 'easy';

  if (safeMode === 'time') {
    if (safeDiff === 'easy') {
      return 'The quick brown fox jumps over the lazy dog and flows with speed';
    }
    if (safeDiff === 'medium') {
      return CONTINUOUS_PASSAGE_LIBRARY.amateur[0];
    }
    return CONTINUOUS_PASSAGE_LIBRARY.advanced[3];
  }

  if (safeMode === 'words') {
    const words = HERO_WORDS_BY_DIFFICULTY[safeDiff] || HERO_WORDS_BY_DIFFICULTY.easy;
    return words.join(' ');
  }

  if (safeMode === 'passage') {
    if (safeDiff === 'easy') return CONTINUOUS_PASSAGE_LIBRARY.rookie[1];
    if (safeDiff === 'medium') return CONTINUOUS_PASSAGE_LIBRARY.amateur[3];
    return CONTINUOUS_PASSAGE_LIBRARY.legendary[0];
  }

  // accuracy mode: clean high-precision cadence prompts
  if (safeDiff === 'easy') {
    return CONTINUOUS_PASSAGE_LIBRARY.rookie[6];
  }
  if (safeDiff === 'medium') {
    return CONTINUOUS_PASSAGE_LIBRARY.amateur[8];
  }
  return CONTINUOUS_PASSAGE_LIBRARY.advanced[7];
}

export function getVerifiedHeroPlatformCounts() {
  const totalStages = STAGE_META?.length ?? 0;
  const totalLevels = (STAGE_META || []).reduce((sum, s) => sum + (s.totalLessons || 0), 0);
  // Real practice modes: 4 Workstation modes (Time, Words, Passage, Accuracy) + 7 Arcade modes
  const totalPracticeModes = HERO_MODE_OPTIONS.length + (ARCADE_GAMES?.length ?? 0);
  return {
    totalStages,
    totalLevels,
    totalPracticeModes,
  };
}
