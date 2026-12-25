# Gospel of Matthew Bible Quiz — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the offline, local-network Bible quiz web app for the approved Version 3 design: one Quizmaster laptop and four team laptops, five rounds, automatic scoring, Faith Cards, Clean Sweep Bonus, buzzer round, Rapid Fire score pad, tie-break scoreboard, 32 authored questions, 8 original illustrations, and a portable Windows folder with bundled Node.js.

**Architecture:** A single zero-dependency Node.js HTTP server (`server.js`) serves the team app and the loopback-only Quizmaster console, pushes live state with Server-Sent Events, and persists state atomically to `data/results.json`. All game rules live in a pure, I/O-free module (`lib/quiz-engine.js`) that takes state plus round data and returns sanitized per-role views. Persistence is isolated in `lib/store.js`. Frontend is plain HTML/CSS/JS with `textContent`-only rendering and locally bundled fonts.

**Tech Stack:** Node.js 24 built-in modules only (`http`, `fs`, `path`, `crypto`, `os`, `node:test`), vanilla browser JavaScript, EventSource, CSS. Illustrations generated with the ImageGen tool. No npm dependencies, no CDN, no external requests at runtime.

**Spec:** `docs/superpowers/specs/2026-12-21-bible-quiz-matthew-design.md` (Version 3). The executor must read Appendix A alongside this plan.

## Global Constraints

