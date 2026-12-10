import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_CONFIG } from '@/config';
import { buildTranslationGradingPrompt, buildTranslationSentencesPrompt } from '@/services/llm/prompts';
import { llmTranslationGradeSchema, llmTranslationSentencesSchema } from '@/services/llm/schemas';
import { feedbackLanguage, isCefrLevel, LEVEL_BRIEF, nearlySame } from '@/domain/speaking/types';

const settings = vi.hoisted(() => new Map<string, unknown>());
const llm = vi.hoisted(() => ({ sentences: vi.fn(), grade: vi.fn() }));

vi.mock('@/data/settingsRepository', () => ({
  getSetting: vi.fn(async (key: string) => settings.get(key) ?? null),
  setSetting: vi.fn(async (key: string, value: unknown) => void settings.set(key, value)),
}));
vi.mock('@/services/platform/storage', () => ({ getApiKey: vi.fn(async () => 'sk-test') }));
vi.mock('@/services/llm/generate', () => ({
  generateTranslationSentences: llm.sentences,
  gradeTranslation: llm.grade,
}));

const service = await import('./speakingService');

beforeEach(() => {
  settings.clear();
  llm.sentences.mockReset();
  llm.grade.mockReset();
});

describe('the level', () => {
  it('starts at B1 and is remembered once chosen', async () => {
    expect(await service.loadSpeakingLevel()).toBe('B1');
    await service.saveSpeakingLevel('A2');
    expect(await service.loadSpeakingLevel()).toBe('A2');
  });

  it('ignores a stored value that is not a level', async () => {
    settings.set('speakingLevel', 'Z9');
    expect(await service.loadSpeakingLevel()).toBe('B1');
    expect(isCefrLevel('C2')).toBe(true);
    expect(isCefrLevel('c2')).toBe(false);
  });

  // Feedback the learner can read: an explanation of their own Arabic mistakes,
  // in Arabic, is beyond an A1 or A2 learner.
  it('marks in English at A1 and A2, in Arabic from B1 up', () => {
    expect(feedbackLanguage('A1')).toBe('english');
    expect(feedbackLanguage('A2')).toBe('english');
    expect(feedbackLanguage('B1')).toBe('arabic');
    expect(feedbackLanguage('C2')).toBe('arabic');
  });
});

describe('nextTranslationExercises', () => {
  it('asks for invented scenarios at the level, steering away from recent ones, with a fresh seed', async () => {
    llm.sentences.mockResolvedValue({
      sentences: [
        { scenario: ' a baker in Fez at dawn ', english: ' The first bread is ready. ', arabic: 'الْخُبْزُ الْأَوَّلُ جَاهِزٌ.' },
        { scenario: 'a pilot to passengers', english: 'We went to the market.', arabic: 'ذَهَبْنَا إِلَى السُّوقِ.' },
      ],
    });
    const recent = { sentences: ['We went to the market.'], scenarios: ['a shopper at a market'] };

    const batch = await service.nextTranslationExercises('A2', recent, DEFAULT_APP_CONFIG, () => 0.5);

    const [params, route] = llm.sentences.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(params).toMatchObject({
      level: 'A2',
      levelBrief: LEVEL_BRIEF.A2,
      count: 5,
      avoid: ['We went to the market.'],
      avoidScenarios: ['a shopper at a market'],
      seed: 500000,
    });
    expect(params.scenarios).toBeUndefined(); // the model invents them
    expect(route).toBe(DEFAULT_APP_CONFIG.models.translation);
    // Trimmed, and a sentence the model repeated anyway is dropped.
    expect(batch).toEqual([
      { scenario: 'a baker in Fez at dawn', english: 'The first bread is ready.', reference: 'الْخُبْزُ الْأَوَّلُ جَاهِزٌ.' },
    ]);
  });
});

describe('exerciseForScenario', () => {
  it('writes one sentence for the learner’s scenario, keeping their wording', async () => {
    llm.sentences.mockResolvedValue({
      sentences: [{ scenario: 'A tired nurse at night', english: 'Please rest now.', arabic: 'اِسْتَرِحْ الْآنَ.' }],
    });

    const exercise = await service.exerciseForScenario(
      'B1',
      ' a tired nurse at night ',
      { sentences: [], scenarios: [] },
      DEFAULT_APP_CONFIG,
    );

    expect(llm.sentences.mock.calls[0]?.[0]).toMatchObject({ count: 1, scenarios: ['a tired nurse at night'] });
    expect(exercise).toEqual({ scenario: 'a tired nurse at night', english: 'Please rest now.', reference: 'اِسْتَرِحْ الْآنَ.' });
  });
});

describe('the history', () => {
  // Kept between visits: forgetting it on leaving the tab is what made a new
  // session start over on the same few sentences.
  it('is stored as shown, newest last, without duplicates, and comes back next visit', async () => {
    let recent = await service.loadSpeakingRecent();
    expect(recent).toEqual({ sentences: [], scenarios: [] });

    recent = await service.rememberShown(recent, { scenario: 's1', english: 'e1', reference: 'r' });
    recent = await service.rememberShown(recent, { scenario: 's2', english: 'e2', reference: 'r' });
    recent = await service.rememberShown(recent, { scenario: 's1', english: 'e1', reference: 'r' });

    expect(recent).toEqual({ sentences: ['e2', 'e1'], scenarios: ['s2', 's1'] });
    expect(await service.loadSpeakingRecent()).toEqual(recent);
  });

  it('keeps only the most recent', async () => {
    let recent = await service.loadSpeakingRecent();
    for (let i = 0; i < service.RECENT_LIMIT + 5; i++) {
      recent = await service.rememberShown(recent, { scenario: `s${i}`, english: `e${i}`, reference: 'r' });
    }
    expect(recent.sentences).toHaveLength(service.RECENT_LIMIT);
    expect(recent.sentences.at(-1)).toBe(`e${service.RECENT_LIMIT + 4}`);
  });
});

