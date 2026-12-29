'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../lib/store.js');
const engine = require('../lib/quiz-engine.js');
const { makeGame } = require('./helpers.js');

function tempFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matthew-quiz-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('save and load round-trip a real game state', (t) => {
  const file = path.join(tempFolder(t), 'data', 'results.json');
  const { state, rounds } = makeGame();
  engine.startRound(state);
  engine.beginQuestion(state, rounds);
  engine.startTimer(state, rounds, { seconds: 30 }, 5000); // running while r1q1 is answered
  engine.submitAnswer(state, { seat: 0, text: 'wrong place' });
  engine.judge(state, { seat: 0, correct: false }); // Wrong verdict unlocks the emoji clue
  engine.releaseClue(state);
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  engine.judge(state, { seat: 0, correct: true }); // 5 points at the emoji clue
  engine.reveal(state);
  engine.nextQuestion(state, rounds); // r1q2 begins
  engine.startTimer(state, rounds, {}, 6000); // default 60 s for clue1

  store.saveState(file, state);
  const loaded = store.loadState(file);

  assert.deepEqual(loaded, state);
  assert.deepEqual(loaded, JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.equal(loaded.phase, 'question');
  assert.equal(loaded.current.questionId, 'r1q2');
  assert.deepEqual(loaded.current.timer, { durationSec: 60, endsAt: 66000 });
  assert.equal(loaded.teams[0].token, 'token-0');

  // The loaded copy is a working state the engine can carry on from.
  engine.noAnswer(loaded, { seat: 1 }); // r1q2 belongs to Team B; a Pass unlocks the clue
  engine.releaseClue(loaded);
  engine.submitAnswer(loaded, { seat: 1, text: 'Bethlehem' });
  engine.judge(loaded, { seat: 1, correct: true });
  assert.deepEqual(loaded.results.r1q2, { bySeat: { 1: { points: 5, stage: 'clue2', faithCard: false } } });
});

test('a missing file loads as null and creates nothing', (t) => {
  const dir = tempFolder(t);
  const file = path.join(dir, 'results.json');
  assert.equal(store.loadState(file), null);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a corrupt file is moved to .bak and loads as null', (t) => {
  const dir = tempFolder(t);
  const file = path.join(dir, 'results.json');
  const garbage = '{ "schema": 1, "phase": "lobby", ';
  fs.writeFileSync(file, garbage, 'utf8');

  assert.equal(store.loadState(file), null);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), garbage);
  assert.deepEqual(fs.readdirSync(dir), ['results.json.bak']);
});

test('valid JSON of the wrong shape is also treated as corrupt', (t) => {
  const dir = tempFolder(t);
  for (const [index, body] of ['[]', '"lobby"', 'null', '{"phase":"lobby"}', '{}'].entries()) {
    const file = path.join(dir, `bad-${index}.json`);
    fs.writeFileSync(file, body, 'utf8');
    assert.equal(store.loadState(file), null, body);
    assert.equal(fs.existsSync(file), false, body);
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), body);
  }
});

test('a second corrupt save replaces the earlier .bak with the latest file', (t) => {
  const dir = tempFolder(t);
  const file = path.join(dir, 'results.json');
  fs.writeFileSync(file, 'first corruption', 'utf8');
  assert.equal(store.loadState(file), null);
  fs.writeFileSync(file, 'second corruption', 'utf8');
  assert.equal(store.loadState(file), null);
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), 'second corruption');
});

test('saving is atomic: the temporary file is renamed away, the parent folder is created', (t) => {
  const dir = tempFolder(t);
  const file = path.join(dir, 'nested', 'deeper', 'results.json');
  const state = engine.createState();

  store.saveState(file, state);
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.existsSync(`${file}.tmp`), false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['results.json']);

  state.phase = 'round-intro';
  store.saveState(file, state);
  assert.equal(fs.existsSync(`${file}.tmp`), false);
  assert.equal(store.loadState(file).phase, 'round-intro');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['results.json']);
});

test('createStore binds load and save to one file path', (t) => {
  const file = path.join(tempFolder(t), 'data', 'results.json');
  const s = store.createStore(file);
  assert.equal(s.filePath, file);
  assert.equal(s.load(), null);

  const { state } = makeGame();
  s.save(state);
  assert.equal(fs.existsSync(file), true);
  assert.deepEqual(s.load(), state);

  // Two stores on the same file see each other's writes.
  const other = store.createStore(file);
  state.phase = 'rapid-fire';
  other.save(state);
  assert.equal(s.load().phase, 'rapid-fire');
});
