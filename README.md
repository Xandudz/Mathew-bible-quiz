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
| `public/` | The team screen, the Quizmaster console, styles, fonts and pictures. |
| `questions/` | The 32 prepared questions, one file per round (Round V is spoken, not prepared). |
| `images/` | The pictures used by Round IV. |
| `test/` | Automated checks (45 tests) for the rules, storage and server. |
| `docs/` | The church approval letter, the design spec, the build plan and lessons. |
| `data/` | Created automatically while a quiz runs; holds the live score file. Not present in a fresh handover. |

## Starting the quiz (Quizmaster laptop)

1. Double-click **`Start Quiz.bat`**.
2. A black window opens and prints two addresses:
   - **Quizmaster console (this laptop only):** `http://localhost:3000/admin`
   - **Team join address:** one or more lines like `http://192.168.1.25:3000/`
     (the number after `http://` is this laptop's address on your Wi-Fi; it will differ on your network).
3. Open the Quizmaster address in a browser on this laptop. Keep the black window open
   for the whole quiz — closing it stops the quiz. Press `Ctrl+C` in it to stop early.
4. The first time, Windows may ask whether to allow Node.js through the firewall.
   Choose **Private networks** (your home/church Wi-Fi), not Public networks.

If port 3000 is already busy on this laptop, the server automatically tries 3001, 3002 …
up to 3010. Always read the addresses printed in the black window — they are the truth.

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
4. Only the captain's laptop should join for that team — one session per seat.
   Refreshing the page or reopening the browser keeps you joined on that laptop.

## Running the quiz

- The Quizmaster opens each round and each question with a button. **Nothing advances by
  itself** — the pace between questions and rounds is entirely the Quizmaster's choice.
- **Every question goes to all four teams at the same time.** Each team types its answer on
  its own laptop, and the Quizmaster judges each team's answer separately (Correct / Not correct).
- Round I — Pehchaan Kahan: riddle first (10 pts, 60 s). The emoji clue stays hidden on every screen —
  including the Quizmaster console — while teams answer; the Quizmaster can release it (5 pts, 30 s) as
  soon as any team's first answer is wrong or unanswered. The release button is always visible on
  the console, greyed out until a team is marked ✗ Not correct or Pass.
  Teams still answering move to the emoji clue; a team already judged correct sees neither the
  emoji nor the countdown — it has nothing left to answer. Answers already sent are judged at the clue they
  were sent at. The console's answer key also shows, for the Quizmaster only, how each emoji
  picture leads to the answer — useful for explaining the clue after the reveal. The same
  early-release rule applies to the Round II reference clue and the Round IV hint and options.
- Round II — Unscramble: unscramble the word, then the saying (10 pts / 5 pts after the reference clue).
- Round III — Fastest Finger First: every team sees BUZZ; only the first buzz answers the reference (10 pts).
- Round IV — Visual Round: picture question, open answer (10 pts), then hint (5 pts), then 4 options (2 pts).
- Round V — Rapid Fire: spoken questions; the Quizmaster alone decides how many questions each
  team gets and what each answer is worth. Type any whole-number points per team (a negative
  number deducts, and totals may go below zero if he chooses) or use the quick +10 / +1 / −1 taps,
  with undo. Only obvious typos (non-whole numbers, zero, or beyond ±1000) are refused.
- **Faith Cards**: each team has 2 per quiz; any team may arm one between questions to double
  that team's next correct answer.
- **Clean Sweep**: +10 bonus for a team that scores on every question owned by it in Rounds I, II and IV
  (ownership is shown on the console; all teams still answer every question).
- The countdown shows automatically on every team screen for each timed step. The Quizmaster can
  adjust the seconds per step on the round intro screen before the round starts (5–300 s), switch the
  automatic countdown off for a relaxed practice, or still start / add +15 s / cancel a timer by hand.
  When it runs out, every team still answering sees a greyed "Time out" box and is marked missed;
  each miss can be undone separately.
- **Exit early**: the console has "End this round now" (jump to the round summary; skipped questions
  score nothing and block the Clean Sweep bonus) and "End the whole quiz" (jump to the final standings).
  Both ask for a second confirming press.
- The round summary table shows **Previous rounds**, **This round** (plus any Clean Sweep bonus) and
  **Total**, so everyone can see how the running total was built.
- The answer key is never shown on team screens before the reveal.
- A tie for first place offers a sudden-death tie-break, or a shared first place.
- **Reset quiz** (top right of the console) clears everything back to an empty lobby after a confirmation.

## Good practice on the day

- Test the whole flow once before the event, on the actual Wi-Fi, with all five laptops.
- Keep the Quizmaster laptop on mains power and disable its sleep timer.
- Write the team join address on a whiteboard so captains can type it without help.
- Do a short dummy round with the teams before the real quiz so everyone knows the BUZZ button.
- Keep a paper score sheet as a backup; the server also saves scores to `data/results.json`
  after every action and restores them automatically if the server is restarted mid-quiz.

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
- **A team screen shows "reconnecting"**: the server laptop slept or the Wi-Fi dropped.
  Wake it / reconnect; the page re-syncs by itself. Scores are never lost.
- **Wrong score entered**: use Undo on the console (per question, per Rapid Fire press,
  or per tie-break answer). Reset quiz starts everything over.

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

Expected result: 45 tests pass, 0 fail. The tests cover the rules engine, the storage
layer and the HTTP server, including timers, undo, tie-breaks and restart recovery.

## Running from a GitHub clone (no bundled Node.js)

The GitHub repository does **not** include the bundled `runtime/node.exe` (it is ~90 MB) or any
saved `data/` scores. On a fresh clone:

1. Install Node.js (LTS) from <https://nodejs.org> — the only thing to install.
2. Open a terminal in the cloned folder and run `node server.js`
   (instead of double-clicking `Start Quiz.bat`, which expects the bundled copy).
3. Read the two addresses it prints, exactly as in "Starting the quiz" above.
4. Run the checks with `node --test` (expect 45 pass).

Everything else — fonts, styles, pictures, questions — is already in the clone, so it still
needs no internet at quiz time.

## Handover checklist (before giving this folder to the church)

1. No `data/` folder with saved scores is present (delete it if a test quiz left one).
2. Copy the whole folder to another location (e.g. a USB stick or another laptop) and
   double-click `Start Quiz.bat` there — it must work from the copy, with spaces in the path.
3. Join one team from a second device on the same Wi-Fi and confirm the lobby updates.
4. Run the test suite once more (`node --test`) and confirm 45 pass.
5. Confirm the folder needs no internet: fonts, styles and pictures are all local.