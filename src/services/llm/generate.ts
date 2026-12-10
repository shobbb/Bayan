/**
 * Generation orchestration: send a composed prompt, validate the response
 * with zod (REQ-5), retry once on validation failure, then surface a
 * user-facing error with the raw response attached for inspection (REQ-17).
 */
import { z } from 'zod';
import type { ModelRoute } from '@/config/models';
import { anthropicClient, type LlmClient } from './client';
import {
  llmComprehensionResponseSchema,
  llmGradeResponseSchema,
  llmGlossSchema,
  llmGlossesResponseSchema,
  llmRoundResponseSchema,
  llmSentencesResponseSchema,
  llmScenarioSchema,
  llmTranslationGradeSchema,
  llmTranslationSentencesSchema,
  type LlmComprehensionResponse,
  type LlmGradeResponse,
  type LlmGlossesResponse,
  type LlmRoundResponse,
  type LlmSentencesResponse,
  type LlmScenarioResponse,
  type LlmTranslationGradeResponse,
  type LlmTranslationSentencesResponse,
} from './schemas';
import { salvageEntries, normalizeStructuralPunctuation } from './salvage';
import {
  buildComprehensionPrompt,
  buildGradingPrompt,
  buildGlossPrompt,
  buildRoundGenerationPrompt,
  buildSentenceGenerationPrompt,
  buildScenarioPrompt,
  buildTranslationGradingPrompt,
  buildTranslationSentencesPrompt,
  type ComprehensionPromptParams,
  type GradingPromptParams,
  type GlossPromptParams,
  type RoundPromptParams,
  type SentencePromptParams,
  type ScenarioPromptParams,
  type TranslationGradingPromptParams,
  type TranslationSentencesPromptParams,
} from './prompts';

export class LlmValidationError extends Error {
  readonly rawResponse: string;
  readonly issues: z.ZodIssue[];
  /** The last attempt ran out of output budget, so rawResponse is cut off. */
  readonly truncated: boolean;

  constructor(message: string, rawResponse: string, issues: z.ZodIssue[], truncated = false) {
    super(message);
    this.name = 'LlmValidationError';
    this.rawResponse = rawResponse;
    this.issues = issues;
    this.truncated = truncated;
  }

  /**
   * Operator-facing detail for REQ-17 ("the raw response is available for
   * inspection"). Without this the raw text is attached to an error nobody
   * ever reads, and every distinct failure reads as the same one sentence.
   */
  describe(): string {
    const parts: string[] = [];
    if (this.truncated) {
      parts.push(
        'The response was cut off because it hit the model output limit ' +
          '(max_tokens). Raise maxTokens for this route, or lower the round ' +
          'word count.',
      );
    }
    if (this.issues.length > 0) {
      const listed = this.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
      parts.push(`Schema issues:\n${listed.join('\n')}`);
    } else if (!this.truncated) {
      parts.push('The response was not valid JSON.');
    }
    const tail = this.rawResponse.slice(-400);
    if (tail) parts.push(`Response ends:\n…${tail}`);
    return parts.join('\n\n');
  }
}

function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  try {
    return JSON.parse(candidate);
  } catch {
    // A small on-device model generating Arabic emits ، and ؛ as separators
    // where JSON wants ASCII; normalize them (outside strings) rather than
    // spending a whole retry to arrive at the same invalid punctuation.
    return JSON.parse(normalizeStructuralPunctuation(candidate));
  }
}

async function generateAndValidate<T>(
  client: LlmClient,
  route: ModelRoute,
  apiKey: string,
  prompt: string,
  schema: z.ZodType<T>,
  maxRetries: number,
): Promise<T> {
  let lastRaw = '';
  let lastIssues: z.ZodIssue[] = [];
  let lastTruncated = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const completion = await client.complete({
      model: route.model,
      maxTokens: route.maxTokens,
      effort: route.effort,
      prompt,
      apiKey,
    });
    lastRaw = completion.text;
    lastTruncated = completion.truncated;

    // A truncated response is a budget problem, not a compliance problem.
    // Retrying spends another full generation to arrive at the same cut-off,
    // so stop and say what actually went wrong.
    if (completion.truncated) break;

    let parsed: unknown;
    try {
      parsed = extractJson(completion.text);
    } catch {
      lastIssues = [];
      continue;
    }

    const result = schema.safeParse(parsed);
    if (result.success) return result.data;
    lastIssues = result.error.issues;
  }

  throw new LlmValidationError(
    lastTruncated
      ? 'LLM response was truncated at the output limit'
      : 'LLM response failed schema validation',
    lastRaw,
    lastIssues,
    lastTruncated,
  );
}

