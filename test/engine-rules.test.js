'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../lib/quiz-engine.js');
const {
  startsWithRoundIntro,
  playRound,
  playToRapidFire,
  expectStatus,
  missOtherSeats,
  settleToReveal,
} = require('./helpers.js');

const NOW = 1_000_000;

function view(state, rounds, seat, now = NOW) {
  return engine.teamView(state, rounds, seat, now);
}

// Plays the open question to its reveal and moves on to the next question
// (or the round summary). Outcomes describe the OWNER seat; the other three
// seats miss every step. Outcomes:
//   'correct'  — owner scores at the first stage (10)
//   'hint'     — owner misses the first stage, then scores (place/word: 5, visual hint: 5)
//   'options'  — visual only: owner misses open and hint, then picks the correct option (2)
//   'miss'     — owner misses at every stage (visual picks a wrong option)
//   'wrong'    — reference only: buzz, then judged wrong
//   'none'     — reference only: nobody buzzes, then reveal
function playQuestion(state, rounds, outcome, opts = {}) {
  const c = state.current;
  const q = rounds[state.roundIndex].questions[state.qIndex];
  if (c.kind === 'reference') {
    if (outcome === 'correct' || outcome === 'wrong') {
      const seat = opts.buzzer ?? 0;
      engine.buzz(state, { seat });
      engine.judge(state, { seat, correct: outcome === 'correct' });
    }
  } else {
    const owner = c.teamId;
    if (outcome === 'correct') {
      engine.submitAnswer(state, { seat: owner, text: 'answer' });
      engine.judge(state, { seat: owner, correct: true });
      settleToReveal(state, owner);
    } else if (outcome === 'hint') {
      engine.noAnswer(state, { seat: owner });
      missOtherSeats(state, owner);
      if (c.kind === 'visual') engine.showHint(state);
      else engine.releaseClue(state);
      engine.submitAnswer(state, { seat: owner, text: 'answer' });
      engine.judge(state, { seat: owner, correct: true });
      settleToReveal(state, owner);
    } else if (outcome === 'options') {
      engine.noAnswer(state, { seat: owner });
      missOtherSeats(state, owner);
      engine.showHint(state);
      engine.noAnswer(state, { seat: owner });
      missOtherSeats(state, owner);
      engine.showOptions(state);
      engine.pickOption(state, rounds, { seat: owner, index: q.correctIndex });
      missOtherSeats(state, owner);
    } else if (outcome === 'miss') {
      engine.noAnswer(state, { seat: owner });
      missOtherSeats(state, owner);
      if (c.kind === 'place' || c.kind === 'word') {
        engine.releaseClue(state);
        engine.noAnswer(state, { seat: owner });
        missOtherSeats(state, owner);
      } else if (c.kind === 'visual') {
        engine.showHint(state);
        engine.noAnswer(state, { seat: owner });
        missOtherSeats(state, owner);
        engine.showOptions(state);
        engine.pickOption(state, rounds, { seat: owner, index: (q.correctIndex + 1) % q.options.length });
        missOtherSeats(state, owner);
      }
    } else {
      throw new Error(`Unknown outcome: ${outcome}`);
    }
  }
  engine.reveal(state);
  engine.nextQuestion(state, rounds);
}

function playRoundWith(state, rounds, outcomes) {
  engine.beginQuestion(state, rounds);
  for (const outcome of outcomes) {
    assert.equal(state.phase, 'question');
    playQuestion(state, rounds, outcome);
  }
  assert.equal(state.phase, 'round-summary');
}

function addRapid(state, seat, times) {
  for (let i = 0; i < times; i++) engine.rapidPoints(state, { seat, delta: 10 });
}

function tiedFinal() {
  const game = startsWithRoundIntro();
  playToRapidFire(game.state, game.rounds); // Team A wins every Round III question
  for (const seat of [1, 2, 3]) addRapid(game.state, seat, 8); // 170 each (A swept the references and its own rounds)
  engine.finishRound(game.state, game.rounds);
  assert.equal(game.state.phase, 'final');
  return game;
}

