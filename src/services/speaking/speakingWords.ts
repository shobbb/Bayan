/**
 * Tap-to-define for the Arabic on a Speaking card: the conversation, what was
 * said about a topic, and the sentences shown after marking.
 *
 * Each piece of Arabic is read through the article machinery — the same
 * tokenizer and the same lookups (pre-written definitions, the learner's own
 * words, earlier definitions) — so a word defined anywhere shows here at once,
 * with no call. A word with nothing yet is defined only when the reader asks,
 * one word at a time, in its sentence; that definition is kept for everywhere.
 */
import type { AppConfig } from '@/config';
import { sentenceAround } from '@/domain/articles/context';
import type { ResolvedSegment } from '@/domain/articles/segment';
import { glossLanguageFor } from '@/domain/glossLanguage';
import { passageArticle } from '@/domain/rounds/passage';
import { enrichWord, resegment } from '@/services/articles/enrichGlosses';

function speakingArticle(text: string) {
  return passageArticle('speaking', '', [text]);
}

/** The text as tappable segments, each with whatever definition is already known. */
export async function segmentSpeakingText(text: string, config: AppConfig): Promise<ResolvedSegment[]> {
  const language = glossLanguageFor(config.generation.arabicOnlyDefinitions);
  const { segments, titleOffset } = await resegment(speakingArticle(text), language);
  return segments.slice(titleOffset);
}

/**
 * Defines (or, with replace, redefines) the word at this index, in its
 * sentence. Resolves to the text's segments with the definition in place.
 */
export async function defineSpeakingWord(
  text: string,
  segments: readonly ResolvedSegment[],
  index: number,
  config: AppConfig,
  replace = false,
): Promise<ResolvedSegment[]> {
  const target = segments[index];
  if (!target || target.gloss === null) return [...segments];
  await enrichWord(speakingArticle(text), target.text, config, {
    replace,
    context: sentenceAround(segments, index),
  });
  return segmentSpeakingText(text, config);
}
