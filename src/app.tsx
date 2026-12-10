import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfigProvider, useConfig } from '@/ui/context/ConfigContext';
import { HomeScreen } from '@/ui/screens/HomeScreen';
import { ReadingScreen } from '@/ui/screens/ReadingScreen';
import { StatsScreen } from '@/ui/screens/StatsScreen';
import { SettingsScreen } from '@/ui/screens/SettingsScreen';
import { DrillScreen } from '@/ui/screens/DrillScreen';
import { LibraryScreen } from '@/ui/screens/LibraryScreen';
import { QuestionsScreen } from '@/ui/screens/QuestionsScreen';
import { ListeningScreen } from '@/ui/screens/ListeningScreen';
import { SpeakingScreen } from '@/ui/screens/SpeakingScreen';
import { ListeningLessonScreen } from '@/ui/screens/ListeningLessonScreen';
import { LessonPlayer, ListeningAudioScreen } from '@/ui/screens/ListeningAudioScreen';
import {
  lessonWords,
  transcriptArticleId,
  type ListeningLesson,
} from '@/domain/listening/types';
import { ArticleMedia } from '@/ui/components/ArticleMedia';
import { BottomNav, type NavTab } from '@/ui/components/BottomNav';
import { SettingsButton } from '@/ui/components/SettingsButton';
import {
  createRound,
  defineRoundWord,
  defineRoundWords,
  finishRound,
  undefinedWordCount,
} from '@/services/rounds/roundService';
import { generateBatch, startDrillSession, studyOptions } from '@/services/batch/batchService';
import type { StudySourceId } from '@/domain/drills/studySources';
import {
  openArticle,
  finishArticle,
  setArticleFlag,
  saveReadingProgress,
  currentReading,
  type CurrentReading,
} from '@/services/articles/articleService';
import { backUpNow, getLastBackupAt } from '@/services/sync/backupService';
import { warmPlatformPlugins } from '@/services/platform/storage';
import { reconcileDownloadedModels } from '@/services/platform/localModel';
import { DOWNLOADABLE_MODELS } from '@/config/localModels';
import { sentenceAround } from '@/domain/articles/context';
import { notifyBundleHealthy } from '@/services/platform/liveUpdates';
import { enrichArticle, enrichWord } from '@/services/articles/enrichGlosses';
import {
  createComprehension,
  gradeAnswer,
  loadComprehensionProgress,
  saveComprehensionProgress,
  storedComprehension,
} from '@/services/articles/comprehensionService';
import {
  emptyProgress,
  isSettled,
  score,
  type ComprehensionProgress,
  type ComprehensionSet,
} from '@/domain/articles/comprehension';
import type { Article } from '@/domain/articles/types';
import type { ResolvedSegment } from '@/domain/articles/segment';
import type { QueueEntry } from '@/domain/drills/session';
import type { DrillSnapshot } from '@/domain/drills/snapshot';
import {
  loadLessonVocabProgress,
  saveLessonVocabProgress,
} from '@/services/listening/vocabProgressService';
import { glossLanguageFor } from '@/domain/glossLanguage';
import { describeFailure, type Failure } from '@/ui/failure';
import { navigate } from '@/ui/transitions';
import type { Round, RoundType, Word } from '@/domain/types';

/**
 * In-app navigation state (REQ-P3): no URL-based routing, no reliance on
 * browser back. Hardware back button handling (Android) is deferred — it
 * needs @capacitor/app, which isn't part of the native plugin set built so
 * far (§2.0.1).
 */
interface ArticleScreen {
  name: 'article';
  article: Article;
  segments: ResolvedSegment[];
  flaggedIndices: number[];
  untranslated: number;
  resumeAt: number | null;
  titleOffset: number;
  /** The comprehension set already written for this article, if any. */
  comprehension: ComprehensionSet | null;
  /** The reader's way through that set, saved as they answer. */
  comprehensionProgress: ComprehensionProgress | null;
  /**
   * Set when this is a listening lesson's transcript rather than a library
   * article: the reader plays its recording above the text and returns to the
   * lesson rather than to the library.
   */
  lesson: ListeningLesson | null;
}

