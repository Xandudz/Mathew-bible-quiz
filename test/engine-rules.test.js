'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../lib/quiz-engine.js');
const {
  makeGame,
  startsWithRoundIntro,
  playRound,
  playToRapidFire,
  expectStatus,
} = require('./helpers.js');

const NOW = 1_000_000;

function view(state, rounds, seat, now = NOW) {
  return engine.teamView(state, rounds, seat, now);
}

// Plays the open question to its reveal and moves on to the next question
// (or the round summary). Outcomes describe the answering team; the other
// three teams watch. Outcomes:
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
    } else if (outcome === 'hint') {
      engine.noAnswer(state, { seat: owner });
      if (c.kind === 'visual') engine.showHint(state);
      else engine.releaseClue(state);
      engine.submitAnswer(state, { seat: owner, text: 'answer' });
      engine.judge(state, { seat: owner, correct: true });
    } else if (outcome === 'options') {
      engine.noAnswer(state, { seat: owner });
      engine.showHint(state);
      engine.noAnswer(state, { seat: owner });
      engine.showOptions(state);
      engine.pickOption(state, rounds, { seat: owner, index: q.correctIndex });
    } else if (outcome === 'miss') {
      engine.noAnswer(state, { seat: owner });
      if (c.kind === 'place' || c.kind === 'word') {
        engine.releaseClue(state);
        engine.noAnswer(state, { seat: owner });
      } else if (c.kind === 'visual') {
        engine.showHint(state);
        engine.noAnswer(state, { seat: owner });
        engine.showOptions(state);
        engine.pickOption(state, rounds, { seat: owner, index: (q.correctIndex + 1) % q.options.length });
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

test('Faith Cards: only the next question team may arm (any team in Round III), doubling 20, 10 and 4', () => {
  const { state, rounds } = startsWithRoundIntro(); // Round I, r1q1 owned by Team A
  assert.equal(view(state, rounds, 0).canArmFaith, true);
  for (const seat of [1, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, false); // not their question
    expectStatus(() => engine.setFaithCard(state, rounds, { seat, armed: true }), 409);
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
  engine.reveal(state);
  // At the reveal only the team whose question comes next (r1q2, Team B) may arm.
  assert.equal(view(state, rounds, 1).canArmFaith, true);
  for (const seat of [0, 2, 3]) {
    assert.equal(view(state, rounds, seat).canArmFaith, false);
  }

  engine.setFaithCard(state, rounds, { seat: 1, armed: true });
  engine.nextQuestion(state, rounds); // r1q2 — owned by Team B
  assert.equal(state.teams[1].faithCards, 1);
  assert.deepEqual(state.current.doubledTeams, [1]);
  engine.noAnswer(state, { seat: 1 });
  engine.releaseClue(state);
  engine.submitAnswer(state, { seat: 1, text: 'Bethlehem' });
  engine.judge(state, { seat: 1, correct: true });
  assert.deepEqual(state.results.r1q2, { bySeat: { 1: { points: 10, stage: 'clue2', faithCard: true } } });
  engine.reveal(state);
  // r1q3 belongs to Team C: Team B cannot arm again even with a card left.
  assert.equal(view(state, rounds, 1).canArmFaith, false);
  assert.equal(view(state, rounds, 2).canArmFaith, true);

  // Finish Round I without more cards.
  engine.nextQuestion(state, rounds); // r1q3
  for (let i = 0; i < 6; i++) playQuestion(state, rounds, 'correct');
  assert.equal(state.phase, 'round-summary');
  engine.nextRound(state, rounds); // Round II round-intro, r2q1 — Team A

  engine.beginQuestion(state, rounds); // r2q1
  engine.submitAnswer(state, { seat: 0, text: 'FORGIVE' });
  engine.judge(state, { seat: 0, correct: true });
  engine.reveal(state);
  // Team B plays its second card on r2q2 (word, letters stage: 10 -> 20).
  engine.setFaithCard(state, rounds, { seat: 1, armed: true });
  engine.nextQuestion(state, rounds); // r2q2 — Team B
  assert.equal(state.teams[1].faithCards, 0);
  engine.submitAnswer(state, { seat: 1, text: 'DISCIPLE' });
  engine.judge(state, { seat: 1, correct: true });
  assert.deepEqual(state.results.r2q2, { bySeat: { 1: { points: 20, stage: 'letters', faithCard: true } } });
  engine.reveal(state);

  engine.nextQuestion(state, rounds); // r2q3
  playQuestion(state, rounds, 'correct'); // r2q3
  playQuestion(state, rounds, 'correct'); // r2q4
  engine.submitAnswer(state, { seat: 0, text: 'You are the light of the world.' }); // r2q5
  engine.judge(state, { seat: 0, correct: true });
  engine.reveal(state);

  // Both of Team B's cards are gone, and r2q6 is Team B's anyway: a third card
  // is refused, and Team A cannot arm for a question that is not its own.
  assert.equal(state.teams[1].faithCards, 0);
  assert.equal(view(state, rounds, 1).canArmFaith, false);
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 1, armed: true }), 409);
  assert.equal(view(state, rounds, 0).canArmFaith, false); // a card left, but not Team A's question
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 0, armed: true }), 409);
  engine.nextQuestion(state, rounds); // r2q6 — Team B
  assert.deepEqual(state.current.doubledTeams, []);
  engine.submitAnswer(state, { seat: 1, text: 'You are the salt of the earth.' });
  engine.judge(state, { seat: 1, correct: true });
  assert.deepEqual(state.results.r2q6, { bySeat: { 1: { points: 10, stage: 'saying', faithCard: false } } });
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
  assert.equal(view(state, rounds, 2).canArmFaith, false); // a card left, but r4q1 belongs to Team A
  expectStatus(() => engine.setFaithCard(state, rounds, { seat: 2, armed: true }), 409);
  engine.setFaithCard(state, rounds, { seat: 0, armed: true });
  engine.beginQuestion(state, rounds); // r4q1 — options stage pays 2, doubled to 4
  assert.equal(state.teams[0].faithCards, 0);
  assert.deepEqual(state.current.doubledTeams, [0]);
  engine.noAnswer(state, { seat: 0 });
  engine.showHint(state);
  engine.noAnswer(state, { seat: 0 });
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

  // Round I place: clue1 60, clue2 30. The timer runs while the addressed team answers.
  engine.beginQuestion(state, rounds);
  recordDefault();
  engine.noAnswer(state, { seat: 0 });
  assert.equal(engine.canStartTimer(state), false); // the answering team missed: nobody is answering
  expectStatus(() => engine.startTimer(state, rounds, {}, NOW), 409);
  engine.releaseClue(state);
  recordDefault();
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  assert.equal(engine.canStartTimer(state), false); // a pending answer awaits judging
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
  engine.releaseClue(state);
  recordDefault();
  engine.submitAnswer(state, { seat: 0, text: 'FORGIVE' });
  engine.judge(state, { seat: 0, correct: true });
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
  engine.reveal(state); // missed at the only step, so the answer can be revealed
  engine.nextQuestion(state, rounds); // r2q6
  playQuestion(state, rounds, 'correct'); // r2q6
  playQuestion(state, rounds, 'correct'); // r2q7
  playQuestion(state, rounds, 'correct'); // r2q8 -> round-summary
  engine.nextRound(state, rounds); // Round III

  // Round III: a 20 s buzz window opens with the question, 60 s once a team has buzzed.
  engine.beginQuestion(state, rounds, NOW); // r3q1
  assert.equal(state.current.stage, 'buzzing');
  assert.equal(state.current.timer.durationSec, 20);
  assert.equal(engine.canStartTimer(state), true);
  recordDefault();
  engine.buzz(state, { seat: 0 }, rounds, NOW);
  assert.equal(state.current.timer.durationSec, 60);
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
  engine.showHint(state);
  recordDefault();
  engine.submitAnswer(state, { seat: 0, text: 'The feeding of the five thousand' });
  assert.equal(engine.canStartTimer(state), false); // pending answer
  engine.judge(state, { seat: 0, correct: false });
  engine.showOptions(state);
  recordDefault();
  engine.pickOption(state, rounds, { seat: 0, index: 0 });
  assert.equal(engine.canStartTimer(state), false); // locked once the team has chosen

  assert.deepEqual(defaults, [
    ['place', 'clue1', 60],
    ['place', 'clue2', 30],
    ['word', 'letters', 30],
    ['word', 'clue', 30],
    ['saying', 'saying', 60],
    ['reference', 'buzzing', 20],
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
  }); // watching teams see the same countdown on the shared question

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

  // The timer clears as soon as the answering team misses; a revealed
  // question has none.
  engine.startTimer(state, rounds, {}, NOW);
  assert.equal(state.current.timer.durationSec, 60);
  engine.noAnswer(state, { seat: 0 });
  assert.equal(state.current.timer, null);
  engine.releaseClue(state);
  engine.noAnswer(state, { seat: 0 });
  engine.reveal(state);
  assert.equal(state.phase, 'revealed');
  assert.equal(state.current.timer, null);
  assert.equal(engine.expireTimer(state, NOW + 999999), false);
});

