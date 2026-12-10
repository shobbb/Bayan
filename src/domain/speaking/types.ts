/**
 * Reverse translation: an English sentence in, the learner's Arabic out.
 *
 * Practice in producing Arabic, where everything else in the app is practice
 * in reading it. Pitched by the CEFR level the learner picks, not by their
 * tracked vocabulary: the sentences are written for a level, not drawn from
 * a word list.
 */
export const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;
export type CefrLevel = (typeof CEFR_LEVELS)[number];

export const DEFAULT_LEVEL: CefrLevel = 'B1';

export function isCefrLevel(value: unknown): value is CefrLevel {
  return typeof value === 'string' && (CEFR_LEVELS as readonly string[]).includes(value);
}

/** What the model is told each level means: the shape of the English to write. */
export const LEVEL_BRIEF: Record<CefrLevel, string> = {
  A1: 'very short sentences in the present tense, using basic everyday words (family, food, numbers, places, daily routine)',
  A2: 'short everyday sentences using the past and future as well as the present, with simple connectors such as "and", "but" and "because"',
  B1: 'sentences joining two ideas (because, when, although, if), about plans, opinions, experiences and familiar topics, with a range of tenses',
  B2: 'longer sentences with relative clauses, conditionals and the passive, on society, work, travel and the news',
  C1: 'complex sentences on abstract or specialised topics, with nuance and a formal register',
  C2: 'sophisticated, dense sentences of the kind found in formal writing or commentary, with precise and less common vocabulary',
};

/** One sentence to translate, with a good translation kept back as a guide. */
export interface TranslationExercise {
  english: string;
  /** Fully vowelled. Shown after marking, never before. */
  reference: string;
}

export interface TranslationVerdict {
  pass: boolean;
  feedback: string;
  /** The learner's own Arabic with its mistakes fixed, vowelled. */
  corrected: string;
}

/**
 * Feedback the learner can read: English while their Arabic is too limited to
 * follow an explanation of their own mistakes, simple Arabic from B1 up.
 */
export function feedbackLanguage(level: CefrLevel): 'english' | 'arabic' {
  return level === 'A1' || level === 'A2' ? 'english' : 'arabic';
}
