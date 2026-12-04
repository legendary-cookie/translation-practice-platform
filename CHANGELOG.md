# Changelog

## Unreleased

- Offline check:
  - A key term must start a word, so "operating" no longer counts inside "cooperating". Hyphens and spaces are interchangeable, and ё equals е.
  - Translated paragraphs are paired with source paragraphs by content. A skipped middle paragraph is now reported as missing, and the later rows still compare the right paragraphs. This also catches a skipped paragraph hidden by an added one when the counts match.
  - The always-passing "closeness" check is removed. Rough similarity is still shown, labelled as not a grade.
  - Figures keep their sign: "-5%", "−3.2", "负3.2%", "零下5度", "minus 5" and "минус 5" are negative, and "+5" no longer satisfies "-5". Hyphens ("COVID-19"), range dashes and list bullets are not signs.
  - Figures written in parts are read as one number: 1万5000 = 15 000, 3亿2000万 = 320 million, "1 млн 200 тыс." = 1.2 million.
  - A figure the check cannot confirm is shown as "Check by hand" instead of passing or failing. This covers a sign written in words on one side only ("-5%" and "fell by 5%"), and a number written in words in the translation ("three projects", "三个项目", "три проекта").
- The overall AI practice estimate now weights meaning transfer (accuracy 40%, terminology 20%, grammar 15%, fluency 15%, task and style 10%) and is at most 25 points above accuracy. A translation with accuracy 0 and four perfect scores now gets 25 instead of 80. Home, Progress and feedback pages recompute saved written sessions from their dimension scores, so old and new sessions compare on one scale. Mock exam totals saved earlier keep the old formula.
- Home shows an offline-only mock exam as "Offline check" instead of "0 / N".
- Mock exam clock:
  - Saving answers between clock ticks no longer gives back time after a reload. The run records when its remaining time was last accurate, and only the clock moves that.
  - Choosing Save and Exit after a reload during evaluation no longer charges the paused time.
  - Resuming no longer drops up to a second at the first tick.
- A mock exam in progress keeps a copy of the exam it was started with, so an app update that changes or retires that exam no longer blocks resuming it. A damaged copy is ignored in favour of the installed exam of the same version. The copy stays out of the per-keystroke recovery journal. Attempts saved by earlier versions that can no longer be resumed show their saved answers read-only, so they can be copied before discarding. The catalog and the resume handler now agree on which attempts can resume.
- Review cards:
  - An edit, grade, mastered toggle or delete made in one tab can no longer overwrite or remove a newer change from another tab, or recreate a card deleted there.
  - After an edit conflict, your text stays in the form. Saving again replaces the other version, or keeps your text as a new card if the original was deleted.
  - A revealed answer belongs to the card it was revealed on, so a refresh from another tab cannot send a grade to a different card.
  - Other open tabs refresh when cards change, and cards that fall due while the page is open now appear within 30 seconds.
- Known limits:
  - A tab still running a version from before this change does not know about clock anchors or card revisions. It can still save over them until it is reloaded. The clock check discards an anchor whose remaining time no longer matches, which limits the effect on exam time.
  - Finishing a section or typing between two clock ticks is not yet settled to the exact second.
  - The JSON export does not yet include answers that exist only in the recovery journal.
- Remove unused code.

## 0.2.1 — 2026-12-04 (QA)

- Fix the offline service worker, which never installed in 0.2.0 because it tried to cache four audio files removed in the CATTI 3 rework. The build now fails if the worker lists a missing file, and the packaged-app check requires an active worker.
- Offline figure check:
  - One figure in the translation accounts for one distinct source figure, so "15" and "15%" can no longer both be satisfied by one "15%". A figure the source repeats may still be translated once ("both grew by 15%").
  - Calendar months count as figures: 2024年3月 = March 2024 = в марте 2024 года = 2024-03-01. 3个项目 is not satisfied by "March", and "the Long March" or "Theresa May" are not read as months.
  - A Russian comma is read as a decimal point.
- The session-only cloud API key is used only with the endpoint it was typed for. If the endpoint changes to another service, the key is withheld and the form says so.
- Update Electron to 44.12.1 and patch build-tool advisories (`npm audit fix`). Shipped code has no known advisories; 8 remain in build tooling only.
- Add an improvement audit: [docs/reviews/2026-12-04-improvement-audit.md](docs/reviews/2026-12-04-improvement-audit.md).

## 0.2.0 — 2026-11-10 (QA)

- Focus the trainer on CATTI Level 3 and Chinese ↔ English / Chinese ↔ Russian.
- Remove MTI and CATTI Level 2.
- Replace the short practice snippets with 20 original CATTI 3-style passages (news, report, culture and science texts in 4–6 paragraphs), each with a paragraph-aligned reference translation (参考译文).
- Add an offline check that needs no AI: paragraph count, figures (handles 万/亿/万亿, млн/тыс, ranges, decimal commas), key terms, length, and rough similarity to the reference, with a side-by-side Source / Your translation / Reference table.
- Add provisional CATTI 3 exam profiles for English ↔ Chinese and Russian ↔ Chinese. By default the exam report shows the offline check and reference translations, so no AI is needed; AI feedback is an optional tick box when submitting.
- Remove obsolete language assets, exam variants and practice-level selectors; safely fall back from old preferences.
- Refresh the README and user guide screenshots and the captioned walkthrough video for the new version.

## 0.1.1 — 2026-10-16 (QA)

- Fix an Android WebView speech-capability probe that could terminate interpreting.
- Improve route focus, confirmation dialogs, exam passage keyboard navigation, source scrolling and contrast.
- Add English/Chinese accessibility checks and an isolated physical-phone QA variant.
- Use Qwen3.5 4B with WebLLM 0.2.85, constrained written feedback, source coverage and literal evidence IDs. Smaller tested models did not meet the basic check.
- Verify physical-phone drafts, lifecycle, Chinese interface and local microphone save/replay/deletion.
- Document observed reader output, TalkBack formatting announcements and qualification limits.
- Resolve PR follow-up for interrupted deletion, consistent exports, audio import limits, unsaved interpreting confirmation, stale-tab starts, cloud URL/key normalization, active review dates and dark report readability.
- Explicitly prepare the Electron binary during Windows packaging for clean CI installs.
- Keep lazy cache writes alive, avoid the AI runtime on first-launch capability checks, make exam evaluation progress accessible and report partial preference-reset failures with a retry.

Windows packages are unsigned and Android packages are debug-signed. Android local AI remains gated. Model scores remain fallible practice estimates.
