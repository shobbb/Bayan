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
  inventScenario,
  loadCurrentScenario,
  loadScenarioHistory,
  loadSpeakingLevel,
  saveSpeakingLevel,
  sentencesForScenario,
  adoptScenario,
} from '@/services/speaking/speakingService';
import './SpeakingScreen.css';

export interface SpeakingScreenProps {
  onOpenSettings: () => void;
}

/** Fetch the next batch while this many sentences are still waiting. */
const PREFETCH_AT = 2;

/**
 * Reverse translation in one life situation at a time: a scenario at the top,
 * which the learner can refresh or rewrite, and the things they would say in
 * it, one at a time, to put into Arabic and have marked. Typed, or spoken with
 * the keyboard's dictation.
 *
 * Nothing is asked of the model until Start: every call is on the reader's
 * key, and opening a tab is not asking for one.
 */
export function SpeakingScreen({ onOpenSettings }: SpeakingScreenProps) {
  const config = useConfig();
  const [level, setLevel] = useState<CefrLevel | null>(null);
  const [scenario, setScenario] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [queue, setQueue] = useState<TranslationExercise[]>([]);
  const [index, setIndex] = useState(0);
  /** What the model is doing now: inventing a scenario, or writing sentences. */
  const [working, setWorking] = useState<'scenario' | 'sentences' | null>(null);
  const [loadFailure, setLoadFailure] = useState<Failure | null>(null);
  const [scenarioDraft, setScenarioDraft] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [grading, setGrading] = useState(false);
  const [verdict, setVerdict] = useState<TranslationVerdict | null>(null);
  const [gradeFailure, setGradeFailure] = useState<Failure | null>(null);

  const history = useRef<string[]>([]);
  // Sentences already given in the current scenario, so a later batch in it
  // does not repeat them. Cleared when the scenario changes.
  const given = useRef<string[]>([]);
  // Bumped whenever the scenario or level changes, so a call made for the old
  // one is dropped when it lands rather than mixed into the new.
  const generation = useRef(0);
  const fetching = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadSpeakingLevel(), loadCurrentScenario(), loadScenarioHistory()]).then(
      ([storedLevel, storedScenario, storedHistory]) => {
        if (cancelled) return;
        setLevel(storedLevel);
        setScenario(storedScenario);
        history.current = storedHistory;
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchSentences = useCallback(
    (forLevel: CefrLevel, forScenario: string) => {
      if (fetching.current) return;
      fetching.current = true;
      const ticket = generation.current;
      setWorking('sentences');
      setLoadFailure(null);
      sentencesForScenario(forLevel, forScenario, given.current, config)
        .then((batch) => {
          if (ticket === generation.current) setQueue((current) => [...current, ...batch]);
        })
        .catch((error: unknown) => {
          if (ticket === generation.current) setLoadFailure(describeFailure(error));
        })
        .finally(() => {
          if (ticket === generation.current) {
            fetching.current = false;
            setWorking(null);
          }
        });
    },
    [config],
  );

  const resetAnswer = () => {
    setDraft('');
    setVerdict(null);
    setGradeFailure(null);
  };

  /** Everything below the scenario starts over: a new scenario or level. */
  const startOver = () => {
    generation.current += 1;
    fetching.current = false;
    given.current = [];
    setQueue([]);
    setIndex(0);
    setLoadFailure(null);
    setWorking(null);
    resetAnswer();
  };

  /** Makes this the scenario, remembers it, and asks for its first sentences. */
  const switchTo = (next: string, forLevel: CefrLevel) => {
    startOver();
    setScenario(next);
    setScenarioDraft(null);
    void adoptScenario(next, history.current).then((updated) => {
      history.current = updated;
    });
    fetchSentences(forLevel, next);
  };

  /** A scenario from the model, then its sentences: the two steps of a refresh. */
  const inventAndStart = (forLevel: CefrLevel) => {
    startOver();
    const ticket = generation.current;
    setWorking('scenario');
    inventScenario(history.current, config)
      .then((invented) => {
        if (ticket === generation.current) switchTo(invented, forLevel);
      })
      .catch((error: unknown) => {
        if (ticket === generation.current) {
          setLoadFailure(describeFailure(error));
          setWorking(null);
        }
      });
  };

  const start = () => {
    if (!level) return;
    setStarted(true);
    if (scenario) switchTo(scenario, level);
    else inventAndStart(level);
  };

  const refresh = () => {
    if (!level || working === 'scenario') return;
    setStarted(true);
    inventAndStart(level);
  };

  const useEdited = () => {
    const next = scenarioDraft?.trim();
    if (!level || !next) return;
    setStarted(true);
    switchTo(next, level);
  };

  const chooseLevel = (next: CefrLevel) => {
    if (next === level) return;
    setLevel(next);
    void saveSpeakingLevel(next).catch(() => undefined);
    // Mid-practice, the same scenario carries on at the new level; before
    // Start, this only chooses where Start begins.
    if (started && scenario) {
      startOver();
      fetchSentences(next, scenario);
    }
  };

  const exercise = queue[index] ?? null;

  // Keep a batch ahead, so the next sentence is ready when this one is done.
  useEffect(() => {
    if (
      started &&
      level &&
      scenario &&
      !loadFailure &&
      working === null &&
      queue.length - index <= PREFETCH_AT
    ) {
      fetchSentences(level, scenario);
    }
  }, [started, level, scenario, queue.length, index, loadFailure, working, fetchSentences]);

  // Given in this scenario: a later batch in it steers clear.
  useEffect(() => {
    if (exercise && !given.current.includes(exercise.english)) {
      given.current = [...given.current, exercise.english];
    }
  }, [exercise]);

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
    resetAnswer();
  };

  const passed = verdict?.pass === true;
  const feedbackInArabic = level !== null && feedbackLanguage(level) === 'arabic';

  return (
    <div className="speaking has-bottom-nav">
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

      {/* The situation every sentence below comes from. */}
      {scenarioDraft === null ? (
        <div className="speaking__scenario">
          <p className="speaking__label">Scenario</p>
          <p className="speaking__scenario-text">
            {working === 'scenario'
              ? 'Thinking of a situation…'
              : (scenario ?? 'Press Start for a situation, or write your own.')}
          </p>
          <div className="speaking__scenario-actions">
            <button
              type="button"
              className="btn btn--text btn--small"
              disabled={working === 'scenario' || level === null}
              onClick={refresh}
              aria-label="New scenario"
            >
              ↻ New
            </button>
            <button
              type="button"
              className="btn btn--text btn--small"
              disabled={working === 'scenario'}
              onClick={() => setScenarioDraft(scenario ?? '')}
            >
              Edit
            </button>
          </div>
        </div>
      ) : (
        <div className="speaking__scenario">
          <label className="speaking__label" htmlFor="speaking-scenario">
            Scenario
          </label>
          <textarea
            id="speaking-scenario"
            className="speaking__scenario-input"
            rows={2}
            value={scenarioDraft}
            placeholder="Where you are, who you're talking to, and what's happening"
            onChange={(event) => setScenarioDraft(event.target.value)}
          />
          <div className="speaking__scenario-actions">
            <button
              type="button"
              className="btn btn--secondary btn--small"
              disabled={scenarioDraft.trim() === '' || level === null}
              onClick={useEdited}
            >
              Use this scenario
            </button>
            <button
              type="button"
              className="btn btn--text btn--small"
              onClick={() => setScenarioDraft(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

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
          <p className="speaking__label">Say in Arabic</p>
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
              className={
                'speaking__verdict' +
                (verdict.pass ? ' speaking__verdict--pass' : ' speaking__verdict--retry')
              }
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
              className={
                'btn btn--block speaking__action ' + (verdict ? 'btn--secondary' : 'btn--text')
              }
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
            <button
              type="button"
              className="btn btn--text btn--inline"
              onClick={() => {
                setLoadFailure(null);
                if (level && scenario) fetchSentences(level, scenario);
                else if (level) inventAndStart(level);
              }}
            >
              Try again
            </button>
          )}
        </p>
      ) : (
        <p className="speaking__note" role="status">
          {working === 'scenario' ? '' : 'Writing sentences…'}
        </p>
      )}
    </div>
  );
}
