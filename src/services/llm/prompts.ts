/**
 * Prompt templates (§8, REQ-E9). Composed from parts — a base template, the
 * language profile's guidance, the round type's directives, and the word
 * list — never written as a monolith. Adding a round type injects its
 * directives here; it never requires branching or duplicating this
 * function.
 */
import type { GlossLanguage } from '@/domain/glossLanguage';

const BASE_ROUND_INSTRUCTIONS = `You are generating a short reading passage for a language learner.

Write a coherent piece on the topic first, then work the requested vocabulary in naturally; never assemble text outward from a word list.

Full diacritics (tashkeel) are required on every word — vowelling quality is the most important property of your output.

Respond with strict JSON only, matching this shape exactly, with no prose before or after and no markdown code fence:
{
  "titleAr": string,
  "titleEn": string,
  "paragraphs": string[]
}

"titleAr" and every paragraph are fully vowelled Arabic. "titleEn" is a short English title, used only to list the passage. Write the passage only: no glosses, translations or word lists — the app defines the words itself.`;

export interface RoundPromptParams {
  topic: string;
  format: string;
  targetWords: string[];
  excludeTopics: string[];
  /** Round-type-specific instructions, injected by the caller — never hardcoded here. */
  directives: string[];
  /** LanguageProfile.promptGuidance for the active track. */
  languageGuidance: string;
  minWords: number;
  maxWords: number;
}

export function buildRoundGenerationPrompt(params: RoundPromptParams): string {
  const sections = [
    BASE_ROUND_INSTRUCTIONS,
    params.languageGuidance,
    ...params.directives,
    `Topic: ${params.topic}`,
    `Format: ${params.format}`,
    params.targetWords.length > 0
      ? `Work these words in naturally: ${params.targetWords.join(', ')}`
      : 'No specific target words are required for this round.',
    params.excludeTopics.length > 0
      ? `Do not write about: ${params.excludeTopics.join(', ')}.`
      : '',
    `Length: ${params.minWords}-${params.maxWords} words.`,
  ];
  return sections.filter((section) => section.trim().length > 0).join('\n\n');
}

const BASE_SENTENCE_INSTRUCTIONS = `You are writing example sentences for vocabulary cards.

For each supplied word, write ONE short Arabic sentence that uses it. Every sentence must:
- contain the supplied word,
- be fully diacritized (tashkeel on every word),
- stay within simple, already-common vocabulary wherever possible, so the sentence illuminates the target word rather than introducing new difficulty,
- be natural Arabic, not a definition or a translation exercise.

Respond with strict JSON only, no prose before or after and no markdown code fence:
{ "sentences": [ { "word": string, "sentence": string } ] }

Echo each word back exactly as supplied so the sentences can be matched to it.`;

export interface SentencePromptParams {
  /** Vowelled surface forms to illustrate. */
  words: string[];
  /** LanguageProfile.promptGuidance for the active track. */
  languageGuidance: string;
}

export function buildSentenceGenerationPrompt(params: SentencePromptParams): string {
  return [
    BASE_SENTENCE_INSTRUCTIONS,
    params.languageGuidance,
    `Words:\n${params.words.map((word) => `- ${word}`).join('\n')}`,
  ].join('\n\n');
}


const BASE_GLOSS_INSTRUCTIONS = `You are glossing Arabic words for a language learner's vocabulary tracker.

For each supplied word, give a short English gloss. Every gloss must:
- be 1-3 words, the way a dictionary or an interlinear gloss would put it,
- translate the word AS GIVEN, keeping its inflection: a plural stays plural, a past-tense verb stays past tense, a word carrying a prefixed conjunction keeps it ("and the house"),
- be the reading most likely in ordinary Modern Standard Arabic prose, when the word is ambiguous out of context.

Also give, where it applies:
- "forms": the word's principal parts, e.g. "كَتَبَ / يَكْتُبُ / كِتَابَة" for a verb or "جَانِب / جَوَانِب" for a noun. Use null for particles, pronouns and proper nouns.
- "partOfSpeech": one of verb, noun, adjective, particle, phrase. Use null if none fits.

A proper noun is glossed as itself in English ("Qatar", "Al Jazeera").

Respond with strict JSON only, no prose before or after and no markdown code fence:
{ "glosses": [ { "word": string, "gloss": string, "forms": string | null, "partOfSpeech": string | null } ] }

Echo each word back exactly as supplied so the glosses can be matched to it.`;

