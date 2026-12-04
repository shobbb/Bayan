# ARTICLE SOURCE — AL JAZEERA LEARNING ARABIC

Published articles from `learning.aljazeera.net`, rendered in Bayan's reader.

This records what the source actually contains, as measured against a saved dump
of 325 lesson pages — several assumptions in the original plan turned out to be
wrong, and the corrections are the useful part of this document.

---

## 1. WHAT AN ARTICLE IS HERE

An `Article` is **not** a `Round`, and deliberately not a Round with empty
fields.

`REQ-A1` Articles never reach `domain/selector`. They are fixed text: no target
words can be injected, so `wordDraw` has nothing to do, and their level/series
taxonomy is not in `config/categories.ts`. Feeding them to the bandit fails in
both directions — `scoreArms` filters observations to the configured arm set, so
their flag rates would be *silently dropped*; and mapping them onto configured
topics would let publisher-written text set difficulty rewards for arms that
plan generated text.

`REQ-A2` The corpus is shared. Reading an article writes `Word` rows through
`ingestRoundWords`, exactly as a generated round does, so a word met in an
article earns a `seenCount`, joins batches, and appears in stats as the same
word. There is one set of counting rules, not two.

`REQ-A3` Attribution is mandatory and always visible: source name and a link to
the original, in the reader header.

---

## 2. THE SOURCE, AS MEASURED

From 325 saved pages (elementary + intermediate):

| Fact | Figure |
|---|---|
| Articles with body text | 284 |
| Bodies fully vowelled | 274 |
| Articles with a thumbnail | 284 — all of them, once Brightcove stills are resolved |
| Articles with a video embed | 50 |
| Articles with neither image nor video | 0 |
| Publisher gloss pairs | 3,577 |
| Articles with no body at all | 41 — all video lessons, no transcript |
| Levels, as the publisher labels them | 211 intermediate, 50 introductory, 23 elementary |
| Distinct subject tags | 16, multi-label |

### 2.1 The vowelled body is already served

Every lesson ships **two** body containers. The page's tashkeel toggle only
flips visibility between them:

```html
<div class="original-body body-text">…</div>          <!-- unvowelled -->
<div class="formilized-body body-text hidden">…</div>  <!-- fully vowelled -->
```

Median diacritic density of the vowelled variant is 0.81. No headless render is
needed, and no auto-vowelling is ever attempted (§5.2 forbids guessing at
diacritics).

### 2.2 Everything worth having is behind a class

No script-boundary heuristics are needed anywhere:

```html
<h1 class="page-header">ARABIC<span class="lang">ENGLISH</span></h1>
<div class="phrases-row"><span class="arabic">تَظُنُّهُ</span><span class="locale lang">You believe it is</span></div>
```

Vocabulary is `#block-views-block-phrases-sidebar-block-1`, expressions are
`block-2`. Both sit in an `<aside>`, a sibling of `<article>` — not below the
body, so "parse between the toolbar and the مفردات heading" is wrong. Parse by
container.

### 2.3 Things that are not true of this source

- `إخفاء النص` appears on only 62 of 325 pages. It is not a usable fence.
- **Level is not on the article page.** All seven level labels appear on every
  page, because they are site navigation. It comes from the index — and the
  crawl directory is not that level, see §2.4.
- **Titles are not unique, and the manifest is not keyed by one.** Two pairs of
  articles share a title exactly. The manifest is positional: entry *N-1*
  belongs to `NNNN_*.html`, which holds for all 325 files.
- **The body container holds text the page never shows.** Four articles carry a
  Brightcove asset id, a video GUID and a poster GUID in `display:none` table
  cells, inside the body itself — so stripping tags alone puts
  `6122168460001 85d19f50-… video` at the end of the article. Stripping
  `<script>`/`<style>` is not enough; hidden text has to go too (REQ-A17).
- Paragraphs are `<p>` on some articles and `<div>` on others; keying on `<p>`
  alone loses 78 of 325.
- Numeric article ids observed run 21786–21995, and other URL families exist
  (`/en/asktheteacher/pages/…`), so id-range enumeration is unsafe.
