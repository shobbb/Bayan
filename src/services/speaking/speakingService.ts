/**
 * Reverse translation (Speaking): English sentences at a chosen level, some
 * on their own in a situation, some as the reply in an Arabic conversation,
 * and some as the next thing said about a topic,
 * and the marking of the learner's Arabic translations.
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
  pickCardKinds,
  type CefrLevel,
  type SpeakingCardKind,
  type TranslationExercise,
  type TranslationVerdict,
} from '@/domain/speaking/types';
import { getSetting, setSetting } from '@/data/settingsRepository';
import { generateSpeakingCards, gradeTranslation } from '@/services/llm/generate';
import type { LlmSpeakingCardsResponse } from '@/services/llm/schemas';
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

const SESSION_SETTING_KEY = 'speakingSession';

/**
 * Where the learner is: the cards not yet done, the current one first, and
 * that card's answer and marking. Kept so that closing the app does not throw
 * away cards already paid for, or a marking already made.
 */
export interface SpeakingSession {
  level: CefrLevel;
  cards: TranslationExercise[];
  draft: string;
  verdict: TranslationVerdict | null;
  revealed: boolean;
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function isExercise(v: unknown): v is TranslationExercise {
  if (!isRecord(v) || !isString(v.scenario) || !isString(v.english) || !isString(v.reference)) return false;
  if (v.passage !== undefined && !(Array.isArray(v.passage) && v.passage.every(isString))) return false;
  if (v.dialogue !== undefined) {
    const d = v.dialogue;
    if (!isRecord(d) || !isString(d.partner) || !Array.isArray(d.lines)) return false;
    const linesOk = d.lines.every(
      (line: unknown) =>
        isRecord(line) && (line.speaker === 'you' || line.speaker === 'them') && isString(line.arabic),
    );
    if (!linesOk) return false;
  }
  return true;
}

function isVerdict(v: unknown): v is TranslationVerdict {
  return isRecord(v) && typeof v.pass === 'boolean' && isString(v.feedback) && isString(v.corrected);
}

/** Reads one stored session, or null when it does not read as one. */
function readSession(stored: unknown): SpeakingSession | null {
  if (!isRecord(stored) || !isCefrLevel(stored.level) || !Array.isArray(stored.cards)) return null;
  const cards = stored.cards.filter(isExercise);
  if (cards.length === 0) return null;
  // The answer belongs to the first card; if that card did not survive, neither does it.
  const firstKept = cards[0] === stored.cards[0];
  return {
    level: stored.level,
    cards,
    draft: firstKept && isString(stored.draft) ? stored.draft : '',
    verdict: firstKept && isVerdict(stored.verdict) ? stored.verdict : null,
    revealed: firstKept && stored.revealed === true,
  };
}

/** One saved session per level, so moving between levels keeps each one's cards. */
const SESSIONS_SETTING_KEY = 'speakingSessions';

type StoredSessions = Partial<Record<CefrLevel, SpeakingSession>>;

async function readAllSessions(): Promise<StoredSessions> {
  const stored = await getSetting<unknown>(SESSIONS_SETTING_KEY).catch(() => null);
  const sessions: StoredSessions = {};
  if (isRecord(stored)) {
    for (const value of Object.values(stored)) {
      const session = readSession(value);
      if (session) sessions[session.level] = session;
    }
  }
  // The single session kept before there was one per level, carried over
  // where its level has none of its own.
  const single = readSession(await getSetting<unknown>(SESSION_SETTING_KEY).catch(() => null));
  if (single && !sessions[single.level]) sessions[single.level] = single;
  return sessions;
}

/** The saved session at this level, or null when there is none or it is not usable. */
export async function loadSpeakingSession(level: CefrLevel): Promise<SpeakingSession | null> {
  return (await readAllSessions())[level] ?? null;
}

// Saves run one after another: each rewrites the whole set, and two at once
// (a level's last keystroke and the next level's first save) could each drop
// the other's.
let saving: Promise<void> = Promise.resolve();

/** Stores the session under its level; an empty one clears that level only. */
export function saveSpeakingSession(session: SpeakingSession): Promise<void> {
  saving = saving.then(async () => {
    const sessions = await readAllSessions();
    if (session.cards.length > 0) sessions[session.level] = session;
    else delete sessions[session.level];
    await setSetting(SESSIONS_SETTING_KEY, sessions);
    await setSetting(SESSION_SETTING_KEY, null);
  }).catch(() => undefined);
  return saving;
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

function toCards(cards: LlmSpeakingCardsResponse['cards']): TranslationExercise[] {
  return cards.map((c) => ({
    scenario: c.scenario.trim(),
    ...(c.kind === 'dialogue' && c.partner && c.dialogue
      ? {
          dialogue: {
            partner: c.partner.trim(),
            lines: c.dialogue.map((line) => ({ speaker: line.speaker, arabic: line.arabic.trim() })),
          },
        }
      : {}),
    ...(c.kind === 'topic' && c.passage ? { passage: c.passage.map((line) => line.trim()) } : {}),
    english: c.english.trim(),
    reference: c.arabic.trim(),
  }));
}

/** The kind a card is, for replacing it with another of the same kind. */
export function cardKind(card: TranslationExercise): SpeakingCardKind {
  return card.dialogue ? 'dialogue' : card.passage ? 'topic' : 'sentence';
}

/**
 * Cards in situations the model invents, each its own, steered away from
 * everything recent. The kinds are drawn at random unless given; a single
 * kind is what a card's ↻ asks for.
 */
export async function nextSpeakingCards(
  level: CefrLevel,
  recent: SpeakingRecent,
  config: AppConfig,
  kinds?: readonly SpeakingCardKind[],
  random: () => number = Math.random,
): Promise<TranslationExercise[]> {
  const response = await generateSpeakingCards(
    {
      level,
      levelBrief: LEVEL_BRIEF[level],
      kinds: kinds ?? pickCardKinds(SENTENCES_PER_BATCH, random),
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

/** A card of the given kind for a situation the learner wrote, used as given. */
export async function cardForScenario(
  level: CefrLevel,
  scenario: string,
  kind: SpeakingCardKind,
  recent: SpeakingRecent,
  config: AppConfig,
): Promise<TranslationExercise> {
  const response = await generateSpeakingCards(
    { level, levelBrief: LEVEL_BRIEF[level], kinds: [kind], avoid: recent.sentences, scenario: scenario.trim() },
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
      ...(exercise.dialogue ? { dialogue: exercise.dialogue } : {}),
      ...(exercise.passage ? { passage: exercise.passage } : {}),
      feedbackLanguage: feedbackLanguage(level),
    },
    config.models.translationGrading,
    await requireKey(),
    config.generation.maxValidationRetries,
  );
  return {
    pass: response.pass,
    feedback: response.feedback.trim(),
    corrected: response.corrected.trim(),
  };
}