/**
 * The Arabic-only variant (§13).
 *
 * Not a translation of the English instructions. A one-to-three-word English
 * gloss is a *translation*; the Arabic equivalent of that is a synonym, which
 * is either a word the learner also does not know or the same word again. What
 * works monolingually is a short definition in plainer words than the headword
 * — which is why this asks for a phrase rather than a word, and why it names a
 * vocabulary ceiling instead of a length in words.
 */
const ARABIC_GLOSS_INSTRUCTIONS = `You are defining Arabic words in Arabic, for a learner who is past translating.

Some entries are multi-word expressions rather than single words. Define the expression as a whole — what it means in use, not what its words mean separately.

For each supplied entry, write a short definition IN SIMPLE ARABIC — في كلامٍ بسيطٍ وقصيرٍ. Every definition must:
- be a short phrase, typically 2-6 words — a definition, not a one-word synonym,
- use only common, high-frequency Arabic that a learner would meet early; never explain a word with one that is rarer than it,
- never use the headword itself, or another form of its root, inside the definition,
- define the word AS GIVEN, keeping its inflection: a plural is defined as a plural, a past-tense verb as a past action,
- be fully vowelled (tashkeel on every letter), like the rest of the app's Arabic,
- contain NO English at all — not a word, not a gloss in brackets.

Where an entry is followed by "— in:" and a sentence, that is the sentence it was met in. Use it to settle which sense is meant, and which reading an unvowelled form takes. Define the entry itself, never the sentence.

A proper noun is defined by what it is: "دَوْلَةٌ فِي الخَلِيجِ العَرَبِيِّ" for قطر, not the name again. Its sentence is usually what tells you which kind of thing it is — a town, a person, a company.

Also give, where it applies:
- "forms": the word's principal parts, e.g. "كَتَبَ / يَكْتُبُ / كِتَابَة" for a verb or "جَانِب / جَوَانِب" for a noun. Use null for particles, pronouns and proper nouns.
- "partOfSpeech": one of verb, noun, adjective, particle, phrase. Use null if none fits.

Respond with strict JSON only, no prose before or after and no markdown code fence:
{ "glosses": [ { "word": string, "gloss": string, "forms": string | null, "partOfSpeech": string | null } ] }

Echo each word back exactly as supplied so the definitions can be matched to it.`;

/**
 * The Arabic instructions rewritten for a small on-device model (§13).
 *
 * Not a summary of the full version — a different brief. The hosted prompt
 * stacks six simultaneous constraints and asks for a batch; a ~3B model given
 * that produced looped output, markdown fences, Arabic commas where JSON
 * structure belonged, and definitions unrelated to the word. Every one of those
 * is what a small model does when it is holding too much at once.
 *
 * So this asks for one word, states the two constraints that cannot be checked
 * any other way, shows the shape rather than describing it, and drops `forms`
 * and `partOfSpeech` entirely — both are optional downstream, and every field
 * asked for is another thing to get wrong.
 */
const ARABIC_GLOSS_INSTRUCTIONS_TERSE = `عَرِّف الكلمة العربية التالية بالعربية، كما وردت في الجملة، في كلامٍ بسيطٍ وقصيرٍ.

Rules:
- Answer in Arabic only. No English.
- Use the sentence to work out which meaning is intended.
- Define the word itself, not the sentence.
- Put full tashkeel on every letter.
- Do not use the word itself in your answer.
- 2 to 5 words.

Answer with JSON and nothing else, in exactly this shape:
{"glosses":[{"word":"<the word>","gloss":"<your definition>"}]}

Example:
{"glosses":[{"word":"مَدْرَسَة","gloss":"مَكَانٌ يَتَعَلَّمُ فِيهِ الأَوْلَادُ"}]}`;