test('timer expiry: the box closes without a Wrong verdict, spoken answers still judged, pending untouched', () => {
  const { state, rounds } = startsWithRoundIntro();
  engine.beginQuestion(state, rounds); // r1q1 clue1, Team A answering
  engine.startTimer(state, rounds, {}, NOW);
  const endsAt = NOW + 60000;
  assert.equal(engine.expireTimer(state, endsAt - 1), false);
  assert.equal(state.current.status, 'answering');

  assert.equal(engine.expireTimer(state, endsAt), true);
  assert.equal(state.current.status, 'answering'); // time out is NOT a Wrong verdict
  assert.equal(state.current.timedOut, true);
  assert.equal(state.current.timer, null);
  assert.equal(state.current.stage, 'clue1'); // expiry neither releases the clue nor reveals
  assert.equal(state.phase, 'question');
  assert.equal(engine.canReveal(state), false);
  assert.equal(engine.expireTimer(state, endsAt + 5000), false); // fires once
  assert.deepEqual(state.results, {});

  // The answer box is closed for typing, but the Quizmaster can still mark a
  // spoken answer Correct — the Captain may have spoken just in time.
  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 'too late' }), 409);
  engine.judge(state, { seat: 0, correct: true });
  assert.deepEqual(state.results.r1q1, { bySeat: { 0: { points: 10, stage: 'clue1', faithCard: false } } });
  assert.equal(state.current.timedOut, false);

  // Undo restores the timed-out state; a Wrong verdict then unlocks the clue.
  engine.undoJudge(state, { seat: 0 });
  assert.equal(state.current.status, 'answering');
  assert.equal(state.current.timedOut, true);
  assert.deepEqual(state.results, {});
  assert.equal(engine.canStartTimer(state), true);
  engine.judge(state, { seat: 0, correct: false });
  engine.releaseClue(state);
  assert.equal(state.current.stage, 'clue2');
  assert.equal(state.current.timedOut, false); // the retry gets a fresh box

  // The clock stops the moment the answer arrives: judging time is not
  // answer time, so a pending answer can never be expired by the timer.
  engine.startTimer(state, rounds, {}, NOW);
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  assert.equal(state.current.timer, null);
  assert.equal(engine.expireTimer(state, NOW + 31000), false);
  assert.equal(state.current.status, 'pending');
  assert.equal(state.current.answer.text, 'Caesarea Philippi');
  assert.equal(state.current.timedOut, false);
  engine.judge(state, { seat: 0, correct: true });
  assert.deepEqual(state.results.r1q1, { bySeat: { 0: { points: 5, stage: 'clue2', faithCard: false } } });
  engine.reveal(state); // correct at the last step
  assert.equal(engine.expireTimer(state, NOW + 99999), false);

  // Expiry at the last clue still needs a verdict before the reveal.
  engine.nextQuestion(state, rounds); // r1q2 — Team B
  engine.noAnswer(state, { seat: 1 });
  engine.releaseClue(state);
  engine.startTimer(state, rounds, { seconds: 10 }, NOW);
  assert.equal(engine.expireTimer(state, NOW + 10000), true);
  assert.equal(state.current.status, 'answering');
  assert.equal(state.current.timedOut, true);
  assert.equal(engine.canReveal(state), false); // no verdict given yet
  engine.noAnswer(state, { seat: 1 }); // Pass after time runs out
  assert.equal(engine.canReveal(state), true);
  engine.reveal(state);
  engine.nextQuestion(state, rounds); // r1q3
});

