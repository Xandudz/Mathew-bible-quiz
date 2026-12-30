'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../lib/quiz-engine.js');
const { makeGame, playRound, expectStatus } = require('./helpers.js');

const NOW = 1_000_000;

function reachRoundIII() {
  const { state, rounds } = makeGame();
  engine.startRound(state);
  playRound(state, rounds);
  engine.nextRound(state, rounds);
  playRound(state, rounds);
  engine.nextRound(state, rounds);
  return { state, rounds };
}

test('Round III opens a 20-second buzz window automatically on Show question', () => {
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  const c = state.current;
  assert.equal(c.kind, 'reference');
  assert.equal(c.stage, 'buzzing');
  assert.ok(c.timer, 'no buzz-window clock started');
  assert.equal(c.timer.durationSec, 20);
  assert.equal(c.timer.endsAt, NOW + 20_000);

  for (const seat of [0, 1, 2, 3]) {
    const v = engine.teamView(state, rounds, seat, NOW);
    assert.equal(v.buzz.open, true);
    assert.equal(v.buzz.timedOut, false);
    assert.equal(v.buzz.timer.durationSec, 20);
    assert.equal(v.buzz.timer.remainingMs, 20_000);
  }
  const aud = engine.audienceView(state, rounds, NOW);
  assert.equal(aud.buzz.open, true);
  assert.equal(aud.buzz.timer.durationSec, 20);
  const admin = engine.adminView(state, rounds, NOW);
  assert.equal(admin.current.timer.durationSec, 20);
  assert.equal(admin.current.defaultSeconds, 20);
  assert.equal(admin.current.canStartTimer, true);
  assert.equal(admin.current.revealable, true);
});

test('a buzz inside the window swaps to the existing 60-second answer clock', () => {
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  engine.buzz(state, { seat: 1 }, rounds, NOW + 4000);
  const c = state.current;
  assert.equal(c.stage, 'answering');
  assert.equal(c.buzzedTeam, 1);
  assert.equal(c.timer.durationSec, 60);
  assert.equal(c.timer.endsAt, NOW + 4000 + 60_000);
  assert.equal(engine.teamView(state, rounds, 1, NOW + 4000).question.timer.durationSec, 60);
  assert.equal(engine.teamView(state, rounds, 0, NOW + 4000).turn.timer.durationSec, 60);
  assert.equal(engine.audienceView(state, rounds, NOW + 4000).question.timer.durationSec, 60);
});

test('expiry with no buzz closes the question with no points and keeps the reveal', () => {
  const { state, rounds } = reachRoundIII();
  const totalsBefore = [0, 1, 2, 3].map((seat) => engine.totalFor(state, seat));
  engine.beginQuestion(state, rounds, NOW);
  assert.equal(engine.expireTimer(state, NOW + 19_999), false);
  assert.equal(engine.expireTimer(state, NOW + 20_000), true);
  const c = state.current;
  assert.equal(c.timedOut, true);
  assert.equal(c.timer, null);
  assert.equal(c.buzzedTeam, null);
  assert.equal(state.results.r3q1, undefined);
  assert.deepEqual([0, 1, 2, 3].map((seat) => engine.totalFor(state, seat)), totalsBefore);
  assert.equal(engine.canReveal(state), true);
  assert.equal(engine.adminView(state, rounds, NOW + 20_000).current.revealable, true);

  engine.reveal(state);
  assert.equal(state.phase, 'revealed');
  engine.nextQuestion(state, rounds, NOW + 21_000);
  assert.equal(state.qIndex, 1);
  assert.equal(state.current.stage, 'buzzing');
  assert.equal(state.current.timer.durationSec, 20);
});

test('after the window closes no team can buzz or be picked', () => {
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  engine.expireTimer(state, NOW + 20_000);
  expectStatus(() => engine.buzz(state, { seat: 0 }, rounds, NOW + 21_000), 409);
  expectStatus(() => engine.pickTeam(state, { seat: 2 }, rounds, NOW + 21_000), 409);
  for (const seat of [0, 1, 2, 3]) {
    const v = engine.teamView(state, rounds, seat, NOW + 21_000);
    assert.equal(v.buzz.open, false);
    assert.equal(v.buzz.timedOut, true);
    assert.equal(v.buzz.timer, null);
  }
  const aud = engine.audienceView(state, rounds, NOW + 21_000);
  assert.equal(aud.buzz.open, false);
  assert.equal(aud.buzz.timedOut, true);
});