test('Faith Cards: any team may arm, one card per question, doubling 20, 10 and 4', () => {
  const { state, rounds } = startsWithRoundIntro(); // Round I, r1q1 owned by Team A
  for (const seat of [0, 1, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, true);
  }
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 0, armed: 'yes' }), 400);
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 9, armed: true }), 400);

  engine.setFaithCard(state, rounds, { seat: 0, armed: true });
  assert.equal(state.teams[0].faithArmed, true);
  assert.equal(view(state, rounds, 0).team.faithArmed, true);
  assert.equal(view(state, rounds, 0).team.faithCards, 2);
  engine.setFaithCard(state, rounds, { seat: 0, armed: false }); // cancel before the question
  assert.equal(state.teams[0].faithArmed, false);

  // Second time: leave it armed and begin the question — the card is spent.
  engine.setFaithCard(state, rounds, { seat: 0, armed: true });
  engine.beginQuestion(state, rounds); // r1q1
  assert.equal(state.teams[0].faithCards, 1);
  assert.equal(state.teams[0].faithArmed, false);
  assert.deepEqual(state.current.doubledTeams, [0]);
  assert.equal(engine.canArmFaith(state, rounds, 0), false);
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 0, armed: true }), 409);

  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  engine.judge(state, { seat: 0, correct: true });
  assert.deepEqual(state.results.r1q1, { bySeat: { 0: { points: 20, stage: 'clue1', faithCard: true } } });
  assert.deepEqual(view(state, rounds, 0).question.award, { points: 20, faithCard: true });
  settleToReveal(state, 0);
  engine.reveal(state);
  // At the reveal every team with a card left may arm for the next question.
  for (const seat of [0, 1, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, true);
  }

  engine.setFaithCard(state, rounds, { seat: 1, armed: true });
  engine.nextQuestion(state, rounds); // r1q2 — owned by Team B
  assert.equal(state.teams[1].faithCards, 1);
  assert.deepEqual(state.current.doubledTeams, [1]);
  engine.noAnswer(state, { seat: 1 });
  missOtherSeats(state, 1);
  engine.releaseClue(state);
  engine.submitAnswer(state, { seat: 1, text: 'Bethlehem' });
  engine.judge(state, { seat: 1, correct: true });
  assert.deepEqual(state.results.r1q2, { bySeat: { 1: { points: 10, stage: 'clue2', faithCard: true } } });
  missOtherSeats(state, 1);
  engine.reveal(state);
  assert.equal(view(state, rounds, 1).canArmFaith, true); // one card still left

  // Finish Round I without more cards.
  engine.nextQuestion(state, rounds); // r1q3
  for (let i = 0; i < 6; i++) playQuestion(state, rounds, 'correct');
  assert.equal(state.phase, 'round-summary');
  engine.nextRound(state, rounds); // Round II round-intro, r2q1 — Team A

  engine.beginQuestion(state, rounds); // r2q1
  engine.submitAnswer(state, { seat: 0, text: 'FORGIVE' });
  engine.judge(state, { seat: 0, correct: true });
  settleToReveal(state, 0);
  engine.reveal(state);
  // Team B plays its second card on r2q2 (word, letters stage: 10 -> 20).
  engine.setFaithCard(state, rounds, { seat: 1, armed: true });
  engine.nextQuestion(state, rounds); // r2q2 — Team B
  assert.equal(state.teams[1].faithCards, 0);
  engine.submitAnswer(state, { seat: 1, text: 'DISCIPLE' });
  engine.judge(state, { seat: 1, correct: true });
  assert.deepEqual(state.results.r2q2, { bySeat: { 1: { points: 20, stage: 'letters', faithCard: true } } });
  settleToReveal(state, 1);
  engine.reveal(state);

  engine.nextQuestion(state, rounds); // r2q3
  playQuestion(state, rounds, 'correct'); // r2q3
  playQuestion(state, rounds, 'correct'); // r2q4
  engine.submitAnswer(state, { seat: 0, text: 'You are the light of the world.' }); // r2q5
  engine.judge(state, { seat: 0, correct: true });
  missOtherSeats(state, 0);
  engine.reveal(state);

  // Both of Team B's cards are gone: a third card is refused before r2q6.
  assert.equal(state.teams[1].faithCards, 0);
  assert.equal(view(state, rounds, 1).canArmFaith, false);
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 1, armed: true }), 409);
  engine.nextQuestion(state, rounds); // r2q6 — Team B
  assert.deepEqual(state.current.doubledTeams, []);
  engine.submitAnswer(state, { seat: 1, text: 'You are the salt of the earth.' });
  engine.judge(state, { seat: 1, correct: true });
  assert.deepEqual(state.results.r2q6, { bySeat: { 1: { points: 10, stage: 'saying', faithCard: false } } });
  missOtherSeats(state, 1);
  engine.reveal(state);

  engine.nextQuestion(state, rounds); // r2q7
  playQuestion(state, rounds, 'correct'); // r2q7
  playQuestion(state, rounds, 'correct'); // r2q8 -> round-summary
  assert.equal(state.phase, 'round-summary');
  engine.nextRound(state, rounds); // Round III round-intro

  // Round III: any joined team with a card left may arm before the question opens.
  for (const seat of [0, 1, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, seat !== 1);
  }
  engine.setFaithCard(state, rounds, { seat: 2, armed: true });
  engine.beginQuestion(state, rounds); // r3q1
  assert.equal(state.teams[2].faithCards, 1);
  assert.deepEqual(state.current.doubledTeams, [2]);
  engine.buzz(state, { seat: 0 });
  engine.judge(state, { seat: 0, correct: true });
  // Team C's card is spent, but the points go to Team A undoubled and Team A's remaining card is kept.
  assert.deepEqual(state.results.r3q1, { bySeat: { 0: { points: 10, stage: 'answering', faithCard: false } } });
  assert.equal(state.teams[0].faithCards, 1); // the one card Team A used on r1q1
  engine.reveal(state);

  // Team D arms for r3q2, wins the buzz itself, and scores 10 -> 20.
  engine.setFaithCard(state, rounds, { seat: 3, armed: true });
  engine.nextQuestion(state, rounds); // r3q2
  assert.equal(state.teams[3].faithCards, 1);
  assert.deepEqual(state.current.doubledTeams, [3]);
  engine.buzz(state, { seat: 3 });
  engine.judge(state, { seat: 3, correct: true });
  assert.deepEqual(state.results.r3q2, { bySeat: { 3: { points: 20, stage: 'answering', faithCard: true } } });
  engine.reveal(state);

  engine.nextQuestion(state, rounds); // r3q3
  for (let i = 0; i < 6; i++) playQuestion(state, rounds, 'correct', { buzzer: 0 });
  assert.equal(state.phase, 'round-summary');
  engine.nextRound(state, rounds); // Round IV round-intro, r4q1 — Team A

  assert.equal(view(state, rounds, 1).canArmFaith, false); // Team B has no cards left
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 1, armed: true }), 409);
  engine.setFaithCard(state, rounds, { seat: 0, armed: true });
  engine.beginQuestion(state, rounds); // r4q1 — options stage pays 2, doubled to 4
  assert.equal(state.teams[0].faithCards, 0);
  assert.deepEqual(state.current.doubledTeams, [0]);
  engine.noAnswer(state, { seat: 0 });
  missOtherSeats(state, 0);
  engine.showHint(state);
  engine.noAnswer(state, { seat: 0 });
  missOtherSeats(state, 0);
  engine.showOptions(state);
  engine.pickOption(state, rounds, { seat: 0, index: 0 });
  assert.deepEqual(state.results.r4q1, { bySeat: { 0: { points: 4, stage: 'options', faithCard: true } } });
});

