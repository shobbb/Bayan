/**
 * Reverse translation (Speaking): English sentences at a chosen level, and the
 * marking of the learner's Arabic translations.
 *
 * Orchestration only. Hosted model only, as comprehension is: it writes and
 * marks Arabic for a learner who cannot check it, which is not a job for the
 * on-device model.
 */
import type { AppConfig } from '@/config';
import {
  DEFAULT_LEVEL,
  feedbackLanguage,
  isCefrLevel,
  LEVEL_BRIEF,
  type CefrLevel,
  type TranslationExercise,
  type TranslationVerdict,
} from '@/domain/speaking/types';
import { getSetting, setSetting } from '@/data/settingsRepository';
import { generateScenario, generateTranslationSentences, gradeTranslation } from '@/services/llm/generate';
import { getApiKey } from '@/services/platform/storage';
import { MissingApiKeyError } from '@/services/rounds/missingApiKey';

/** Sentences per call: enough that the next batch arrives before this one runs out. */
export const SENTENCES_PER_BATCH = 5;

const LEVEL_SETTING_KEY = 'speakingLevel';
export async function loadSpeakingLevel(): Promise<CefrLevel> {
  const stored = await getSetting<string>(LEVEL_SETTING_KEY).catch(() => null);
  return isCefrLevel(stored) ? stored : DEFAULT_LEVEL;
}

export async function saveSpeakingLevel(level: CefrLevel): Promise<void> {
  await setSetting(LEVEL_SETTING_KEY, level);
}

async function requireKey(): Promise<string> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new MissingApiKeyError();
  return apiKey;
}

const SCENARIO_SETTING_KEY = 'speakingScenario';
const HISTORY_SETTING_KEY = 'speakingScenarioHistory';

/** How many past scenarios a new one is told to stay away from. */
export const SCENARIO_HISTORY_LIMIT = 40;

/**
 * The scenario the learner was last practising in, so reopening the tab shows
 * it again rather than asking the model for a new one.
 */
export async function loadCurrentScenario(): Promise<string | null> {
  const stored = await getSetting<string>(SCENARIO_SETTING_KEY).catch(() => null);
  return typeof stored === 'string' && stored.trim() !== '' ? stored : null;
}

export async function loadScenarioHistory(): Promise<string[]> {
  const stored = await getSetting<unknown>(HISTORY_SETTING_KEY).catch(() => null);
  return Array.isArray(stored)
    ? stored.filter((v): v is string => typeof v === 'string').slice(-SCENARIO_HISTORY_LIMIT)
    : [];
}

/**
 * Makes this the current scenario and adds it to the history, invented or
 * written by the learner alike, so neither comes back as a "new" one later.
 * Returns the history as it now stands.
 */
export async function adoptScenario(scenario: string, history: readonly string[]): Promise<string[]> {
  const next = [...history.filter((v) => v !== scenario), scenario].slice(-SCENARIO_HISTORY_LIMIT);
  await Promise.all([
    setSetting(SCENARIO_SETTING_KEY, scenario),
    setSetting(HISTORY_SETTING_KEY, next),
  ]).catch(() => undefined);
  return next;
}

/** Step one: a new life situation to practise in, away from recent ones. */
export async function inventScenario(
  history: readonly string[],
  config: AppConfig,
  random: () => number = Math.random,
): Promise<string> {
  const response = await generateScenario(
    { avoid: history, seed: Math.floor(random() * 1_000_000) },
    config.models.translation,
    await requireKey(),
    config.generation.maxValidationRetries,
  );
  return response.scenario.trim();
}

/**
 * Step two: a batch of things the learner would say in the scenario, none
 * repeating the sentences already given in it.
 */
export async function sentencesForScenario(
  level: CefrLevel,
  scenario: string,
  given: readonly string[],
  config: AppConfig,
): Promise<TranslationExercise[]> {
  const response = await generateTranslationSentences(
    { scenario, level, levelBrief: LEVEL_BRIEF[level], count: SENTENCES_PER_BATCH, avoid: given },
    config.models.translation,
    await requireKey(),
    config.generation.maxValidationRetries,
  );
  const seen = new Set(given.map((s) => s.trim().toLowerCase()));
  return response.sentences
    .map((s) => ({ english: s.english.trim(), reference: s.arabic.trim() }))
    .filter((s) => !seen.has(s.english.toLowerCase()));
}

/** Marks one translation. Rejects when the call fails; nothing is stored either way. */
export async function gradeTranslationAnswer(
  level: CefrLevel,
  exercise: TranslationExercise,
  answer: string,
  config: AppConfig,
): Promise<TranslationVerdict> {
  const response = await gradeTranslation(
    {
      level,
      english: exercise.english,
      reference: exercise.reference,
      answer: answer.trim(),
      feedbackLanguage: feedbackLanguage(level),
    },
    config.models.translation,
    await requireKey(),
    config.generation.maxValidationRetries,
  );
  return {
    pass: response.pass,
    feedback: response.feedback.trim(),
    corrected: response.corrected.trim(),
  };
}
