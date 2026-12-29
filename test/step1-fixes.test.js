'use strict';

// Step 1 of the church feedback: laptop replacement, one global undo with a
// paused-timer restore, score corrections, and the smaller data fixes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../lib/quiz-engine.js');
const {
  loadRounds,
  makeGame,
  startsWithRoundIntro,
  expectStatus,
  settleToReveal,
  playToRapidFire,
} = require('./helpers.js');

test('laptop replacement keeps name, score, Faith Cards and turn', () => {
  const { state, rounds } = startsWithRoundIntro();
  // r1q1 belongs to Team A, so only Team A may arm a Faith Card before it.
  engine.setFaithCard(state, rounds, { seat: 0, armed: true });
  engine.beginQuestion(state, rounds);
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  engine.judge(state, { seat: 0, correct: true });
  assert.equal(state.teams[0].faithCards, 1);
  const totalBefore = engine.totalFor(state, 0);
  assert.equal(totalBefore, 20);
  const nameBefore = state.teams[0].name;
  const oldToken = state.teams[0].token;
  const historyBefore = state.history.length;

  engine.replaceLaptop(state, { seat: 0 });
  assert.equal(state.teams[0].token, null);
  assert.equal(state.teams[0].awaitingLaptop, true);
  assert.equal(state.teams[0].joined, true);
  assert.equal(state.teams[0].name, nameBefore);
  const pub = engine.publicView(state);
  assert.equal(pub.seats[0].awaiting, true);
  assert.equal(pub.seats[0].joined, true);
  assert.equal(pub.seats[0].name, nameBefore);
  expectStatus(() => engine.replaceLaptop(state, { seat: 0 }), 409);

  const team = engine.rejoin(state, { seat: 0 }, () => 'fresh-token');
  assert.equal(team.token, 'fresh-token');
  assert.notEqual(team.token, oldToken);
  assert.equal(team.awaitingLaptop, false);
  assert.equal(team.faithCards, 1);
  assert.equal(engine.totalFor(state, 0), totalBefore);
  assert.equal(state.current.status, 'correct');
  expectStatus(() => engine.rejoin(state, { seat: 0 }, () => 'x'), 409);
  expectStatus(() => engine.authTeam(state, 0, oldToken), 401);
  assert.equal(engine.authTeam(state, 0, 'fresh-token').name, nameBefore);
  const tv = engine.teamView(state, rounds, 0, Date.now());
  assert.equal(tv.team.name, nameBefore);
  assert.equal(tv.team.total, totalBefore);
  assert.equal(tv.team.faithCards, 1);

  // Swapping and rejoining are never recorded as undoable Quizmaster steps.
  assert.equal(state.history.length, historyBefore);

  // A seat nobody joined cannot be swapped.
  const lobby = makeGame();
  engine.releaseSeat(lobby.state, { seat: 3 });
  expectStatus(() => engine.replaceLaptop(lobby.state, { seat: 3 }), 409);
});

test('undo last step works after a reveal and after Next question', () => {
  const { state, rounds } = startsWithRoundIntro();
  engine.beginQuestion(state, rounds);
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  engine.judge(state, { seat: 0, correct: true });
  settleToReveal(state, 0);
  const tokensBefore = state.teams.map((t) => t.token);

  // The server snapshots before each action; mimic that here.
  const snapReveal = engine.historySnapshot(state);
  engine.reveal(state);
  engine.pushHistory(state, 'reveal', Date.now(), snapReveal);
  assert.equal(state.phase, 'revealed');
  assert.equal(engine.undoLast(state, Date.now()), 'reveal');
  assert.equal(state.phase, 'question');
  // The verdict itself was a separate step, so it survives undoing the reveal.
  assert.equal(state.results.r1q1.bySeat[0].points, 10);
  assert.equal(state.current.status, 'correct');
  assert.deepEqual(state.teams.map((t) => t.token), tokensBefore);

  engine.reveal(state);
  const snapNext = engine.historySnapshot(state);
  engine.nextQuestion(state, rounds);
  engine.pushHistory(state, 'next-question', Date.now(), snapNext);
  assert.equal(state.current.questionId, 'r1q2');
  assert.equal(engine.undoLast(state, Date.now()), 'next-question');
  assert.equal(state.current.questionId, 'r1q1');
  assert.equal(state.phase, 'revealed');
  assert.deepEqual(state.teams.map((t) => t.token), tokensBefore);

  expectStatus(() => engine.undoLast(state, Date.now()), 409);
});

test('undo restores a running countdown paused, and Continue timer resumes it', () => {
  const { state, rounds } = startsWithRoundIntro();
  const t0 = 1000000;
  engine.beginQuestion(state, rounds, t0);
  assert.ok(state.current.timer);
  const endsAt = state.current.timer.endsAt;

  // Spoken verdict: the Captain answered aloud, so the clock was still running
  // when the Quizmaster judged (no typed submit stopped it). Undoing that
  // verdict must bring the countdown back paused, never running into the past.
  const snap = engine.historySnapshot(state);
  const t1 = t0 + 5000;
  engine.judge(state, { seat: 0, correct: true });
  engine.pushHistory(state, 'judge', t1, snap);

  assert.equal(engine.undoLast(state, t1 + 2000), 'judge');
  const timer = state.current.timer;
  assert.equal(timer.paused, true);
  assert.equal(timer.pausedRemainingMs, endsAt - t1);
  assert.equal(state.current.status, 'answering');

  // A paused countdown never expires on its own, even far in the future.
  assert.equal(engine.expireTimer(state, t1 + 10 ** 9), false);
  engine.extendTimer(state);
  assert.equal(state.current.timer.pausedRemainingMs, endsAt - t1 + 15000);

  const av = engine.adminView(state, rounds, t1 + 3000);
  assert.equal(av.current.timer.paused, true);
  assert.equal(av.current.timer.endsAt, null);

  const t2 = t1 + 4000;
  engine.resumeTimer(state, t2);
  assert.equal(state.current.timer.endsAt, t2 + (endsAt - t1 + 15000));
  assert.equal(state.current.timer.paused, undefined);
  expectStatus(() => engine.resumeTimer(state, t2), 409);
});