test('Faith Cards: refused in rapid-fire, final and the tie-break', () => {
  const { state, rounds } = startsWithRoundIntro();
  playToRapidFire(state, rounds);
  assert.equal(state.phase, 'rapid-fire');
  for (const seat of [0, 1, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, false);
    expectStatus(() => engine.setFaithCard(state, rounds, { seat, armed: true }), 409);
  }

  for (const seat of [1, 2, 3]) addRapid(state, seat, 8); // all four tied on 170
  engine.finishRound(state, rounds);
  assert.equal(state.phase, 'final');
  for (const seat of [0, 1, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, false);
    expectStatus(() => engine.setFaithCard(state, rounds, { seat, armed: true }), 409);
  }

  engine.tiebreakStart(state, rounds);
  assert.equal(state.phase, 'tiebreak');
  for (const seat of [0, 1, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, false);
    expectStatus(() => engine.setFaithCard(state, rounds, { seat, armed: true }), 409);
  }
});

test('Faith Cards: no arming past the last question, and an armed flag is cleared at round end', () => {
  const { state, rounds } = startsWithRoundIntro();
  engine.beginQuestion(state, rounds);
  for (let i = 1; i < 8; i++) playQuestion(state, rounds, 'correct'); // r1q1..r1q7, r1q8 begins
  assert.equal(state.current.questionId, 'r1q8');
  engine.submitAnswer(state, { seat: 3, text: 'Gethsemane' });
  engine.judge(state, { seat: 3, correct: true });
  settleToReveal(state, 3);
  engine.reveal(state);
  assert.equal(state.phase, 'revealed');
  assert.equal(state.qIndex, 7); // r1q8 revealed: nothing left to arm for
  for (const seat of [0, 1, 2, 3]) {
    assert.equal(engine.canArmFaith(state, rounds, seat), false);
    expectStatus(() => engine.setFaithCard(state, rounds, { seat, armed: true }), 409);
  }
  // An armed flag present when the round ends is cancelled without being spent.
  state.teams[2].faithArmed = true;
  engine.nextQuestion(state, rounds);
  assert.equal(state.phase, 'round-summary');
  assert.equal(state.teams[2].faithArmed, false);
  assert.equal(state.teams[2].faithCards, 2);
});

