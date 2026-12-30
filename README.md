# Gospel of Matthew Bible Quiz — offline quiz for 4 teams

A complete, offline quiz system for a church Sunday School quiz on the Gospel of Matthew
(NRSV-CE wording). One laptop runs the quiz (the **Quizmaster** laptop); four team laptops
join over your local Wi-Fi. No internet connection is needed at any point, and nothing is
installed — the folder carries its own copy of Node.js (the program that runs the server).

## What is in this folder

| Item | What it is |
| --- | --- |
| `Start Quiz.bat` | Double-click this to start the quiz server. |
| `runtime/` | A private copy of Node.js (`node.exe`) plus its licence. Nothing to install. |
| `server.js`, `lib/` | The quiz server and its rules engine. |
| `public/` | The team screen, the Quizmaster console, the audience (projector) screen, styles, fonts and pictures. |
| `questions/` | The 32 prepared questions, one file per round (Round V is spoken, not prepared). |
| `images/` | The pictures used by Round IV. |
| `test/` | Automated checks (81 tests) for the rules, storage, server and audience-screen secrecy. |
| `docs/` | The church approval letter, the design spec, the build plan, lessons, and the **one-page printable Quizmaster guide** (`quizmaster-guide.html` — open it in a browser and press Ctrl+P). |
| `data/` | Created automatically while a quiz runs; holds the live score file. Not present in a fresh handover. |

## Starting the quiz (Quizmaster laptop)

