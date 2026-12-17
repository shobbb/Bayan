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
  cardForScenario,
  cardKind,
  gradeTranslationAnswer,
  loadSpeakingLevel,
  loadSpeakingRecent,
  loadSpeakingSession,
  nextSpeakingCards,
  rememberShown,
  saveSpeakingLevel,
  saveSpeakingSession,
  type SpeakingRecent,
  type SpeakingSession,
} from '@/services/speaking/speakingService';
import { glossLanguageFor } from '@/domain/glossLanguage';
import { defineSpeakingWord } from '@/services/speaking/speakingWords';
import { GlossPanel } from '@/ui/components/GlossPanel';
import { TappableArabic, type WordPick } from '@/ui/components/TappableArabic';
import './SpeakingScreen.css';

export interface SpeakingScreenProps {
  onOpenSettings: () => void;
}

/** Fetch the next batch while this many cards are still waiting. */
const PREFETCH_AT = 2;

/**
 * Reverse translation, one card at a time: each card is a life situation and
 * a thing you would say in it, to put into Arabic and have marked. Typed, or
 * spoken with the keyboard's dictation. A card's situation can be swapped for
 * a new one, or rewritten, and the sentence is written again for it.
 *
 * Nothing is asked of the model until Start: every call is on the reader's
 * key, and opening a tab is not asking for one. Cards not yet done are kept,
 * so reopening the app carries on from the same card, with no call until the
 * reader moves on.
 */