test('Clean Sweep Bonus: +10 in Rounds I, II and IV only when every own question scored', () => {
  const { state, rounds } = startsWithRoundIntro();

  // Round I: A scores 10 and 5, B scores 5 and 10, C misses r1q3 entirely, D scores 10 and 10.
  playRoundWith(state, rounds, ['correct', 'hint', 'miss', 'correct', 'hint', 'correct', 'correct', 'correct']);
  assert.deepEqual(state.bonuses.pehchaan, { 0: 10, 1: 10, 3: 10 });
  const board = view(state, rounds, 0).leaderboard;
  assert.deepEqual(board.map((r) => [r.label, r.total, r.rank, r.roundPoints, r.bonus, r.cleanSweep]), [
    ['D', 30, 1, 30, 10, true],
    ['A', 25, 2, 25, 10, true],
    ['B', 25, 2, 25, 10, true],
    ['C', 10, 4, 10, 0, false],
  ]);
  assert.equal(engine.roundPointsFor(state, rounds, 0, 1), 25); // 5 + 10 + bonus 10
  assert.equal(engine.roundPointsFor(state, rounds, 0, 2), 10); // 10 + 0, no bonus

  // Round II: B misses its saying (r2q6) and misses the bonus; the other three sweep.
  engine.nextRound(state, rounds);
  playRoundWith(state, rounds, ['correct', 'correct', 'correct', 'correct', 'correct', 'miss', 'correct', 'correct']);
  assert.deepEqual(state.bonuses.unscramble, { 0: 10, 2: 10, 3: 10 });
  assert.equal(view(state, rounds, 1).leaderboard.find((r) => r.seat === 1).cleanSweep, false);

  // Round III: Team A answers all eight correctly, but Round III never pays a bonus.
  engine.nextRound(state, rounds);
  playRoundWith(state, rounds, ['correct', 'correct', 'correct', 'correct', 'correct', 'correct', 'correct', 'correct']);
  assert.equal(state.bonuses['fastest-finger'], undefined);
  const roundThree = view(state, rounds, 0).leaderboard;
  assert.equal(roundThree.every((r) => r.bonus === 0 && r.cleanSweep === false), true);
  assert.equal(engine.roundPointsFor(state, rounds, 2, 0), 80);
  assert.equal(engine.totalFor(state, 0), 25 + 30 + 80);

  // Round IV: C picks a wrong option on r4q3; the 5-point and 2-point paths still count.
  engine.nextRound(state, rounds);
  playRoundWith(state, rounds, ['options', 'options', 'miss', 'hint', 'options', 'hint', 'options', 'options']);
  assert.deepEqual(state.bonuses.visual, { 0: 10, 1: 10, 3: 10 });
  assert.equal(engine.roundPointsFor(state, rounds, 3, 0), 14); // 2 + 2 + 10
  assert.equal(engine.roundPointsFor(state, rounds, 3, 1), 17); // 2 + 5 + 10
  assert.equal(engine.roundPointsFor(state, rounds, 3, 2), 2); // 0 + 2, no bonus
  assert.equal(engine.roundPointsFor(state, rounds, 3, 3), 17);
  assert.equal(engine.totalFor(state, 0), 25 + 30 + 80 + 14);
});

test('timer: defaults follow each round file, and untimed steps cannot be timed', () => {
  const { state, rounds } = startsWithRoundIntro();
  const defaults = [];
  function recordDefault() {
    engine.startTimer(state, rounds, {}, NOW);
    defaults.push([state.current.kind, state.current.stage, state.current.timer.durationSec]);
    engine.cancelTimer(state);
  }

  // Round I place: clue1 30, clue2 30. The timer runs while ANY seat is answering.
  engine.beginQuestion(state, rounds);
  recordDefault();
  engine.noAnswer(state, { seat: 0 });
  assert.equal(engine.canStartTimer(state), true); // the other three teams are still answering
  missOtherSeats(state, 0);
  assert.equal(engine.canStartTimer(state), false); // every seat missed: nobody is answering
  expectStatus(() => engine.startTimer(state, rounds, {}, NOW), 409);
  engine.releaseClue(state);
  recordDefault();
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  assert.equal(engine.canStartTimer(state), true); // other seats still answering
  missOtherSeats(state, 0);
  assert.equal(engine.canStartTimer(state), false); // only a pending answer left, nobody answering
  expectStatus(() => engine.startTimer(state, rounds, {}, NOW), 409);
  engine.judge(state, { seat: 0, correct: true });
  assert.equal(engine.canStartTimer(state), false);
  engine.reveal(state);

  engine.nextQuestion(state, rounds); // r1q2
  for (let i = 1; i < 8; i++) playQuestion(state, rounds, 'correct');
  engine.nextRound(state, rounds); // Round II

  // Round II word: letters 30, clue 30.
  engine.beginQuestion(state, rounds); // r2q1
  recordDefault();
  engine.noAnswer(state, { seat: 0 });
  missOtherSeats(state, 0);
  engine.releaseClue(state);
  recordDefault();
  engine.submitAnswer(state, { seat: 0, text: 'FORGIVE' });
  engine.judge(state, { seat: 0, correct: true });
  missOtherSeats(state, 0);
  engine.reveal(state);
  engine.nextQuestion(state, rounds); // r2q2
  playQuestion(state, rounds, 'correct'); // r2q2
  playQuestion(state, rounds, 'correct'); // r2q3
  playQuestion(state, rounds, 'correct'); // r2q4 -> r2q5 begins

  // Round II saying: a single 60-second step with no clue.
  assert.equal(state.current.questionId, 'r2q5');
  recordDefault();
  engine.noAnswer(state, { seat: 0 });
  expectStatus(() => engine.releaseClue(state), 409);
  missOtherSeats(state, 0);
  engine.reveal(state); // missed at the only step, so the answer can be revealed
  engine.nextQuestion(state, rounds); // r2q6
  playQuestion(state, rounds, 'correct'); // r2q6
  playQuestion(state, rounds, 'correct'); // r2q7
  playQuestion(state, rounds, 'correct'); // r2q8 -> round-summary
  engine.nextRound(state, rounds); // Round III

  // Round III: no timer while the buzzers are open, 60 s once a team has buzzed.
  engine.beginQuestion(state, rounds); // r3q1
  assert.equal(state.current.stage, 'buzzing');
  assert.equal(engine.canStartTimer(state), false);
  expectStatus(() => engine.startTimer(state, rounds, {}, NOW), 409);
  engine.buzz(state, { seat: 0 });
  assert.equal(engine.adminView(state, rounds, NOW).current.defaultSeconds, 60);
  recordDefault();
  engine.judge(state, { seat: 0, correct: true }); // oral answer
  engine.reveal(state);
  engine.nextQuestion(state, rounds); // r3q2
  for (let i = 1; i < 8; i++) playQuestion(state, rounds, 'correct');
  engine.nextRound(state, rounds); // Round IV

  // Round IV visual: open 30, hint 30, options 20.
  engine.beginQuestion(state, rounds); // r4q1
  recordDefault();
  engine.noAnswer(state, { seat: 0 });
  missOtherSeats(state, 0);
  engine.showHint(state);
  recordDefault();
  engine.submitAnswer(state, { seat: 0, text: 'The feeding of the five thousand' });
  missOtherSeats(state, 0);
  assert.equal(engine.canStartTimer(state), false);
  engine.judge(state, { seat: 0, correct: false });
  engine.showOptions(state);
  recordDefault();
  engine.pickOption(state, rounds, { seat: 0, index: 0 });
  missOtherSeats(state, 0);
  assert.equal(engine.canStartTimer(state), false); // locked once every seat has chosen or missed

  assert.deepEqual(defaults, [
    ['place', 'clue1', 60],
    ['place', 'clue2', 30],
    ['word', 'letters', 30],
    ['word', 'clue', 30],
    ['saying', 'saying', 60],
    ['reference', 'answering', 60],
    ['visual', 'open', 30],
    ['visual', 'hint', 30],
    ['visual', 'options', 20],
  ]);
});

