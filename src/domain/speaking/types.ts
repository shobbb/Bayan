/**
 * Reverse translation: an English sentence in, the learner's Arabic out.
 *
 * Practice in producing Arabic, where everything else in the app is practice
 * in reading it. Pitched by the CEFR level the learner picks, not by their
 * tracked vocabulary: the sentences are written for a level, not drawn from
 * a word list.
 */
import { levenshtein } from '@/domain/drills/levenshtein';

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
/**
 * A card is a sentence said in a situation, a reply in a conversation, or the
 * next sentence of what you are saying about a topic.
 */
export type SpeakingCardKind = 'sentence' | 'dialogue' | 'topic';

export const SPEAKING_CARD_KINDS: readonly SpeakingCardKind[] = ['sentence', 'dialogue', 'topic'];

/** The kind of each card in a batch, drawn independently, each kind equally likely. */
export function pickCardKinds(count: number, random: () => number = Math.random): SpeakingCardKind[] {
  const n = SPEAKING_CARD_KINDS.length;
  return Array.from({ length: count }, () => SPEAKING_CARD_KINDS[Math.min(n - 1, Math.floor(random() * n))]!);
}

export interface DialogueLine {
  speaker: 'you' | 'them';
  /** Fully vowelled. */
  arabic: string;
}

/** The conversation so far, in Arabic, which the learner's sentence replies to. Not editable. */
export interface Dialogue {
  /** Who the learner is talking to: a name or a role, in Arabic. */
  partner: string;
  /** The last line is always theirs. */
  lines: DialogueLine[];
}

export interface TranslationExercise {
  /** The life situation the sentence is said in, shown above it and editable. */
  scenario: string;
  /** Present on a dialogue card: the sentence is the learner's next line in it. */
  dialogue?: Dialogue;
  /**
   * Present on a topic card: what the learner has said so far about the topic,
   * in Arabic, one sentence each. The sentence to translate comes next. Not editable.
   */
  passage?: string[];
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

/** Arabic reduced to its letters: no vowel marks, one alef, no punctuation. */
function bareArabic(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[^\u0621-\u064A\s]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

/** Letters that may differ, as a share of the longer sentence, for two to count as one. */
const NEARLY_SAME = 0.1;

/**
 * Whether two Arabic sentences are near enough the same to show only one —
 * vowelling, hamza seats and punctuation aside, at most a tenth of the letters
 * differ. A corrected sentence and the model translation often differ by one
 * letter (لِأَنِّي, لِأَنَّنِي), and showing both reads as the same text twice.
 */
export function nearlySame(a: string, b: string): boolean {
  const x = bareArabic(a);
  const y = bareArabic(b);
  const longest = Math.max(x.length, y.length);
  if (longest === 0) return true;
  return levenshtein(x, y) / longest <= NEARLY_SAME;
}