test('clock stops the moment an answer arrives: typed submit and spoken verdict', () => {
  const { state, rounds } = startsWithRoundIntro();
  engine.beginQuestion(state, rounds); // r1q1 clue1, Team A answering
  engine.startTimer(state, rounds, {}, NOW);
  assert.ok(state.current.timer, 'clock running before the answer');
  assert.ok(view(state, rounds, 0).question.timer, 'answering team sees the clock');
  assert.ok(view(state, rounds, 1).turn.timer, 'watching team sees the clock');
  assert.ok(engine.audienceView(state, rounds, NOW).question.timer, 'audience sees the clock');

  // Typed answer: the clock stops in the engine and in every view at once.
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  assert.equal(state.current.status, 'pending');
  assert.equal(state.current.timer, null);
  assert.equal(view(state, rounds, 0).question.timer, null);
  assert.equal(view(state, rounds, 1).turn.timer, null);
  assert.equal(engine.audienceView(state, rounds, NOW).question.timer, null);
  assert.equal(engine.canStartTimer(state), false);
  expectStatus(() => engine.startTimer(state, rounds, {}, NOW), 409);
  assert.equal(engine.expireTimer(state, NOW + 999999), false);

  // The spoken verdict leaves the clock stopped too.
  engine.judge(state, { seat: 0, correct: true });
  assert.equal(state.current.timer, null);
  engine.reveal(state);
  engine.nextQuestion(state, rounds); // r1q2 — Team B

  // A Wrong verdict stops the clock; the released clue gives the same team a
  // fresh running clock, which stops again the instant the retry is typed.
  engine.startTimer(state, rounds, {}, NOW);
  engine.judge(state, { seat: 1, correct: false });
  assert.equal(state.current.timer, null);
  engine.releaseClue(state);
  engine.startTimer(state, rounds, {}, NOW);
  assert.ok(state.current.timer, 'the retry gets a fresh running clock');
  engine.submitAnswer(state, { seat: 1, text: 'Bethlehem' });
  assert.equal(state.current.timer, null);
  assert.equal(view(state, rounds, 1).question.timer, null);
  assert.equal(engine.audienceView(state, rounds, NOW).question.timer, null);
  engine.judge(state, { seat: 1, correct: true });
  assert.equal(state.current.timer, null);
  engine.reveal(state);
});