test('timer: start, explicit seconds, extend, cancel and remainingMs in the views', () => {
  const { state, rounds } = startsWithRoundIntro();
  assert.equal(engine.canStartTimer(state), false);
  expectStatus(() => engine.startTimer(state, rounds, {}, NOW), 409);

  engine.beginQuestion(state, rounds); // r1q1, clue1, default 30 s
  assert.equal(engine.canStartTimer(state), true);
  assert.equal(view(state, rounds, 0).question.timer, null);
  assert.equal(engine.adminView(state, rounds, NOW).current.defaultSeconds, 60);
  assert.equal(engine.adminView(state, rounds, NOW).current.canStartTimer, true);

  engine.startTimer(state, rounds, {}, NOW);
  assert.deepEqual(state.current.timer, { durationSec: 60, endsAt: NOW + 60000 });
  assert.deepEqual(view(state, rounds, 0, NOW + 2000).question.timer, {
    durationSec: 60,
    endsAt: NOW + 60000,
    remainingMs: 58000,
  });
  assert.equal(view(state, rounds, 0, NOW + 70000).question.timer.remainingMs, 0);
  assert.deepEqual(engine.adminView(state, rounds, NOW + 2000).current.timer, {
    durationSec: 60,
    endsAt: NOW + 60000,
    remainingMs: 58000,
  });
  assert.deepEqual(view(state, rounds, 1, NOW + 2000).question.timer, {
    durationSec: 60,
    endsAt: NOW + 60000,
    remainingMs: 58000,
  }); // every team sees the same countdown on its own question

  for (const bad of [4, 301, 30.5, '30', NaN]) {
    expectStatus(() => engine.startTimer(state, rounds, { seconds: bad }, NOW), 400);
  }
  engine.startTimer(state, rounds, { seconds: 45 }, NOW);
  assert.deepEqual(state.current.timer, { durationSec: 45, endsAt: NOW + 45000 });
  engine.extendTimer(state, NOW + 5000);
  assert.deepEqual(state.current.timer, { durationSec: 60, endsAt: NOW + 60000 });
  assert.equal(view(state, rounds, 0, NOW + 20000).question.timer.remainingMs, 40000);

  engine.cancelTimer(state);
  assert.equal(state.current.timer, null);
  expectStatus(() => engine.extendTimer(state, NOW), 409);
  expectStatus(() => engine.cancelTimer(state), 409);

  // The timer keeps running while other seats answer; it clears when the last
  // answering seat misses, and a revealed question has none.
  engine.startTimer(state, rounds, {}, NOW);
  assert.equal(state.current.timer.durationSec, 60);
  engine.noAnswer(state, { seat: 0 });
  assert.notEqual(state.current.timer, null);
  missOtherSeats(state, 0);
  assert.equal(state.current.timer, null);
  engine.releaseClue(state);
  engine.noAnswer(state, { seat: 0 });
  missOtherSeats(state, 0);
  engine.reveal(state);
  assert.equal(state.phase, 'revealed');
  assert.equal(state.current.timer, null);
  assert.equal(engine.expireTimer(state, NOW + 999999), false);
});

