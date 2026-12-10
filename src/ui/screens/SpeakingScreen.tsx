import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfig } from '@/ui/context/ConfigContext';
import { describeFailure, type Failure } from '@/ui/failure';
import {
  CEFR_LEVELS,
  feedbackLanguage,
  nearlySame,
  type CefrLevel,
  type TranslationExercise,
  type TranslationVerdict,
} from '@/domain/speaking/types';
import {
  gradeTranslationAnswer,
  loadSpeakingLevel,
  nextTranslationExercises,
  saveSpeakingLevel,
} from '@/services/speaking/speakingService';
import './SpeakingScreen.css';

export interface SpeakingScreenProps {
  onOpenSettings: () => void;
}

/** Sentences already shown, passed to each new batch so it does not repeat them. */
const RECENT_LIMIT = 25;
/** Fetch the next batch while this many sentences are still waiting. */
const PREFETCH_AT = 2;

/**
 * Reverse translation: an English sentence at the chosen level, the reader's
 * Arabic, and a marking. Typed, or spoken with the keyboard's dictation — the
 * point is producing Arabic, which nothing else in the app asks for.
 */
export function SpeakingScreen({ onOpenSettings }: SpeakingScreenProps) {
  const config = useConfig();
  const [level, setLevel] = useState<CefrLevel | null>(null);
  // Nothing is asked of the model until the reader presses Start: each batch
  // is a paid call on their key, and opening a tab is not asking for one.
  const [started, setStarted] = useState(false);
  const [queue, setQueue] = useState<TranslationExercise[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadFailure, setLoadFailure] = useState<Failure | null>(null);
  const [draft, setDraft] = useState('');
  const [grading, setGrading] = useState(false);
  const [verdict, setVerdict] = useState<TranslationVerdict | null>(null);
  const [gradeFailure, setGradeFailure] = useState<Failure | null>(null);

  const recent = useRef<string[]>([]);
  // Bumped on every level change, so a batch asked for at the old level is
  // dropped when it lands rather than mixed into the new one.
  const generation = useRef(0);
  const fetching = useRef(false);

  const fetchBatch = useCallback(
    (forLevel: CefrLevel) => {
      if (fetching.current) return;
      fetching.current = true;
      const ticket = generation.current;
      setLoading(true);
      setLoadFailure(null);
      nextTranslationExercises(forLevel, recent.current, config)
        .then((batch) => {
          if (ticket !== generation.current) return;
          setQueue((current) => [...current, ...batch]);
        })
        .catch((error: unknown) => {
          if (ticket === generation.current) setLoadFailure(describeFailure(error));
        })
        .finally(() => {
          if (ticket === generation.current) {
            fetching.current = false;
            setLoading(false);
          }
        });
    },
    [config],
  );

  // The remembered level. Sentences wait for Start.
  useEffect(() => {
    let cancelled = false;
    void loadSpeakingLevel().then((stored) => {
      if (!cancelled) setLevel(stored);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const exercise = queue[index] ?? null;

  // Keep a batch ahead, so the next sentence is ready when this one is done.
  useEffect(() => {
    if (started && level && !loadFailure && queue.length - index <= PREFETCH_AT) fetchBatch(level);
  }, [started, level, queue.length, index, loadFailure, fetchBatch]);

  // Remembered as shown, so a later batch steers clear of it.
  useEffect(() => {
    if (!exercise) return;
    recent.current = [...recent.current.filter((s) => s !== exercise.english), exercise.english].slice(
      -RECENT_LIMIT,
    );
  }, [exercise]);

  const chooseLevel = (next: CefrLevel) => {
    if (next === level) return;
    generation.current += 1;
    fetching.current = false;
    setLevel(next);
    setQueue([]);
    setIndex(0);
    setDraft('');
    setVerdict(null);
    setGradeFailure(null);
    void saveSpeakingLevel(next).catch(() => undefined);
    // Mid-practice, a new level is a request to carry on at it; before Start,
    // it only chooses where Start will begin.
    if (started) fetchBatch(next);
  };

  const start = () => {
    if (!level) return;
    setStarted(true);
    fetchBatch(level);
  };

  const submit = () => {
    if (!level || !exercise || draft.trim() === '' || grading) return;
    setGrading(true);
    setGradeFailure(null);
    gradeTranslationAnswer(level, exercise, draft, config)
      .then(setVerdict)
      .catch((error: unknown) => setGradeFailure(describeFailure(error)))
      .finally(() => setGrading(false));
  };

  const next = () => {
    setIndex((i) => i + 1);
    setDraft('');
    setVerdict(null);
    setGradeFailure(null);
  };

  const passed = verdict?.pass === true;
  const feedbackInArabic = level !== null && feedbackLanguage(level) === 'arabic';

  return (
    <div className="speaking has-bottom-nav">
      <h1 className="speaking__title">Speaking</h1>
      <p className="speaking__note">
        Translate each sentence into Arabic. Type it, or tap the keyboard&rsquo;s microphone and
        say it.
      </p>

      <div className="chip-rail" role="group" aria-label="Level">
        {CEFR_LEVELS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            aria-pressed={level === candidate}
            className={'chip' + (level === candidate ? ' chip--on' : '')}
            onClick={() => chooseLevel(candidate)}
          >
            {candidate}
          </button>
        ))}
      </div>

      {exercise ? (
        <section className="speaking__exercise">
          <p className="speaking__label">Translate into Arabic</p>
          <p className="speaking__english">{exercise.english}</p>

          <textarea
            dir="rtl"
            lang="ar"
            className="speaking__answer"
            rows={3}
            value={draft}
            readOnly={passed || grading}
            placeholder="اكْتُبِ التَّرْجَمَةَ هُنَا"
            onChange={(event) => {
              setDraft(event.target.value);
              if (verdict && !verdict.pass) setVerdict(null);
            }}
          />

          {verdict && (
            <div
              className={'speaking__verdict' + (verdict.pass ? ' speaking__verdict--pass' : ' speaking__verdict--retry')}
              role="status"
            >
              <p className="speaking__verdict-label">{verdict.pass ? 'Correct' : 'Not yet'}</p>
              <p
                className={'speaking__feedback' + (feedbackInArabic ? ' speaking__feedback--ar' : '')}
                dir={feedbackInArabic ? 'rtl' : 'ltr'}
                lang={feedbackInArabic ? 'ar' : 'en'}
              >
                {verdict.feedback}
              </p>
              <p className="speaking__label">Your sentence, corrected</p>
              <p dir="rtl" lang="ar" className="speaking__arabic">
                {verdict.corrected}
              </p>
              {/* Only when it says it differently: the corrected sentence and
                  the model translation are often the same words, and showing
                  both doubled the text for nothing. */}
              {!nearlySame(verdict.corrected, exercise.reference) && (
                <>
                  <p className="speaking__label">Another way to say it</p>
                  <p dir="rtl" lang="ar" className="speaking__arabic">
                    {exercise.reference}
                  </p>
                </>
              )}
            </div>
          )}

          {gradeFailure && !grading && (
            <p className="speaking__failure" role="status">
              {gradeFailure.message}
              {gradeFailure.settingsWillHelp && (
                <>
                  {' '}
                  <button type="button" className="btn btn--text btn--inline" onClick={onOpenSettings}>
                    Open Settings
                  </button>
                </>
              )}
            </p>
          )}

          {!passed && (
            <button
              type="button"
              className="btn btn--primary btn--block speaking__action"
              disabled={draft.trim() === '' || grading}
              aria-busy={grading}
              onClick={submit}
            >
              {grading ? 'Checking…' : verdict ? 'Check again' : 'Check translation'}
            </button>
          )}
          {(verdict || !grading) && (
            <button
              type="button"
              className={'btn btn--block speaking__action ' + (verdict ? 'btn--secondary' : 'btn--text')}
              disabled={grading}
              onClick={next}
            >
              {verdict ? 'Next sentence' : 'Skip this sentence'}
            </button>
          )}
        </section>
      ) : loadFailure ? (
        <p className="speaking__failure" role="status">
          {loadFailure.message}{' '}
          {loadFailure.settingsWillHelp ? (
            <button type="button" className="btn btn--text btn--inline" onClick={onOpenSettings}>
              Open Settings
            </button>
          ) : (
            level && (
              <button type="button" className="btn btn--text btn--inline" onClick={() => fetchBatch(level)}>
                Try again
              </button>
            )
          )}
        </p>
      ) : !started ? (
        <button
          type="button"
          className="btn btn--primary btn--block speaking__action"
          disabled={level === null}
          onClick={start}
        >
          Start at {level ?? '…'}
        </button>
      ) : (
        <p className="speaking__note" role="status">
          {loading ? 'Writing sentences…' : ''}
        </p>
      )}
    </div>
  );
}
