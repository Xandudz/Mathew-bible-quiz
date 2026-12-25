'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../lib/quiz-engine.js');
const {
  makeGame,
  startsWithRoundIntro,
  expectStatus,
  loadRounds,
  playRound,
  missOtherSeats,
  settleToReveal,
} = require('./helpers.js');

const NOW = 1_000_000;

function view(state, rounds, seat) {
  return engine.teamView(state, rounds, seat, NOW);
}

function reachRound(roundIndex) {
  const game = startsWithRoundIntro();
  for (let r = 0; r < roundIndex; r++) {
    playRound(game.state, game.rounds);
    engine.nextRound(game.state, game.rounds);
  }
  return game;
}

test('the shipped question files validate and are new, not the church sample', () => {
  const rounds = loadRounds();
  assert.deepEqual(engine.validateRounds(rounds, { imageExists: () => true }), []);
  assert.equal(rounds.length, 4);
  const ids = rounds.flatMap((r) => r.questions.map((q) => q.id));
  assert.equal(ids.length, 32);
  assert.equal(new Set(ids).size, 32);
  const text = JSON.stringify(rounds);
  for (const copied of ['Golgotha', 'E R A S U T R E', 'M G O D K N I', 'D R E H P E S H', 'E S I R A P E H', 'Love one another as I have loved you', 'poor in spirit']) {
    // "poor in spirit" is a legitimate Beatitude; only the copied items must be absent.
    if (copied === 'poor in spirit') continue;
    assert.equal(text.includes(copied), false, `copied church content found: ${copied}`);
  }
});

test('validateRounds reports specific problems in bad question files', () => {
  const clean = loadRounds();
  const mutate = (fn) => {
    const rounds = JSON.parse(JSON.stringify(clean));
    fn(rounds);
    return engine.validateRounds(rounds, { imageExists: () => true });
  };
  assert.match(mutate((r) => r[0].questions.pop()).join(' '), /expected 8 questions/);
  assert.match(mutate((r) => { r[0].questions[1].id = 'r1q1'; }).join(' '), /duplicate id/);
  assert.match(mutate((r) => { r[0].questions[1].team = 'A'; }).join(' '), /Team [AB] must have/);
  assert.match(mutate((r) => { r[1].questions[0].letters = 'A B C'; }).join(' '), /not an anagram/);
  assert.match(mutate((r) => { r[1].questions[4].jumbled = 'ZZZ'; }).join(' '), /jumbled words do not match/);
  assert.match(mutate((r) => { r[3].questions[0].correctIndex = 9; }).join(' '), /correctIndex/);
  assert.match(mutate((r) => { r[3].questions[0].options[0] = 'Something else'; }).join(' '), /should match the answer/);
  assert.match(mutate((r) => { r[0].questions[0].clue1 = ''; }).join(' '), /missing "clue1"/);
  assert.match(mutate((r) => { r[2].questions[0].team = 'A'; }).join(' '), /must not have a team/);
  assert.match(mutate((r) => { r[0].seconds.clue1 = 2; }).join(' '), /seconds\.clue1/);
  assert.match(mutate((r) => { r[1].questions[1].kind = 'saying'; r[1].questions[1].jumbled = 'X'; }).join(' '), /one word and one saying/);
  const noImage = engine.validateRounds(clean, { imageExists: () => false });
  assert.match(noImage.join(' '), /image file not found/);
  assert.match(engine.validateRounds(clean.slice(0, 3)).join(' '), /four round files/);
});

test('join: four teams only, validated names, lobby-only', () => {
  const state = engine.createState();
  const initial = engine.publicView(state);
  assert.equal(initial.phase, 'lobby');
  assert.equal(initial.seats.length, 4);
  assert.equal(initial.seats.every((s) => !s.joined && s.name === null), true);

  const team = engine.join(state, { seat: 0, teamName: '  Team Alpha  ', captain: 'Ann' }, () => 'tok-0');
  assert.equal(team.name, 'Team Alpha');
  assert.equal(team.captain, 'Ann');
  assert.equal(team.token, 'tok-0');
  assert.equal(engine.publicView(state).seats[0].name, 'Team Alpha');
  assert.equal(JSON.stringify(engine.publicView(state)).includes('tok-0'), false);

  expectStatus(() => engine.join(state, { seat: 0, teamName: 'Other', captain: 'Bob' }, () => 'x'), 409);
  expectStatus(() => engine.join(state, { seat: 4, teamName: 'Other', captain: 'Bob' }, () => 'x'), 400);
  expectStatus(() => engine.join(state, { seat: '1', teamName: 'Other', captain: 'Bob' }, () => 'x'), 400);
  expectStatus(() => engine.join(state, { seat: 1, teamName: '   ', captain: 'Bob' }, () => 'x'), 400);
  expectStatus(() => engine.join(state, { seat: 1, teamName: 'x'.repeat(25), captain: 'Bob' }, () => 'x'), 400);
  expectStatus(() => engine.join(state, { seat: 1, teamName: 'Team B', captain: '' }, () => 'x'), 400);

  const cleaned = engine.join(state, { seat: 1, teamName: 'Team\u0007 B', captain: 'Bob' }, () => 'tok-1');
  assert.equal(cleaned.name, 'Team B');

  expectStatus(() => engine.authTeam(state, 0, 'wrong'), 401);
  expectStatus(() => engine.authTeam(state, 2, 'tok-0'), 401);
  assert.equal(engine.authTeam(state, 0, 'tok-0').name, 'Team Alpha');

  expectStatus(() => engine.startRound(state), 409);
  engine.join(state, { seat: 2, teamName: 'Team C', captain: 'Cy' }, () => 'tok-2');
  engine.join(state, { seat: 3, teamName: 'Team D', captain: 'Di' }, () => 'tok-3');
  engine.startRound(state);
  assert.equal(state.phase, 'round-intro');
  expectStatus(() => engine.startRound(state), 409);
  expectStatus(() => engine.join(state, { seat: 0, teamName: 'Late', captain: 'L' }, () => 'x'), 409);
  expectStatus(() => engine.renameSeat(state, { seat: 0, teamName: 'Late', captain: 'L' }), 409);
  expectStatus(() => engine.releaseSeat(state, { seat: 0 }), 409);
});

