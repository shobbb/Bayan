import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_CONFIG } from '@/config';

const enrich = vi.hoisted(() => ({ word: vi.fn(), resegment: vi.fn() }));
vi.mock('@/services/articles/enrichGlosses', () => ({
  enrichWord: enrich.word,
  resegment: enrich.resegment,
}));

const { defineSpeakingWord, segmentSpeakingText } = await import('./speakingWords');

const seg = (text: string, gloss: string | null) => ({ text, gloss, forms: null, glossSource: null });

beforeEach(() => {
  enrich.word.mockReset();
  enrich.resegment.mockReset();
});

describe('tap-to-define on a Speaking card', () => {
  it('reads the text as an untitled passage, and returns only its words', async () => {
    enrich.resegment.mockResolvedValue({ segments: [seg('أَهْلًا', 'مَرْحَبًا')], titleOffset: 0 });
    const segments = await segmentSpeakingText('أَهْلًا', DEFAULT_APP_CONFIG);
    const article = enrich.resegment.mock.calls[0]?.[0];
    expect(article.paragraphs).toEqual(['أَهْلًا']);
    expect(article.titleAr).toBe('');
    expect(segments).toEqual([seg('أَهْلًا', 'مَرْحَبًا')]);
  });

  it('defines one word in its sentence, only when asked, and reads the text again', async () => {
    const before = [seg('كَيْفَ', 'سُؤَالٌ عَنِ الْحَالِ'), seg('يُمْكِنُنِي', ''), seg('؟', null)];
    const after = [before[0]!, seg('يُمْكِنُنِي', 'أَسْتَطِيعُ'), before[2]!];
    enrich.word.mockResolvedValue({ filled: true, segments: after });
    enrich.resegment.mockResolvedValue({ segments: after, titleOffset: 0 });

    const segments = await defineSpeakingWord('كَيْفَ يُمْكِنُنِي؟', before, 1, DEFAULT_APP_CONFIG, true);

    expect(enrich.word).toHaveBeenCalledTimes(1);
    expect(enrich.word.mock.calls[0]?.[1]).toBe('يُمْكِنُنِي');
    const options = enrich.word.mock.calls[0]?.[3];
    expect(options.replace).toBe(true);
    // The sentence goes with the word: in its sentence it is a reading question.
    expect(options.context).toContain('كَيْفَ يُمْكِنُنِي');
    expect(segments[1]?.gloss).toBe('أَسْتَطِيعُ');
  });

  it('asks nothing for punctuation', async () => {
    const segments = [seg('؟', null)];
    expect(await defineSpeakingWord('؟', segments, 0, DEFAULT_APP_CONFIG)).toEqual(segments);
    expect(enrich.word).not.toHaveBeenCalled();
  });
});