export interface GlossPromptParams {
  /** Surface forms to gloss, exactly as they appear in the text. */
  words: string[];
  /**
   * The sentence each word was met in, by surface form. Optional, and absent
   * for a word with no surrounding text.
   *
   * Sent because a bare word is a recall question and a word in its sentence is
   * a reading question, and a small model is far better at the second. See
   * domain/articles/context.
   */
  contexts?: ReadonlyMap<string, string>;
  /** LanguageProfile.promptGuidance for the active track. */
  languageGuidance: string;
  /** Which language the definitions themselves are written in (§13). */
  glossLanguage?: GlossLanguage;
  /**
   * Whether a small on-device model is answering, which changes the brief
   * rather than trimming it. See ARABIC_GLOSS_INSTRUCTIONS_TERSE.
   */
  terse?: boolean;
}

export function buildGlossPrompt(params: GlossPromptParams): string {
  const arabic = params.glossLanguage === 'arabic';

  // The terse brief is self-contained: it carries its own example and says
  // nothing the small model has to hold in reserve. Appending the track's
  // register guidance and a bulleted list on top would put back exactly the
  // load it exists to remove.
  if (arabic && params.terse) {
    const word = params.words[0] ?? '';
    const sentence = params.contexts?.get(word);
    // The sentence leads, because it is what the word is to be read against.
    return sentence
      ? `${ARABIC_GLOSS_INSTRUCTIONS_TERSE}\n\nSentence: ${sentence}\nWord: ${word}`
      : `${ARABIC_GLOSS_INSTRUCTIONS_TERSE}\n\nWord: ${word}`;
  }

  // One line per word, carrying its sentence where there is one. Repeating a
  // shared sentence costs input tokens, which are the cheap ones, and keeping
  // each word beside its own context is what stops the model pairing them up
  // wrongly across a batch of thirty-five.
  const listed = params.words
    .map((word) => {
      const sentence = params.contexts?.get(word);
      return sentence ? `- ${word} — in: ${sentence}` : `- ${word}`;
    })
    .join('\n');

  return [
    arabic ? ARABIC_GLOSS_INSTRUCTIONS : BASE_GLOSS_INSTRUCTIONS,
    params.languageGuidance,
    `Words:\n${listed}`,
  ].join('\n\n');
}

const BASE_COMPREHENSION_INSTRUCTIONS = `You are writing reading-comprehension questions on a short Arabic article for a learner of Arabic.

Rules for every question:
- Write every question, option and answer in simple Modern Standard Arabic, fully vowelled. No English anywhere.
- Each question must be answerable from the article alone, not from general knowledge.
- Ask about what the article says — its facts, events, reasons and main idea — not about the meaning of single words.
- Order the questions as the article runs.

Multiple-choice questions:
- Give exactly four options. Exactly one is supported by the article; the other three are plausible to someone who skimmed it but are contradicted by, or absent from, the text.
- Keep the options similar in length and form, so the right one does not stand out.

Free-response questions:
- Ask something the reader answers in a sentence or two of their own words: why something happened, what someone wanted, what the article's main point is.
- Give "answer": a short model answer that the article supports, which a grader will use as a guide. It is not shown to the reader.

Respond with strict JSON only, matching this shape exactly, with no prose before or after and no markdown code fence:
{
  "questions": Array<
    | { "type": "multipleChoice", "question": string, "options": [string, string, string, string], "correctIndex": number }
    | { "type": "freeResponse", "question": string, "answer": string }
  >
}

"correctIndex" is the 0-based position of the right option in "options".`;

export interface ComprehensionPromptParams {
  titleAr: string;
  paragraphs: readonly string[];
  multipleChoiceCount: number;
  freeResponseCount: number;
}

export function buildComprehensionPrompt(params: ComprehensionPromptParams): string {
  return [
    BASE_COMPREHENSION_INSTRUCTIONS,
    `Write ${params.multipleChoiceCount} multiple-choice questions and ${params.freeResponseCount} free-response questions, mixed in article order.`,
    `Article title: ${params.titleAr}`,
    `Article:\n${params.paragraphs.join('\n\n')}`,
  ].join('\n\n');
}

/**
 * The learner's level, as the grader should picture them. Fixed for now: the
 * app has one learner. A Settings field is the obvious next step if that
 * changes.
 */