test('lobby rename and release seat', () => {
  const { state } = makeGame();
  engine.renameSeat(state, { seat: 1, teamName: 'Lions', captain: 'Leah' });
  assert.equal(state.teams[1].name, 'Lions');
  assert.equal(state.teams[1].captain, 'Leah');
  expectStatus(() => engine.renameSeat(state, { seat: 1, teamName: '', captain: 'Leah' }), 400);

  engine.releaseSeat(state, { seat: 2 });
  assert.equal(state.teams[2].joined, false);
  assert.equal(state.teams[2].token, null);
  assert.equal(engine.publicView(state).seats[2].joined, false);
  expectStatus(() => engine.releaseSeat(state, { seat: 2 }), 409);
  expectStatus(() => engine.authTeam(state, 2, 'token-2'), 401);

  engine.join(state, { seat: 2, teamName: 'Eagles', captain: 'Eli' }, () => 'new-token');
  assert.equal(state.teams[2].name, 'Eagles');
  assert.equal(engine.authTeam(state, 2, 'new-token').name, 'Eagles');
});

test('Round I: all four teams get the riddle; a correct answer scores 10 and the emoji clue stays hidden', () => {
  const { state, rounds } = startsWithRoundIntro();
  engine.beginQuestion(state, rounds);
  const q = rounds[0].questions[0];
  assert.equal(state.current.stage, 'clue1');
  assert.equal(state.current.teamId, 0); // owner seat for display and Clean Sweep
  assert.equal(state.current.status, null);
  assert.deepEqual(state.current.seats.map((s) => s.status), ['answering', 'answering', 'answering', 'answering']);

  const own = view(state, rounds, 0);
  assert.equal(own.question.riddle, q.clue1);
  assert.equal(own.question.emoji, undefined);
  assert.equal(own.question.answer, undefined);
  assert.equal(own.question.canSubmit, true);
  const ownJson = JSON.stringify(own);
  assert.equal(ownJson.includes(q.clue2Emoji), false);
  assert.equal(ownJson.includes('Caesarea'), false);
  assert.equal(ownJson.includes('Captain 1'), false);

  // Every other team receives the same riddle at the same time, with its own status.
  const other = view(state, rounds, 1);
  assert.equal(other.question.riddle, q.clue1);
  assert.equal(other.question.canSubmit, true);
  assert.equal(other.question.teamLabel, 'B');
  assert.equal(other.turn, undefined);
  const otherJson = JSON.stringify(other);
  assert.equal(otherJson.includes(q.clue2Emoji), false);
  assert.equal(otherJson.includes('Caesarea'), false);
  assert.equal(otherJson.includes('Captain 0'), false);

  const admin = engine.adminView(state, rounds, NOW);
  assert.equal(admin.current.question.answer, q.answer);
  assert.equal(admin.current.address, null);
  assert.equal(admin.current.simultaneous, true);
  assert.equal(admin.canReveal, false);
  assert.equal(JSON.stringify(admin).includes('token-'), false);

  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: '   ' }), 400);
  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 'x'.repeat(501) }), 400);
  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 42 }), 400);

  engine.submitAnswer(state, { seat: 0, text: '  Caesarea   Philippi ' });
  assert.equal(state.current.seats[0].status, 'pending');
  assert.equal(state.current.seats[0].answer.text, 'Caesarea Philippi');
  assert.equal(state.current.seats[1].status, 'answering'); // other teams unaffected
  assert.equal(view(state, rounds, 0).question.status, 'pending');
  assert.equal(view(state, rounds, 0).question.submitted, 'Caesarea Philippi');
  assert.equal(view(state, rounds, 1).question.submitted, null);
  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 'again' }), 409);
  expectStatus(() => engine.reveal(state), 409);
  expectStatus(() => engine.judge(state, { seat: 1, correct: true }), 409); // nothing submitted by B
  expectStatus(() => engine.judge(state, { seat: 0, correct: 'yes' }), 400);

  engine.judge(state, { seat: 0, correct: true });
  assert.deepEqual(state.results.r1q1, { bySeat: { 0: { points: 10, stage: 'clue1', faithCard: false } } });
  assert.equal(state.current.seats[0].status, 'correct');
  assert.equal(engine.canReveal(state), false); // three teams still answering
  expectStatus(() => engine.judge(state, { seat: 0, correct: true }), 409);
  expectStatus(() => engine.releaseClue(state), 409); // no team has missed the first clue yet
  assert.equal(view(state, rounds, 0).question.award.points, 10);

  missOtherSeats(state, 0);
  assert.equal(engine.canReveal(state), false); // a miss at clue1 means the emoji clue comes next
  engine.releaseClue(state);
  assert.equal(state.current.seats[0].status, 'correct'); // the scoring team stays locked
  assert.equal(state.current.seats[1].status, 'answering'); // missed teams retry at clue2
  assert.equal(view(state, rounds, 0).question.emoji, undefined); // correct team never receives the emoji
  missOtherSeats(state, 0);
  assert.equal(engine.canReveal(state), true);

  engine.reveal(state);
  assert.equal(state.phase, 'revealed');
  const ownReveal = view(state, rounds, 0).reveal;
  assert.equal(ownReveal.answer, q.answer);
  assert.equal(ownReveal.emoji, q.clue2Emoji);
  assert.equal(ownReveal.ownResult.points, 10);
  assert.equal(ownReveal.ownTotal, 10);
  assert.deepEqual(ownReveal.scorers, [{ seat: 0, label: 'A', points: 10, faithCard: false }]);
  assert.equal(ownReveal.addressedTeam, null);
  assert.equal(view(state, rounds, 1).reveal.ownResult.points, 0);
  assert.equal(view(state, rounds, 1).reveal.answer, q.answer);
  expectStatus(() => engine.releaseClue(state), 409);
  expectStatus(() => engine.reveal(state), 409);

  engine.nextQuestion(state, rounds);
  assert.equal(state.phase, 'question');
  assert.equal(state.qIndex, 1);
  assert.equal(state.current.teamId, 1);
  assert.equal(state.current.stage, 'clue1');
});