1. Double-click **`Start Quiz.bat`**.
2. A black window titled **"Bible Quiz: keep this open"** opens and prints the addresses:
   - **Quizmaster console (this laptop only):** `http://localhost:3000/admin`
   - **Team join address:** one or more lines like `http://192.168.1.25:3000/`
     (the number after `http://` is this laptop's address on your Wi-Fi; it will differ on your network).
   - **Audience screen (projector):** the same address with `/screen` on the end, e.g.
     `http://192.168.1.25:3000/screen`. Open it on any laptop on the same Wi-Fi and drag that
     window onto the projector.
3. The Quizmaster console **opens in your browser by itself**, on whichever port the server
   actually got. Keep the black window open for the whole quiz — closing it stops the quiz.
   Press `Ctrl+C` in it to stop early.
4. The first time, Windows may ask whether to allow Node.js through the firewall.
   Choose **Private networks** (your home/church Wi-Fi), not Public networks.

If port 3000 is already busy on this laptop, the server automatically tries 3001, 3002 …
up to 3010. Always read the addresses printed in the black window — they are the truth.

`Start Quiz.bat` uses the bundled `runtime\node.exe`. If that file is missing it falls back
to Node.js installed on the laptop; if neither is found it prints plain instructions
(download the Windows ZIP of Node.js LTS from nodejs.org and copy its `node.exe` into the
`runtime` folder).

### Words used above, in plain language

- **Server**: the program in the black window that holds the scores and sends every screen its updates.
- **Local Wi-Fi / LAN**: the private network created by your router; devices on it can talk to each other without internet.
- **IP address**: a device's house number on that network, e.g. `192.168.1.25`.
- **Port** (`:3000`): a door number on that house, so several programs can share one laptop.
- **Firewall**: Windows' gatekeeper that asks permission before other devices may reach a program.

## Joining (each team laptop)

1. Connect the team laptop to the **same Wi-Fi** as the Quizmaster laptop.
2. Open a browser and type the team join address exactly as printed in the black window.
3. Pick your team seat (A, B, C or D), type a team name (1–24 characters) and the captain's name, then join.
   The whole join page fits a normal laptop window: the four teams, both name boxes and the
   **Join** button are all on screen at once, with no scrolling — even with the browser's tabs and
   address bar showing, and at Windows' 125% display scaling.
4. Only the captain's laptop should join for that team — one session per seat.
   Refreshing the page or reopening the browser keeps you joined on that laptop.
5. **Practise first** (next to the hint under the team list) runs one made-up question that
   scores nothing — teams can try typing an answer and buzzing before the real quiz.
   It never touches the live scores.

## The audience screen (projector)

A separate watching-only page at **`/screen`** lets the whole room follow the quiz on a big
screen. It has **no buttons, no typing and no joining** — it only displays what the Quizmaster
releases.

- **Open it from the Quizmaster's joining page:** press the gold **"Open the audience screen"**
  button. It opens in a **separate window** you can drag onto the projector (press `Win+P` and
  choose **Extend** so the projector is a second screen, not a mirror). The same button is also
  under **More options → Audience screen** at any time.
- **Or open it from any other laptop** on the same Wi-Fi: type the team join address with
  `/screen` on the end (e.g. `http://192.168.1.25:3000/screen`).
- **Always shown:** the round name, the question number, whose turn it is, the countdown, and
  all four team names with their scores.
- **During a question:** the riddle, jumbled letters or picture as large as possible, plus any
  clue already released. Text is designed for a 1920×1080 projector at **48 px or larger**; long
  text shrinks to fit instead of scrolling. The standings board (between rounds, Rapid Fire and
  the final) also shrinks to fit as one unit, so **all four team rows stay fully visible** even on
  a shorter projector window — nothing is cut off.
- **After a verdict:** a clear **"✓ Correct! +10"** or **"✗ Not correct"** with the team name.
- **After "Show the answer":** the answer and its Bible reference. In Round III the verse text
  appears here together with the answer.
- **Round III:** the screen first says **"Listen to the verse"**, then names the team that buzzed
  first. The verse itself stays hidden until the reveal.
- **Between rounds and at the end:** the scoreboard, then the winner.
- **Secrecy:** this page has its own server view that **never** contains an answer, an unreleased
  clue or a team's typed answer before the reveal. An automated test checks this on every run.

## Running the quiz

- **The Quizmaster screen is built around one instruction and one button.** A gold bar at the
  top always says **DO THIS NOW** in everyday words (e.g. "Read the riddle aloud. Team A is
  answering."). The large button at the bottom right always says exactly what it will do
  ("Show question 1", "Show the emoji clue", "Show the answer", "Next question", "Show the
  scores"…). When the right action is to mark an answer, the main button is hidden and the
  **✓ Correct / ✗ Wrong** buttons take its place. Buttons you cannot use are hidden, not greyed
  out. **Undo last step** and **More options** are always at the bottom. Everything fits a
  1366×768 laptop screen without scrolling, with large text and buttons.
- The Quizmaster opens each round and each question with a button. **Nothing advances by
  itself** — the pace between questions and rounds is entirely the Quizmaster's choice.
- **Every question is shown on all four laptops, but only one team answers it.** In Rounds I, II
  and IV each question belongs to one team (A, B, C, D in order, twice round). That team sees the
  answer box; the other three see the same question, clues and countdown with a
  "Team X is answering" banner instead of a box. The server itself refuses answers, option taps
  and verdicts for any other team — hiding the box is not the only protection.
- **Every team laptop shows all four teams' scores at every stage**, with its own score
  highlighted, so no team has to ask for the running total. On a team's turn it sees a large
  **"Your turn"** banner and the cursor is placed in the answer box ready to type. The question,
  picture, four options and answer box all fit a 1366×768 laptop screen without scrolling (the
  Round IV picture shrinks when the four options are shown so nothing falls below the bottom edge).
- **Round III on the team laptops:** every team keeps its **BUZZ** button and is told to *listen to
  the verse* the Quizmaster reads aloud — the wording never points teams at the Quizmaster's or
  projector screen. A countdown runs while the buzz window is open; if it closes with no buzz the
  BUZZ button is replaced by a **"The buzz window has closed"** notice. Once a team buzzes, the
  other laptops show **"Team C buzzed first"** (with the real team letter).
- **Spoken answers count.** The Quizmaster can press ✓ Correct or ✗ Wrong at any point
  during the turn, even if nothing was typed. In Round IV a tap on one of the four options is
  marked automatically; a spoken choice can be marked the same way.
- Round I — Pehchaan Kahan: riddle first (10 pts, 60 s). The emoji clue stays hidden on every screen —
  including the Quizmaster console — until it is released. After a **Wrong** verdict the main
  button becomes **"Show the emoji clue"** (5 pts, 30 s); pressing it lets the **same team try again**
  for fewer points. Once the team is judged correct it sees neither the emoji nor
  the countdown — it has nothing left to answer. The console's answer key also shows, for the
  Quizmaster only, how each emoji picture leads to the answer — useful for explaining the clue
  after the reveal. The same Wrong-verdict-unlocks-the-next-clue rule applies to the Round II
  reference clue ("Show the Bible reference") and the Round IV hint ("Show the hint") and options
  ("Show the four options").
- Round II — Unscramble: questions 1–4 are single **words** (10 pts; after a Wrong verdict the
  Bible-reference clue is released and the same team retries for 5). Questions 5–8 are **sayings
  of Jesus**: one attempt, 60 s for 10 pts, **no clue** — a Wrong verdict or a time-out reveals the
  answer. On the answering team's laptop a saying shows an **"Answer orally"** panel instead of a
  typing box (the clock keeps running); the Captain says the answer aloud and the Quizmaster marks
  ✓ / ✗. The intro and each saying state this on the console, team laptops and projector.
- Round III — Fastest Finger First: every team sees BUZZ; only the first buzz answers the reference (10 pts).
  Each question opens a **20-second buzz window** automatically, counting down on the console, the
  projector and every team laptop; a buzz inside the window swaps to the usual 60-second answer
  clock. If nobody buzzes before the window closes, **no team scores** and the main button becomes
  **"Show the answer"**, then **"Next question"**. The window length is adjustable per round
  (5–300 s) in the Timer drawer at the round intro, and the drawer can start a fresh window
  mid-question. **Undo last step** reopens a closed window paused with the full time.
  The Quizmaster reads the verse aloud — the teams only hear it; the text stays hidden on every
  screen until the reveal, then appears everywhere. If nobody buzzes, pick a team under **More options**,
  or press the main button **"Nobody knows: show the answer"**. After a **Wrong** verdict (or a
  time-out that has been marked), the main button becomes **"Show the answer"** so the reference can
  be revealed to everyone.
- Round IV — Visual Round: picture question, open answer (10 pts), then hint (5 pts), then 4 options (2 pts).
- Round V — Rapid Fire: spoken questions; the Quizmaster alone decides how many questions each
  team gets and what each answer is worth. Each team has a large panel with **+10 / +5 / −5** taps;
  any other amount goes under **"Other points"** (a negative number deducts, and totals may go below
  zero if he chooses). Only obvious typos (non-whole numbers, zero, or beyond ±1000) are refused.
  **Undo last press** is under More options.
- **Faith Cards**: each team has 2 per quiz. In Rounds I, II and IV only the team whose question
  comes next may play one; in Round III any team may. If that team scores on the question, its
  points are doubled. The card is used up when the question is shown.
- **Clean Sweep**: +10 bonus for a team that scores on every question owned by it in a round.
  Available in **Rounds I, II and IV only** (ownership is shown on the console); Round III (buzz)
  and Round V (Rapid Fire) have no owned questions, so no Clean Sweep there. It is judged per round
  at the round summary, so a team can earn it in each of I, II and IV independently.
- **Go to a round** (More options → Go to a round): replay any of Rounds I–IV from its introduction.
  Only that round's results and its Clean Sweep bonus are cleared; every other round, Rapid Fire
  points, corrections and Faith Cards are kept. Asks for a confirming press; Undo last step reverses it.
- The countdown shows automatically on every team screen for each timed step, and in the
  Quizmaster's top bar with a **+15 sec** button. Before a round starts, the seconds per step
  (5–300 s) and the on/off switch live under **More options → Countdown for this round**; during a
  question, **More options → Timer** can start, stop or continue a countdown by hand.
  When it runs out, the answering team sees "⏰ Time's up" and the answer box closes — but the
  team is **not** marked wrong. The Quizmaster still chooses Correct or Wrong, because the
  Captain may have spoken just in time.
- **Undo last step**: one button, always visible at the bottom of the console, undoes the
  Quizmaster's last action at any stage — a verdict, a clue release, a reveal, Next question, even
  Finish round. The last 20 steps are kept (also in the save file). Undo never signs out laptops and
  never restarts a countdown that already ran out: a restored countdown comes back **paused**, and a
  "Continue timer" button (More options) resumes it.
- **Correct a score**: add or take away points for any team at any time (whole numbers up to ±1000).
  Corrections are separate from Rapid Fire points, appear in their own column when used, and are
  included in every total.
- **Broken laptop?** Under **More options → Teams**, press **"Use a new laptop"** for that team at any
  time. The old laptop is signed out; on the new laptop the team just taps "Team X — name · tap to
  continue" on the join page. The team name, score, Faith Cards and turn are kept — nothing to retype.
  If the team's window is still open but shows offline, it reconnects by itself within a few seconds;
  the same guidance appears next to offline teams under **More options → Teams**.
- **Exit early**: under **More options → End or restart**, **"End this round early"** (jump to the round
  summary; skipped questions score nothing and block the Clean Sweep bonus) and **"End the whole quiz
  early"** (jump to the final standings). Both ask for a second confirming press.
- The round summary table shows **Previous rounds**, **This round** (plus any Clean Sweep bonus) and
  **Total**, so everyone can see how the running total was built.
- The answer key is never shown on team screens before the reveal, and one team's typed answer
  is never shown on another team's laptop.
- A tie for first place offers a sudden-death tie-break, or a shared first place.
- **Start again from the beginning** (under More options → End or restart) clears everything back to an
  empty lobby. It asks for a confirmation **and** for the word RESET to be typed, so it cannot happen
  by accident.

## Good practice on the day

- Test the whole flow once before the event, on the actual Wi-Fi, with all five laptops.
  The one-page guide (`docs/quizmaster-guide.html`) ends with a rehearsal checklist for the
  hall — including **Windows + P → Extend, never Duplicate** for the projector (Duplicate
  would show the answers to everyone) and a final "Start again from the beginning" so all
  scores are zero on the day.
- Keep the Quizmaster laptop on mains power and disable its sleep timer.
- Write the team join address on a whiteboard so captains can type it without help.
- Do a short dummy round with the teams before the real quiz so everyone knows the BUZZ button.
- Keep a paper score sheet as a backup; the server also saves scores to `data/results.json`
  after every action and restores them automatically if the server is restarted mid-quiz.
  A save file from the older all-teams-answer format is never loaded: it is kept as
  `data/results.backup.json` (then `results.backup-2.json`, and so on) and the quiz starts
  with a fresh lobby.

## Troubleshooting

- **Team laptop cannot open the join address**: check both laptops are on the same Wi-Fi
  (not one on guest Wi-Fi and one on the main Wi-Fi, and not one on mobile data).
- **Windows firewall prompt was dismissed or blocked**: open Windows Security → Firewall →
  "Allow an app through firewall", find Node.js, and tick Private networks. Or stop the
  server and start it again to get the prompt once more.
- **Guest Wi-Fi / phone hotspot / "client isolation"**: many guest networks and hotspots
  deliberately stop devices from talking to each other. Use the router's normal private
  Wi-Fi, or a plain network switch / cable, for the quiz.
- **The black window says the port could not be opened**: another copy of the quiz is
  already running. Close the other black window first.
- **A team screen shows "reconnecting"**: the server laptop slept, the Wi-Fi dropped, or the server
  was restarted. Once the server is back, the page re-syncs and reconnects by itself — nothing to
  press, and scores are never lost. If the team's browser window was **closed**, its pass is gone
  with it: use "Use a new laptop" below.
- **Wrong score entered**: use "Undo last step" at the bottom of the console (works at every stage),
  or "Correct a score" (More options) to add/take points for any team. Rapid Fire also keeps its own
  "Undo last press" under More options. "Start again from the beginning" starts everything over.
- **A team laptop broke mid-quiz**: under More options → Teams press "Use a new laptop" for that team,
  then tap the team's "tap to continue" button on the replacement laptop's join page. Scores and Faith
  Cards carry over.

## Editing the questions

- Open the matching file in `questions/` (`round-1-places.json`, `round-2-unscramble.json`,
  `round-3-fastest-finger.json`, `round-4-visual.json`) in any text editor.
- Keep the same shape: each question keeps its `id`, points, clue/hint/options fields.
  Round I questions also keep `clue2Explanation` — the Quizmaster-only note on how the emoji
  clue leads to the answer. Round IV pictures live in `images/` and are referenced by file name.
- The server validates all 32 questions at startup and refuses to start if anything is
  wrong (missing field, bad reference, duplicate id), telling you which question failed.
- Restart the server after editing. The answer key stays server-side only — it is never
  sent to team screens before the reveal.

## Testing

With Node.js installed (or using the bundled copy), run from this folder:

```
node --test
```

or, without any installed Node:

```
runtime\node.exe --test
```

Expected result: 81 tests pass, 0 fail. The tests cover the rules engine, the storage
layer and the HTTP server, including one-team-per-question turns, spoken verdicts, time-outs
without an automatic Wrong, timers, undo, tie-breaks, restart recovery, laptop replacement,
score corrections and the old-save backup. Four further tests prove the audience screen is
watch-only and that **the audience and team views never contain an answer before the reveal**
(no answer, unreleased clue or team's typed answer — Round I typed answers and Round III verse
text included), and that `/screen` is reachable from another laptop while the Quizmaster
console stays local-only.

## Running from a GitHub clone (no bundled Node.js)

The GitHub repository does **not** include the bundled `runtime/node.exe` (it is ~90 MB) or any
saved `data/` scores. On a fresh clone:

1. Install Node.js (LTS) from <https://nodejs.org> — the only thing to install.
2. Open a terminal in the cloned folder and run `node server.js`
   (instead of double-clicking `Start Quiz.bat`, which expects the bundled copy).
3. Read the two addresses it prints, exactly as in "Starting the quiz" above.
4. Run the checks with `node --test` (expect 81 pass).

Everything else — fonts, styles, pictures, questions — is already in the clone, so it still
needs no internet at quiz time.

## Handover checklist (before giving this folder to the church)

1. No `data/` folder with saved scores is present (delete it if a test quiz left one).
2. Copy the whole folder to another location (e.g. a USB stick or another laptop) and
   double-click `Start Quiz.bat` there — it must work from the copy, with spaces in the path.
3. Join one team from a second device on the same Wi-Fi and confirm the lobby updates.
4. Run the test suite once more (`node --test`) and confirm 81 pass.
5. Confirm the folder needs no internet: fonts, styles and pictures are all local.