/**
 * What the article's questions button says once a set exists: where the
 * reader is in it, so a half-done set reads as something to come back to.
 */
function questionsLabel(set: ComprehensionSet, progress: ComprehensionProgress | null): string {
  if (!progress) return 'Questions';
  if (progress.completedAt !== null && progress.position >= set.questions.length) {
    const { correct, total } = score(set, progress);
    return `Questions · ${correct} of ${total}`;
  }
  const settled = set.questions.filter((_, i) => isSettled(progress.answers[i])).length;
  const touched = settled > 0 || Object.keys(progress.answers).length > 0 || progress.position > 0;
  return touched ? `Continue questions · ${settled} of ${set.questions.length}` : 'Questions';
}

type Screen =
  // The destinations, which are exactly the bottom-nav tabs. Anything with a
  // payload below is an activity: reached from a destination, and not a tab.
  | { name: NavTab }
  | { name: 'reading'; round: Round }
  | ArticleScreen
  // Holds the article screen it came from, so going back restores the reading
  // as it was — enriched segments, flags and all — rather than reopening it.
  | {
      name: 'questions';
      comprehension: ComprehensionSet;
      progress: ComprehensionProgress;
      returnTo: ArticleScreen;
    }
  | { name: 'lesson'; lesson: ListeningLesson }
  | { name: 'lessonAudio'; lesson: ListeningLesson }
  | {
      name: 'lessonVocab';
      lesson: ListeningLesson;
      queue: QueueEntry[];
      /** Where the reader left this deck last time, if anywhere. */
      resume: DrillSnapshot | null;
    }
  | {
      name: 'drill';
      queue: QueueEntry[];
      corpus: readonly Word[];
      sentences: Readonly<Record<string, string>>;
    };