test('clock stops on an option tap (Round IV), correct or wrong', () => {
  const { state, rounds } = startsWithRoundIntro();
  for (let r = 0; r < 3; r++) {
    playRound(state, rounds);
    engine.nextRound(state, rounds);
  }
  engine.beginQuestion(state, rounds); // Round IV visual, open stage
  const owner = state.current.teamId;
  engine.judge(state, { seat: owner, correct: false });
  engine.showHint(state, rounds, NOW);
  engine.judge(state, { seat: owner, correct: false });
  engine.showOptions(state, rounds, NOW);
  engine.startTimer(state, rounds, { seconds: 20 }, NOW);
  assert.ok(state.current.timer, 'options clock running before the tap');
  assert.ok(view(state, rounds, owner).question.timer, 'answering team sees the options clock');
  assert.ok(engine.audienceView(state, rounds, NOW).question.timer, 'audience sees the options clock');

  const q = rounds[3].questions[0];
  const wrongIndex = (q.correctIndex + 1) % q.options.length;
  engine.pickOption(state, rounds, { seat: owner, index: wrongIndex });
  assert.equal(state.current.status, 'missed');
  assert.equal(state.current.timer, null);
  assert.equal(view(state, rounds, owner).question.timer, null);
  assert.equal(engine.audienceView(state, rounds, NOW).question.timer, null);
  assert.equal(engine.canStartTimer(state), false);
  assert.equal(engine.expireTimer(state, NOW + 999999), false);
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

// ---------- Go to a round (replay just that round) ----------

test('goToRound replays just the chosen round: clears its points and bonus, keeps every other round', () => {
  const { state, rounds } = startsWithRoundIntro();
  playRound(state, rounds); // Round I -> summary; every owner scores, so all four earn Clean Sweep
  engine.nextRound(state, rounds); // Round II intro
  playRound(state, rounds); // Round II -> summary
  engine.correctScore(state, { seat: 0, delta: 7 });

  // Hand-derived: each team owns two Round I questions (10 each) + Clean Sweep 10 = 30;
  // two Round II questions (10 each) + Clean Sweep 10 = 30. Total 60 each (A 67 with +7).
  assert.deepEqual([0, 1, 2, 3].map((s) => engine.totalFor(state, s)), [67, 60, 60, 60]);
  const keptRoundI = {};
  for (const q of rounds[0].questions) keptRoundI[q.id] = JSON.parse(JSON.stringify(state.results[q.id]));
  const keptBonusI = JSON.parse(JSON.stringify(state.bonuses.pehchaan));

  engine.goToRound(state, rounds, { round: 2 });

  assert.equal(state.phase, 'round-intro');
  assert.equal(state.roundIndex, 1);
  assert.equal(state.qIndex, 0);
  assert.equal(state.current, null);
  // The chosen round is wiped: no question results, no Clean Sweep bonus.
  for (const q of rounds[1].questions) assert.equal(state.results[q.id], undefined);
  assert.equal(state.bonuses.unscramble, undefined);
  // Round I is kept exactly, as are the correction and the Faith Cards.
  for (const q of rounds[0].questions) assert.deepEqual(state.results[q.id], keptRoundI[q.id]);
  assert.deepEqual(state.bonuses.pehchaan, keptBonusI);
  assert.equal(engine.correctionPointsFor(state, 0), 7);
  assert.deepEqual(state.teams.map((t) => t.faithCards), [2, 2, 2, 2]);
  // Only Round I's 30 remains (A 37 with the +7 correction); Round II's 30 is gone.
  assert.deepEqual([0, 1, 2, 3].map((s) => engine.totalFor(state, s)), [37, 30, 30, 30]);
});

test('goToRound keeps Rapid Fire points and corrections, and clears only the chosen round', () => {
  const { state, rounds } = startsWithRoundIntro();
  playToRapidFire(state, rounds); // phase rapid-fire, all four question rounds played
  engine.rapidPoints(state, { seat: 1, delta: 10 });
  engine.correctScore(state, { seat: 2, delta: -5 });

  engine.goToRound(state, rounds, { round: 3 });

  assert.equal(state.phase, 'round-intro');
  assert.equal(state.roundIndex, 2);
  assert.equal(state.current, null);
  for (const q of rounds[2].questions) assert.equal(state.results[q.id], undefined);
  // Every other round's results survive, as do the Rapid Fire column and the correction.
  for (const r of [0, 1, 3]) for (const q of rounds[r].questions) assert.ok(state.results[q.id]);
  assert.equal(state.teams[1].rapidPoints, 10);
  assert.equal(engine.correctionPointsFor(state, 2), -5);
});

test('goToRound clears a declared winner and tie-break when the quiz is re-opened', () => {
  const { state, rounds } = startsWithRoundIntro();
  playToRapidFire(state, rounds);
  // Level the totals so all four tie for first, then play a sudden-death tie-break.
  const rows = engine.standings(state, rounds);
  const top = rows[0].total;
  for (const row of rows) {
    if (row.total < top) engine.correctScore(state, { seat: row.seat, delta: top - row.total });
  }
  engine.finishRound(state, rounds); // final
  engine.tiebreakStart(state, rounds);
  engine.tiebreakAward(state, { seat: 0, correct: true });
  engine.tiebreakAward(state, { seat: 1, correct: false });
  engine.tiebreakAward(state, { seat: 2, correct: false });
  engine.tiebreakAward(state, { seat: 3, correct: false });
  assert.equal(state.winner, 0);
  assert.equal(state.phase, 'final');
  assert.ok(state.tiebreak);

  engine.goToRound(state, rounds, { round: 1 });

  assert.equal(state.phase, 'round-intro');
  assert.equal(state.roundIndex, 0);
  assert.equal(state.winner, null);
  assert.equal(state.tiebreak, null);
});

test('goToRound refuses in the lobby and rejects a round outside I-IV', () => {
  const lobby = makeGame();
  expectStatus(() => engine.goToRound(lobby.state, lobby.rounds, { round: 2 }), 409);
  const { state, rounds } = startsWithRoundIntro();
  for (const bad of [0, 5, 1.5, '2', undefined, null]) {
    expectStatus(() => engine.goToRound(state, rounds, { round: bad }), 400);
  }
});

test('goToRound is undoable: Undo last step restores the round summary, points and bonus', () => {
  const { state, rounds } = startsWithRoundIntro();
  playRound(state, rounds);
  engine.nextRound(state, rounds);
  playRound(state, rounds); // Round II summary
  const snap = engine.historySnapshot(state);
  engine.goToRound(state, rounds, { round: 2 });
  engine.pushHistory(state, 'go-to-round', NOW, snap);
  assert.equal(state.phase, 'round-intro');

  assert.equal(engine.undoLast(state, NOW), 'go-to-round');
  assert.equal(state.phase, 'round-summary');
  assert.equal(state.roundIndex, 1);
  assert.ok(state.results.r2q1);
  assert.ok(state.bonuses.unscramble);
});
