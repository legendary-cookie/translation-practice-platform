# Lingo Practice: improvement audit (2026-12-04, v0.2.0 @ 2643901)

## What the app is for

A free, local-first trainer for the **CATTI Level 3 written-translation exam (三级笔译)**, Chinese ↔ English and Chinese ↔ Russian. A learner picks a passage, translates it, and gets an **offline check** (paragraph count, figures, key terms, length, rough closeness to a reference translation) plus the reference translation (参考译文) side by side. Optional AI feedback runs on a local model (WebLLM, Qwen3.5 4B, Windows GPU only) or a cloud endpoint the learner configures. Also: a timed mock exam, spaced-review cards, progress history and an audio interpreting mode. Ships as a Windows app (Electron) and an Android APK (Capacitor). No account, no server.

## How this was checked

| Check | Result |
| --- | --- |
| `tsc -b` | clean |
| `npm test` | 164/164 pass (4.4 s) |
| `npm audit --omit=dev` | 0 vulnerabilities in shipped code |
| `npm audit` (all) | 11 in build tooling: 1 critical (cross-spawn), 2 high (electron 44.8.0, tar), 8 moderate (electron-builder chain) |
| gitleaks (147 commits) | no leaks |
| fallow | maintainability 87.2; 6 unreferenced files are false positives (spawned by other scripts); 26 unused exports, 74 unused type exports |
| Service-worker install, real Edge + the app's own desktop server | **fails** (see A1) |
| Independent review | Codex `gpt-6.2-sol` (high), read-only; key claims re-checked by hand |

Already strong: Electron hardening (context isolation, sandbox, no Node, popups denied, navigation locked to origin, localhost-only server with traversal guard), careful storage race handling, honest "practice estimate" labelling, accessibility checks in CI, pinned CI actions.

## A. Fix now (bugs)

> **Status:** branch `fix/audit-quick-wins` fixes A1, A5 and the figure-matching parts of A2 (one-to-one matching, months, Russian decimal comma), and applies the Electron patch and `npm audit fix` from section E. Signs, compound magnitudes such as `1万5000` and "unchecked" states from A2, and everything else below, remain open.
>
> **Update:** branch `fix/audit-checks-and-scoring` fixes A3 (word-boundary key terms, content-based paragraph alignment, closeness gate removed), A4 (weighted overall score, offline-only mocks on Home) and D2. D3 was already done (`.playwright-mcp/` is in `.gitignore`). A6–A8 are next.
>
> **Update 2:** branch `fix/audit-exam-persistence` fixes A6 (clock anchor that saves cannot move), A7 (profile snapshot in each run; read-only answers for older stranded runs) and A8 (revisioned compare-and-set saves for review cards, cross-tab refresh, due-queue tick). Section A is now done except the A2 leftovers (signs, compound magnitudes, "unchecked" states). Open from the independent review: settling the clock at the exact moment of a user action, including recovery-journal answers in the JSON export, and making tabs on an older version reload before writing (a database version bump).
>
> **Update 3:** branch `fix/audit-figure-leftovers` finishes A2: explicit signs (symbols, 负/零下, minus/минус) must agree, compound magnitudes (`1万5000`, `3亿2000万`, `1 млн 200 тыс.`) read as one figure, and figures the check cannot confirm (a sign in words on one side, a number written in words) are shown as "Check by hand" instead of passing or failing. Still not read: numbers written in words in the source text.

1. **Service worker never installs in 0.2.0, so offline caching and updates are broken.** `public/sw.js:5-14` still precaches `fr-rooftop.wav`, `hi-seeds.wav`, `es-notebook.wav`, `ar-map.wav`, deleted in the CATTI 3 rework. The desktop server returns 404, `cache.addAll` rejects, and registration is dropped. Measured: registration `false` as shipped; `true`/active/controlling after deleting those 4 lines. Fix: remove them, ideally generate the audio list from `rights.json`, and make the Electron smoke test assert an *active* registration rather than `'serviceWorker' in navigator`.
2. **Figure check passes wrong answers** (`offline-check.ts:94-97`). Any equal value anywhere in the answer counts, so one `15%` satisfies every `15` in the source and figures attached to the wrong fact pass. Dates also false-flag (`2024年3月` → `March 2024` reports "3" missing). `1万5000` splits into two numbers, signs are dropped, Russian `1,234` is read as 1234. Match one-to-one per aligned paragraph, handle dates/compound magnitudes/locale separators, and mark unsupported forms "unchecked" instead of green.
3. **Key-term and closeness checks reward surface matches** (`offline-check.ts:99,103,112`). Plain substring (a term inside another word counts; Russian case endings miss); closeness passes whenever similarity > 0, which is almost always. A missing middle paragraph shifts every later per-paragraph comparison. Use word-boundary + stem rules, align paragraphs first, and raise or drop the closeness gate.
4. **Overall AI score is a plain average** (`scoring.ts:256`): accuracy 0 + four 100s = 80. Weight meaning transfer, and stop showing offline-only mocks as `0/100` on Home.
5. **Cloud API key follows an edited endpoint** (`CloudSettingsForm.tsx:24` spreads the old key into the new URL). Clear the key when the URL changes.
6. **Exam clock can give back time** (`ExamRunner.tsx:157`, `persisted-run-reconciliation.ts:9`): saves stamp a newer `lastSavedAt` on an older countdown. Persist an absolute deadline and check it before accepting edits.
7. **Upgrades can strand an in-progress mock** (`database.ts:573`): obsolete profiles are deleted while their run still holds the single recovery slot. Snapshot the profile into each run; offer read-only recovery.
8. **Review cards can overwrite newer edits across tabs** (`LearningTools.tsx:29`, `database.ts:458`); due queue does not refresh while open.