test('expiry is undoable and restores the buzz window paused', () => {
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  const historyBefore = engine.adminView(state, rounds, NOW).historyCount;
  engine.expireTimer(state, NOW + 20_000);
  const admin = engine.adminView(state, rounds, NOW + 20_000);
  assert.equal(admin.historyCount, historyBefore + 1);
  assert.equal(admin.lastHistoryLabel, 'buzz-window');
  assert.equal(admin.canUndoLast, true);

  const label = engine.undoLast(state, NOW + 22_000);
  assert.equal(label, 'buzz-window');
  const c = state.current;
  assert.equal(c.stage, 'buzzing');
  assert.equal(c.timedOut, false);
  assert.ok(c.timer.paused, 'restored window should be paused');
  assert.equal(c.timer.pausedRemainingMs, 20_000);
  engine.resumeTimer(state, NOW + 22_000);
  assert.ok(!state.current.timer.paused);
  assert.equal(state.current.timer.endsAt, NOW + 42_000);
  engine.buzz(state, { seat: 3 }, rounds, NOW + 23_000);
  assert.equal(state.current.buzzedTeam, 3);
});

test('the buzz window length is adjustable per round within 5 to 300 seconds', () => {
  const { state, rounds } = reachRoundIII();
  assert.equal(state.phase, 'round-intro');
  expectStatus(() => engine.setRoundTimer(state, rounds, { seconds: { buzz: 4 } }), 400);
  expectStatus(() => engine.setRoundTimer(state, rounds, { seconds: { buzz: 301 } }), 400);
  engine.setRoundTimer(state, rounds, { seconds: { buzz: 30 } });
  engine.beginQuestion(state, rounds, NOW);
  assert.equal(state.current.timer.durationSec, 30);
});

test('with the round countdown switched off no buzz window starts', () => {
  const { state, rounds } = reachRoundIII();
  engine.setRoundTimer(state, rounds, { enabled: false });
  engine.beginQuestion(state, rounds, NOW);
  assert.equal(state.current.timer, null);
  assert.equal(engine.canReveal(state), true);
});

test('the Quizmaster can restart a closed window from the Timer drawer', () => {
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  engine.expireTimer(state, NOW + 20_000);
  assert.equal(engine.canStartTimer(state), true);
  engine.startTimer(state, rounds, { seconds: 15 }, NOW + 22_000);
  assert.equal(state.current.timedOut, false);
  assert.equal(state.current.timer.durationSec, 15);
  engine.buzz(state, { seat: 0 }, rounds, NOW + 23_000);
  assert.equal(state.current.buzzedTeam, 0);
});

test('Faith Cards armed for a Round III question are spent even when nobody buzzes', () => {
  const { state, rounds } = reachRoundIII();
  engine.setFaithCard(state, rounds, { seat: 2, armed: true });
  engine.beginQuestion(state, rounds, NOW);
  engine.expireTimer(state, NOW + 20_000);
  assert.equal(state.teams[2].faithCards, 1);
  assert.equal(state.teams[2].faithArmed, false);
  assert.equal(state.results.r3q1, undefined);
});

test('manual reveal still works before the window expires', () => {
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  assert.equal(engine.canReveal(state), true);
  engine.reveal(state);
  assert.equal(state.phase, 'revealed');
  assert.equal(state.current.timer, null);
});

test('a save made before the buzz window existed reopens with a fresh window', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { createQuizServer } = require('../server.js');
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  state.current.timer = null; // an old-engine save: buzzers open, no clock
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buzz-restore-'));
  const dataFile = path.join(dir, 'results.json');
  fs.writeFileSync(dataFile, JSON.stringify(state));
  const quiz = createQuizServer({ dataFile, startPort: 0, host: '127.0.0.1' });
  await quiz.start();
  try {
    assert.ok(quiz.state.current.timer, 'restored buzzing question should get a fresh window');
    assert.equal(quiz.state.current.timer.durationSec, 20);
    assert.equal(quiz.state.current.timedOut, false);
  } finally {
    await quiz.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an already-expired buzz window stays expired on restart', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { createQuizServer } = require('../server.js');
  const { state, rounds } = reachRoundIII();
  engine.beginQuestion(state, rounds, NOW);
  engine.expireTimer(state, NOW + 20_000);
  const historyLen = state.history.length;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buzz-restore-'));
  const dataFile = path.join(dir, 'results.json');
  fs.writeFileSync(dataFile, JSON.stringify(state));
  const quiz = createQuizServer({ dataFile, startPort: 0, host: '127.0.0.1' });
  await quiz.start();
  try {
    assert.equal(quiz.state.current.timer, null, 'restart must not reopen a closed window');
    assert.equal(quiz.state.current.timedOut, true);
    assert.equal(quiz.state.history.length, historyLen, 'restart must not add a history entry');
    assert.equal(engine.canReveal(quiz.state), true);
  } finally {
    await quiz.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});