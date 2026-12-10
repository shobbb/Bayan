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
import { generateSpeakingCards, gradeTranslation } from '@/services/llm/generate';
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

const RECENT_SETTING_KEY = 'speakingRecent';

/** How much history each new batch is told to avoid. */
export const RECENT_LIMIT = 40;

/** What was shown lately, kept between visits so a new session does not start over. */
export interface SpeakingRecent {
  sentences: string[];
  scenarios: string[];
}

export async function loadSpeakingRecent(): Promise<SpeakingRecent> {
  const stored = await getSetting<SpeakingRecent>(RECENT_SETTING_KEY).catch(() => null);
  const list = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string').slice(-RECENT_LIMIT)
      : [];
  return { sentences: list(stored?.sentences), scenarios: list(stored?.scenarios) };
}

/** Adds one shown card to the history and stores it. Returns the new history. */
export async function rememberShown(
  recent: SpeakingRecent,
  card: TranslationExercise,
): Promise<SpeakingRecent> {
  const push = (list: string[], item: string) =>
    [...list.filter((v) => v !== item), item].slice(-RECENT_LIMIT);
  const next = {
    sentences: push(recent.sentences, card.english),
    scenarios: push(recent.scenarios, card.scenario),
  };
  await setSetting(RECENT_SETTING_KEY, next).catch(() => undefined);
  return next;
}

function toCards(cards: { scenario: string; english: string; arabic: string }[]): TranslationExercise[] {
  return cards.map((c) => ({
    scenario: c.scenario.trim(),
    english: c.english.trim(),
    reference: c.arabic.trim(),
  }));
}

/**
 * Cards in situations the model invents, each its own, steered away from
 * everything recent. A count of one is what a card's ↻ asks for.
 */
export async function nextSpeakingCards(
  level: CefrLevel,
  recent: SpeakingRecent,
  config: AppConfig,
  count: number = SENTENCES_PER_BATCH,
  random: () => number = Math.random,
): Promise<TranslationExercise[]> {
  const response = await generateSpeakingCards(
    {
      level,
      levelBrief: LEVEL_BRIEF[level],
      count,
      avoid: recent.sentences,
      avoidScenarios: recent.scenarios,
      seed: Math.floor(random() * 1_000_000),
    },
    config.models.translation,
    await requireKey(),
    config.generation.maxValidationRetries,
  );
  const seen = new Set(recent.sentences.map((s) => s.trim().toLowerCase()));
  return toCards(response.cards).filter((c) => !seen.has(c.english.toLowerCase()));
}

/** A card for a situation the learner wrote, used as given. */
export async function cardForScenario(
  level: CefrLevel,
  scenario: string,
  recent: SpeakingRecent,
  config: AppConfig,
): Promise<TranslationExercise> {
  const response = await generateSpeakingCards(
    { level, levelBrief: LEVEL_BRIEF[level], count: 1, avoid: recent.sentences, scenario: scenario.trim() },
    config.models.translation,
    await requireKey(),
    config.generation.maxValidationRetries,
  );
  const [card] = toCards(response.cards);
  if (!card) throw new Error('No sentence came back for that situation. Try again.');
  // The learner's own wording, whatever the model echoed.
  return { ...card, scenario: scenario.trim() };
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