test('Round I: a miss unlocks the emoji clue for 5 points; reveal is gated', () => {
  const game = startsWithRoundIntro();
  const { state, rounds } = game;
  const q = rounds[0].questions[0];
  engine.beginQuestion(state, rounds);
  engine.submitAnswer(state, { seat: 0, text: 'Jerusalem' });
  engine.judge(state, { seat: 0, correct: false });
  assert.equal(state.current.seats[0].status, 'missed');
  assert.equal(state.results.r1q1, undefined);
  assert.equal(engine.canReveal(state), false);
  expectStatus(() => engine.reveal(state), 409);
  expectStatus(() => engine.showHint(state), 409);
  expectStatus(() => engine.showOptions(state), 409);
  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 'x' }), 409);

  // One miss is enough: the emoji can be released while the other teams are still answering.
  engine.submitAnswer(state, { seat: 2, text: 'Antioch' }); // C sent an answer at clue1, not judged yet
  engine.releaseClue(state);
  assert.equal(state.current.stage, 'clue2');
  assert.equal(state.current.seats[0].status, 'answering'); // the missed team retries at clue2
  assert.equal(state.current.seats[0].answer, null);
  assert.equal(state.current.seats[1].status, 'answering'); // B keeps answering, now at clue2
  assert.equal(state.current.seats[2].status, 'pending'); // C's clue1 answer still awaits judging
  const own = view(state, rounds, 0);
  assert.equal(own.question.emoji, q.clue2Emoji);
  assert.equal(own.question.submitted, null);
  assert.equal(view(state, rounds, 2).question.emoji, q.clue2Emoji); // answering and pending teams see the clue
  assert.equal(view(state, rounds, 2).question.submitted, 'Antioch'); // C still sees its sent answer
  expectStatus(() => engine.releaseClue(state), 409);
  expectStatus(() => engine.undoJudge(state, { seat: 0 }), 409);

  // C's answer was sent at clue1, so it earns clue1 points even after the early release.
  engine.judge(state, { seat: 2, correct: true });
  assert.deepEqual(state.results.r1q1.bySeat[2], { points: 10, stage: 'clue1', faithCard: false });
  assert.equal(state.current.seats[2].status, 'correct');
  assert.equal(view(state, rounds, 2).question.emoji, undefined); // once correct, the emoji disappears for C

  engine.submitAnswer(state, { seat: 0, text: 'Caesarea' });
  engine.judge(state, { seat: 0, correct: true });
  assert.deepEqual(state.results.r1q1.bySeat[0], { points: 5, stage: 'clue2', faithCard: false });
  missOtherSeats(state, 0);
  engine.reveal(state);
  assert.equal(view(state, rounds, 0).reveal.ownResult.points, 5);

  engine.nextQuestion(state, rounds);
  expectStatus(() => engine.beginQuestion(state, rounds), 409);
  engine.noAnswer(state, { seat: 1 });
  assert.equal(state.current.seats[1].status, 'missed');
  missOtherSeats(state, 1);
  engine.releaseClue(state);
  assert.equal(state.current.stage, 'clue2');
  engine.noAnswer(state, { seat: 1 });
  assert.equal(engine.canReveal(state), false); // other seats still answering
  missOtherSeats(state, 1);
  assert.equal(engine.canReveal(state), true);
  engine.undoJudge(state, { seat: 1 });
  assert.equal(state.current.seats[1].status, 'answering');
  engine.noAnswer(state, { seat: 1 });
  engine.reveal(state);
  assert.equal(view(state, rounds, 1).reveal.ownResult.points, 0);
  assert.deepEqual(view(state, rounds, 1).reveal.scorers, []);
  assert.equal(state.results.r1q2, undefined);
});