test('undo of a verdict after a typed answer returns to pending with the clock already stopped', () => {
  const { state, rounds } = startsWithRoundIntro();
  const t0 = 1000000;
  engine.beginQuestion(state, rounds, t0);
  assert.ok(state.current.timer);
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  assert.equal(state.current.timer, null); // the answer stopped the clock

  const snap = engine.historySnapshot(state);
  const t1 = t0 + 5000;
  engine.judge(state, { seat: 0, correct: true });
  engine.pushHistory(state, 'judge', t1, snap);

  assert.equal(engine.undoLast(state, t1 + 2000), 'judge');
  assert.equal(state.current.status, 'pending');
  assert.equal(state.current.answer.text, 'Caesarea Philippi');
  assert.equal(state.current.timer, null); // no running clock to restore
  assert.equal(engine.canStartTimer(state), false);
});

test('history keeps only the last 20 steps and survives save/load', () => {
  const { state } = makeGame();
  for (let i = 0; i < 25; i++) {
    engine.pushHistory(state, `step-${i}`, i, engine.historySnapshot(state));
  }
  assert.equal(state.history.length, 20);
  assert.equal(state.history[0].label, 'step-5');
  assert.equal(state.history[19].label, 'step-24');
  // Snapshots never nest the history itself.
  assert.equal(state.history[0].state.history, undefined);

  const revived = engine.normalizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(revived.history.length, 20);
  assert.equal(engine.undoLast(revived, 100), 'step-24');
  assert.equal(revived.history.length, 19);
});

test('score corrections are separate from Rapid Fire points and in every total', () => {
  const { state, rounds } = makeGame();
  engine.correctScore(state, { seat: 0, delta: 7 });
  engine.correctScore(state, { seat: 0, delta: -3 });
  assert.equal(engine.correctionPointsFor(state, 0), 4);
  assert.equal(engine.totalFor(state, 0), 4);
  assert.equal(state.corrections.length, 2);

  const rowA = engine.standings(state, rounds).find((r) => r.seat === 0);
  assert.equal(rowA.correctionPoints, 4);
  assert.equal(rowA.total, 4);
  assert.equal(rowA.rapidPoints, 0);
  const tv = engine.teamView(state, rounds, 0, Date.now());
  assert.equal(tv.team.correctionPoints, 4);
  assert.equal(tv.team.total, 4);
  const av = engine.adminView(state, rounds, Date.now());
  assert.equal(av.corrections.length, 2);
  assert.equal(av.teams[0].correctionPoints, 4);

  // Corrections may take a total below zero.
  engine.correctScore(state, { seat: 2, delta: -5 });
  assert.equal(engine.totalFor(state, 2), -5);

  // Only obvious typos and unjoined seats are refused.
  expectStatus(() => engine.correctScore(state, { seat: 0, delta: 0 }), 400);
  expectStatus(() => engine.correctScore(state, { seat: 0, delta: 1.5 }), 400);
  expectStatus(() => engine.correctScore(state, { seat: 0, delta: 1001 }), 400);
  expectStatus(() => engine.correctScore(state, { seat: 0, delta: -1001 }), 400);
  const lobby = makeGame();
  engine.releaseSeat(lobby.state, { seat: 3 });
  expectStatus(() => engine.correctScore(lobby.state, { seat: 3, delta: 5 }), 409);

  // Rapid Fire points stay a separate column; both feed the same total.
  engine.startRound(state);
  playToRapidFire(state, rounds);
  const before = engine.totalFor(state, 0);
  engine.rapidPoints(state, { seat: 0, delta: 10 });
  assert.equal(engine.totalFor(state, 0), before + 10);
  assert.equal(engine.correctionPointsFor(state, 0), 4);
  const rapidRow = engine.standings(state, rounds).find((r) => r.seat === 0);
  assert.equal(rapidRow.rapidPoints, 10);
  assert.equal(rapidRow.correctionPoints, 4);
});

// Reads a JPEG's pixel size from its SOF marker (no image library needed).
function jpegSize(buf) {
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xff) { off += 1; continue; }
    const marker = buf[off + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
    }
    off += 2 + buf.readUInt16BE(off + 2);
  }
  throw new Error('No JPEG size marker found.');
}

test('question data: no bare Caesarea, and small renamed Round IV pictures', () => {
  const rounds = loadRounds();
  const r1q1 = rounds[0].questions[0];
  assert.equal(r1q1.accepted.includes('Caesarea'), false);
  assert.equal(r1q1.accepted.includes('Caesarea Philippi'), true);

  rounds[3].questions.forEach((q, i) => {
    const name = `visual-${i + 1}.jpg`;
    assert.equal(q.image, `/images/${name}`);
    const buf = fs.readFileSync(path.join(__dirname, '..', 'images', name));
    assert.ok(buf.length < 500000, `${name} must be under 500 KB (is ${buf.length})`);
    const dims = jpegSize(buf);
    assert.ok(dims.width <= 1600, `${name} must be at most 1600 px wide (is ${dims.width})`);
    assert.ok(dims.height > 0);
  });
});