- Only 91 of 325 carry video, not "most" — and of the 284 with body text, 50
  do. The site embeds its own interactive exercises in iframes too (391 of
  them), so an iframe is not evidence of video; match on the host.
- All `og:image` URLs are served over `http://`, which a page on `https://`
  refuses as mixed content. Rewrite the scheme.

### 2.4 The metadata sidecar

Three things worth having are on neither the article page nor the index, and
arrive as `src/assets/articles/metadata.csv`, joined on url. 283 of the 284
articles match; the odd one out simply has no row and carries nulls.

| Field | What it is |
|---|---|
| `topics` | Publisher subjects, pipe-delimited and **multi-label**. 16 of them |
| `aj_level` | The publisher's real level |
| `words` | Body length |
| `difficulty` | Quintile, 1–5 |

`REQ-A13` The sidecar's level supersedes the crawl directory. The directory is
only which index page a file came from, and it is coarser than the publisher's
own ladder: **50 articles filed under elementary/intermediate are published as
Introductory**, a level the two-way crawl had nowhere to put. The library's
ladder is introductory → elementary → intermediate.

`REQ-A14` Each card shows the publisher's level (`aj_level`: Introductory,
Elementary, Intermediate) as a coloured word, not `difficulty`. `difficulty`
was a quintile of the share of each article's vocabulary that was unknown *to
one learner at one moment*: it never updated as they learned, judged words
alone, and bore no relation to the publisher's levels (its five steps held the
Introductory articles almost evenly). It stays in the data, unshown.

The library is **not** sorted by it. Every card states its own step, so
reordering the grid underneath the reader answers a question they can already
see the answer to.

`REQ-A14a` The step is colour-coded and never colour-carried. The five hues are
their own ramp in `tokens.css`, kept clear of `--signal`, which REQ-D2 reserves
for what is interactive; each clears 4.5:1 against its own ground in both
themes. The word is always written out, because a green-to-red ramp is the
classic red/green trap and these five are not separable by lightness alone.

`REQ-A15` The corpus-relative columns are not imported. `unknown`,
`coverage_pct` and `unknown_per_100` are a snapshot against one corpus: the app
computes that live from the corpus it actually has, and a figure frozen at
import would be wrong the moment anything was learned. `tashkeel` is skipped for
a different reason — it disagrees with the diacritic density measured from the
bodies here (all 10 articles this import finds unvowelled are flagged `Y`), and
an unexplained flag does not override a measurement.

`REQ-A16` Article topics are not bandit arms. They are the publisher's subjects
and are not the topic arms in `config/categories.ts` even where a word
coincides; mapping them across is exactly the failure REQ-A1 describes. They
filter the library and do nothing else.

---

## 3. INGESTION

`scripts/import_aljazeera.py` converts a saved dump into
`src/assets/articles/articles.json`, which ships as a build asset.

`REQ-A4` The app never crawls. Articles are static third-party content, so they
are converted offline and bundled. This removes pagination, rate limiting and
crawl idempotency from the app entirely, and means the text itself is always
available offline (REQ-D4).

`REQ-A9` Text is bundled; the publisher's images and video are not, and are
referenced at their original URLs. Every article has a thumbnail — the article
image where the publisher set one, otherwise the video's own still — so the
title-tile fallback in the library now only appears when an image fails to load. Two consequences to be honest about: media
does not work offline, and loading it is a request to a third party. The image
loads with the article and falls back to a plain surface when it fails. The
video does **not** load until the reader taps play — a heavy player frame on
every article open would be wasteful when most readings never watch it, and
silently contacting a video host the moment a page of Arabic appears is not
something reading should do unasked.

`REQ-A5` The bundle is imported dynamically so it is code-split. It is roughly a
megabyte and only the library and reader need it.

`REQ-A17` Hidden text is removed before the body is read, by two independent
nets: the region the publisher marks `rs_skip` / `id="skip"`, and any element
inline-styled `display:none`. The skip region is scanned with a depth counter
rather than matched with a regex — it contains nested `<div>`s, and a non-greedy
match to the first `</div>` leaves most of the block, ids included, in the text.
Neither net alone is trustworthy, since both are assumptions about markup that
is not ours. The reader renders every word it is given as vocabulary, so
anything that reaches the body is something the learner is asked to read.