test('timer expiry: every answering seat missed with undo snapshots, pending untouched', () => {
  const { state, rounds } = startsWithRoundIntro();
  engine.beginQuestion(state, rounds); // r1q1 clue1, all four seats answering
  engine.startTimer(state, rounds, {}, NOW);
  const endsAt = NOW + 60000;
  assert.equal(engine.expireTimer(state, endsAt - 1), false);
  assert.deepEqual(state.current.seats.map((s) => s.status), ['answering', 'answering', 'answering', 'answering']);

  assert.equal(engine.expireTimer(state, endsAt), true);
  assert.deepEqual(state.current.seats.map((s) => s.status), ['missed', 'missed', 'missed', 'missed']);
  assert.equal(state.current.timer, null);
  assert.equal(state.current.stage, 'clue1'); // expiry neither releases the clue nor reveals
  assert.equal(state.phase, 'question');
  assert.equal(engine.canReveal(state), false);
  assert.equal(engine.expireTimer(state, endsAt + 5000), false); // fires once
  assert.deepEqual(state.results, {});

  // Each missed seat behaves like a No answer: undo restores it, release-clue works.
  engine.undoJudge(state, { seat: 0 });
  assert.equal(state.current.seats[0].status, 'answering');
  assert.equal(state.current.seats[1].status, 'missed');
  assert.equal(state.current.timer, null);
  assert.equal(engine.canStartTimer(state), true);
  engine.noAnswer(state, { seat: 0 });

  // A pending typed answer is left alone when the timer runs out.
  engine.releaseClue(state); // all seats missed at clue1
  engine.startTimer(state, rounds, {}, NOW);
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  assert.equal(engine.expireTimer(state, NOW + 31000), true);
  assert.equal(state.current.seats[0].status, 'pending');
  assert.equal(state.current.seats[0].answer.text, 'Caesarea Philippi');
  assert.deepEqual(state.current.seats.slice(1).map((s) => s.status), ['missed', 'missed', 'missed']);
  assert.equal(state.current.timer, null);
  engine.judge(state, { seat: 0, correct: true });
  assert.deepEqual(state.results.r1q1, { bySeat: { 0: { points: 5, stage: 'clue2', faithCard: false } } });
  engine.reveal(state); // clue2 is the last step and the other seats missed
  assert.equal(engine.expireTimer(state, NOW + 99999), false);

  // Expiry at the last clue of Round I (clue2) allows the reveal afterwards.
  engine.nextQuestion(state, rounds); // r1q2 — Team B
  engine.noAnswer(state, { seat: 1 });
  missOtherSeats(state, 1);
  engine.releaseClue(state);
  engine.startTimer(state, rounds, { seconds: 10 }, NOW);
  assert.equal(engine.expireTimer(state, NOW + 10000), true);
  assert.deepEqual(state.current.seats.map((s) => s.status), ['missed', 'missed', 'missed', 'missed']);
  assert.equal(engine.canReveal(state), true);
  engine.reveal(state);
  engine.nextQuestion(state, rounds); // r1q3
});

test('Rapid Fire: Quizmaster-chosen points, undo, guards, and refusal outside Round V', () => {
  const { state, rounds } = startsWithRoundIntro();
  expectStatus(() => engine.rapidPoints(state, { seat: 0, delta: 10 }), 409);
  expectStatus(() => engine.rapidUndo(state), 409);

  playToRapidFire(state, rounds);
  assert.equal(state.phase, 'rapid-fire');
  // Any whole-number reward is the Quizmaster's choice; only typos are refused.
  expectStatus(() => engine.rapidPoints(state, { seat: 0, delta: '10' }), 400);
  expectStatus(() => engine.rapidPoints(state, { seat: 0, delta: 0 }), 400);
  expectStatus(() => engine.rapidPoints(state, { seat: 0, delta: 2.5 }), 400);
  expectStatus(() => engine.rapidPoints(state, { seat: 0, delta: 1001 }), 400);
  expectStatus(() => engine.rapidPoints(state, { seat: 9, delta: 10 }), 400);
  engine.rapidPoints(state, { seat: 1, delta: 7 });
  assert.equal(state.teams[1].rapidPoints, 7);
  engine.rapidUndo(state);
  engine.rapidPoints(state, { seat: 1, delta: -1 }); // no floor: deducting below zero is allowed
  assert.equal(state.teams[1].rapidPoints, -1);
  engine.rapidUndo(state);
  assert.equal(state.teams[1].rapidPoints, 0);

  const before = engine.totalFor(state, 1);
  engine.rapidPoints(state, { seat: 1, delta: 10 });
  engine.rapidPoints(state, { seat: 1, delta: 10 });
  engine.rapidPoints(state, { seat: 1, delta: 1 });
  engine.rapidPoints(state, { seat: 1, delta: -1 });
  assert.equal(state.teams[1].rapidPoints, 20);
  assert.equal(engine.totalFor(state, 1), before + 20);
  assert.deepEqual(state.rapidLog, [
    { seat: 1, delta: 10 },
    { seat: 1, delta: 10 },
    { seat: 1, delta: 1 },
    { seat: 1, delta: -1 },
  ]);
  assert.equal(view(state, rounds, 1).rapidFire.open, true);
  assert.equal(view(state, rounds, 1).team.rapidPoints, 20);
  const live = view(state, rounds, 0).leaderboard.find((r) => r.seat === 1);
  assert.equal(live.rapidPoints, 20);
  assert.equal(live.total, before + 20);

  engine.rapidUndo(state);
  assert.equal(state.teams[1].rapidPoints, 21);
  engine.rapidUndo(state);
  engine.rapidUndo(state);
  assert.equal(state.teams[1].rapidPoints, 10);
  engine.rapidUndo(state);
  assert.equal(state.teams[1].rapidPoints, 0);
  assert.equal(state.rapidLog.length, 0);
  assert.equal(engine.totalFor(state, 1), before);
  expectStatus(() => engine.rapidUndo(state), 409);

  engine.rapidPoints(state, { seat: 1, delta: 10 });
  engine.finishRound(state, rounds);
  assert.equal(state.phase, 'final');
  expectStatus(() => engine.rapidPoints(state, { seat: 1, delta: 10 }), 409);
  expectStatus(() => engine.rapidUndo(state), 409);
});