function AppScreens({ startupNotice }: { startupNotice: string | null }) {
  const config = useConfig();
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [generating, setGenerating] = useState<RoundType | null>(null);
  const [busy, setBusy] = useState<'batch' | 'study' | 'sync' | null>(null);
  const [lastBackupAt, setLastBackupAt] = useState<number | null>(null);
  // Opens on what launch did, if it did anything worth saying (a restore).
  const [notice, setNotice] = useState<string | null>(startupNotice);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Bumped after anything that writes to the corpus, so Home re-reads its
  // status strip instead of showing figures from when it first mounted.
  const [refreshToken, setRefreshToken] = useState(0);
  const [openingArticle, setOpeningArticle] = useState<string | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [definingIndex, setDefiningIndex] = useState<number | null>(null);
  // A round's own definition pass, kept apart from the article's: it runs in the
  // background, and must not show as busy on an article opened meanwhile.
  const [roundDefining, setRoundDefining] = useState(false);
  const [roundDefiningIndex, setRoundDefiningIndex] = useState<number | null>(null);
  const [roundDefineFailure, setRoundDefineFailure] = useState<Failure | null>(null);
  const [generatingQuestions, setGeneratingQuestions] = useState(false);
  const [questionsFailure, setQuestionsFailure] = useState<Failure | null>(null);
  // The newest progress the questions screen has saved, carried back to the
  // article so its button says where the reader got to.
  const latestProgress = useRef<ComprehensionProgress | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateFailure, setRegenerateFailure] = useState<Failure | null>(null);
  // The study choice: which sources are on offer, and whether it is open.
  const [studyOpen, setStudyOpen] = useState(false);
  const [studyChoices, setStudyChoices] = useState<
    Awaited<ReturnType<typeof studyOptions>> | null
  >(null);
  // Kept apart from the Home advisory above. Enrichment is run from the reader,
  // and raising its outcome into state only Home renders is how a failed
  // translation came to look like a control that does nothing.
  const [enrichFailure, setEnrichFailure] = useState<Failure | null>(null);
  const [enrichNotice, setEnrichNotice] = useState<string | null>(null);
  const [reading, setReading] = useState<CurrentReading | null>(null);

  // Fetches the code-split Capacitor plugin chunks now, while this page is
  // known to match what the server is serving. See warmPlatformPlugins.
  useEffect(() => {
    void warmPlatformPlugins();
  }, []);

  // Confirms to the native layer that this bundle came up. An over-the-air
  // update that is never confirmed is rolled back at the next launch, so this
  // running is what makes an update stick — see notifyBundleHealthy. It sits in
  // a mount effect because reaching here means the tree actually rendered.
  useEffect(() => {
    void notifyBundleHealthy();
  }, []);

  // Checks what is actually in the documents directory against what the app
  // thinks it downloaded. A model download can outlive the process that started
  // it, so the file can arrive with nothing left to record it — and without this
  // Settings would offer to fetch gigabytes that are already there.
  useEffect(() => {
    void reconcileDownloadedModels(DOWNLOADABLE_MODELS.map((model) => model.filename));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getLastBackupAt().then((at) => {
      if (!cancelled) setLastBackupAt(at);
    });
    // Read from storage, not remembered in state: losing it on every launch is
    // exactly what this answers.
    void currentReading().then((current) => {
      if (!cancelled) setReading(current);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  // A definition pass's result goes onto the round on screen, if it is still
  // that round; either way it is already saved, words and all.
  const showUpdatedRound = useCallback((updated: Round) => {
    setScreen((current) =>
      current.name === 'reading' && current.round.id === updated.id
        ? { ...current, round: updated }
        : current,
    );
    setRefreshToken((n) => n + 1);
  }, []);

  // Defines the round's undefined words in the background, so they have a
  // definition to show when tapped and a flashcard to make. The round is
  // readable meanwhile: most words already had a definition on hand.
  const handleDefineRound = useCallback(
    (round: Round) => {
      if (undefinedWordCount(round) === 0) return;
      setRoundDefineFailure(null);
      setRoundDefining(true);
      defineRoundWords(round, config)
        .then(showUpdatedRound)
        .catch((error: unknown) => setRoundDefineFailure(describeFailure(error)))
        .finally(() => setRoundDefining(false));
    },
    [config, showUpdatedRound],
  );

  const handleDefineRoundWord = useCallback(
    (round: Round, index: number, replace = false) => {
      setRoundDefineFailure(null);
      setRoundDefiningIndex(index);
      defineRoundWord(round, index, config, replace)
        .then(showUpdatedRound)
        .catch((error: unknown) => setRoundDefineFailure(describeFailure(error)))
        .finally(() => setRoundDefiningIndex(null));
    },
    [config, showUpdatedRound],
  );

  const handleStartRound = useCallback(
    (roundType: RoundType) => {
      setFailure(null);
      setGenerating(roundType);
      createRound(roundType, config)
        .then((round) => {
          setRoundDefineFailure(null);
          navigate(() => setScreen({ name: 'reading', round }));
          handleDefineRound(round);
        })
        .catch((error: unknown) => setFailure(describeFailure(error)))
        .finally(() => setGenerating(null));
    },
    [config, handleDefineRound],
  );

  // REQ-I6: history-only rounds carry no segments and are not re-readable.
  const handleReplayRound = useCallback((round: Round) => {
    if (round.segments.length === 0) {
      setFailure({
        message: 'That round is history only — its text was not stored.',
        detail: null,
        settingsWillHelp: false,
      });
      return;
    }
    setFailure(null);
    setRoundDefineFailure(null);
    navigate(() => setScreen({ name: 'reading', round }));
  }, []);

  const handleFinishReading = useCallback(
    (round: Round, notKnownIndices: number[]) => {
      void finishRound(round, notKnownIndices).then(() => setRefreshToken((n) => n + 1));
      // REQ-14: completing any activity returns here.
      navigate(() => setScreen({ name: 'home' }));
    },
    [],
  );

  // Clearing the advisory on navigation matters: it names a precondition the
  // user has just gone off to fix, so leaving it up makes a successful fix look
  // like a failed one.
  // REQ-20: batch generation runs only from this action, never on a schedule.
  const handleGenerateBatch = useCallback(() => {
    setFailure(null);
    setBusy('batch');
    generateBatch(config)
      .then((result) => {
        const warning = result.oversized ? ' Batch is past the recommended size.' : '';
        const gaps = result.missingSentences > 0
          ? ` ${result.missingSentences} card(s) have no example sentence.`
          : '';
        // Words met and flagged but never translated cannot be cards (REQ-23),
        // and staying silent about them makes a short batch look like a bug.
        const blocked = result.untranslated > 0
          ? ` ${result.untranslated} more are waiting on a translation.`
          : '';
        setNotice(
          `Batch ready: ${result.batch.wordIds.length} cards.${warning}${gaps}${blocked}`,
        );
        setRefreshToken((n) => n + 1);
      })
      .catch((error: unknown) => setFailure(describeFailure(error)))
      .finally(() => setBusy(null));
  }, [config]);

  // Studying starts with a choice of what to study, so the primary action opens
  // that choice. The counts are read fresh each time it opens: they move with
  // every reading and every answered card, and a stale one would be choosing
  // between two numbers that are no longer true.
  const handleStudyBatch = useCallback(() => {
    setFailure(null);
    setNotice(null);
    setStudyOpen((open) => !open);
    setStudyChoices(null);
    setBusy('study');
    studyOptions(config)
      .then(setStudyChoices)
      .catch((error: unknown) => setFailure(describeFailure(error)))
      .finally(() => setBusy(null));
  }, [config]);

  const handleChooseStudy = useCallback(
    (sourceId: StudySourceId) => {
      setFailure(null);
      setBusy('study');
      startDrillSession(sourceId, config)
        .then((session) => {
          if (session.queue.length === 0) {
            setNotice('Nothing to drill there yet.');
            return;
          }
          setStudyOpen(false);
          navigate(() =>
            setScreen({
              name: 'drill',
              queue: session.queue,
              corpus: session.corpus,
              sentences: session.batch?.exampleSentences ?? {},
            }),
          );
        })
        .catch((error: unknown) => setFailure(describeFailure(error)))
        .finally(() => setBusy(null));
    },
    [config],
  );

  // The whole corpus as one blob (§13). Not automatic: writing over the only
  // backup is not something to do on a timer, and REQ-15 rules out background
  // work the learner did not ask for.
  const handleSyncNow = useCallback(() => {
    setFailure(null);
    setNotice(null);
    setBusy('sync');
    backUpNow(config.categories)
      .then((result) => {
        setNotice(`Backed up ${result.words} words and ${result.rounds} rounds.`);
        setRefreshToken((n) => n + 1);
      })
      .catch((error: unknown) => setFailure(describeFailure(error)))
      .finally(() => setBusy(null));
  }, [config]);

  // Articles are third-party reading material, not generated rounds: they never
  // reach the selector. What they do share is the corpus — finishing one writes
  // Words through the same ingestion a round uses.
  const handleOpenArticle = useCallback(
    (id: string, lesson: ListeningLesson | null = null) => {
    setFailure(null);
    setEnrichFailure(null);
    setEnrichNotice(null);
    setQuestionsFailure(null);
    setOpeningArticle(id);
    Promise.all([
      openArticle(id, glossLanguageFor(config.generation.arabicOnlyDefinitions)),
      storedComprehension(id).then(async (comprehension) => ({
        comprehension,
        comprehensionProgress: comprehension ? await loadComprehensionProgress(comprehension) : null,
      })),
    ])
      .then(([
        { article, segments, flaggedIndices, untranslated, resumeAt, titleOffset },
        { comprehension, comprehensionProgress },
      ]) =>
        navigate(() =>
          setScreen({
            name: 'article',
            article,
            segments,
            flaggedIndices,
            untranslated,
            resumeAt,
            titleOffset,
            comprehension,
            comprehensionProgress,
            lesson,
          }),
        ),
      )
      .catch((error: unknown) => setFailure(describeFailure(error)))
      .finally(() => setOpeningArticle(null));
    },
    [config],
  );

  // REQ-A10: asked for, never automatic — it is a model call on the reader's
  // own key, and REQ-15 rules out spending it unprompted.
  const handleEnrich = useCallback(() => {
    if (screen.name !== 'article') return;
    const { article, segments, flaggedIndices } = screen;
    setEnrichFailure(null);
    setEnrichNotice(null);
    setEnriching(true);
    enrichArticle(article, segments, config)
      .then(({ result, segments: filled }) => {
        setScreen({
          ...screen,
          segments: filled,
          flaggedIndices,
          untranslated: result.requested - result.filled,
          resumeAt: null, // already on screen; do not jump them back
        });
        // Both counts are mentioned only when there is one, and both are said
        // plainly. Discarded answers came back and were thrown away for being
        // unusable, which is the difference between a model worth leaving on
        // and one worth turning off; unanswered words are ones no model
        // returned anything for, and saying nothing about them would leave the
        // offer to translate silently reappearing for the same words.
        setEnrichNotice(
          `Translated ${result.filled} of ${result.requested} words.` +
            (result.rejected > 0 ? ` ${result.rejected} unusable answers discarded.` : '') +
            (result.unanswered > 0 ? ` ${result.unanswered} came back unanswered.` : ''),
        );
      })
      .catch((error: unknown) => setEnrichFailure(describeFailure(error)))
      .finally(() => setEnriching(false));
  }, [screen, config]);

  // The per-tap counterpart to handleEnrich: translate the one word the reader
  // is looking at. Keeps the reader in place (resumeAt: null) and re-derives the
  // panel from the replaced segments — the gloss appears where the button was.
  const handleDefineWord = useCallback(
    (index: number, replace = false) => {
      if (screen.name !== 'article') return;
      const { article, segments, flaggedIndices } = screen;
      const target = segments[index];
      if (!target) return;
      setEnrichFailure(null);
      setDefiningIndex(index);
      // The sentence goes with it: a word alone is a recall question for the
      // model, a word in its sentence is a reading question.
      enrichWord(article, target.text, config, {
        replace,
        context: sentenceAround(segments, index),
      })
        .then(({ segments: filled }) => {
          setScreen({
            ...screen,
            segments: filled,
            flaggedIndices,
            resumeAt: null,
          });
        })
        .catch((error: unknown) => setEnrichFailure(describeFailure(error)))
        .finally(() => setDefiningIndex(null));
    },
    [screen, config],
  );

  // Asked for, never automatic: a model call on the reader's key (REQ-15).
  // The set is stored, so the button reads "Questions" from then on, and
  // opening it straight away is what the tap was for.
  const handleGenerateQuestions = useCallback(() => {
    if (screen.name !== 'article') return;
    const from = screen;
    setQuestionsFailure(null);
    setGeneratingQuestions(true);
    createComprehension(from.article, config)
      .then((comprehension) => {
        // Only if the reader is still on this article: leaving while it ran
        // must not pull them back into it.
        setScreen((current) =>
          current.name === 'article' && current.article.id === from.article.id
            ? {
                ...current,
                comprehension,
                comprehensionProgress: emptyProgress(comprehension, Date.now()),
                resumeAt: null,
              }
            : current,
        );
      })
      .catch((error: unknown) => setQuestionsFailure(describeFailure(error)))
      .finally(() => setGeneratingQuestions(false));
  }, [screen, config]);

  // A fresh set replaces the old one and its progress. The screen is swapped
  // over to the new set rather than sent back to the article: asking for new
  // questions is asking to answer them.
  const handleRegenerateQuestions = useCallback(() => {
    if (screen.name !== 'questions') return;
    const { returnTo } = screen;
    setRegenerateFailure(null);
    setRegenerating(true);
    createComprehension(returnTo.article, config)
      .then(async (comprehension) => {
        const progress = emptyProgress(comprehension, Date.now());
        await saveComprehensionProgress(progress);
        latestProgress.current = progress;
        setScreen((current) =>
          current.name === 'questions' && current.returnTo.article.id === returnTo.article.id
            ? {
                name: 'questions',
                comprehension,
                progress,
                returnTo: { ...current.returnTo, comprehension, comprehensionProgress: progress },
              }
            : current,
        );
      })
      .catch((error: unknown) => setRegenerateFailure(describeFailure(error)))
      .finally(() => setRegenerating(false));
  }, [screen, config]);

  const handleOpenQuestions = useCallback(() => {
    if (screen.name !== 'article' || !screen.comprehension) return;
    const returnTo = screen;
    const comprehension = screen.comprehension;
    const progress = screen.comprehensionProgress ?? emptyProgress(comprehension, Date.now());
    latestProgress.current = progress;
    setRegenerateFailure(null);
    navigate(() => setScreen({ name: 'questions', comprehension, progress, returnTo }));
  }, [screen]);

  const handleFinishArticle = useCallback(
    (
      article: Article,
      segments: ResolvedSegment[],
      notKnownIndices: number[],
      lesson: ListeningLesson | null = null,
    ) => {
      void finishArticle(
        article,
        segments,
        notKnownIndices,
        glossLanguageFor(config.generation.arabicOnlyDefinitions),
      ).then(() => setRefreshToken((n) => n + 1));
      // A transcript goes back to its lesson, where the vocabulary is.
      navigate(() => setScreen(lesson ? { name: 'lesson', lesson } : { name: 'home' })); // REQ-14
    },
    [config],
  );

  const handleBackHome = useCallback(() => {
    setFailure(null);
    setNotice(null);
    // Returning from a drill or a round means the corpus likely moved.
    setRefreshToken((n) => n + 1);
    navigate(() => setScreen({ name: 'home' }));
  }, []);

  const handleNavigate = useCallback((tab: NavTab) => {
    setFailure(null);
    setNotice(null);
    setStudyOpen(false);
    // Anything that writes to the corpus may have happened since these screens
    // last read it, so they re-read on every arrival.
    setRefreshToken((n) => n + 1);
    navigate(() => setScreen({ name: tab }));
  }, []);

  const handleOpenSettings = useCallback(() => {
    setFailure(null);
    navigate(() => setScreen({ name: 'settings' }));
  }, []);

  /**
   * Wraps a screen so the no-view-transitions fallback has an element to fade.
   * Keyed by screen name so React remounts it on a change and the animation
   * runs again — without the key it would play once, on first mount.
   *
   * Opacity only, deliberately: a transform here would become the containing
   * block for the gloss panel and the bottom nav, which are fixed, and drag
   * them out of place for the length of the animation.
   */
  const screenFrame = (view: ReactNode) => (
    <div className="screen-transition" key={screen.name}>
      {view}
    </div>
  );

  // The four destinations share the bar; reading and drilling do not (§5.1).
  // Home carries its own gear in its header, beside sync; Settings needs none.
  const withNav = (tab: NavTab, view: ReactNode) => (
    <>
      {screenFrame(
        <>
          {view}
          {tab !== 'home' && tab !== 'settings' && <SettingsButton onOpen={handleOpenSettings} />}
        </>,
      )}
      <BottomNav active={tab} onNavigate={handleNavigate} />
    </>
  );

  if (screen.name === 'speaking') {
    return withNav('speaking', <SpeakingScreen onOpenSettings={handleOpenSettings} />);
  }

  if (screen.name === 'listening') {
    return withNav(
      'listening',
      <ListeningScreen
        onOpenLesson={(lesson) => navigate(() => setScreen({ name: 'lesson', lesson }))}
      />,
    );
  }

  if (screen.name === 'lesson') {
    const { lesson } = screen;
    return screenFrame(
      <ListeningLessonScreen
        lesson={lesson}
        onExit={() => navigate(() => setScreen({ name: 'listening' }))}
        onAudio={() =>
          // With a transcript, the recording plays above it in the reader, so
          // its words are tapped exactly as an article's are.
          lesson.transcript
            ? handleOpenArticle(transcriptArticleId(lesson), lesson)
            : navigate(() => setScreen({ name: 'lessonAudio', lesson }))
        }
        onVocab={() => {
          // A failed read is not worth a failure: the deck still opens, at
          // the top, as it did before progress was kept.
          void loadLessonVocabProgress(lesson.id)
            .catch(() => null)
            .then((resume) =>
              navigate(() =>
                setScreen({
                  name: 'lessonVocab',
                  lesson,
                  queue: lessonWords(lesson, Date.now()).map((word) => ({
                    word,
                    mode: 'flashcard' as const,
                  })),
                  resume,
                }),
              ),
            );
        }}
      />,
    );
  }

  if (screen.name === 'lessonAudio') {
    const { lesson } = screen;
    return screenFrame(
      <ListeningAudioScreen
        lesson={lesson}
        onExit={() => navigate(() => setScreen({ name: 'lesson', lesson }))}
      />,
    );
  }

  // The study screen as it is, flashcards only. The deck's English is the only
  // definition these words have, so it is the answer side whatever the
  // Arabic-only setting says. Nothing is written to the corpus — these are not
  // corpus words and have no schedule — but the session itself is saved as it
  // goes, so the deck reopens where it was left.
  if (screen.name === 'lessonVocab') {
    const { lesson, queue, resume } = screen;
    return screenFrame(
      <DrillScreen
        queue={queue}
        corpus={[]}
        sentences={{}}
        exitLabel="Lesson"
        persist={false}
        glossLanguage="english"
        flashcardsOnly
        resume={resume}
        onSnapshot={(snapshot) => {
          void saveLessonVocabProgress(lesson.id, snapshot).catch(() => undefined);
        }}
        onExit={() => navigate(() => setScreen({ name: 'lesson', lesson }))}
      />,
    );
  }

  if (screen.name === 'stats') {
    return withNav('stats', <StatsScreen onReplayRound={handleReplayRound} />);
  }

  if (screen.name === 'library') {
    return withNav(
      'library',
      <LibraryScreen onOpenArticle={handleOpenArticle} opening={openingArticle} />,
    );
  }

  if (screen.name === 'article') {
    const { article, segments, flaggedIndices, resumeAt, titleOffset, lesson } = screen;
    return screenFrame(
      <ReadingScreen
        segments={segments}
        titleAr={article.titleAr}
        initialNotKnown={flaggedIndices}
        titleOffset={titleOffset}
        resumeAt={resumeAt}
        onProgress={(index) => {
          void saveReadingProgress(article.id, index, segments.length);
        }}
        onExit={{
          label: lesson ? 'Lesson' : 'Articles',
          run: () => {
            // The place is already stored; refresh so Home offers it back.
            setRefreshToken((n) => n + 1);
            navigate(() => setScreen(lesson ? { name: 'lesson', lesson } : { name: 'library' }));
          },
        }}
        onToggleNotKnown={(index, flagged) => {
          // Written as it is tapped, not at Finish: backing out of a long
          // article should not cost the reader everything they noticed in it.
          // Kept in step here too, so returning from the questions restores
          // the flags made since the article was opened.
          setScreen((current) =>
            current.name === 'article'
              ? {
                  ...current,
                  flaggedIndices: flagged
                    ? [...new Set([...current.flaggedIndices, index])]
                    : current.flaggedIndices.filter((i) => i !== index),
                }
              : current,
          );
          void setArticleFlag(article, segments, index, flagged)
            .then(() => setRefreshToken((n) => n + 1))
            .catch((error: unknown) => setEnrichFailure(describeFailure(error)));
        }}
        enrich={{
          count: screen.untranslated,
          busy: enriching,
          run: handleEnrich,
          failure: enrichFailure,
          notice: enrichNotice,
          onOpenSettings: handleOpenSettings,
        }}
        // Offered on a lesson's transcript as on an article: the questions are
        // written from the text, and are stored under the transcript's own id.
        questions={{
          ready: screen.comprehension !== null,
          openLabel: screen.comprehension
            ? questionsLabel(screen.comprehension, screen.comprehensionProgress)
            : 'Questions',
          busy: generatingQuestions,
          generate: handleGenerateQuestions,
          open: handleOpenQuestions,
          failure: questionsFailure,
          onOpenSettings: handleOpenSettings,
        }}
        onDefineWord={handleDefineWord}
        onRedefineWord={(index) => handleDefineWord(index, true)}
        definingIndex={definingIndex}
        media={
          lesson ? (
            <LessonPlayer lesson={lesson} />
          ) : (
            <ArticleMedia
              imageUrl={article.imageUrl}
              videoUrl={article.videoUrl}
              title={article.titleEn ?? article.titleAr}
            />
          )
        }
        attribution={
          lesson
            ? null
            : { label: 'Al Jazeera Learning Arabic — read the original', url: article.sourceUrl }
        }
        onFinish={(notKnownIndices) =>
          handleFinishArticle(article, segments, notKnownIndices, lesson)
        }
      />,
    );
  }

  if (screen.name === 'questions') {
    const { comprehension, progress, returnTo } = screen;
    return screenFrame(
      <QuestionsScreen
        // Remounted for a new set, so nothing from the old one carries over.
        key={comprehension.createdAt}
        titleAr={returnTo.article.titleAr}
        textName={returnTo.lesson ? 'transcript' : 'article'}
        set={comprehension}
        initialProgress={progress}
        onSave={(next) => {
          latestProgress.current = next;
          // A failed write is not worth interrupting an answer for; the next
          // change writes the whole record again.
          void saveComprehensionProgress(next).catch(() => undefined);
        }}
        onGrade={(question, answer) => gradeAnswer(returnTo.article, question, answer, config)}
        onOpenSettings={handleOpenSettings}
        regenerate={{
          run: handleRegenerateQuestions,
          busy: regenerating,
          failure: regenerateFailure,
        }}
        // Back to the end of the text, where the button that led here sits.
        onExit={() =>
          navigate(() =>
            setScreen({
              ...returnTo,
              comprehensionProgress: latestProgress.current ?? progress,
              resumeAt: Math.max(returnTo.segments.length - 1, 0),
            }),
          )
        }
      />,
    );
  }

  if (screen.name === 'settings') {
    return withNav('settings', <SettingsScreen />);
  }

  if (screen.name === 'drill') {
    return screenFrame(
      <DrillScreen
        queue={screen.queue}
        corpus={screen.corpus}
        sentences={screen.sentences}
        onExit={handleBackHome}
      />,
    );
  }

  if (screen.name === 'reading') {
    const { round } = screen;
    return screenFrame(
      <ReadingScreen
        segments={round.segments}
        titleAr={round.titleAr}
        onExit={{ label: 'Home', run: handleBackHome }}
        // The article reader's definition controls. A new round starts this
        // pass on its own; the button is there to retry it or to start it on
        // an older round that has gaps.
        enrich={{
          count: undefinedWordCount(round),
          busy: roundDefining,
          run: () => handleDefineRound(round),
          failure: roundDefineFailure,
          notice: null,
          onOpenSettings: handleOpenSettings,
        }}
        onDefineWord={(index) => handleDefineRoundWord(round, index)}
        onRedefineWord={(index) => handleDefineRoundWord(round, index, true)}
        definingIndex={roundDefiningIndex}
        onFinish={(notKnownIndices) => handleFinishReading(round, notKnownIndices)}
      />,
    );
  }

  return withNav(
    'home',
    <HomeScreen
      onStartRound={handleStartRound}
      onReplayRound={handleReplayRound}
      onOpenSettings={handleOpenSettings}
      generating={generating}
      busy={busy}
      notice={notice}
      onGenerateBatch={handleGenerateBatch}
      onStudyBatch={handleStudyBatch}
      reading={
        reading && {
          titleAr: reading.article.titleAr,
          progress: reading.progress,
          resume: () => handleOpenArticle(reading.article.id),
        }
      }
      studyOptions={studyChoices}
      studyOpen={studyOpen}
      onChooseStudy={handleChooseStudy}
      onSyncNow={handleSyncNow}
      lastBackupAt={lastBackupAt}
      refreshToken={refreshToken}
      failure={failure}
    />
  );
}

export function App({ startupNotice = null }: { startupNotice?: string | null }) {
  return (
    <ConfigProvider>
      <AppScreens startupNotice={startupNotice} />
    </ConfigProvider>
  );
}