test('Round II: word paths (10 then 5 after the reference clue) and the saying path', () => {
  const { state, rounds } = reachRound(1);
  assert.equal(state.phase, 'round-intro');
  assert.equal(state.roundIndex, 1);
  assert.equal(view(state, rounds, 0).round.title, 'Unscramble');

  // r2q1 — Team A owns the word; all four teams see the letters, A answers first.
  engine.beginQuestion(state, rounds);
  const q1 = rounds[1].questions[0];
  let own = view(state, rounds, 0);
  assert.equal(state.current.kind, 'word');
  assert.equal(state.current.stage, 'letters');
  assert.equal(own.question.letters, q1.letters);
  assert.equal(own.question.referenceClue, undefined);
  assert.equal(JSON.stringify(own).includes('FORGIVE'), false);
  assert.equal(JSON.stringify(own).includes('Matthew 6:14'), false);
  assert.equal(view(state, rounds, 3).question.letters, q1.letters);
  engine.submitAnswer(state, { seat: 0, text: 'FORGIVE' });
  engine.judge(state, { seat: 0, correct: true });
  assert.equal(state.results.r2q1.bySeat[0].points, 10);
  settleToReveal(state, 0);
  engine.reveal(state);
  assert.equal(view(state, rounds, 0).reveal.answer, 'FORGIVE');
  engine.nextQuestion(state, rounds);

  // r2q2 — Team B word, missed letters then reference clue for 5.
  engine.noAnswer(state, { seat: 1 });
  expectStatus(() => engine.reveal(state), 409);
  missOtherSeats(state, 1);
  engine.releaseClue(state);
  assert.equal(state.current.stage, 'clue');
  own = view(state, rounds, 1);
  assert.equal(own.question.referenceClue, 'Matthew 10:1');
  assert.equal(JSON.stringify(own).includes('DISCIPLE'), false);
  engine.submitAnswer(state, { seat: 1, text: 'DISCIPLE' });
  engine.judge(state, { seat: 1, correct: true });
  assert.deepEqual(state.results.r2q2, { bySeat: { 1: { points: 5, stage: 'clue', faithCard: false } } });
  missOtherSeats(state, 1);
  engine.reveal(state);
  engine.nextQuestion(state, rounds);

  // r2q3 and r2q4 — resolve quickly.
  for (const seat of [2, 3]) {
    engine.submitAnswer(state, { seat, text: 'x' });
    engine.judge(state, { seat, correct: true });
    settleToReveal(state, seat);
    engine.reveal(state);
    engine.nextQuestion(state, rounds);
  }

  // r2q5 — Team A saying.
  const q5 = rounds[1].questions[4];
  assert.equal(state.current.kind, 'saying');
  own = view(state, rounds, 0);
  assert.equal(own.question.jumbled, q5.jumbled);
  assert.equal(JSON.stringify(own).includes('light of the world'), false);
  engine.submitAnswer(state, { seat: 0, text: 'You are the light of the world.' });
  engine.judge(state, { seat: 0, correct: true });
  assert.deepEqual(state.results.r2q5, { bySeat: { 0: { points: 10, stage: 'saying', faithCard: false } } });
  missOtherSeats(state, 0);
  engine.reveal(state);
  engine.nextQuestion(state, rounds);

  // r2q6 — Team B saying, missed; sayings have no clue.
  engine.submitAnswer(state, { seat: 1, text: 'wrong' });
  engine.judge(state, { seat: 1, correct: false });
  expectStatus(() => engine.releaseClue(state), 409);
  assert.equal(engine.canReveal(state), false); // the other teams still have their try
  missOtherSeats(state, 1);
  assert.equal(engine.canReveal(state), true);
  engine.reveal(state);
  assert.equal(view(state, rounds, 1).reveal.ownResult.points, 0);
});

test('Round III: buzz locks the others, pick-team works, oral judging, no-buzz reveal', () => {
  const { state, rounds } = reachRound(2);
  assert.equal(state.phase, 'round-intro');
  assert.equal(state.roundIndex, 2);
  const q1 = rounds[2].questions[0];

  engine.beginQuestion(state, rounds);
  assert.equal(state.current.kind, 'reference');
  assert.equal(state.current.stage, 'buzzing');
  assert.equal(state.current.teamId, null);
  assert.equal(state.current.status, null);

  for (const seat of [0, 1, 2, 3]) {
    const v = view(state, rounds, seat);
    assert.deepEqual(v.buzz, { open: true, timer: null });
    assert.equal(v.question, undefined);
    assert.equal(JSON.stringify(v).includes(q1.quote), false);
    assert.equal(JSON.stringify(v).includes(q1.answer), false);
  }
  const admin = engine.adminView(state, rounds, NOW);
  assert.equal(admin.current.question.quote, q1.quote);
  assert.equal(admin.current.question.answer, q1.answer);
  assert.equal(admin.canReveal, true);

  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 'Matthew 5:3' }), 409);
  expectStatus(() => engine.noAnswer(state, { seat: 0 }), 409);
  expectStatus(() => engine.judge(state, { seat: 0, correct: true }), 409);

  engine.buzz(state, { seat: 2 });
  assert.equal(state.current.buzzedTeam, 2);
  assert.equal(state.current.teamId, 2);
  assert.equal(state.current.stage, 'answering');
  assert.equal(state.current.status, 'answering');
  assert.equal(view(state, rounds, 2).question.quote, q1.quote);
  assert.equal(view(state, rounds, 2).question.canSubmit, true);
  assert.equal(view(state, rounds, 0).buzz, undefined);
  assert.deepEqual(view(state, rounds, 0).turn, { team: 'C', timer: null });
  expectStatus(() => engine.buzz(state, { seat: 0 }), 409);
  expectStatus(() => engine.pickTeam(state, { seat: 0 }), 409);
  expectStatus(() => engine.judge(state, { seat: 0, correct: true }), 409);

  // Oral reply: judge directly, undo, then a typed answer.
  engine.judge(state, { seat: 2, correct: true });
  assert.deepEqual(state.results.r3q1, { bySeat: { 2: { points: 10, stage: 'answering', faithCard: false } } });
  engine.undoJudge(state, { seat: 2 });
  assert.equal(state.current.status, 'answering');
  assert.equal(state.results.r3q1, undefined);

  engine.noAnswer(state, { seat: 2 });
  assert.equal(engine.canReveal(state), true);
  engine.undoJudge(state, { seat: 2 });
  assert.equal(state.current.status, 'answering');

  engine.submitAnswer(state, { seat: 2, text: 'Matthew 5:3' });
  assert.equal(state.current.status, 'pending');
  engine.judge(state, { seat: 2, correct: false });
  assert.equal(state.current.status, 'missed');
  assert.equal(state.results.r3q1, undefined);
  engine.reveal(state);
  const rev = view(state, rounds, 1).reveal;
  assert.equal(rev.answer, 'Matthew 5:3');
  assert.equal(rev.addressedTeam, 'C');
  assert.equal(rev.quote, q1.quote);
  assert.equal(JSON.stringify(rev).includes('5:3'), true);
  engine.nextQuestion(state, rounds);

  // pick-team before any buzz, then no-answer and reveal.
  engine.pickTeam(state, { seat: 3 });
  assert.equal(state.current.buzzedTeam, 3);
  assert.equal(state.current.stage, 'answering');
  expectStatus(() => engine.pickTeam(state, { seat: 0 }), 409);
  engine.noAnswer(state, { seat: 3 });
  engine.reveal(state);
  engine.nextQuestion(state, rounds);

  // no buzz at all: reveal directly, nobody scores.
  assert.equal(engine.canReveal(state), true);
  engine.reveal(state);
  const noBuzz = view(state, rounds, 0).reveal;
  assert.equal(noBuzz.addressedTeam, null);
  assert.equal(noBuzz.ownResult.points, 0);
  assert.equal(state.results.r3q3, undefined);
  expectStatus(() => engine.buzz(state, { seat: 0 }), 409);
});

