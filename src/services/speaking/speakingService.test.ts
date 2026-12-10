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
  it('asks for a batch at the level, passing the recent sentences to avoid', async () => {
    llm.sentences.mockResolvedValue({
      sentences: [
        { english: ' I drink tea every morning. ', arabic: 'أَشْرَبُ الشَّايَ كُلَّ صَبَاحٍ.' },
        { english: 'We went to the market.', arabic: 'ذَهَبْنَا إِلَى السُّوقِ.' },
      ],
    });

    const batch = await service.nextTranslationExercises('A2', ['We went to the market.'], DEFAULT_APP_CONFIG);

    const [params, route] = llm.sentences.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(params).toMatchObject({ level: 'A2', levelBrief: LEVEL_BRIEF.A2, count: 5, avoid: ['We went to the market.'] });
    expect(route).toBe(DEFAULT_APP_CONFIG.models.translation);
    // Trimmed, and a sentence the model repeated anyway is dropped.
    expect(batch).toEqual([{ english: 'I drink tea every morning.', reference: 'أَشْرَبُ الشَّايَ كُلَّ صَبَاحٍ.' }]);
  });
});

describe('gradeTranslationAnswer', () => {
  it('sends the sentence, the model translation and the answer, with feedback in the level’s language', async () => {
    llm.grade.mockResolvedValue({ pass: false, feedback: 'نَقْصٌ', corrected: 'أَشْرَبُ الشَّايَ.' });

    const verdict = await service.gradeTranslationAnswer(
      'B1',
      { english: 'I drink tea.', reference: 'أَشْرَبُ الشَّايَ.' },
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
  it('pitches the sentences at the level and steers clear of recent ones', () => {
    const prompt = buildTranslationSentencesPrompt({ level: 'B2', levelBrief: LEVEL_BRIEF.B2, count: 5, avoid: ['It rained.'] });

    expect(prompt).toContain('Learner level: B2 (CEFR)');
    expect(prompt).toContain(LEVEL_BRIEF.B2);
    expect(prompt).toContain('Write 5 sentences.');
    expect(prompt).toContain('- It rained.');
    expect(prompt).toContain('fully vowelled');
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