/** §8 generation flow, step 2: llm.generateRound(plan) -> validated { titleAr, titleEn, segments }. */
export async function generateRound(
  params: RoundPromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmRoundResponse> {
  const prompt = buildRoundGenerationPrompt(params);
  return generateAndValidate(client, route, apiKey, prompt, llmRoundResponseSchema, maxRetries);
}

/** §9: one batched call for all of a batch's example sentences. */
export async function generateSentences(
  params: SentencePromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmSentencesResponse> {
  const prompt = buildSentenceGenerationPrompt(params);
  return generateAndValidate(client, route, apiKey, prompt, llmSentencesResponseSchema, maxRetries);
}

/**
 * Batched glosses for words met in reading but never translated (REQ-A10).
 *
 * The one route that survives running out of output budget. Its response is a
 * list of independent answers, so the entries that arrived before the cut are
 * correct and already paid for; returning them makes a truncation a partial
 * fill rather than a lost call, and the words that did not arrive stay
 * untranslated, which is the state the next tap already handles.
 */
export async function generateGlosses(
  params: GlossPromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmGlossesResponse> {
  const prompt = buildGlossPrompt(params);
  try {
    return await generateAndValidate(
      client,
      route,
      apiKey,
      prompt,
      llmGlossesResponseSchema,
      maxRetries,
    );
  } catch (error) {
    // Salvaged on any validation failure, not only a declared truncation. A
    // provider that reports no stop reason — the on-device model does not —
    // cannot tell us it ran out of room, and a small model's JSON fails in the
    // same shape whether it was cut off or simply stopped following the format.
    // Either way the entries that closed are complete and worth keeping.
    if (!(error instanceof LlmValidationError)) throw error;

    const glosses = salvageEntries(error.rawResponse, (value) => {
      const parsed = llmGlossSchema.safeParse(value);
      return parsed.success ? parsed.data : null;
    });

    // Nothing usable came back, so the budget is too small to answer even one
    // word. That is the operator's problem to fix and the error says how.
    if (glosses.length === 0) throw error;

    return { glosses };
  }
}

/** Comprehension questions on one article, both kinds, in one call. */
export async function generateComprehension(
  params: ComprehensionPromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmComprehensionResponse> {
  const prompt = buildComprehensionPrompt(params);
  return generateAndValidate(
    client,
    route,
    apiKey,
    prompt,
    llmComprehensionResponseSchema,
    maxRetries,
  );
}

/** Marks one free answer against the article: pass, or feedback on what is missing. */
export async function gradeFreeResponse(
  params: GradingPromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmGradeResponse> {
  const prompt = buildGradingPrompt(params);
  return generateAndValidate(client, route, apiKey, prompt, llmGradeResponseSchema, maxRetries);
}

/** One invented life situation for Speaking. */
export async function generateScenario(
  params: ScenarioPromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmScenarioResponse> {
  const prompt = buildScenarioPrompt(params);
  return generateAndValidate(client, route, apiKey, prompt, llmScenarioSchema, maxRetries);
}

/** A batch of English sentences to translate, at one level, each with a model translation. */
export async function generateTranslationSentences(
  params: TranslationSentencesPromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmTranslationSentencesResponse> {
  const prompt = buildTranslationSentencesPrompt(params);
  return generateAndValidate(client, route, apiKey, prompt, llmTranslationSentencesSchema, maxRetries);
}

/** Marks one translation into Arabic: pass or not, feedback, and the learner's sentence corrected. */
export async function gradeTranslation(
  params: TranslationGradingPromptParams,
  route: ModelRoute,
  apiKey: string,
  maxRetries: number,
  client: LlmClient = anthropicClient,
): Promise<LlmTranslationGradeResponse> {
  const prompt = buildTranslationGradingPrompt(params);
  return generateAndValidate(client, route, apiKey, prompt, llmTranslationGradeSchema, maxRetries);
}