test('Round IV: open (10), hint (5) and options (2 or 0) with hidden option correctness', () => {
  const { state, rounds } = reachRound(3);
  assert.equal(state.roundIndex, 3);
  assert.equal(view(state, rounds, 0).round.title, 'Visual Round');
  const qs = rounds[3].questions;

  // r4q1 — Team A owns it; all four teams see the picture, A goes to a wrong option.
  engine.beginQuestion(state, rounds);
  let own = view(state, rounds, 0);
  assert.equal(own.question.kind, 'visual');
  assert.equal(own.question.stage, 'open');
  assert.equal(own.question.prompt, qs[0].prompt);
  assert.equal(own.question.image, qs[0].image);
  assert.equal(own.question.hint, undefined);
  assert.equal(own.question.options, undefined);
  assert.equal(JSON.stringify(own).includes(qs[0].hint), false);
  assert.equal(JSON.stringify(own).includes('walk on the water'), false);
  const otherOpen = view(state, rounds, 1);
  assert.equal(otherOpen.question.image, qs[0].image); // every team sees the picture
  assert.equal(otherOpen.question.hint, undefined);
  assert.equal(JSON.stringify(otherOpen).includes(qs[0].hint), false);

  expectStatus(() => engine.pickOption(state, rounds, { seat: 0, index: 0 }), 409);
  engine.noAnswer(state, { seat: 0 });
  assert.equal(engine.canReveal(state), false);
  expectStatus(() => engine.reveal(state), 409);
  expectStatus(() => engine.showOptions(state), 409);
  engine.showHint(state); // one miss is enough; the other teams are still answering
  assert.equal(state.current.seats[1].status, 'answering');
  assert.equal(state.current.stage, 'hint');
  assert.equal(state.current.seats[0].status, 'answering');
  own = view(state, rounds, 0);
  assert.equal(own.question.hint, qs[0].hint);
  assert.equal(own.question.options, undefined);
  assert.equal(JSON.stringify(own).includes('walk on the water'), false);
  expectStatus(() => engine.showHint(state), 409);
  expectStatus(() => engine.reveal(state), 409);

  engine.noAnswer(state, { seat: 0 });
  missOtherSeats(state, 0);
  engine.showOptions(state);
  assert.equal(state.current.stage, 'options');
  assert.equal(state.current.seats[0].status, 'answering');
  own = view(state, rounds, 0);
  assert.deepEqual(own.question.options, qs[0].options);
  assert.equal(own.question.correctIndex, undefined);
  assert.equal(own.question.canSubmit, false);
  assert.equal(JSON.stringify(own).includes('correctIndex'), false);
  assert.deepEqual(view(state, rounds, 1).question.options, qs[0].options); // every team picks
  expectStatus(() => engine.pickOption(state, rounds, { seat: 0, index: 4 }), 400);
  expectStatus(() => engine.pickOption(state, rounds, { seat: 0, index: '1' }), 400);

  engine.pickOption(state, rounds, { seat: 0, index: 1 });
  assert.equal(state.current.seats[0].status, 'missed');
  assert.equal(state.results.r4q1, undefined);
  const locked = view(state, rounds, 0).question;
  assert.equal(locked.status, 'locked');
  assert.equal(locked.award, undefined);
  assert.equal(JSON.stringify(view(state, rounds, 0)).includes('"correct"'), false);
  expectStatus(() => engine.pickOption(state, rounds, { seat: 0, index: 0 }), 409);
  expectStatus(() => engine.undoJudge(state, { seat: 0 }), 409);
  expectStatus(() => engine.judge(state, { seat: 0, correct: true }), 409);
  assert.equal(engine.canReveal(state), false); // three teams still choosing
  missOtherSeats(state, 0);
  assert.equal(engine.canReveal(state), true);
  engine.reveal(state);
  const rev = view(state, rounds, 0).reveal;
  assert.equal(rev.correctIndex, qs[0].correctIndex);
  assert.equal(rev.ownResult.points, 0);
  assert.equal(rev.answer, qs[0].answer);
  engine.nextQuestion(state, rounds);

  // r4q2 — Team B: miss open, miss hint, pick the right option for 2 points.
  engine.noAnswer(state, { seat: 1 });
  missOtherSeats(state, 1);
  engine.showHint(state);
  engine.noAnswer(state, { seat: 1 });
  missOtherSeats(state, 1);
  engine.showOptions(state);
  engine.pickOption(state, rounds, { seat: 1, index: qs[1].correctIndex });
  assert.equal(state.current.seats[1].status, 'correct');
  assert.deepEqual(state.results.r4q2, { bySeat: { 1: { points: 2, stage: 'options', faithCard: false } } });
  const hidden = view(state, rounds, 1).question;
  assert.equal(hidden.status, 'locked');
  assert.equal(hidden.award, undefined);
  assert.equal(JSON.stringify(view(state, rounds, 1)).includes('"correct"'), false);
  missOtherSeats(state, 1);
  engine.reveal(state);
  assert.equal(view(state, rounds, 1).reveal.ownResult.points, 2);
  engine.nextQuestion(state, rounds);

  // r4q3 — Team C: miss open, hint answer for 5.
  engine.noAnswer(state, { seat: 2 });
  missOtherSeats(state, 2);
  engine.showHint(state);
  engine.submitAnswer(state, { seat: 2, text: 'The fig tree withers' });
  engine.judge(state, { seat: 2, correct: true });
  assert.deepEqual(state.results.r4q3, { bySeat: { 2: { points: 5, stage: 'hint', faithCard: false } } });
  settleToReveal(state, 2);
  engine.reveal(state);
  engine.nextQuestion(state, rounds);

  // r4q4 — Team D: first answer for 10.
  engine.submitAnswer(state, { seat: 3, text: 'The empty tomb' });
  engine.judge(state, { seat: 3, correct: true });
  assert.deepEqual(state.results.r4q4, { bySeat: { 3: { points: 10, stage: 'open', faithCard: false } } });
  settleToReveal(state, 3);
  engine.reveal(state);
});

