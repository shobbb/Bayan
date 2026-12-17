import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_CONFIG } from '@/config';
import { buildSpeakingCardsPrompt, buildTranslationGradingPrompt } from '@/services/llm/prompts';
import { llmSpeakingCardsSchema, llmTranslationGradeSchema } from '@/services/llm/schemas';
import { feedbackLanguage, isCefrLevel, LEVEL_BRIEF, nearlySame, pickCardKinds } from '@/domain/speaking/types';
import { speakingCardsSchemaFor } from '@/services/llm/schemas';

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
        { kind: 'sentence', scenario: ' Your first day at a new job. ', english: ' Where do you keep the coffee? ', arabic: 'أَيْنَ تَضَعُونَ الْقَهْوَةَ؟' },
        { kind: 'sentence', scenario: 'Meeting a neighbour', english: 'Nice to meet you.', arabic: 'تَشَرَّفْتُ بِمَعْرِفَتِكَ.' },
      ],
    });
    const recent = { sentences: ['Nice to meet you.'], scenarios: ['Visiting your grandparents for Eid'] };

    const cards = await service.nextSpeakingCards('A2', recent, DEFAULT_APP_CONFIG, ['sentence', 'sentence'], () => 0.25);

    expect(llm.cards.mock.calls[0]?.[0]).toEqual({
      level: 'A2',
      levelBrief: LEVEL_BRIEF.A2,
      kinds: ['sentence', 'sentence'],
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

  it('draws a batch of five kinds at random when none are given', async () => {
    llm.cards.mockResolvedValue({ cards: [{ kind: 'sentence', scenario: 's', english: 'e', arabic: 'ع' }] });
    const rolls = [0.1, 0.9, 0.5, 0.39, 0.4, 0.5];
    await service.nextSpeakingCards('B1', { sentences: [], scenarios: [] }, DEFAULT_APP_CONFIG, undefined, () => rolls.shift()!);
    expect(llm.cards.mock.calls[0]?.[0]).toMatchObject({
      kinds: ['sentence', 'topic', 'dialogue', 'dialogue', 'dialogue'],
      seed: 500000,
    });
  });

  it('carries a dialogue card’s conversation through', async () => {
    llm.cards.mockResolvedValue({
      cards: [
        {
          kind: 'dialogue',
          scenario: 'Returning a jacket at a shop',
          partner: ' الْبَائِعُ ',
          dialogue: [
            { speaker: 'them', arabic: 'أَهْلًا، كَيْفَ أُسَاعِدُكَ؟ ' },
            { speaker: 'you', arabic: 'اِشْتَرَيْتُ هَذِهِ السُّتْرَةَ أَمْسِ.' },
          ],
          english: 'It is too small.',
          arabic: 'إِنَّهَا صَغِيرَةٌ جِدًّا.',
        },
      ],
    });
    const [card] = await service.nextSpeakingCards('B1', { sentences: [], scenarios: [] }, DEFAULT_APP_CONFIG, ['dialogue']);
    expect(card?.dialogue).toEqual({
      partner: 'الْبَائِعُ',
      lines: [
        { speaker: 'them', arabic: 'أَهْلًا، كَيْفَ أُسَاعِدُكَ؟' },
        { speaker: 'you', arabic: 'اِشْتَرَيْتُ هَذِهِ السُّتْرَةَ أَمْسِ.' },
      ],
    });
    expect(service.cardKind(card!)).toBe('dialogue');
  });

  it('draws each kind a third of the time', () => {
    expect(pickCardKinds(1, () => 0)).toEqual(['sentence']);
    expect(pickCardKinds(1, () => 0.34)).toEqual(['dialogue']);
    expect(pickCardKinds(1, () => 0.67)).toEqual(['topic']);
    expect(pickCardKinds(1, () => 0.9999)).toEqual(['topic']);
  });

  it('carries a topic card’s passage through', async () => {
    llm.cards.mockResolvedValue({
      cards: [
        {
          kind: 'topic',
          scenario: 'You are telling a friend why you started keeping bees',
          passage: [' بَدَأْتُ بِتَرْبِيَةِ النَّحْلِ. ', 'عِنْدِي خَلِيَّتَانِ.', 'الْعَسَلُ لَذِيذٌ.'],
          english: 'The queen lays eggs all summer.',
          arabic: 'تَضَعُ الْمَلِكَةُ الْبَيْضَ طَوَالَ الصَّيْفِ.',
        },
      ],
    });
    const [card] = await service.nextSpeakingCards('B1', { sentences: [], scenarios: [] }, DEFAULT_APP_CONFIG, ['topic']);
    expect(card?.passage).toEqual(['بَدَأْتُ بِتَرْبِيَةِ النَّحْلِ.', 'عِنْدِي خَلِيَّتَانِ.', 'الْعَسَلُ لَذِيذٌ.']);
    expect(card?.dialogue).toBeUndefined();
    expect(service.cardKind(card!)).toBe('topic');
  });
});

