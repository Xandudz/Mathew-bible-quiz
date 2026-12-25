'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const engine = require('../lib/quiz-engine.js');

const QUESTION_FILES = [
  'round-1-places.json',
  'round-2-unscramble.json',
  'round-3-fastest-finger.json',
  'round-4-visual.json',
];

function loadRounds() {
  return QUESTION_FILES.map((file) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'questions', file), 'utf8')));
}

function makeGame() {
  const state = engine.createState();
  const rounds = loadRounds();
  for (let seat = 0; seat < 4; seat++) {
    const label = engine.LABELS[seat];
    engine.join(state, { seat, teamName: `Team ${label}`, captain: `Captain ${seat}` }, () => `token-${seat}`);
  }
  return { state, rounds };
}

function startsWithRoundIntro() {
  const game = makeGame();
  engine.startRound(game.state);
  return game;
}

function expectStatus(fn, status) {
  assert.throws(fn, (err) => err instanceof engine.EngineError && err.status === status);
}

// Marks every seat except the owner as missed at the current step.
function missOtherSeats(state, owner) {
  const c = state.current;
  for (let seat = 0; seat < 4; seat++) {
    if (seat !== owner && c.seats[seat].status === 'answering') engine.noAnswer(state, { seat });
  }
}

function advanceLadder(state) {
  const c = state.current;
  if (c.stage === 'open') engine.showHint(state);
  else if (c.stage === 'hint') engine.showOptions(state);
  else engine.releaseClue(state);
}

// Walks the clue/hint/option ladder with the other seats missing until the
// question can be revealed. The owner must already be locked (correct or picked).
function settleToReveal(state, owner) {
  while (!engine.canReveal(state)) {
    missOtherSeats(state, owner);
    if (!engine.canReveal(state)) advanceLadder(state);
  }
}

function playRound(state, rounds, opts = {}) {
  engine.beginQuestion(state, rounds);
  while (state.phase !== 'round-summary') {
    const c = state.current;
    if (c.kind === 'reference') {
      const seat = opts.buzzer ?? 0;
      if (c.stage === 'buzzing') engine.buzz(state, { seat });
      engine.judge(state, { seat, correct: true });
    } else {
      const owner = c.teamId;
      engine.submitAnswer(state, { seat: owner, text: 'typed answer' });
      engine.judge(state, { seat: owner, correct: true });
      settleToReveal(state, owner);
    }
    engine.reveal(state);
    engine.nextQuestion(state, rounds);
  }
}

function playToRapidFire(state, rounds, opts = {}) {
  for (let r = 0; r < rounds.length; r++) {
    playRound(state, rounds, opts);
    engine.nextRound(state, rounds);
  }
}

module.exports = {
  QUESTION_FILES,
  loadRounds,
  makeGame,
  startsWithRoundIntro,
  expectStatus,
  missOtherSeats,
  advanceLadder,
  settleToReveal,
  playRound,
  playToRapidFire,
};