export const LEARNER_LEVEL = 'B1 (CEFR, intermediate)';

const BASE_GRADING_INSTRUCTIONS = `You are marking a learner's answer to a reading-comprehension question on a short Arabic article. The learner's Arabic is at ${LEARNER_LEVEL} level: they read well enough to follow the article, but write in simple sentences with limited vocabulary, and make grammar and spelling mistakes. Mark what a B1 learner can reasonably be expected to write.

Judge whether the answer shows the learner understood what the article says on this point.
- Judge meaning, not form. Ignore missing or wrong vowel marks, spelling slips, grammar mistakes, awkward word order and short answers, as long as the meaning comes through. Where the wording is muddled, read for what the learner is most plausibly trying to say before deciding it is unclear.
- The model answer is a guide to what the article supports, not the only acceptable wording or angle. An answer that makes the same point in other words passes.
- For a question about the article's idea, purpose or message, an answer may state what the article wants its reader to take away rather than retell the events; it passes if the article supports it, and does not need to summarise the story as well.
- An answer that is wrong, contradicts the article, misses the point the question asks about, or is too vague to show understanding does not pass.

"feedback" is one or two short sentences, fully vowelled, addressed to the learner, in Modern Standard Arabic simple enough for a B1 reader: common words, short sentences.
- If it passes, confirm briefly what they got right.
- If it does not pass, say what is wrong or missing and point them back to the part of the article that answers it, without giving the answer away. If the problem is that part of the answer cannot be understood, say which part.

Respond with strict JSON only, with no prose before or after and no markdown code fence:
{ "pass": boolean, "feedback": string }`;

export interface GradingPromptParams {
  titleAr: string;
  paragraphs: readonly string[];
  question: string;
  referenceAnswer: string;
  learnerAnswer: string;
}

export function buildGradingPrompt(params: GradingPromptParams): string {
  return [
    BASE_GRADING_INSTRUCTIONS,
    `Article title: ${params.titleAr}`,
    `Article:\n${params.paragraphs.join('\n\n')}`,
    `Question: ${params.question}`,
    `Model answer: ${params.referenceAnswer}`,
    `Learner's answer: ${params.learnerAnswer}`,
  ].join('\n\n');
}

const BASE_TRANSLATION_SENTENCES_INSTRUCTIONS = `You are writing English sentences for a learner of Arabic to translate into Modern Standard Arabic, as practice in producing Arabic.

Every sentence comes from a scenario: one short line naming a setting and a point of view — who is speaking or writing, where, and to whom. For example: "a fisherman in Oman radioing the harbour about a coming storm", "a grandmother writing a recipe card for her grandson", "a station announcer in Cairo reporting a delayed train", "a nurse on a night shift reassuring a patient's father".

Each sentence must:
- be the one natural English sentence that person would say or write in that scenario,
- be pitched at the learner's level, described below, in grammar and length — an unusual scenario still gets a sentence the level can handle,
- use the vocabulary that belongs to its scenario, not generic everyday words,
- translate naturally into Modern Standard Arabic (no wordplay, slang or culture-bound idioms that have no Arabic equivalent).

For each sentence, also give one good Modern Standard Arabic translation, fully vowelled (tashkeel on every word).

Respond with strict JSON only, with no prose before or after and no markdown code fence:
{ "sentences": [ { "scenario": string, "english": string, "arabic": string } ] }`;

const INVENT_SCENARIOS = `Invent the scenarios yourself, and make them as different as possible from each other and from the recent ones listed. Range across the whole breadth of life: trades and professions, cities, villages, deserts, seas and workplaces, countries and cultures across the Arab world and beyond, children to the elderly, history and the present day, ordinary days, problems, emergencies and celebrations, every kind of mood, and every kind of text — conversation, phone call, text message, sign, announcement, letter, diary, report, advertisement. Across the batch, do not reuse the same main verbs or nouns.`;