describe('cardForScenario', () => {
  it('sends the learner’s situation and keeps their wording', async () => {
    llm.cards.mockResolvedValue({
      cards: [{ kind: 'sentence', scenario: 'At the dentist, nervous', english: 'Will it hurt?', arabic: 'هَلْ سَيُؤْلِمُ؟' }],
    });

    const card = await service.cardForScenario(
      'B1',
      '  at the dentist, nervous  ',
      'sentence',
      { sentences: ['x'], scenarios: [] },
      DEFAULT_APP_CONFIG,
    );

    expect(llm.cards.mock.calls[0]?.[0]).toEqual({
      level: 'B1',
      levelBrief: LEVEL_BRIEF.B1,
      kinds: ['sentence'],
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
    // Marked on its own route, a stronger model than the one writing the cards.
    expect(llm.grade.mock.calls[0]?.[1]).toBe(DEFAULT_APP_CONFIG.models.translationGrading);
    expect(DEFAULT_APP_CONFIG.models.translationGrading).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' });
    expect(DEFAULT_APP_CONFIG.models.translation.model).toBe('claude-sonnet-5');
  });
});

describe('the translation prompts', () => {
  it('asks for cards in different invented life situations, at the level', () => {
    const prompt = buildSpeakingCardsPrompt({
      level: 'B2',
      levelBrief: LEVEL_BRIEF.B2,
      kinds: ['sentence', 'dialogue', 'sentence', 'sentence', 'dialogue'],
      avoid: ['Nice to meet you.'],
      avoidScenarios: ['Visiting your grandparents for Eid'],
      seed: 42,
    });

    expect(prompt).toContain('Invent 5 situations, one card each');
    expect(prompt).toContain('Card kinds, in this order: sentence, dialogue, sentence, sentence, dialogue.');
    expect(prompt).toContain('the last line is theirs');
    expect(prompt).toContain('A "topic" card is you talking');
    expect(prompt).toContain("rich in the topic's own vocabulary");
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
      kinds: ['dialogue'],
      avoid: [],
      avoidScenarios: ['ignored'],
      scenario: ' At the dentist ',
      seed: 7,
    });

    expect(prompt).toContain('Write one dialogue card for this situation, and return it as the scenario exactly as given: At the dentist');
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
    expect(llmSpeakingCardsSchema.safeParse({ cards: [{ kind: 'sentence', english: 'a', arabic: 'ب' }] }).success).toBe(false);
    const sentence = { kind: 'sentence', scenario: 's', english: 'a', arabic: 'ب' };
    expect(llmSpeakingCardsSchema.safeParse({ cards: [sentence] }).success).toBe(true);
    const lines = (n: number, last: 'you' | 'them') =>
      Array.from({ length: n }, (_, i) => ({ speaker: i === n - 1 ? last : i % 2 ? 'you' : 'them', arabic: 'ج' }));
    const dialogue = { ...sentence, kind: 'dialogue', partner: 'سَارَةُ', dialogue: lines(6, 'them') };
    expect(llmSpeakingCardsSchema.safeParse({ cards: [dialogue] }).success).toBe(true);
    // The learner replies, so the last line is theirs; and it is a real conversation.
    expect(llmSpeakingCardsSchema.safeParse({ cards: [{ ...dialogue, dialogue: lines(6, 'you') }] }).success).toBe(false);
    expect(llmSpeakingCardsSchema.safeParse({ cards: [{ ...dialogue, dialogue: lines(2, 'them') }] }).success).toBe(false);
    expect(llmSpeakingCardsSchema.safeParse({ cards: [{ ...dialogue, partner: undefined }] }).success).toBe(false);
    // Held to the kinds asked for, so a mismatch is retried.
    expect(speakingCardsSchemaFor(['dialogue', 'sentence']).safeParse({ cards: [dialogue, sentence] }).success).toBe(true);
    expect(speakingCardsSchemaFor(['dialogue', 'sentence']).safeParse({ cards: [sentence, dialogue] }).success).toBe(false);
    expect(speakingCardsSchemaFor(['dialogue']).safeParse({ cards: [dialogue, sentence] }).success).toBe(false);
    const topic = { ...sentence, kind: 'topic', passage: ['أ', 'ب', 'ج'] };
    expect(llmSpeakingCardsSchema.safeParse({ cards: [topic] }).success).toBe(true);
    expect(llmSpeakingCardsSchema.safeParse({ cards: [{ ...topic, passage: ['أ'] }] }).success).toBe(false);
    expect(llmSpeakingCardsSchema.safeParse({ cards: [{ ...topic, passage: undefined }] }).success).toBe(false);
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

describe('marking a reply in a conversation', () => {
  it('gives the marker the conversation, so the reply is judged in it', () => {
    const prompt = buildTranslationGradingPrompt({
      level: 'B1',
      english: 'It is too small.',
      reference: 'إِنَّهَا صَغِيرَةٌ جِدًّا.',
      answer: 'هي صغيرة',
      dialogue: {
        partner: 'الْبَائِعُ',
        lines: [
          { speaker: 'them', arabic: 'كَيْفَ أُسَاعِدُكَ؟' },
          { speaker: 'you', arabic: 'اِشْتَرَيْتُ سُتْرَةً.' },
          { speaker: 'them', arabic: 'مَا الْمُشْكِلَةُ؟' },
        ],
      },
      feedbackLanguage: 'arabic',
    });
    expect(prompt).toContain("the learner's reply in this conversation with الْبَائِعُ");
    expect(prompt).toContain('Them: كَيْفَ أُسَاعِدُكَ؟\nLearner: اِشْتَرَيْتُ سُتْرَةً.\nThem: مَا الْمُشْكِلَةُ؟');
  });

  it('gives the marker what was said before a topic card’s sentence', () => {
    const prompt = buildTranslationGradingPrompt({
      level: 'B1',
      english: 'x',
      reference: 'y',
      answer: 'z',
      passage: ['بَدَأْتُ بِتَرْبِيَةِ النَّحْلِ.', 'عِنْدِي خَلِيَّتَانِ.'],
      feedbackLanguage: 'arabic',
    });
    expect(prompt).toContain('continues what the learner was saying');
    expect(prompt).toContain('بَدَأْتُ بِتَرْبِيَةِ النَّحْلِ. عِنْدِي خَلِيَّتَانِ.');
  });

  it('sends a dialogue card’s conversation with the answer', async () => {
    llm.grade.mockResolvedValue({ pass: true, feedback: 'ok', corrected: 'هِيَ صَغِيرَةٌ.' });
    const dialogue = { partner: 'سَارَةُ', lines: [{ speaker: 'them' as const, arabic: 'مَرْحَبًا' }] };
    await service.gradeTranslationAnswer('B1', { scenario: 's', dialogue, english: 'Hi.', reference: 'أَهْلًا.' }, 'اهلا', DEFAULT_APP_CONFIG);
    expect(llm.grade.mock.calls[0]?.[0]).toMatchObject({ dialogue });
  });
});

describe('the saved session', () => {
  const card = { scenario: 's', english: 'I drink tea.', reference: 'أَشْرَبُ الشَّايَ.' };
  const dialogueCard = {
    scenario: 'd',
    dialogue: { partner: 'سَارَةُ', lines: [{ speaker: 'them' as const, arabic: 'مَرْحَبًا' }] },
    english: 'Hi.',
    reference: 'أَهْلًا.',
  };
  const topicCard = { scenario: 't', passage: ['أ', 'ب', 'ج'], english: 'x', reference: 'ي' };

  // Closing the app keeps the cards not yet done, and the current card's
  // answer and marking, so nothing already paid for is asked for again.
  it('comes back as it was saved', async () => {
    expect(await service.loadSpeakingSession('B2')).toBeNull();
    const session = {
      level: 'B2' as const,
      cards: [card, dialogueCard, topicCard],
      draft: 'اشرب الشاي',
      verdict: { pass: true, feedback: 'ok', corrected: 'أَشْرَبُ الشَّايَ.' },
      revealed: false,
    };
    await service.saveSpeakingSession(session);
    expect(await service.loadSpeakingSession('B2')).toEqual(session);
  });

  // Moving from A2 to B1 and back finds A2 where it was left.
  it('keeps each level’s cards apart', async () => {
    const a2 = { level: 'A2' as const, cards: [card, topicCard], draft: 'اشرب', verdict: null, revealed: false };
    const b1 = { level: 'B1' as const, cards: [dialogueCard], draft: '', verdict: null, revealed: true };
    // Not awaited one by one: saves made in quick succession must not drop each other.
    void service.saveSpeakingSession(a2);
    await service.saveSpeakingSession(b1);
    expect(await service.loadSpeakingSession('A2')).toEqual(a2);
    expect(await service.loadSpeakingSession('B1')).toEqual(b1);
    expect(await service.loadSpeakingSession('C1')).toBeNull();

    await service.saveSpeakingSession({ ...b1, cards: [] });
    expect(await service.loadSpeakingSession('B1')).toBeNull();
    expect(await service.loadSpeakingSession('A2')).toEqual(a2);
  });

  it('carries over the single session saved before there was one per level', async () => {
    const old = { level: 'A2' as const, cards: [card], draft: 'x', verdict: null, revealed: false };
    settings.set('speakingSession', old);
    expect(await service.loadSpeakingSession('A2')).toEqual(old);
    // The first save moves it into the per-level set, and it is not lost.
    await service.saveSpeakingSession({ level: 'B1', cards: [dialogueCard], draft: '', verdict: null, revealed: false });
    expect(settings.get('speakingSession')).toBeNull();
    expect(await service.loadSpeakingSession('A2')).toEqual(old);
  });

  it('is cleared when no cards are left', async () => {
    await service.saveSpeakingSession({ level: 'B1', cards: [card], draft: '', verdict: null, revealed: false });
    await service.saveSpeakingSession({ level: 'B1', cards: [], draft: '', verdict: null, revealed: false });
    expect(await service.loadSpeakingSession('B1')).toBeNull();
  });

  it('drops what does not read as a session, and an answer whose card was dropped', async () => {
    settings.set('speakingSessions', { Z9: { level: 'Z9', cards: [card] } });
    expect(await service.loadSpeakingSession('B1')).toBeNull();
    settings.set('speakingSessions', { B1: { level: 'B1', cards: 'nope' } });
    expect(await service.loadSpeakingSession('B1')).toBeNull();
    settings.set('speakingSessions', {
      B1: {
        level: 'B1',
        cards: [{ english: 'no scenario' }, card],
        draft: 'for the dropped card',
        verdict: { pass: true, feedback: 'f', corrected: 'c' },
        revealed: true,
      },
    });
    expect(await service.loadSpeakingSession('B1')).toEqual({ level: 'B1', cards: [card], draft: '', verdict: null, revealed: false });
  });
});
