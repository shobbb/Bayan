/**
 * zod schemas for LLM responses (REQ-5): malformed responses are an
 * expected condition, not an exception. Nothing downstream of validation
 * reaches the domain layer with an untyped shape. Schemas for other query
 * kinds (sentence/distractor generation) are added alongside the flows that
 * use them (build order steps 9+).
 */
import { z } from 'zod';

/**
 * A generated round: the passage alone. Its words are segmented and defined by
 * the app, as an article's are, rather than glossed one by one by the model —
 * writing a vowelled definition and forms for every word made the output about
 * twenty times the size of the passage, and the wait to match.
 */
export const llmRoundResponseSchema = z.object({
  titleAr: z.string().min(1),
  titleEn: z.string().min(1),
  paragraphs: z.array(z.string().min(1)).min(1),
});

export type LlmRoundResponse = z.infer<typeof llmRoundResponseSchema>;

/**
 * Batched example sentences for a card batch (§9). Keyed by the word each
 * sentence illustrates so a partial or reordered response still maps back
 * correctly — position would be a fragile join.
 */
export const llmSentenceSchema = z.object({
  word: z.string().min(1),
  sentence: z.string().min(1),
});

export const llmSentencesResponseSchema = z.object({
  sentences: z.array(llmSentenceSchema),
});

/**
 * Batched glosses for words met in reading (§ article source, REQ-A8). Keyed by
 * the echoed word for the same reason sentences are: a positional join would
 * silently mispair a reordered or partial response.
 */
export const llmGlossSchema = z.object({
  word: z.string().min(1),
  gloss: z.string().min(1),
  forms: z.string().nullable().optional(),
  partOfSpeech: z.enum(['verb', 'noun', 'adjective', 'particle', 'phrase']).nullable().optional(),
});

export const llmGlossesResponseSchema = z.object({
  glosses: z.array(llmGlossSchema),
});

export type LlmGloss = z.infer<typeof llmGlossSchema>;
export type LlmGlossesResponse = z.infer<typeof llmGlossesResponseSchema>;

export type LlmSentence = z.infer<typeof llmSentenceSchema>;
export type LlmSentencesResponse = z.infer<typeof llmSentencesResponseSchema>;

/**
 * Comprehension questions on one article: multiple choice and free response.
 *
 * Each multiple-choice question is checked on its own terms — four distinct
 * options and an answer that points at one of them — because one whose answer
 * index is out of range, or whose "wrong" option repeats the right one, cannot
 * be marked fairly. A free-response question carries the answer the text
 * supports, which the grader is given as a guide.
 */
export const llmMultipleChoiceQuestionSchema = z
  .object({
    type: z.literal('multipleChoice'),
    question: z.string().min(1),
    options: z.array(z.string().min(1)).length(4),
    correctIndex: z.number().int().min(0).max(3),
  })
  .refine((q) => new Set(q.options.map((o) => o.trim())).size === q.options.length, {
    message: 'options must be distinct',
    path: ['options'],
  });

export const llmFreeResponseQuestionSchema = z.object({
  type: z.literal('freeResponse'),
  question: z.string().min(1),
  answer: z.string().min(1),
});

export const llmComprehensionQuestionSchema = z.union([
  llmMultipleChoiceQuestionSchema,
  llmFreeResponseQuestionSchema,
]);

export const llmComprehensionResponseSchema = z.object({
  questions: z.array(llmComprehensionQuestionSchema).min(1),
});

export type LlmComprehensionResponse = z.infer<typeof llmComprehensionResponseSchema>;

/** The grader's verdict on one free answer. */
export const llmGradeResponseSchema = z.object({
  pass: z.boolean(),
  feedback: z.string().min(1),
});

export type LlmGradeResponse = z.infer<typeof llmGradeResponseSchema>;

/** Speaking cards: a life situation each, a sentence said in it, and its translation. */
export const llmSpeakingCardSchema = z
  .object({
    kind: z.enum(['sentence', 'dialogue', 'topic']),
    scenario: z.string().min(1),
    partner: z.string().min(1).optional(),
    dialogue: z
      .array(z.object({ speaker: z.enum(['you', 'them']), arabic: z.string().min(1) }))
      .optional(),
    passage: z.array(z.string().min(1)).optional(),
    english: z.string().min(1),
    arabic: z.string().min(1),
  })
  .refine(
    (card) =>
      card.kind !== 'topic' ||
      (card.passage !== undefined && card.passage.length >= 3 && card.passage.length <= 6),
    { message: 'A topic card needs 3 to 5 sentences of what was said so far' },
  )
  .refine(
    (card) =>
      card.kind !== 'dialogue' ||
      (card.partner !== undefined &&
        card.dialogue !== undefined &&
        card.dialogue.length >= 5 &&
        card.dialogue.length <= 9 &&
        card.dialogue.at(-1)?.speaker === 'them'),
    { message: 'A dialogue card needs a partner and 6 to 8 lines, the last one theirs' },
  );

export const llmSpeakingCardsSchema = z.object({ cards: z.array(llmSpeakingCardSchema).min(1) });
export type LlmSpeakingCardsResponse = z.infer<typeof llmSpeakingCardsSchema>;

/** The cards schema, held to the kinds asked for, in order, so a mismatch is retried. */
export function speakingCardsSchemaFor(kinds: readonly ('sentence' | 'dialogue' | 'topic')[]) {
  return llmSpeakingCardsSchema.refine(
    (response) =>
      response.cards.length === kinds.length &&
      response.cards.every((card, i) => card.kind === kinds[i]),
    { message: `Expected cards of these kinds, in order: ${kinds.join(', ')}` },
  );
}

/** The verdict on one translation, with the learner's own sentence corrected. */
export const llmTranslationGradeSchema = z.object({
  pass: z.boolean(),
  feedback: z.string().min(1),
  corrected: z.string().min(1),
});
export type LlmTranslationGradeResponse = z.infer<typeof llmTranslationGradeSchema>;
