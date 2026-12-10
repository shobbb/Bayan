import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_CONFIG } from '@/config';
import { buildSpeakingCardsPrompt, buildTranslationGradingPrompt } from '@/services/llm/prompts';
import { llmSpeakingCardsSchema, llmTranslationGradeSchema } from '@/services/llm/schemas';
import { feedbackLanguage, isCefrLevel, LEVEL_BRIEF, nearlySame } from '@/domain/speaking/types';

const settings = vi.hoisted(() => new Map<string, unknown>());
const llm = vi.hoisted(() => ({ cards: vi.fn(), grade: vi.fn() }));

vi.mock('@/data/settingsRepository', () => ({
  getSetting: vi.fn(async (key: string) => settings.get(key) ?? null),
  setSetting: vi.fn(async (key: string, value: unknown) => void settings.set(key, value)),
}));
vi.mock('@/services/platform/storage', () => ({ getApiKey: vi.fn(async () => 'sk-test') }));
vi.mock('@/services/llm/generate', () => ({
  generateSpeakingCards: llm.cards,
  gradeTranslation: llm.grade,
}));

const service = await import('./speakingService');

beforeEach(() => {
  settings.clear();
  llm.cards.mockReset();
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

describe('nextSpeakingCards', () => {
  it('asks for a batch of cards, each its own situation, away from everything recent', async () => {
    llm.cards.mockResolvedValue({
      cards: [
        { scenario: ' Your first day at a new job. ', english: ' Where do you keep the coffee? ', arabic: 'أَيْنَ تَضَعُونَ الْقَهْوَةَ؟' },
        { scenario: 'Meeting a neighbour', english: 'Nice to meet you.', arabic: 'تَشَرَّفْتُ بِمَعْرِفَتِكَ.' },
      ],
    });
    const recent = { sentences: ['Nice to meet you.'], scenarios: ['Visiting your grandparents for Eid'] };

    const cards = await service.nextSpeakingCards('A2', recent, DEFAULT_APP_CONFIG, 5, () => 0.25);

    expect(llm.cards.mock.calls[0]?.[0]).toEqual({
      level: 'A2',
      levelBrief: LEVEL_BRIEF.A2,
      count: 5,
      avoid: ['Nice to meet you.'],
      avoidScenarios: ['Visiting your grandparents for Eid'],
      seed: 250000,
    });
    expect(llm.cards.mock.calls[0]?.[1]).toBe(DEFAULT_APP_CONFIG.models.translation);
    // Trimmed, and a sentence the model repeated anyway is dropped.
    expect(cards).toEqual([
      { scenario: 'Your first day at a new job.', english: 'Where do you keep the coffee?', reference: 'أَيْنَ تَضَعُونَ الْقَهْوَةَ؟' },
    ]);
  });

  it('asks for one card when a single card is replaced', async () => {
    llm.cards.mockResolvedValue({ cards: [{ scenario: 's', english: 'e', arabic: 'ع' }] });
    await service.nextSpeakingCards('B1', { sentences: [], scenarios: [] }, DEFAULT_APP_CONFIG, 1);
    expect(llm.cards.mock.calls[0]?.[0]).toMatchObject({ count: 1 });
  });
});

describe('cardForScenario', () => {
  it('sends the learner’s situation and keeps their wording', async () => {
    llm.cards.mockResolvedValue({
      cards: [{ scenario: 'At the dentist, nervous', english: 'Will it hurt?', arabic: 'هَلْ سَيُؤْلِمُ؟' }],
    });

    const card = await service.cardForScenario(
      'B1',
      '  at the dentist, nervous  ',
      { sentences: ['x'], scenarios: [] },
      DEFAULT_APP_CONFIG,
    );

    expect(llm.cards.mock.calls[0]?.[0]).toEqual({
      level: 'B1',
      levelBrief: LEVEL_BRIEF.B1,
      count: 1,
      avoid: ['x'],
      scenario: 'at the dentist, nervous',
    });
    expect(card).toEqual({ scenario: 'at the dentist, nervous', english: 'Will it hurt?', reference: 'هَلْ سَيُؤْلِمُ؟' });
  });
});

describe('what was shown', () => {
  // Kept between visits, so a new session does not start over.
  it('remembers shown sentences and situations, newest last, without repeats', async () => {
    expect(await service.loadSpeakingRecent()).toEqual({ sentences: [], scenarios: [] });

    let recent = await service.rememberShown({ sentences: [], scenarios: [] }, { scenario: 'a', english: '1', reference: '' });
    recent = await service.rememberShown(recent, { scenario: 'b', english: '2', reference: '' });
    recent = await service.rememberShown(recent, { scenario: 'a', english: '3', reference: '' });

    expect(recent).toEqual({ sentences: ['1', '2', '3'], scenarios: ['b', 'a'] });
    expect(await service.loadSpeakingRecent()).toEqual(recent);
  });

  it('keeps only the most recent', async () => {
    let recent = { sentences: [] as string[], scenarios: [] as string[] };
    for (let i = 0; i < service.RECENT_LIMIT + 5; i++) {
      recent = await service.rememberShown(recent, { scenario: `s${i}`, english: `e${i}`, reference: '' });
    }
    expect(recent.sentences).toHaveLength(service.RECENT_LIMIT);
    expect(recent.scenarios.at(-1)).toBe(`s${service.RECENT_LIMIT + 4}`);
  });
});

describe('gradeTranslationAnswer', () => {
  it('sends the sentence, the model translation and the answer, with feedback in the level’s language', async () => {
    llm.grade.mockResolvedValue({ pass: false, feedback: 'نَقْصٌ', corrected: 'أَشْرَبُ الشَّايَ.' });

    const verdict = await service.gradeTranslationAnswer(
      'B1',
      { scenario: 'At a café', english: 'I drink tea.', reference: 'أَشْرَبُ الشَّايَ.' },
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
  it('asks for cards in different invented life situations, at the level', () => {
    const prompt = buildSpeakingCardsPrompt({
      level: 'B2',
      levelBrief: LEVEL_BRIEF.B2,
      count: 5,
      avoid: ['Nice to meet you.'],
      avoidScenarios: ['Visiting your grandparents for Eid'],
      seed: 42,
    });

    expect(prompt).toContain('Invent 5 situations, one card each');
    expect(prompt).toContain('written to the learner as "you"');
    expect(prompt).toContain('Learner level: B2 (CEFR)');
    expect(prompt).toContain(LEVEL_BRIEF.B2);
    expect(prompt).toContain('- Visiting your grandparents for Eid');
    expect(prompt).toContain('- Nice to meet you.');
    expect(prompt).toContain('Variety seed: 42');
    expect(prompt).toContain('fully vowelled');
  });

  it('writes one card for a situation the learner gave, as given', () => {
    const prompt = buildSpeakingCardsPrompt({
      level: 'A1',
      levelBrief: LEVEL_BRIEF.A1,
      count: 1,
      avoid: [],
      avoidScenarios: ['ignored'],
      scenario: ' At the dentist ',
      seed: 7,
    });

    expect(prompt).toContain('Write one card for this situation, and return it as the scenario exactly as given: At the dentist');
    expect(prompt).not.toContain('Invent');
    expect(prompt).not.toContain('- ignored');
    expect(prompt).not.toContain('Variety seed');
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
    expect(llmSpeakingCardsSchema.safeParse({ cards: [] }).success).toBe(false);
    expect(llmSpeakingCardsSchema.safeParse({ cards: [{ english: 'a', arabic: 'ب' }] }).success).toBe(false);
    expect(
      llmSpeakingCardsSchema.safeParse({ cards: [{ scenario: 's', english: 'a', arabic: 'ب' }] }).success,
    ).toBe(true);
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