---

## 4. GLOSS RESOLUTION

`domain/articles/segment.ts`, pure and tested. In order:

1. a publisher **expression** — longest phrase wins, so an idiom stays one tap
2. a publisher **vocabulary** entry
3. the learner's own corpus
4. nothing

`REQ-A6` Publisher glosses outrank the corpus. They are editorial and were
written for *this* sentence; a corpus gloss was written for some other one.

`REQ-A7` Matching is by `LanguageProfile.normalize`, never a local
reimplementation (REQ-E7). The publisher's lists vowel words differently from
the bodies, so an exact-string index would miss most entries.

`REQ-A8` An Arabic word with no gloss gets an **empty** gloss, not `null`. Null
means punctuation and is dropped by ingestion; empty keeps the word tappable,
flaggable, and counted as seen, and lands it in the corpus with
`needsEnrichment` set (REQ-I5). Roughly 60% of an article's words arrive this
way — the publisher glosses only what its editors thought hard — so dropping
them would mean most of what is read never counts as read.

`REQ-A10` Words fused to a proclitic resolve through it. Arabic writes wa- (and),
fa-, bi-, li- and ka- with no space, so "وَفِي" arrives as a single token and
misses a lookup that would have found "فِي" — 13% of the untranslated
occurrences were this, not missing vocabulary. Stripping is only ever
*attempted*: the stripped form is used solely when it resolves to something
already known, because the same letters are ordinary root letters and وزير is
not wa- + زير. Identity is untouched; "وَفِي" still enters the corpus as its own
form, which is what REQ-29 says the app counts.

`REQ-A18` The headline is part of the segment stream, not a caption above it. It
is the densest Arabic on the page and usually carries the word the article is
about, so leaving it flat made the one line most worth a tap the only line that
refused one. It leads the same array the body continues, which is what makes a
word tapped there the same word — one index space, one ingestion, one set of
stored flags, one stored position — rather than a parallel set of rules.

That shifted every stored index by the length of the title, so a reading record
now says which base its indices were written against and is moved onto the
current one when the article is opened. Without that, adding the headline would
have slid every previously marked word quietly onto its neighbour.

`REQ-A11` Everything still untranslated is filled on request, per article, by a
batched model call. Results go to a **gloss cache**, not the corpus: a `Word`
means the learner has seen this, with counts and SRS state attached, so
translating an article's vocabulary before it is read would file thousands of
words as seen that were not. Reading is still what creates a `Word`.

`REQ-A12` Enrichment is never automatic. It spends the reader's own API key, so
it is offered and asked for (REQ-15). It is scoped to the article in front of
them rather than the library — 8,000 words up front is not a request anyone
made — and the cache is shared, so a word translated in one article is already
translated in the next.

**Measured coverage**: 7.7% from publisher glosses alone; 47% once the learner's
corpus and proclitic resolution are layered in. A median article leaves 52
distinct forms blank, which is one model call to fill.

---

## 5. OPEN

- Only elementary and intermediate are ingested; five more levels exist.
- `robots.txt` and terms of use have **not** been checked. The current design
  does not crawl, which makes this much less pressing, but redistribution of
  bundled text is a separate question from crawling and is unresolved.
- One article (`نَصَائِحُ بِسَحُورٍ مُتَوازِنٍ`) has no metadata row, so it has no
  topics and sorts last. Harmless, but it is a join of 283 against 284.
- The `tashkeel` column's meaning is unresolved — see REQ-A15. It is not the
  inverse of what is measured here either, so it is not simply mislabelled.
- Brightcove stills are resolved and checked in. They cannot be derived from a
  video id — they come from the Playback API, and the saved HTML cannot supply
  them because the player sets the poster from its own JavaScript at runtime —
  so `scripts/fetch_brightcove_posters.py` resolves them into
  `posters.json`, which the importer merges. Re-run it if the dump gains
  articles. YouTube needs none of this: `img.youtube.com` serves a still
  straight from the video id.