describe('gradeTranslationAnswer', () => {
  it('sends the sentence, the model translation and the answer, with feedback in the level’s language', async () => {
    llm.grade.mockResolvedValue({ pass: false, feedback: 'نَقْصٌ', corrected: 'أَشْرَبُ الشَّايَ.' });

    const verdict = await service.gradeTranslationAnswer(
      'B1',
      { scenario: 'a café', english: 'I drink tea.', reference: 'أَشْرَبُ الشَّايَ.' },
      '  اشرب شاي  ',
      DEFAULT_APP_CONFIG,
    );

    expect(llm.grade.mock.calls[0]?.[0]).toEqual({
      level: 'B1',
      english: 'I drink tea.',
      reference: 'أَشْرَبُ الشَّايَ.',
      answer: 'اشرب شاي',
      feedbackLanguage: 'arabic',
    });
    expect(verdict).toEqual({ pass: false, feedback: 'نَقْصٌ', corrected: 'أَشْرَبُ الشَّايَ.' });
  });
});

describe('the translation prompts', () => {
  it('has the model invent varied scenarios at the level, away from recent ones', () => {
    const prompt = buildTranslationSentencesPrompt({
      level: 'B2',
      levelBrief: LEVEL_BRIEF.B2,
      count: 5,
      avoid: ['It rained.'],
      avoidScenarios: ['a farmer in the rain'],
      seed: 42,
    });

    expect(prompt).toContain('Learner level: B2 (CEFR)');
    expect(prompt).toContain(LEVEL_BRIEF.B2);
    expect(prompt).toContain('Invent the scenarios yourself');
    expect(prompt).toContain('Write 5 sentences, one per scenario.');
    expect(prompt).toContain('- a farmer in the rain');
    expect(prompt).toContain('- It rained.');
    expect(prompt).toContain('Variety seed: 42');
    expect(prompt).toContain('"scenario": string');
  });

  it('writes for the learner’s scenario as given, without inventing one', () => {
    const prompt = buildTranslationSentencesPrompt({
      level: 'A1',
      levelBrief: LEVEL_BRIEF.A1,
      count: 1,
      avoid: [],
      scenarios: ['a child at the zoo'],
    });

    expect(prompt).toContain('Write one sentence for each of these scenarios');
    expect(prompt).toContain('- a child at the zoo');
    expect(prompt).not.toContain('Invent the scenarios yourself');
  });

  it('marks meaning and grammar, not vowel marks, and asks for the learner’s sentence corrected', () => {
    const prompt = buildTranslationGradingPrompt({
      level: 'A1',
      english: 'I drink tea.',
      reference: 'أَشْرَبُ الشَّايَ.',
      answer: 'اشرب الشاي',
      feedbackLanguage: 'english',
    });

    expect(prompt).toContain('Ignore missing or partial vowel marks');
    expect(prompt).toContain('Any correct translation passes');
    expect(prompt).toContain('"corrected"');
    expect(prompt).toContain('plain English');
    expect(prompt).toContain("Learner's translation: اشرب الشاي");
  });

  it('validates what comes back', () => {
    expect(llmTranslationSentencesSchema.safeParse({ sentences: [] }).success).toBe(false);
    expect(
      llmTranslationSentencesSchema.safeParse({ sentences: [{ english: 'a', arabic: 'ب' }] }).success,
    ).toBe(false); // every sentence names its scenario
    expect(llmTranslationGradeSchema.safeParse({ pass: true, feedback: 'ok', corrected: '' }).success).toBe(false);
    expect(llmTranslationGradeSchema.safeParse({ pass: true, feedback: 'ok', corrected: 'جُمْلَةٌ' }).success).toBe(true);
  });
});

describe('nearlySame', () => {
  // From a real marking: the corrected sentence and the model translation
  // differed by one letter, vowelling and a full stop, and both were shown.
  it('treats a one-letter, differently vowelled copy as the same sentence', () => {
    expect(
      nearlySame(
        'سَأُسَافِرُ إِلَى مِصْرَ فِي الصَّيْفِ الْقَادِمِ لِأَنِّي أُرِيدُ أَنْ أَرَى الْأَهْرَام',
        'سَأُسَافِرُ إِلَى مِصْرَ فِي الصَّيْفِ الْقَادِمِ لِأَنَّنِي أُرِيدُ أَنْ أَرَى الْأَهْرَامَ.',
      ),
    ).toBe(true);
    expect(nearlySame('أُرِيدُ أَنْ أُسَافِرَ.', 'اريد ان اسافر')).toBe(true);
  });

  it('keeps a translation that says it another way', () => {
    expect(nearlySame('أُرِيدُ أَنْ أُسَافِرَ إِلَى مِصْرَ', 'أَوَدُّ السَّفَرَ إِلَى مِصْرَ')).toBe(false);
    expect(nearlySame('أُرِيدُ أَنْ أُسَافِرَ', 'أُرِيدُ أَنْ أَنَامَ')).toBe(false);
  });
});

describe('the marking prompt’s feedback', () => {
  it('asks for one short sentence, not a list of every mistake', () => {
    for (const language of ['english', 'arabic'] as const) {
      const prompt = buildTranslationGradingPrompt({ level: 'B1', english: 'x', reference: 'y', answer: 'z', feedbackLanguage: language });
      expect(prompt).toContain('"feedback" is ONE short sentence');
      expect(prompt).toContain('Do not list every mistake');
    }
  });
});
