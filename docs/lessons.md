# Lessons from building the Matthew quiz

Plain-language notes on how this app works inside, written while building it.
Each lesson is one idea, with an everyday analogy, so a future maintainer can
change things safely.

## Lesson 1 — One referee, many scoreboards

All truth lives in one place: the server's `state` object. The five browsers
never decide anything; they only display what the server tells them and send
back requests ("we join", "we answer", "Quizmaster says correct").

Analogy: a stadium scoreboard. The referee's notebook is the truth; the big
screens around the ground are copies. If a screen glitches, you fix the screen,
not the score.

Why it matters here: four teams plus the Quizmaster must always agree on the
score, even if a laptop refreshes or reconnects. Because the server re-sends
the full current view on every connect, a refreshed screen catches up instantly.

## Lesson 2 — Rules engine vs views (and the hidden answer key)

`lib/quiz-engine.js` is pure rules: given a state and an action, it returns the
next state. It knows nothing about browsers or HTTP. On top of it, three
"views" are built: `teamView` (what one seat may see), `adminView` (everything,
including the answer key) and `publicView`. The team view is built by *leaving
out* secrets — the answer field is simply not copied into it until reveal.

Analogy: an exam hall. The marking scheme exists in the examiner's drawer
(engine state), but the question paper handed to students (team view) is a
different document that never contained the answers.

Why it matters: you cannot leak what you never send. Tests assert the team
payload has no answer field before reveal, so a future edit cannot accidentally
paste the key onto team screens.

## Lesson 3 — SSE: a one-way live pipe

Server-Sent Events (SSE) is a long-lived HTTP response the server keeps writing
to. Each browser opens one pipe (`/api/events`) and receives a small JSON
message whenever the state changes. It is simpler than WebSockets because
traffic only flows server → browser; browser → server actions use ordinary
`fetch` POSTs.

Analogy: a radio broadcast. Everyone tunes in and hears announcements at once;
to talk back you phone the station (a POST request).

Practical notes learned here: browsers auto-reconnect SSE after a drop, which
gives us refresh/reconnect recovery for free; and every message carries
`serverNow` so screens can align their clocks with the server (Lesson 5).

## Lesson 4 — Never let typed text become code

Every string a user types (team names, answers) is inserted into pages with
`textContent` or DOM building, never with `innerHTML`. `textContent` treats
input as ink, not as instructions: a team name like `<img src=x onerror=...>`
shows up as harmless visible characters instead of running.

Analogy: quoting a letter aloud versus obeying it. Reading "dear sir, give me
the keys" aloud is safe; handing over your keys because the letter said so is
not. `innerHTML` with user data is the second behaviour.

The server also sanitises and limits input at the door: names 1–24 visible
characters, answers 1–500, bodies over 16 KB rejected, non-JSON rejected.
Validation at the boundary means the engine can trust its inputs.

## Lesson 5 — Timers: store the deadline, not the ticking

A countdown is stored as one number: `endsAt` (a timestamp). The server checks
"now ≥ endsAt" to expire a turn; each screen computes remaining time locally
from `endsAt` and repaints four times a second. No ticking messages cross the
network.

Two subtleties we hit and fixed:
- **Clock alignment.** Screens estimate the server clock from `serverNow` in
  each push. A *delayed* push must not reset that estimate, or the countdown
  visibly jumps up by the delivery delay. We keep the least-delayed sample
  (the largest `serverNow − localNow`) instead of the latest one.
- **Restart recovery.** Because only a deadline is stored, a server restart
  re-arms a still-future timer and immediately expires a past-due one — the
  saved file alone is enough to continue fairly.

Analogy: an oven timer written on a sticky note ("done at 18:05") survives a
power cut; a person counting seconds aloud does not.

## Lesson 6 — Atomic saves: swap the page, don't erase it

Every state change is written to disk by writing a *temporary* file first and
then renaming it over `data/results.json`. Rename is atomic on Windows/NTFS:
readers see either the old complete file or the new complete file, never a
half-written one. If a load ever finds a corrupt file, it is moved aside to
`.bak` and a fresh lobby starts, so one bad file cannot brick the quiz.

Analogy: replacing a notice on a board by pinning the new sheet over the old
one in a single motion, instead of rubbing out the old text line by line while
people read it.

Why it matters: the quiz laptop can lose power at any moment. On restart the
server loads the last complete save and continues — scores, turns, Faith Cards,
timers and tie-break progress all survive.

## How these lessons were verified

- 38 automated tests (`node --test`) pin the rules, the views' secrecy, the
  sanitizer limits, timer expiry/undo/restart and atomic-save behaviour.
- A robot drove real Chrome through a full five-round quiz (admin plus four
  team sessions), checking screens, points, pictures, tie-breaks and undos,
  with screenshots as evidence.