export function SpeakingScreen({ onOpenSettings }: SpeakingScreenProps) {
  const config = useConfig();
  const [level, setLevel] = useState<CefrLevel | null>(null);
  const [started, setStarted] = useState(false);
  const [queue, setQueue] = useState<TranslationExercise[]>([]);
  const [index, setIndex] = useState(0);
  const [fetchingBatch, setFetchingBatch] = useState(false);
  const [loadFailure, setLoadFailure] = useState<Failure | null>(null);
  /** The current card is being replaced: a new situation, or the reader's own. */
  const [replacing, setReplacing] = useState(false);
  const [replaceFailure, setReplaceFailure] = useState<Failure | null>(null);
  const [scenarioDraft, setScenarioDraft] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [grading, setGrading] = useState(false);
  const [verdict, setVerdict] = useState<TranslationVerdict | null>(null);
  const [gradeFailure, setGradeFailure] = useState<Failure | null>(null);
  /** The learner asked to see the answer instead of checking theirs. */
  const [revealed, setRevealed] = useState(false);
  /**
   * Whether running low may fetch more. Off after a restored session until the
   * reader does something, so that reopening the app calls nothing.
   */
  const [mayFetch, setMayFetch] = useState(false);
  // Set once the saved session has been read, so it is not overwritten by
  // the empty state the screen starts with.
  const [restored, setRestored] = useState(false);
  /** The Arabic word tapped for its definition, if any. */
  const [pick, setPick] = useState<WordPick | null>(null);
  // Bumped after a definition is written, so every piece of Arabic on the
  // card shows it, not only the one tapped.
  const [wordsVersion, setWordsVersion] = useState(0);
  const [defining, setDefining] = useState(false);
  const [defineFailure, setDefineFailure] = useState<Failure | null>(null);

  // Shown sentences and situations, kept between visits, so each call is told
  // what to stay away from.
  const recent = useRef<SpeakingRecent>({ sentences: [], scenarios: [] });
  // Bumped when the level changes, so a call made for the old level is
  // dropped when it lands rather than mixed into the new.
  const generation = useRef(0);
  const fetching = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadSpeakingLevel(), loadSpeakingRecent()])
      .then(async ([storedLevel, storedRecent]) => {
        const session = await loadSpeakingSession(storedLevel);
        return { storedLevel, storedRecent, session };
      })
      .then(({ storedLevel, storedRecent, session }) => {
        if (cancelled) return;
        recent.current = storedRecent;
        setLevel(storedLevel);
        if (session) showSession(session);
        setRestored(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchBatch = useCallback(
    (forLevel: CefrLevel) => {
      if (fetching.current) return;
      fetching.current = true;
      const ticket = generation.current;
      setFetchingBatch(true);
      setLoadFailure(null);
      nextSpeakingCards(forLevel, recent.current, config)
        .then((batch) => {
          if (ticket === generation.current) setQueue((current) => [...current, ...batch]);
        })
        .catch((error: unknown) => {
          if (ticket === generation.current) setLoadFailure(describeFailure(error));
        })
        .finally(() => {
          if (ticket === generation.current) {
            fetching.current = false;
            setFetchingBatch(false);
          }
        });
    },
    [config],
  );

  /** Puts a saved level's cards back on screen, as they were left. No call. */
  const showSession = (session: SpeakingSession) => {
    setQueue(session.cards);
    setIndex(0);
    setDraft(session.draft);
    setVerdict(session.verdict);
    setRevealed(session.revealed);
    setStarted(true);
  };

  const resetAnswer = () => {
    setDraft('');
    setVerdict(null);
    setGradeFailure(null);
    setRevealed(false);
    setScenarioDraft(null);
    setReplaceFailure(null);
    setPick(null);
    setDefineFailure(null);
  };

  const words = {
    pick,
    onPick: (next: WordPick | null) => {
      setPick(next);
      setDefineFailure(null);
    },
    version: wordsVersion,
  };

  /** One word, in its sentence, only when asked: a call on the reader's key. */
  const define = (replace: boolean) => {
    if (!pick || defining) return;
    const asked = pick;
    setDefining(true);
    setDefineFailure(null);
    defineSpeakingWord(asked.text, asked.segments, asked.index, config, replace)
      .then((segments) => {
        setPick((current) =>
          current && current.block === asked.block && current.text === asked.text
            ? { ...current, segments }
            : current,
        );
        setWordsVersion((v) => v + 1);
      })
      .catch((error: unknown) => setDefineFailure(describeFailure(error)))
      .finally(() => setDefining(false));
  };

  const picked = pick ? pick.segments[pick.index] : undefined;
  const glossItem =
    picked && picked.gloss !== null
      ? { arabic: picked.text, forms: picked.forms, gloss: picked.gloss }
      : null;

  const start = () => {
    if (!level) return;
    setStarted(true);
    setMayFetch(true);
    fetchBatch(level);
  };

  /**
   * Each level keeps its own cards. Choosing one puts the current level's away
   * (already saved as it went) and brings back that level's, where it was left;
   * a level with none shows Start. Choosing a level never asks for cards.
   */
  const chooseLevel = (next: CefrLevel) => {
    if (next === level) return;
    setLevel(next);
    void saveSpeakingLevel(next).catch(() => undefined);
    setStarted(false);
    setMayFetch(false);
    generation.current += 1;
    const ticket = generation.current;
    fetching.current = false;
    setQueue([]);
    setIndex(0);
    setFetchingBatch(false);
    setLoadFailure(null);
    setReplacing(false);
    resetAnswer();
    void loadSpeakingSession(next).then((session) => {
      // Only if no other level was chosen meanwhile.
      if (session && ticket === generation.current) showSession(session);
    });
  };

  const exercise = queue[index] ?? null;

  // Keep a batch ahead, so the next card is ready when this one is done.
  useEffect(() => {
    if (
      started &&
      mayFetch &&
      level &&
      !loadFailure &&
      !fetchingBatch &&
      queue.length - index <= PREFETCH_AT
    ) {
      fetchBatch(level);
    }
  }, [started, mayFetch, level, queue.length, index, loadFailure, fetchingBatch, fetchBatch]);

  // Keep where the reader is: the cards from this one on, and its answer.
  useEffect(() => {
    if (!restored || !started || !level) return;
    void saveSpeakingSession({ level, cards: queue.slice(index), draft, verdict, revealed });
  }, [restored, started, level, queue, index, draft, verdict, revealed]);

  // Shown: later calls steer clear of its sentence and situation.
  useEffect(() => {
    if (!exercise) return;
    void rememberShown(recent.current, exercise).then((updated) => {
      recent.current = updated;
    });
  }, [exercise]);

  /** Puts a new card in place of the current one, from whichever call made it. */
  const replaceCard = (make: () => Promise<TranslationExercise>) => {
    if (replacing) return;
    const ticket = generation.current;
    const at = index;
    setMayFetch(true);
    setReplacing(true);
    setReplaceFailure(null);
    make()
      .then((card) => {
        if (ticket !== generation.current) return;
        setQueue((current) => current.map((c, i) => (i === at ? card : c)));
        resetAnswer();
      })
      .catch((error: unknown) => {
        if (ticket === generation.current) setReplaceFailure(describeFailure(error));
      })
      .finally(() => {
        if (ticket === generation.current) setReplacing(false);
      });
  };

  const newSituation = () => {
    if (!level || !exercise) return;
    const forLevel = level;
    // A conversation is replaced by another conversation, a sentence by a sentence.
    const kind = cardKind(exercise);
    replaceCard(async () => {
      const [card] = await nextSpeakingCards(forLevel, recent.current, config, [kind]);
      if (!card) throw new Error('No new situation came back. Try again.');
      return card;
    });
  };

  const useOwnSituation = () => {
    const written = scenarioDraft?.trim();
    if (!level || !written || !exercise) return;
    const forLevel = level;
    const kind = cardKind(exercise);
    replaceCard(() => cardForScenario(forLevel, written, kind, recent.current, config));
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
    setMayFetch(true);
    setIndex((i) => i + 1);
    resetAnswer();
  };

  const passed = verdict?.pass === true;
  // Done with this card: marked correct, or the answer was shown.
  const settled = passed || revealed;
  const feedbackInArabic = level !== null && feedbackLanguage(level) === 'arabic';

  return (
    <div className={'speaking has-bottom-nav' + (glossItem ? ' speaking--gloss-open' : '')}>
      <h1 className="speaking__title">Speaking</h1>
      <p className="speaking__note">
        Say it in Arabic. Type, or tap the keyboard&rsquo;s microphone and speak.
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

      {!started ? (
        <button
          type="button"
          className="btn btn--primary btn--block speaking__action"
          disabled={level === null}
          onClick={start}
        >
          Start at {level ?? '…'}
        </button>
      ) : exercise ? (
        <section className="speaking__exercise">
          {/* This card's situation: swap it for another, or write your own. */}
          {scenarioDraft === null ? (
            <div className="speaking__scenario">
              <p className="speaking__label">{exercise.passage ? 'Topic' : 'Scenario'}</p>
              <p className="speaking__scenario-text">
                {replacing ? 'Thinking of a situation…' : exercise.scenario}
              </p>
              <div className="speaking__scenario-actions">
                <button
                  type="button"
                  className="btn btn--text btn--small"
                  disabled={replacing || grading}
                  onClick={newSituation}
                  aria-label="New situation for this card"
                >
                  ↻ New
                </button>
                <button
                  type="button"
                  className="btn btn--text btn--small"
                  disabled={replacing || grading}
                  onClick={() => setScenarioDraft(exercise.scenario)}
                >
                  Edit
                </button>
              </div>
            </div>
          ) : (
            <div className="speaking__scenario">
              <label className="speaking__label" htmlFor="speaking-scenario">
                {exercise.passage ? 'Topic' : 'Scenario'}
              </label>
              <textarea
                id="speaking-scenario"
                className="speaking__scenario-input"
                rows={2}
                value={scenarioDraft}
                readOnly={replacing}
                placeholder={
                  exercise.passage
                    ? "What you're talking about, and who you're telling"
                    : "Where you are, who you're talking to, and what's happening"
                }
                onChange={(event) => setScenarioDraft(event.target.value)}
              />
              <div className="speaking__scenario-actions">
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  disabled={scenarioDraft.trim() === '' || replacing}
                  aria-busy={replacing}
                  onClick={useOwnSituation}
                >
                  {replacing ? 'Writing…' : 'New sentence for this'}
                </button>
                <button
                  type="button"
                  className="btn btn--text btn--small"
                  disabled={replacing}
                  onClick={() => {
                    setScenarioDraft(null);
                    setReplaceFailure(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {replaceFailure && !replacing && (
            <p className="speaking__failure" role="status">
              {replaceFailure.message}
              {replaceFailure.settingsWillHelp && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="btn btn--text btn--inline"
                    onClick={onOpenSettings}
                  >
                    Open Settings
                  </button>
                </>
              )}
            </p>
          )}

          {/* The conversation so far, as written: the sentence below replies to it. */}
          {exercise.dialogue && (
            <div className="speaking__dialogue" dir="rtl" lang="ar">
              {exercise.dialogue.lines.map((line, i) => (
                <div
                  key={i}
                  className={'speaking__line speaking__line--' + line.speaker}
                >
                  <span className="speaking__speaker">
                    {line.speaker === 'you' ? 'أَنْتَ' : exercise.dialogue!.partner}
                  </span>
                  <div className="speaking__line-text">
                    <TappableArabic block={`line${i}`} text={line.arabic} {...words} />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* What you have said about the topic so far, as written: the sentence below follows on. */}
          {exercise.passage && (
            <div className="speaking__passage">
              <p className="speaking__label">You&rsquo;ve said</p>
              <div className="speaking__passage-text">
                <TappableArabic block="passage" text={exercise.passage.join(' ')} {...words} />
              </div>
            </div>
          )}

          <p className="speaking__label">
            {exercise.dialogue
              ? 'Your reply, in Arabic'
              : exercise.passage
                ? 'Your next sentence, in Arabic'
                : 'Say in Arabic'}
          </p>
          <p className="speaking__english">{exercise.english}</p>

          <textarea
            dir="rtl"
            lang="ar"
            className="speaking__answer"
            rows={3}
            value={draft}
            readOnly={settled || grading || replacing}
            placeholder="اكْتُبِ التَّرْجَمَةَ هُنَا"
            onChange={(event) => {
              setDraft(event.target.value);
              if (verdict && !verdict.pass) setVerdict(null);
            }}
          />

          {verdict && (
            <div
              className={
                'speaking__verdict' +
                (verdict.pass ? ' speaking__verdict--pass' : ' speaking__verdict--retry')
              }
              role="status"
            >
              <p className="speaking__verdict-label">{verdict.pass ? 'Correct' : 'Not yet'}</p>
              {feedbackInArabic ? (
                <div className="speaking__feedback speaking__feedback--ar">
                  <TappableArabic block="feedback" text={verdict.feedback} {...words} />
                </div>
              ) : (
                <p className="speaking__feedback" dir="ltr" lang="en">
                  {verdict.feedback}
                </p>
              )}
              <p className="speaking__label">Your sentence, corrected</p>
              <div className="speaking__arabic">
                <TappableArabic block="corrected" text={verdict.corrected} {...words} />
              </div>
              {/* Only when it says it differently: the corrected sentence and
                  the model translation are often the same words, and showing
                  both doubled the text for nothing. */}
              {!nearlySame(verdict.corrected, exercise.reference) && (
                <>
                  <p className="speaking__label">Another way to say it</p>
                  <div className="speaking__arabic">
                    <TappableArabic block="reference" text={exercise.reference} {...words} />
                  </div>
                </>
              )}
            </div>
          )}

          {revealed && !verdict && (
            <div className="speaking__verdict" role="status">
              <p className="speaking__label">Answer</p>
              <div className="speaking__arabic">
                <TappableArabic block="reference" text={exercise.reference} {...words} />
              </div>
            </div>
          )}

          {gradeFailure && !grading && (
            <p className="speaking__failure" role="status">
              {gradeFailure.message}
              {gradeFailure.settingsWillHelp && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="btn btn--text btn--inline"
                    onClick={onOpenSettings}
                  >
                    Open Settings
                  </button>
                </>
              )}
            </p>
          )}

          {!settled && (
            <button
              type="button"
              className="btn btn--primary btn--block speaking__action"
              disabled={draft.trim() === '' || grading || replacing}
              aria-busy={grading}
              onClick={submit}
            >
              {grading ? 'Checking…' : verdict ? 'Check again' : 'Check translation'}
            </button>
          )}
          {verdict || revealed ? (
            <button
              type="button"
              className="btn btn--secondary btn--block speaking__action"
              disabled={grading}
              onClick={next}
            >
              Next sentence
            </button>
          ) : (
            !grading && (
              <button
                type="button"
                className="btn btn--text btn--block speaking__action"
                onClick={() => setRevealed(true)}
              >
                See answer
              </button>
            )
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
            <button
              type="button"
              className="btn btn--text btn--inline"
              onClick={() => {
                setLoadFailure(null);
                if (level) fetchBatch(level);
              }}
            >
              Try again
            </button>
          )}
        </p>
      ) : (
        <p className="speaking__note" role="status">
          Writing sentences…
        </p>
      )}
      {glossItem && picked && (
        <div className="speaking__gloss">
          {defineFailure && !defining && (
            <p className="speaking__failure speaking__gloss-failure" role="status">
              {defineFailure.message}
              {defineFailure.settingsWillHelp && (
                <>
                  {' '}
                  <button type="button" className="btn btn--text btn--inline" onClick={onOpenSettings}>
                    Open Settings
                  </button>
                </>
              )}
            </p>
          )}
          <GlossPanel
            item={glossItem}
            language={glossLanguageFor(config.generation.arabicOnlyDefinitions)}
            onDefine={glossItem.gloss === '' ? () => define(false) : undefined}
            onRedefine={
              glossItem.gloss !== '' && picked.glossSource !== 'publisher'
                ? () => define(true)
                : undefined
            }
            defining={defining}
          />
        </div>
      )}
    </div>
  );
}