test('undo: reverses checking per team, restores the submitted text, clears on advance and reveal', () => {
  const { state, rounds } = startsWithRoundIntro();
  engine.beginQuestion(state, rounds);

  engine.submitAnswer(state, { seat: 0, text: 'Caesarea' });
  engine.judge(state, { seat: 0, correct: true });
  assert.equal(state.results.r1q1.bySeat[0].points, 10);
  engine.undoJudge(state, { seat: 0 });
  assert.equal(state.current.seats[0].status, 'pending');
  assert.equal(state.results.r1q1, undefined);
  assert.equal(state.current.seats[0].answer.text, 'Caesarea');
  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 'more' }), 409);

  engine.judge(state, { seat: 0, correct: false });
  assert.equal(state.current.seats[0].status, 'missed');
  engine.undoJudge(state, { seat: 0 });
  assert.equal(state.current.seats[0].status, 'pending');
  expectStatus(() => engine.undoJudge(state, { seat: 1 }), 409); // B has no verdict to undo

  engine.judge(state, { seat: 0, correct: false });
  missOtherSeats(state, 0);
  engine.releaseClue(state);
  expectStatus(() => engine.undoJudge(state, { seat: 0 }), 409); // advance clears every undo stack
  expectStatus(() => engine.undoJudge(state, { seat: 1 }), 409);

  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  engine.judge(state, { seat: 0, correct: true });
  assert.equal(state.results.r1q1.bySeat[0].points, 5);
  engine.undoJudge(state, { seat: 0 });
  assert.equal(state.current.seats[0].status, 'pending');
  engine.judge(state, { seat: 0, correct: true });
  missOtherSeats(state, 0);
  engine.reveal(state);
  expectStatus(() => engine.undoJudge(state, { seat: 0 }), 409);
  engine.nextQuestion(state, rounds);
  expectStatus(() => engine.undoJudge(state, { seat: 1 }), 409);
  expectStatus(() => engine.undoJudge(state, { seat: 0 }), 409);
});

test('round flow: actions are phase-guarded; finishRound makes the round summary', () => {
  const { state, rounds } = startsWithRoundIntro();
  expectStatus(() => engine.nextQuestion(state, rounds), 409);
  expectStatus(() => engine.nextRound(state, rounds), 409);
  expectStatus(() => engine.finishRound(state, rounds), 409);
  expectStatus(() => engine.reveal(state), 409);
  expectStatus(() => engine.submitAnswer(state, { seat: 0, text: 'x' }), 409);

  engine.beginQuestion(state, rounds);
  expectStatus(() => engine.beginQuestion(state, rounds), 409);
  expectStatus(() => engine.finishRound(state, rounds), 409);
  expectStatus(() => engine.nextRound(state, rounds), 409);

  const round = rounds[0];
  for (let i = 0; i < round.questions.length; i++) {
    const seat = state.current.teamId;
    engine.submitAnswer(state, { seat, text: 'x' });
    engine.judge(state, { seat, correct: true });
    settleToReveal(state, seat);
    engine.reveal(state);
    expectStatus(() => engine.beginQuestion(state, rounds), 409);
    if (i < round.questions.length - 1) {
      expectStatus(() => engine.finishRound(state, rounds), 409);
      expectStatus(() => engine.nextRound(state, rounds), 409);
      engine.nextQuestion(state, rounds);
    } else {
      engine.finishRound(state, rounds);
    }
  }
  assert.equal(state.phase, 'round-summary');
  expectStatus(() => engine.nextQuestion(state, rounds), 409);
  expectStatus(() => engine.beginQuestion(state, rounds), 409);
  expectStatus(() => engine.reveal(state), 409);
  expectStatus(() => engine.finishRound(state, rounds), 409);

  const summary = view(state, rounds, 0);
  assert.equal(summary.leaderboard.length, 4);
  assert.equal(summary.leaderboard[0].label, 'A');
  assert.equal(summary.leaderboard[0].total, 30);
  assert.equal(summary.leaderboard[0].roundPoints, 30);
  assert.equal(summary.leaderboard[0].bonus, 10);
  assert.equal(summary.leaderboard[0].cleanSweep, true);
  assert.equal(summary.leaderboard[0].rank, 1);
  assert.equal(summary.leaderboard[3].rank, 1);

  engine.nextRound(state, rounds);
  assert.equal(state.phase, 'round-intro');
  assert.equal(state.roundIndex, 1);
  assert.equal(state.qIndex, 0);
  assert.equal(state.current, null);
  assert.equal(view(state, rounds, 0).round.number, 2);
});