## B. Add

1. **Content volume — the biggest product gap.** 20 passages total = 4 practice passages per direction + one fixed mock per language. A learner exhausts it in a week. Target: 30+ graded passages per direction, several unseen mock forms, and a simple content-pack format so passages can be added without code changes.
2. **笔译综合能力 paper** (vocabulary, grammar, reading, cloze; 120 min) — currently absent; half of the real exam.
3. **Import/restore** of the JSON export (README admits there is none): versioned, validated, previewed, transactional.
4. **Annotated references**: why a rendering was chosen, acceptable variants, common traps — more useful than a similarity %.
5. **Personal glossary / term bank** fed from mistakes into the review cards.
6. Russian interface (only en / zh-CN exist) — low priority, learners are mostly Chinese speakers.

## C. Rework

1. **Mock exam format.** Profiles split time 90/90 (en) and 100/80 (ru) with forfeited leftover time; the real 实务 paper is one 180-minute block. Use one shared clock with optional pacing hints. Check passage lengths per syllabus (Codex measured the zh→ru mock at 493 Han characters vs a ~300 target). Verify against the official syllabi before shipping.
2. **Split `src/App.tsx`** (2,057 lines, 55 `useState`): extract written-practice, exam and interpreting controllers; keep navigation and data-reset at the root.
3. **Cloud prompt hardening** (`evaluation-prompt.ts:7`): passage and answer text are interpolated into instructions; reuse the local evaluator's untrusted-data framing and evidence IDs.
4. **WebLLM appears to be bundled twice** (`dist/assets`: two ~6 MB chunks, main-thread + worker). Confirm with a bundle visualiser; import only the worker client on the main thread.

## D. Remove or demote

1. **Interpreting mode** is outside the CATTI 3 written scope: 3 clips of ~10 s each, 2 sentences per clip, synthetic voices. Either move it out of primary navigation (keeping existing recordings) or invest in it properly — not the current middle ground. It also carries much of the codebase's complexity (recorder, speech recognition, delivery analysis).
2. Dead code: `initExamProfiles`, `getExerciseById`, `getCatti3Passage`, `canAdvanceSection` and other unused exports (fallow list); stale comment in `domain/exam.ts:159` listing fr/es/ar/hi.
3. Untracked `.playwright-mcp/` in the working tree — add to `.gitignore`.

## E. Upgrade and release

| Item | Now | Action |
| --- | --- | --- |
| electron | 44.8.0 (high advisory) | 44.12.1 patch now; plan 45 |
| tar / cross-spawn (build only) | vulnerable | `npm audit fix` |
| electron-builder | 26.15.3 | 26.18 |
| Capacitor | 8.x | 9 (major; test Android) |
| Vite / plugin-react | 7 / 5 | 8 / 6 (major) |
| TypeScript | 5.9 | 7 (major; separate PR) |
| @mlc-ai/web-llm | 0.2.85 | 0.2.89, re-run model qualification |

Release: Windows builds are unsigned (SmartScreen warnings) and the APK is debug-signed, so a differently-keyed build cannot update in place. Add a stable release keystore and code signing, an Android install-upgrade smoke test in CI, and the `npm audit` step without `--omit=dev` (or a separate tooling check).

## Suggested order

1. A1 service worker (one-line fix + test) → A5 key → A2/A3 offline check → electron patch + `npm audit fix`.
2. B3 import/restore, A6/A7 exam clock and recovery, C1 exam format.
3. B1 content packs + more passages, B2 综合能力.
4. C2 App split, D1 interpreting decision, signing.