test('tie-break: start guard, full-cycle win, continued cycle and undo after a win', () => {
  // With a clear leader the tie-break cannot start.
  const solo = startsWithRoundIntro();
  playToRapidFire(solo.state, solo.rounds);
  engine.finishRound(solo.state, solo.rounds);
  assert.equal(solo.state.phase, 'final');
  assert.equal(view(solo.state, solo.rounds, 0).winner, null);
  assert.deepEqual(view(solo.state, solo.rounds, 0).tiedForFirst, []);
  expectStatus(() => engine.tiebreakStart(solo.state, solo.rounds), 409);

  // All four tied on 170.
  const { state, rounds } = tiedFinal();
  assert.deepEqual(view(state, rounds, 0).tiedForFirst, ['A', 'B', 'C', 'D']);
  engine.tiebreakStart(state, rounds);
  assert.equal(state.phase, 'tiebreak');
  expectStatus(() => engine.tiebreakStart(state, rounds), 409);
  const tb = engine.adminView(state, rounds, NOW).tiebreak;
  assert.deepEqual(tb.teams, [
    { seat: 0, label: 'A', name: 'Team A', points: 0 },
    { seat: 1, label: 'B', name: 'Team B', points: 0 },
    { seat: 2, label: 'C', name: 'Team C', points: 0 },
    { seat: 3, label: 'D', name: 'Team D', points: 0 },
  ]);
  assert.equal(tb.current, 0);
  assert.equal(tb.currentLabel, 'A');
  assert.equal(tb.index, 0);
  assert.equal(tb.cycle, 1);
  assert.deepEqual(tb.log, []);
  assert.equal(view(state, rounds, 0).tiebreak.current, 0);

  expectStatus(() => engine.tiebreakAward(state, { seat: 1, correct: true }), 409); // out of turn
  expectStatus(() => engine.tiebreakAward(state, { seat: 0, correct: 'yes' }), 400);

  // First cycle: only Team A answers correctly, so Team A wins.
  engine.tiebreakAward(state, { seat: 0, correct: true });
  engine.tiebreakAward(state, { seat: 1, correct: false });
  engine.tiebreakAward(state, { seat: 2, correct: false });
  assert.equal(state.phase, 'tiebreak');
  assert.equal(state.tiebreak.index, 3);
  engine.tiebreakAward(state, { seat: 3, correct: false });
  assert.equal(state.phase, 'final');
  assert.equal(state.winner, 0);
  assert.deepEqual(state.tiebreak.points, { 0: 10, 1: 0, 2: 0, 3: 0 });
  assert.equal(state.tiebreak.index, 0);
  assert.equal(state.tiebreak.cycle, 1);
  assert.deepEqual(view(state, rounds, 0).winner, { seat: 0, label: 'A', name: 'Team A' });
  assert.deepEqual(view(state, rounds, 1).winner, { seat: 0, label: 'A', name: 'Team A' });
  assert.deepEqual(engine.standings(state, rounds).map((r) => [r.label, r.total, r.rank]), [
    ['A', 180, 1],
    ['B', 170, 2],
    ['C', 170, 2],
    ['D', 170, 2],
  ]);
  expectStatus(() => engine.tiebreakStart(state, rounds), 409); // already played
  expectStatus(() => engine.tiebreakAward(state, { seat: 0, correct: true }), 409);

  // Undo the last answer and award it as correct: the cycle ends level, so a second cycle starts.
  engine.tiebreakUndo(state);
  assert.equal(state.phase, 'tiebreak');
  assert.equal(state.winner, null);
  assert.equal(state.tiebreak.index, 3);
  assert.equal(state.tiebreak.cycle, 1);
  engine.tiebreakAward(state, { seat: 3, correct: true });
  assert.equal(state.phase, 'tiebreak');
  assert.equal(state.winner, null);
  assert.equal(state.tiebreak.cycle, 2);
  assert.equal(state.tiebreak.index, 0);
  assert.deepEqual(state.tiebreak.points, { 0: 10, 1: 0, 2: 0, 3: 10 });

  // Second cycle: Team A answers correctly again and pulls ahead.
  engine.tiebreakAward(state, { seat: 0, correct: true });
  engine.tiebreakAward(state, { seat: 1, correct: false });
  engine.tiebreakAward(state, { seat: 2, correct: false });
  engine.tiebreakAward(state, { seat: 3, correct: false });
  assert.equal(state.phase, 'final');
  assert.equal(state.winner, 0);
  assert.deepEqual(state.tiebreak.points, { 0: 20, 1: 0, 2: 0, 3: 10 });
  assert.deepEqual(
    engine.standings(state, rounds).map((r) => [r.label, r.total, r.rank, r.tiebreakPoints]),
    [
      ['A', 190, 1, 20],
      ['D', 180, 2, 10],
      ['B', 170, 3, 0],
      ['C', 170, 3, 0],
    ]
  );
});