test('no-peek sanitizer: open clues never leak the answer to any team', () => {
  const { state, rounds } = startsWithRoundIntro();
  for (let r = 0; r < 4; r++) {
    engine.beginQuestion(state, rounds);
    const q = rounds[r].questions[0];
    const answer = q.answer.toLowerCase();
    if (q.kind === 'reference') {
      for (const seat of [0, 1, 2, 3]) {
        const text = JSON.stringify(view(state, rounds, seat));
        assert.equal(text.toLowerCase().includes(answer), false);
        assert.equal(text.includes(q.quote), false);
        assert.equal(text.includes('reveal'), false);
      }
    } else {
      // Every team now receives the question, but never the answer or the key.
      for (const seat of [0, 1, 2, 3]) {
        const v = view(state, rounds, seat);
        assert.notEqual(v.question, undefined);
        const text = JSON.stringify(v).toLowerCase();
        assert.equal(text.includes(answer), false, `team ${seat} sees the answer of ${q.id}`);
        assert.equal(text.includes('accepted'), false);
        assert.equal(text.includes('verse'), false);
        assert.equal(text.includes('correctindex'), false);
      }
    }
    // Drive to the round summary with quick correct answers from the owner seat.
    while (state.phase === 'question') {
      const cc = state.current;
      const qq = rounds[state.roundIndex].questions[state.qIndex];
      if (cc.kind === 'reference') {
        if (cc.stage === 'buzzing') engine.buzz(state, { seat: 0 });
        engine.judge(state, { seat: 0, correct: true });
      } else {
        const seat = cc.teamId;
        engine.submitAnswer(state, { seat, text: 'x' });
        engine.judge(state, { seat, correct: true });
        settleToReveal(state, seat);
      }
      engine.reveal(state);
      for (const s of [0, 1, 2, 3]) {
        const rv = view(state, rounds, s).reveal;
        assert.equal(rv.answer, qq.answer);
        assert.equal(rv.verse, qq.verse);
      }
      engine.nextQuestion(state, rounds);
    }
    if (r < 3) engine.nextRound(state, rounds);
  }
  assert.equal(state.phase, 'round-summary');
});

test('normalizeState migrates schema-1 saves to per-seat results and simultaneous questions', () => {
  const legacy = engine.createState();
  legacy.schema = 1;
  legacy.phase = 'question';
  legacy.roundIndex = 0;
  legacy.qIndex = 0;
  legacy.results = { r1q1: { team: 0, points: 10, stage: 'clue1', faithCard: false } };
  legacy.current = {
    kind: 'place',
    questionId: 'r1q1',
    index: 0,
    teamId: 0,
    stage: 'clue1',
    status: 'pending',
    answer: { stage: 'clue1', text: 'Caesarea Philippi' },
    undo: { 0: [] },
    buzzedTeam: null,
    doubledTeams: [],
    timer: null,
  };
  const state = engine.normalizeState(legacy);
  assert.equal(state.schema, 2);
  assert.deepEqual(state.results.r1q1, { bySeat: { 0: { points: 10, stage: 'clue1', faithCard: false } } });
  assert.equal(state.current.seats.length, 4);
  assert.equal(state.current.seats[0].status, 'pending');
  assert.equal(state.current.seats[0].answer.text, 'Caesarea Philippi');
  assert.deepEqual(state.current.seats.slice(1).map((s) => s.status), ['missed', 'missed', 'missed']);
  assert.equal(state.current.status, null);
  assert.equal(state.current.answer, null);
  assert.deepEqual(state.current.undo, {});

  // A reference question from an old save keeps its single-addressed shape.
  const legacyRef = engine.createState();
  legacyRef.schema = 1;
  legacyRef.current = { kind: 'reference', questionId: 'r3q1', index: 0, teamId: null, stage: 'buzzing', status: null, answer: null, undo: {}, buzzedTeam: null, doubledTeams: [], timer: null };
  const refState = engine.normalizeState(legacyRef);
  assert.equal(refState.current.seats, undefined);
});

