import { useEffect, useState } from 'react';
import type { ResolvedSegment } from '@/domain/articles/segment';
import { useConfig } from '@/ui/context/ConfigContext';
import { segmentSpeakingText } from '@/services/speaking/speakingWords';
import { ArabicText } from './ArabicText';
import './TappableArabic.css';

/** The word being looked at: which piece of text, read how, and where in it. */
export interface WordPick {
  block: string;
  text: string;
  segments: ResolvedSegment[];
  index: number;
}

export interface TappableArabicProps {
  /** Names this piece of text among the others on screen, for the highlight. */
  block: string;
  text: string;
  pick: WordPick | null;
  onPick: (pick: WordPick | null) => void;
  /** Bumped after a word is defined, so every piece re-reads the definitions. */
  version: number;
  className?: string;
}

const NONE: ReadonlySet<number> = new Set();

/**
 * A short piece of Arabic whose words can be tapped for their definition, as
 * in the reader. Until it has been read against the definitions (a local
 * lookup, no call) it shows as plain text.
 */
export function TappableArabic({ block, text, pick, onPick, version, className }: TappableArabicProps) {
  const config = useConfig();
  const [segments, setSegments] = useState<ResolvedSegment[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    segmentSpeakingText(text, config)
      .then((read) => {
        if (!cancelled) setSegments(read);
      })
      // Left as plain text: still readable, only not tappable.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [text, config, version]);

  const wrapper = 'tappable-arabic' + (className ? ` ${className}` : '');
  if (!segments) {
    return (
      <div dir="rtl" lang="ar" className={wrapper}>
        {text}
      </div>
    );
  }
  const active = pick?.block === block ? pick.index : null;
  return (
    <ArabicText
      segments={segments}
      activeIndex={active}
      notKnownIndices={NONE}
      className={wrapper}
      onTapWord={(_segment, index) =>
        // Tapping the word already shown puts the panel away.
        onPick(index === active ? null : { block, text, segments, index })
      }
    />
  );
}