export interface TranslationSentencesPromptParams {
  /** CEFR level, e.g. "B1". */
  level: string;
  /** What that level means for the sentences to write. */
  levelBrief: string;
  count: number;
  /** Recent sentences, so a new batch does not repeat them. */
  avoid: readonly string[];
  /** Recent scenarios, so invented ones move somewhere new. */
  avoidScenarios?: readonly string[];
  /**
   * Scenarios the learner chose, one sentence each, in order. Absent: the
   * model invents them.
   */
  scenarios?: readonly string[];
  /**
   * A number that changes every call. The models take no temperature, and an
   * identical prompt invites the same answer; this makes no two alike.
   */
  seed?: number;
}

export function buildTranslationSentencesPrompt(params: TranslationSentencesPromptParams): string {
  const given = params.scenarios && params.scenarios.length > 0;
  return [
    BASE_TRANSLATION_SENTENCES_INSTRUCTIONS,
    `Learner level: ${params.level} (CEFR) — ${params.levelBrief}.`,
    given
      ? `Write one sentence for each of these scenarios, in this order, and return each scenario exactly as given:\n${params.scenarios!.map((s) => `- ${s}`).join('\n')}`
      : `${INVENT_SCENARIOS}\n\nWrite ${params.count} sentences, one per scenario.`,
    !given && params.avoidScenarios && params.avoidScenarios.length > 0
      ? `Recent scenarios — go somewhere else entirely:\n${params.avoidScenarios.map((s) => `- ${s}`).join('\n')}`
      : '',
    params.avoid.length > 0
      ? `Do not repeat or closely paraphrase any of these recent sentences:\n${params.avoid.map((s) => `- ${s}`).join('\n')}`
      : '',
    !given && params.seed !== undefined ? `Variety seed: ${params.seed}. Let it push your choices somewhere unexpected.` : '',
  ]
    .filter((section) => section.trim().length > 0)
    .join('\n\n');
}

const BASE_TRANSLATION_GRADING_INSTRUCTIONS = `You are marking a learner's translation of an English sentence into Modern Standard Arabic.

Judge whether the learner's Arabic conveys the English sentence's meaning, correctly and grammatically.
- Any correct translation passes, in whatever wording or word order Arabic allows. The model translation is a guide, not the only right answer.
- Ignore missing or partial vowel marks (tashkeel), hamza written on the wrong seat or left out, and small spelling slips that do not turn the word into a different one.
- Do not pass it if meaning is missing, added or changed, or if it has grammar mistakes a reader would notice: agreement, verb forms, word choice, and case or number endings where they are written in letters (the dual, sound plurals, the five nouns).
- Hold it to what a learner at the stated level should get right: at A1 and A2, simple or slightly stiff phrasing that is correct passes; from B2 up, expect phrasing that reads naturally.
- It should be Modern Standard Arabic. An answer in a spoken dialect does not pass; say so plainly.

"corrected" is the learner's own translation with its mistakes fixed, changing as little as possible, fully vowelled. If it had no mistakes, it is their translation, vowelled.

Respond with strict JSON only, with no prose before or after and no markdown code fence:
{ "pass": boolean, "feedback": string, "corrected": string }`;

export interface TranslationGradingPromptParams {
  level: string;
  english: string;
  reference: string;
  answer: string;
  /** The language the learner can read their feedback in. */
  feedbackLanguage: 'english' | 'arabic';
}

export function buildTranslationGradingPrompt(params: TranslationGradingPromptParams): string {
  const feedback =
    params.feedbackLanguage === 'english'
      ? '"feedback" is ONE short sentence in plain English, at most about fifteen words, addressed to the learner: if it passes, a brief confirmation; if not, the single most important mistake and its fix. Do not list every mistake — "corrected" shows them all.'
      : '"feedback" is ONE short sentence in simple Modern Standard Arabic, fully vowelled, at most about twelve words, addressed to the learner in words they can follow: if it passes, a brief confirmation; if not, the single most important mistake and its fix. Do not list every mistake — "corrected" shows them all.';
  return [
    BASE_TRANSLATION_GRADING_INSTRUCTIONS,
    feedback,
    `Learner level: ${params.level} (CEFR).`,
    `English sentence: ${params.english}`,
    `Model translation: ${params.reference}`,
    `Learner's translation: ${params.answer}`,
  ].join('\n\n');
}