- Zero third-party runtime dependencies; Node.js built-in modules only.
- Only the Gospel of Matthew, NRSV-CE wording; no Rapid Fire or tie-break question content in the package.
- All four question files validated at startup; server refuses to start with a clear error if invalid.
- Admin page (`/admin`) and admin APIs restricted to loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`); everything else gets 403.
- No correct option index, accepted answers, locked clues/hints/options, other teams' question text, other teams' scores, or admin data in any team payload before reveal.
- Request bodies capped at 16 KB; names trimmed, control characters removed, 1–24 visible characters; typed answers 1–500 characters.
- Client renders all dynamic text with `textContent`, never `innerHTML`.
- Server listens on `0.0.0.0`, default port 3000, tries 3000–3010, prints admin URL and candidate LAN team URLs with private ranges first.
- State saved atomically (temp file + rename) after every mutation; corrupt file renamed to `.bak` and a fresh lobby starts.
- Handover folder has no saved scores/test state; `Start Quiz.bat` uses CRLF line endings and ends with `pause`.
- All UI text in English.

---

### Task 1: Question bank and answer key

**Files:**
- Create: `questions/round-1-places.json`
- Create: `questions/round-2-unscramble.json`
- Create: `questions/round-3-fastest-finger.json`
- Create: `questions/round-4-visual.json`
- Create: `questions/answer-key.md`

**Content:**

Round I (order A, B, C, D, A, B, C, D): Golgotha (Mt 27:33, sample), Bethlehem (Mt 2:1), Nazareth (Mt 2:23), Capernaum (Mt 4:13), Sea of Galilee (Mt 4:18), Egypt (Mt 2:13–15), Jerusalem (Mt 21:1–11), Gethsemane (Mt 26:36). Each has `clue1` (riddle), `clue2Emoji`, `clue2Text`, `answer`, `accepted[]`, `verse`.

Round II: Q1 words — A TREASURE (Mt 6:20, sample; letters `E R A S U T R E`), B KINGDOM (Mt 6:33), C MUSTARD (Mt 13:31), D TALENTS (Mt 25:15); Q2 sayings — A "You are the light of the world." (Mt 5:14, sample), B "You are the salt of the earth." (Mt 5:13), C "In everything do to others as you would have them do to you." (Mt 7:12), D "For where two or three are gathered in my name, I am there among them." (Mt 18:20). File order r2q1–r2q4 words A–D, r2q5–r2q8 sayings A–D. Jumbles are produced by scrambling letters inside each word while keeping word order, verified as anagrams by script.

Round III (no `team`): Mt 5:3 (sample), 5:5, 5:7, 5:8, 5:9, 5:44, 7:7, 11:28 — NRSV-CE quotes with `source` Beatitude/Teaching and `accepted` variants (e.g. `Mt 5:3`, `5:3`).

Round IV: r4q1 Miracle A storm (Mt 8:23–27, sample), r4q2 Miracle B feeding (Mt 14:13–21), r4q3 Miracle C fig tree (Mt 21:18–22), r4q4 Miracle D empty tomb (Mt 28:1–10), r4q5 Parable A sower (Mt 13:1–9), r4q6 Parable B mustard seed (Mt 13:31–32), r4q7 Parable C lost sheep (Mt 18:12–14), r4q8 Parable D hidden treasure (Mt 13:44). Images: `/images/miracle-1-storm.png`, `miracle-2-feeding.png`, `miracle-3-fig-tree.png`, `miracle-4-empty-tomb.png`, `parable-5-sower.png`, `parable-6-mustard-seed.png`, `parable-7-lost-sheep.png`, `parable-8-hidden-treasure.png`. All distractors are Matthaean.

`answer-key.md` is a printable, plain-text-friendly key of all 32 questions with answers, verses, hints/options/clue texts.

- [ ] Write the four JSON files with exact Version 3 keys (`round`, `key`, `title`, `subtitle`, `seconds`, `questions`).
- [ ] Script-verify: each scramble is an anagram of its answer word; 8 questions per round; team mix rules hold.
- [ ] Write `questions/answer-key.md` and commit.

### Task 2: Engine core — state, lobby, phases, stages, gating, judging, undo, views

**Files:**
- Create: `lib/quiz-engine.js`
- Test: `test/engine.test.js`

**Interfaces:**
- `class EngineError extends Error { constructor(message, status = 409) }`
- `createState()` → fresh lobby state: `{ schema: 1, phase: 'lobby', roundIndex: 0, qIndex: 0, teams: [4 x { seat, joined, name, captain, token, faithCards: 2, faithArmed: false, rapidPoints: 0 }], results: {}, bonuses: {}, rapidLog: [], tiebreak: null, winner: null, current: null }`
- `validateRounds(rounds, { imageExists })` → array of error strings (empty = valid): required fields, unique IDs, 4 visual options + integer `correctIndex` 0–3, existing images, 8 questions per round, fair team mix (Round I two per team; Round II one word + one saying per team; Round IV one miracle + one parable per team; Round III no team).
- Core rules: `join`, `authTeam`, `renameSeat`, `releaseSeat`, `startRound`, `beginQuestion`, `nextQuestion`, `nextRound`, `releaseClue`, `showHint`, `showOptions`, `submitAnswer`, `pickOption`, `buzz`, `pickTeam`, `judge`, `noAnswer`, `undoJudge`, `reveal`, `finishRound`, `canReveal`, `reset`.
- Constants: `LABELS = ['A','B','C','D']`, `KIND_INFO` (stages + points per kind: place clue1 10/clue2 5; word letters 10/clue 5; saying saying 10; reference answering 10; visual open 10/hint 5/options 2).
- Views: `teamView(state, rounds, seat, now)`, `adminView(state, rounds, now)`, `publicView(state)`.

**Key rules:**
- `beginQuestion` spends every armed team's card (`faithCards--`, recorded in `current.doubledTeams`, flags cleared) and sets `current = { round, index, questionId, kind, teamId (seat or null), stage, status, answer: null, buzzedTeam: null, doubledTeams, timer: null, undo: {seat: []} }`. Round III starts in `buzzing` with `status: null`, `teamId: null`.
- Address = `current.buzzedTeam ?? current.teamId`. `submitAnswer` only for address, typed stage, `status === 'answering'`; sets `answer = { stage, text }`, `status = 'pending'`.
- `judge {seat, correct}`: seat must equal address; allowed when `pending`, or Round III `answering` when `answering` (oral). Pushes per-seat snapshot `{ status, answer, result }` onto `current.undo[seat]`; correct records `results[qid] = { team, points: base * (doubled ? 2 : 1), stage, faithCard }`, status `correct`; not correct sets `missed`; clears timer.
- `noAnswer {seat}`: address only, status `answering` → snapshot, `missed`, clear timer.
- `undoJudge {seat}`: address only, pop snapshot, restore `status`, `answer`, `results[qid]`. Option picks push no snapshot (empty stack → 409).
- `releaseClue` (place clue1 missed → clue2; word letters missed → clue), `showHint` (visual open missed → hint), `showOptions` (visual hint missed → options): reset `status = 'answering'`, `answer = null`, `timer = null`, clear all undo stacks.
- `pickOption {seat, index}`: visual/options/answering/address only; `index === correctIndex` → `correct` + result at 2 points (doubled if applicable); else `missed`; no undo snapshot; clears timer.
- `buzz {seat}` / `pickTeam {seat}`: only `buzzing`, no previous buzz, joined team → `buzzedTeam = teamId = seat`, stage `answering`, status `answering`, clears undo/timer. Later buzz → 409.
- `canReveal`: `correct`; or `missed` in last stage (`clue2`, `clue`, `saying`, `answering`, `options`); or Round III `buzzing` with no buzz.
- `reveal` → phase `revealed`, timer null, undo cleared. `nextQuestion` → next q (spending armed cards) or, after last, `enterRoundSummary`. `finishRound` → allowed in `revealed` on last question (summary) or in `rapid-fire` (→ `final`).
- `startRound` lobby only, all four teams joined → `round-intro` roundIndex 0. `nextRound` round-summary only → next `round-intro` or `rapid-fire` after Round IV.
- `join` lobby only, seat 0–3, free seat, names trimmed/control-stripped 1–24 visible chars, random hex token; taken seat 409. `authTeam` invalid → 401. `releaseSeat`/`renameSeat` lobby only.
- **Team view sanitization:** addressed team gets `question` with only unlocked content (place: clue1 `riddle`; clue2 adds `emoji`; word: `letters`, clue stage adds `referenceClue`; saying: `jumbled`; reference answering: `quote`; visual: `prompt`+`image`, hint adds `hint`, options adds `options` without index), `stage`, `status`, `submitted` (own pending text), `timer` view `{ durationSec, endsAt, remainingMs }`, and `award` after non-option correct. Option-stage correctness stays hidden. Waiting teams get only `turn: { team: 'B' }` + own stats. Round III `buzzing` gives every team only `buzz: { open: true }`. `revealed` gives all teams the question content (incl. emoji/clue2Text/hint/options/correctIndex), answer, accepted, verse, and viewer's own result only. Leaderboard (names, totals, ranks, round points, bonus, cleanSweep) only in `round-summary`, `final`, `tiebreak`. `canArmFaith` computed in view. Never include token or other teams' details.

- [ ] Write failing engine tests for every rule above (one test per behaviour; helper `setupGame(rounds)` joins 4 teams, starts Round I, begins question).
- [ ] Implement `lib/quiz-engine.js` until `node --test test/engine.test.js` passes.
- [ ] Add sanitizer tests: waiting payload has no question/clue/hint/answer strings; addressed payload withholds emoji in clue1, hint/options in open/hint; option correctness hidden until reveal; revealed payload includes content and only own result.
- [ ] Commit.

### Task 3: Engine — Faith Cards, Clean Sweep, timer, Rapid Fire, tie-break, standings

**Files:**
- Modify: `lib/quiz-engine.js`
- Test: `test/engine-rules.test.js`

**Interfaces:**
- `setFaithCard(state, rounds, { seat, armed })` — allowed only in `round-intro`/`revealed`; arming requires `faithCards > 0`; eligibility: next question of current round exists; if its kind is `reference` any joined team; else only its `team` seat. Cancel allowed in valid phases. Entering `round-summary` cancels all armed flags without spending.
- `startTimer(state, { seconds }, now)`, `extendTimer(state)` (+15 s), `cancelTimer(state)`, `expireTimer(state, now)` → boolean changed. Defaults from round file `seconds[stage]`; duration 5–300; timed stages while address status `answering`: clue1, clue2, letters, clue, saying, open, hint, options, and Round III `answering` (never `buzzing`). Expiry: if address still `answering` → snapshot + `missed` (same as No answer); timer cleared; otherwise timer cleared and status untouched. `view` exposes `remainingMs`.
- Clean Sweep in `enterRoundSummary`: for rounds with `round` in {1,2,4}, `bonuses[round.key][seat] = 10` when all of that team's questions in the round have `results[qid].points > 0`; never Round III.
- `rapidPoints(state, { seat, delta })` delta ∈ {10, 1, −1}, phase `rapid-fire`, team joined, result ≥ 0; pushes `{seat, delta}` to `state.rapidLog`; `rapidUndo(state)` pops and reverses; both 409 otherwise.
- `tiebreakStart(state, rounds)` (`final` only, ≥ 2 teams tied on max total, `tiebreak == null`) → `{ teams, index: 0, cycle: 1, points, log: [] }`, phase `tiebreak`. `tiebreakAward(state, { seat, correct })` seat must be current tied team, +10 if correct, log entry, index advances; after a full cycle, if a unique leader exists → `state.winner = seat`, phase `final`, else `cycle++`. `tiebreakUndo(state)` (phase `tiebreak` or settled `final` with non-empty log) pops and recomputes index/cycle, clears winner, phase `tiebreak`. `tiebreakCancel(state)` (`tiebreak` only) → `tiebreak = null`, `winner = null`, phase `final`.
- `totals(state, rounds)` and `standings(state, rounds)` → sorted `{ seat, label, name, captain, total, rank, rapidPoints, tiebreakPoints }`; competition ranking (1, 2, 2, 4); `total = Σ results for seat + Σ bonuses[roundKey][seat] + rapidPoints + tiebreak points`. `roundPointsFor(state, rounds, roundIndex, seat) = round results for seat + bonus`.

- [ ] Write failing tests: arm/cancel eligibility at round-intro/revealed, spend at begin-question, doubling 20/10/4, max two cards, refused in rapid-fire/final/tiebreak, armed cards cancelled at round end; Clean Sweep +(10) only in Rounds I/II/IV when all own questions scored; timer defaults, start/extend/cancel, expiry as miss + snapshot, expiry leaves pending untouched, no timer in buzzing, remainingMs; rapid +10/±1/undo and negative guard; tie-break start guard, full cycle win, continued cycle, undo, cancel; standings competition ranks.
- [ ] Implement and run `node --test test/`.
- [ ] Commit.

### Task 4: Persistence store

**Files:**
- Create: `lib/store.js`
- Test: `test/store.test.js`

**Interfaces:**
- `loadState(filePath)` → parsed state or `null` when missing/corrupt; corrupt JSON renamed to `filePath + '.bak'`.
- `saveState(filePath, state)` → writes `filePath + '.tmp'` then renames to `filePath` (creates parent folder if needed).
- `createStore(filePath)` → `{ load, save, filePath }`.

- [ ] Tests: save/load round trip, missing file → null, corrupt file → `.bak` created and null returned, atomic temp file gone after save.
- [ ] Implement and run tests.
- [ ] Commit.

### Task 5: HTTP server, SSE, API routes, static files, startup output

**Files:**
- Create: `server.js`
- Test: `test/server.test.js`

**Interfaces:**
- `createQuizServer({ dataFile, startPort = 3000, rounds, publicDir, imagesDir })` → `{ server, start(), stop(), port, state, broadcast(), expireNow() }`; `start()` resolves `{ port }`. When run directly: load + validate `questions/*.json` (refuse to start printing clear errors), listen 0.0.0.0 trying 3000–3010, print banner with admin URL and LAN team URLs (private IPv4 first).
- Startup: if loaded state exists re-arm timers / expire past-due immediately; else fresh state saved lazily.
- Static: `/` → `public/index.html`, `/admin` → `public/admin.html` (loopback only), `/css/*`, `/js/*`, `/fonts/*`, `/favicon.ico`, `/images/*` → `images/`; path-traversal safe; correct MIME types; 404 otherwise.
- SSE: `GET /api/events?role=admin` (loopback) and `?role=team&seat=N&token=…` (401 invalid); initial `state` event, broadcast on every mutation; heartbeat comment every 15 s; team online/offline tracked by open connection count; released/reset seats get `released` event and stream closed.
- Endpoints: `GET /api/public`; `POST /api/join`; `POST /api/session`; `POST /api/team/answer|option|buzz|faith-card`; `POST /api/admin/<action>` for all actions in A.7 (incl. `timer/start`, `rapid/points`, `tiebreak/award`, `rename-seat`, `release-seat`). Bodies ≤ 16 KB (413), JSON object required (400), loopback guard on `/admin`, `/api/events?role=admin`, `/api/admin/*` (403); EngineError status/message mapped to JSON `{ error }`; unknown routes 404.
- After each mutation: `expireTimer(state, now)` check first, apply action, save, broadcast, reschedule timer timeout.
- `expireNow()` helper for tests: checks expiry, saves/broadcasts if changed.

- [ ] Write integration test: ephemeral port (`startPort: 0`), temp data file, join 4 teams, full game over HTTP — Round I both paths, Round II word-clue + saying, Round III buzz + no-buzz, Round IV open/hint/options, Rapid Fire pad, tie-break; assert SSE role filtering (team stream lacks answers/other questions), 401/403/409 responses, persistence file written, restart resumes state.
- [ ] Implement `server.js` and run `node --test test/`.
- [ ] Commit.

### Task 6: Visual Round illustrations

**Files:**
- Create: `images/miracle-1-storm.png`, `miracle-2-feeding.png`, `miracle-3-fig-tree.png`, `miracle-4-empty-tomb.png`, `parable-5-sower.png`, `parable-6-mustard-seed.png`, `parable-7-lost-sheep.png`, `parable-8-hidden-treasure.png`

Use ImageGen with one shared style paragraph (warm classic storybook, soft gouache/watercolour texture, parchment, deep blues, warm golds, consistent palette, no text/letters/watermark, no depiction of Jesus' face or figure). Verify each rendered file visually: right subject, no text, no face.

- [ ] Generate all 8 images, save into `images/`, inspect each one.
- [ ] Commit.

### Task 7: Frontend — fonts, shared CSS, team app, Quizmaster console

**Files:**
- Create: `public/fonts/*` (OFL serif + sans woff2), `public/css/styles.css`, `public/index.html`, `public/js/team.js`, `public/admin.html`, `public/js/admin.js`

**Design:** Parchment background, deep burgundy `#5c1824`, royal blue `#1e3557`, gold `#b08a3c`, dark ink `#2a211a`. Georgia-style serif headings (bundled OFL serif), clean sans body (bundled). Large readable buttons, visible focus outlines, labels not relying on colour alone. All dynamic text via `textContent`.

**Team app (`index.html` + `team.js`):** join screen (four seat buttons from `/api/public`, free/taken, team name + Captain name), session token in `localStorage` (`quiz-session`), reconnect via `POST /api/session` on load/focus and `EventSource` auto-reconnect; screens for lobby-wait, round intro, waiting-for-turn ("Team B's turn"), each question stage (riddle/emoji cards, jumbled letters/words, reference box, BUZZ button, image + prompt, hint card, A–D option buttons), submitted-waiting state, "Correct! +N" / "Not correct" feedback, locked-neutral after option pick, reveal (answer, verse, accepted, points for own team, running total), round summary leaderboard with Clean Sweep badge, Rapid Fire waiting, final leaderboard with winner, tie-break view; Faith Card button (arm/cancel) shown when allowed, card count; live countdown from `remainingMs`; aria-live announcements for state changes.

**Admin console (`admin.html` + `admin.js`):** header with phase/round indicator; **Lobby** (join addresses, four team cards with online status, rename/free controls, Faith Cards, Start Round I disabled until four teams joined, Reset quiz with confirm); **Question control room** — Question panel (round, question n of 8, addressed team, full question incl. answer, accepted, verse, emoji text, hint, options with correct marked; Round III saying + reference; upcoming question preview) and Team panel (four cards: name, online, status, submitted answer, points, Faith Cards, Faith Card arm button); **action bar** with buttons enabled by engine-derived rules (Correct / Not correct / No answer / Undo / Release emoji clue / Release Bible-reference clue / Show hint / Show 4 options / Reveal answer / Next question / Open for buzz / Pick a team / Finish round / Next round), timer controls (Start with default seconds, seconds input, +15 s, Cancel, live readout); **Round V** score pad (+10, +1, −1, Undo per team, live totals, Finish Round); **Tie-break** scoreboard (tied teams, current team, Correct / Not correct, Undo, Cancel, winner banner); **round summary / final** panels with standings; confirmation dialog before Reset. Uses admin SSE stream; disable buttons while request in flight; show server error messages.

- [ ] Download and bundle OFL fonts (EB Garamond + Source Sans 3 woff2) with licence notes.
- [ ] Write shared CSS and team app; write admin console.
- [ ] Serve via server.js and check in Chrome.
- [ ] Commit.

### Task 8: Launcher, portable runtime, README, lessons

**Files:**
- Create: `Start Quiz.bat` (CRLF), `runtime/node.exe`, `runtime/LICENSE`, `README.md`, `docs/lessons.md`

- [ ] Copy installed Node 24 `node.exe` and `LICENSE` into `runtime/`.
- [ ] `Start Quiz.bat`: `@echo off`, `cd /d "%~dp0"`, `"%~dp0runtime\node.exe" server.js`, `echo.`, `pause` (CRLF; works from paths with spaces).
- [ ] `README.md`: plain-language run (double-click, addresses, firewall private networks), join steps, good practice on the day, troubleshooting (same Wi-Fi, firewall, client isolation/hotspot), editing questions, reset, testing (`node --test`), handover checklist (no `data/`, copy folder, test from another location).
- [ ] `docs/lessons.md`: plain-language lessons on the server, SSE, engine/view separation, sanitizer, timers, atomic saves.
- [ ] Commit.

### Task 9: Real-browser walkthrough

Drive the app in headless Chrome via CDP (one admin context + four team contexts through the LAN address) covering: join four teams, Round I first-clue and emoji paths, Round II word+clue and saying, Round III buzz locking + no-buzz, Round IV open/hint/options with image loading, Faith Card ×2 doubling, Clean Sweep badge, timer expiry, Undo, round summaries, Rapid Fire pad + undo, tie-break, refresh/reconnect, reset, and launching from a copied folder via `Start Quiz.bat` with `runtime\node.exe` on a different port. Record evidence; fix any defects found and re-run tests.

- [ ] Run walkthrough script and inspect screenshots.
- [ ] Fix defects; re-run `node --test` and walkthrough.
- [ ] Commit.

### Task 10: Clean handover

- [ ] Ensure `data/` contains no results; copy project folder to a temp location outside OneDrive, start with bundled runtime, confirm clean lobby + join works, then remove the temp copy's `data/`.
- [ ] Run full test suite; confirm 32 questions validated and chapter/verse references checked; confirm no remote URLs in `public/`.
- [ ] Summarize for the user (files, how to start, test results, handover steps).

## Self-review notes

- Spec coverage: A.1 (Task 5), A.2 (all), A.3 (Tasks 1, 2), A.4 (Task 2), A.5 (Task 3), A.6 (Task 3), A.7–A.8 (Tasks 2, 5), A.9 (Task 8/10), A.10 (Tasks 2–5, 9, 10), Sections 5–8 content (Tasks 1, 6), Section 11 look (Task 7).
- Naming consistency: `current.undo`, `bonuses[roundKey][seat]`, `state.tiebreak.points`, `state.rapidLog`, `teamView`, `adminView`, `publicView`, `expireTimer`, `canReveal`, `finishRound`, `pickTeam`.
- No placeholders: every task maps to concrete files and test assertions.