test('auto countdown opens with the question, flags time out, and clears on undo/release', () => {
  const { state, rounds } = startsWithRoundIntro();
  const now = 5000000;
  engine.beginQuestion(state, rounds, now);
  assert.equal(state.current.timer.durationSec, 60);
  assert.equal(state.current.timer.endsAt, now + 60000);
  for (let seat = 0; seat < 4; seat++) {
    assert.equal(engine.teamView(state, rounds, seat, now).question.timer.durationSec, 60);
  }
  assert.equal(engine.expireTimer(state, now + 60000), true);
  assert.deepEqual(state.current.seats.map((s) => s.status), ['missed', 'missed', 'missed', 'missed']);
  assert.deepEqual(state.current.seats.map((s) => s.timedOut), [true, true, true, true]);
  const timedOutView = engine.teamView(state, rounds, 0, now).question;
  assert.equal(timedOutView.timedOut, true);
  assert.equal(timedOutView.canSubmit, false);
  engine.undoJudge(state, { seat: 0 });
  assert.equal(state.current.seats[0].status, 'answering');
  assert.equal(state.current.seats[0].timedOut, false);
  engine.undoJudge(state, { seat: 1 });
  assert.equal(state.current.seats[1].status, 'answering');
  assert.equal(state.current.seats[1].timedOut, false);
  engine.noAnswer(state, { seat: 1 });
  assert.equal(state.current.seats[1].status, 'missed');
  assert.equal(state.current.seats[1].timedOut, false);
  engine.releaseClue(state, rounds, now + 70000);
  assert.equal(state.current.stage, 'clue2');
  assert.equal(state.current.timer.durationSec, 30);
  assert.equal(state.current.seats[2].status, 'answering');
  assert.equal(state.current.seats[2].timedOut, false);
});

test('round countdown adjusts before the round starts and drives the auto timer', () => {
  const { state, rounds } = startsWithRoundIntro();
  const cfg = engine.timerConfigFor(state, rounds[0]);
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.seconds, rounds[0].seconds);
  engine.setRoundTimer(state, rounds, { enabled: true, seconds: { clue1: 90, clue2: 45 } });
  const now = 6000000;
  engine.beginQuestion(state, rounds, now);
  assert.equal(state.current.timer.durationSec, 90);
  assert.equal(state.current.timer.endsAt, now + 90000);
  const av = engine.adminView(state, rounds, now);
  assert.equal(av.current.defaultSeconds, 90);
  assert.equal(av.round.timerConfig.seconds.clue1, 90);
  assert.equal(av.round.timerConfig.seconds.clue2, 45);
  expectStatus(() => engine.setRoundTimer(state, rounds, { seconds: { clue1: 60 } }), 409);

  const fresh = startsWithRoundIntro();
  expectStatus(() => engine.setRoundTimer(fresh.state, fresh.rounds, { seconds: { clue1: 4 } }), 400);
  expectStatus(() => engine.setRoundTimer(fresh.state, fresh.rounds, { seconds: { clue1: 301 } }), 400);
  expectStatus(() => engine.setRoundTimer(fresh.state, fresh.rounds, { seconds: { clue1: 30.5 } }), 400);
  expectStatus(() => engine.setRoundTimer(fresh.state, fresh.rounds, { seconds: { nope: 30 } }), 400);
  expectStatus(() => engine.setRoundTimer(fresh.state, fresh.rounds, { enabled: 'yes' }), 400);
  engine.setRoundTimer(fresh.state, fresh.rounds, { enabled: false });
  engine.beginQuestion(fresh.state, fresh.rounds, now);
  assert.equal(fresh.state.current.timer, null);
  engine.startTimer(fresh.state, fresh.rounds, {}, now);
  assert.equal(fresh.state.current.timer.durationSec, 60);

  const legacy = engine.createState();
  delete legacy.roundTimers;
  assert.deepEqual(engine.normalizeState(legacy).roundTimers, {});
});

test('quizmaster can end a round early or stop the whole quiz', () => {
  const { state, rounds } = startsWithRoundIntro();
  expectStatus(() => engine.endRoundNow(engine.createState(), rounds), 409);
  const now = 7000000;
  engine.beginQuestion(state, rounds, now);
  engine.submitAnswer(state, { seat: 0, text: 'Bethlehem' });
  engine.judge(state, { seat: 0, correct: true });
  engine.endRoundNow(state, rounds);
  assert.equal(state.phase, 'round-summary');
  assert.equal(state.current.timer, null);
  // Skipped questions score nothing and block the Clean Sweep bonus.
  assert.equal((state.bonuses[rounds[0].key] || {})[0], undefined);
  expectStatus(() => engine.endRoundNow(state, rounds), 409);

  engine.nextRound(state, rounds);
  assert.equal(state.phase, 'round-intro');
  engine.endRoundNow(state, rounds);
  assert.equal(state.phase, 'round-summary');

  engine.endQuizNow(state);
  assert.equal(state.phase, 'final');
  assert.equal(state.current, null);
  assert.equal(state.winner, null);
  assert.equal(state.tiebreak, null);
  assert.ok(state.teams.every((t) => !t.faithArmed));
  expectStatus(() => engine.endQuizNow(state), 409);
  expectStatus(() => engine.endRoundNow(state, rounds), 409);
});

test('a team judged correct sees neither the emoji nor the countdown after release', () => {
  const { state, rounds } = startsWithRoundIntro();
  const now = 8000000;
  engine.beginQuestion(state, rounds, now);
  engine.submitAnswer(state, { seat: 0, text: 'Caesarea Philippi' });
  engine.judge(state, { seat: 0, correct: true });
  engine.submitAnswer(state, { seat: 1, text: 'Wrong place' });
  engine.judge(state, { seat: 1, correct: false });
  engine.releaseClue(state, rounds, now + 5000);
  const correct = engine.teamView(state, rounds, 0, now + 6000).question;
  assert.equal(correct.status, 'correct');
  assert.equal(correct.emoji, undefined);
  assert.equal(correct.timer, null);
  const answering = engine.teamView(state, rounds, 2, now + 6000).question;
  assert.ok(answering.emoji);
  assert.ok(answering.timer);
  assert.equal(answering.timer.durationSec, 30);
});