test('tie-break: undo steps back through the log, cancel returns to final without a winner', () => {
  const { state, rounds } = tiedFinal();
  engine.tiebreakStart(state, rounds);
  expectStatus(() => engine.tiebreakAward(state, { seat: 2, correct: true }), 409);
  expectStatus(() => engine.tiebreakUndo(state), 409); // empty log

  engine.tiebreakAward(state, { seat: 0, correct: false });
  engine.tiebreakAward(state, { seat: 1, correct: true });
  assert.deepEqual(state.tiebreak.log, [
    { seat: 0, correct: false },
    { seat: 1, correct: true },
  ]);
  assert.equal(state.tiebreak.index, 2);
  assert.equal(state.tiebreak.points[1], 10);
  assert.equal(engine.totalFor(state, 1), 180);

  engine.tiebreakUndo(state);
  assert.equal(state.tiebreak.points[1], 0);
  assert.equal(state.tiebreak.index, 1);
  assert.equal(state.tiebreak.log.length, 1);
  assert.equal(engine.totalFor(state, 1), 170);
  engine.tiebreakUndo(state);
  assert.equal(state.tiebreak.index, 0);
  assert.equal(state.tiebreak.cycle, 1);
  assert.equal(state.tiebreak.log.length, 0);
  assert.deepEqual(state.tiebreak.points, { 0: 0, 1: 0, 2: 0, 3: 0 });
  expectStatus(() => engine.tiebreakUndo(state), 409);

  engine.tiebreakAward(state, { seat: 0, correct: true });
  assert.equal(engine.totalFor(state, 0), 180);
  engine.tiebreakCancel(state);
  assert.equal(state.tiebreak, null);
  assert.equal(state.winner, null);
  assert.equal(state.phase, 'final');
  assert.equal(engine.totalFor(state, 0), 170); // tie-break points go with the cancelled tie-break
  const finalView = view(state, rounds, 0);
  assert.equal(finalView.winner, null);
  assert.equal(finalView.tiebreak, undefined);
  assert.deepEqual(finalView.tiedForFirst, ['A', 'B', 'C', 'D']);
  expectStatus(() => engine.tiebreakCancel(state), 409);
  expectStatus(() => engine.tiebreakUndo(state), 409);
  expectStatus(() => engine.tiebreakAward(state, { seat: 0, correct: true }), 409);

  // After a cancelled tie-break the admin can start it again from scratch.
  engine.tiebreakStart(state, rounds);
  assert.equal(state.phase, 'tiebreak');
  assert.deepEqual(state.tiebreak.log, []);
  assert.equal(state.tiebreak.cycle, 1);
  assert.equal(state.tiebreak.index, 0);
});

test('standings: competition ranking (1, 2, 2, 4) and totals across results, bonuses and Rapid Fire', () => {
  const { state, rounds } = startsWithRoundIntro();
  playToRapidFire(state, rounds); // Team A swept all 8 references: A 170, B/C/D 90
  assert.equal(engine.totalFor(state, 0), 170);
  assert.equal(engine.totalFor(state, 1), 90);
  assert.equal(engine.roundPointsFor(state, rounds, 0, 0), 30); // 20 + bonus 10
  assert.equal(engine.roundPointsFor(state, rounds, 0, 1), 30);
  assert.equal(engine.roundPointsFor(state, rounds, 1, 0), 30); // 20 + bonus 10
  assert.equal(engine.roundPointsFor(state, rounds, 2, 0), 80); // no bonus in Round III
  assert.equal(engine.roundPointsFor(state, rounds, 3, 0), 30); // 20 + bonus 10
  const resultSum = Object.keys(state.results)
    .reduce((sum, qid) => {
      const entry = engine.resultFor(state, qid, 0);
      return sum + (entry ? entry.points : 0);
    }, 0);
  assert.equal(resultSum, 140);
  assert.equal(engine.totalFor(state, 0), resultSum + 10 + 10 + 10);

  addRapid(state, 1, 2); // 110
  addRapid(state, 2, 2); // 110
  const board = engine.standings(state, rounds);
  assert.deepEqual(board.map((r) => [r.label, r.total, r.rank]), [
    ['A', 170, 1],
    ['B', 110, 2],
    ['C', 110, 2],
    ['D', 90, 4],
  ]);
  assert.deepEqual(board.map((r) => r.seat), [0, 1, 2, 3]); // ties keep seat order
  assert.deepEqual(board.map((r) => r.rapidPoints), [0, 20, 20, 0]);

  engine.finishRound(state, rounds);
  assert.deepEqual(
    view(state, rounds, 3).leaderboard.map((r) => [r.label, r.total, r.rank]),
    [
      ['A', 170, 1],
      ['B', 110, 2],
      ['C', 110, 2],
      ['D', 90, 4],
    ]
  );
});
