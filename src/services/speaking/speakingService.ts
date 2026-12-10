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
import { generateTranslationSentences, gradeTranslation } from '@/services/llm/generate';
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

/** A batch of sentences to translate, none repeating the recent ones passed in. */
export async function nextTranslationExercises(
  level: CefrLevel,
  recent: readonly string[],
  config: AppConfig,
): Promise<TranslationExercise[]> {
  const response = await generateTranslationSentences(
    { level, levelBrief: LEVEL_BRIEF[level], count: SENTENCES_PER_BATCH, avoid: recent },
    config.models.translation,
    await requireKey(),
    config.generation.maxValidationRetries,
  );
  const seen = new Set(recent.map((s) => s.trim().toLowerCase()));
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
