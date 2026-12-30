'use strict';

// Pure game rules for the Gospel of Matthew Bible Quiz.
// No file system, network, or timers here: state in, state out. The server
// passes `now` (milliseconds) wherever time matters so tests can control it.

const LABELS = ['A', 'B', 'C', 'D'];
const SEAT_COUNT = 4;
const HISTORY_LIMIT = 20;
const SCHEMA = 3;

class EngineError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = 'EngineError';
    this.status = status;
  }
}

const KIND_INFO = {
  place: { stages: ['clue1', 'clue2'], points: { clue1: 10, clue2: 5 }, timed: ['clue1', 'clue2'] },
  word: { stages: ['letters', 'clue'], points: { letters: 10, clue: 5 }, timed: ['letters', 'clue'] },
  saying: { stages: ['saying'], points: { saying: 10 }, timed: ['saying'] },
  reference: { stages: ['buzzing', 'answering'], points: { answering: 10 }, timed: ['buzzing', 'answering'] },
  visual: { stages: ['open', 'hint', 'options'], points: { open: 10, hint: 5, options: 2 }, timed: ['open', 'hint', 'options'] },
};

const TYPED_STAGES = new Set(['clue1', 'clue2', 'letters', 'clue', 'saying', 'answering', 'open', 'hint']);

// Round files store the Round III answering default under "answer" and the
// buzz-window default under "buzz".
function secondsKey(stage) {
  if (stage === 'answering') return 'answer';
  if (stage === 'buzzing') return 'buzz';
  return stage;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function seatOf(teamLabel) {
  const seat = LABELS.indexOf(teamLabel);
  if (seat < 0) throw new EngineError('Invalid team label.', 400);
  return seat;
}

function letterSignature(text) {
  return String(text).toUpperCase().replace(/[^A-Z]/g, '').split('').sort().join('');
}

function jumbleSignature(text) {
  return String(text)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.replace(/[^a-z]/g, '').split('').sort().join(''))
    .join(' ');
}

function validateRounds(rounds, opts = {}) {
  const errors = [];
  const imageExists = opts.imageExists || (() => true);
  if (!Array.isArray(rounds) || rounds.length !== 4) {
    return ['Expected four round files (Rounds I to IV).'];
  }
  const seenIds = new Set();
  const kindsForRound = [
    (q) => q.kind === 'place',
    (q) => q.kind === 'word' || q.kind === 'saying',
    (q) => q.kind === 'reference',
    (q) => q.kind === 'visual',
  ];
  const requiredSeconds = [
    ['clue1', 'clue2'],
    ['letters', 'clue', 'saying'],
    ['answer'],
    ['open', 'hint', 'options'],
  ];
  rounds.forEach((round, idx) => {
    const where = `Round file ${idx + 1}`;
    if (!round || typeof round !== 'object') {
      errors.push(`${where} is not a valid object.`);
      return;
    }
    if (round.round !== idx + 1) errors.push(`${where}: "round" must be ${idx + 1}.`);
    for (const field of ['key', 'title', 'subtitle']) {
      if (!isNonEmptyString(round[field])) errors.push(`${where}: missing "${field}".`);
    }
    if (!round.seconds || typeof round.seconds !== 'object') {
      errors.push(`${where}: missing "seconds".`);
    } else {
      for (const stage of requiredSeconds[idx]) {
        const value = round.seconds[stage];
        if (!Number.isInteger(value) || value < 5 || value > 300) {
          errors.push(`${where}: "seconds.${stage}" must be a whole number from 5 to 300.`);
        }
      }
    }
    if (!Array.isArray(round.questions) || round.questions.length !== 8) {
      errors.push(`${where} (${round.key || '?'}): expected 8 questions.`);
    }
    const questions = Array.isArray(round.questions) ? round.questions : [];
    const teamCounts = { A: 0, B: 0, C: 0, D: 0 };
    const teamKinds = { A: {}, B: {}, C: {}, D: {} };
    questions.forEach((q, qi) => {
      const at = `${where} question ${qi + 1}${q && q.id ? ` (${q.id})` : ''}`;
      if (!q || typeof q !== 'object') {
        errors.push(`${at}: not a valid object.`);
        return;
      }
      if (!isNonEmptyString(q.id)) errors.push(`${at}: missing "id".`);
      else if (seenIds.has(q.id)) errors.push(`${at}: duplicate id "${q.id}".`);
      else seenIds.add(q.id);
      for (const field of ['answer', 'verse']) {
        if (!isNonEmptyString(q[field])) errors.push(`${at}: missing "${field}".`);
      }
      if (!Array.isArray(q.accepted) || q.accepted.length === 0 || q.accepted.some((a) => !isNonEmptyString(a))) {
        errors.push(`${at}: "accepted" must list at least one wording.`);
      }
      if (!kindsForRound[idx](q)) {
        errors.push(`${at}: round ${idx + 1} does not allow question kind "${q.kind}".`);
        return;
      }
      if (idx === 2) {
        if (q.team) errors.push(`${at}: Round III questions must not have a team.`);
        if (!isNonEmptyString(q.quote)) errors.push(`${at}: missing "quote".`);
        if (!isNonEmptyString(q.source)) errors.push(`${at}: missing "source".`);
      } else if (!LABELS.includes(q.team)) {
        errors.push(`${at}: "team" must be A, B, C or D.`);
      } else {
        teamCounts[q.team] += 1;
        const kindKey = q.kind === 'visual' ? q.set : q.kind;
        teamKinds[q.team][kindKey] = (teamKinds[q.team][kindKey] || 0) + 1;
      }
      if (q.kind === 'place') {
        for (const field of ['clue1', 'clue2Emoji', 'clue2Text', 'clue2Explanation']) {
          if (!isNonEmptyString(q[field])) errors.push(`${at}: missing "${field}".`);
        }
      } else if (q.kind === 'word') {
        if (!isNonEmptyString(q.letters)) errors.push(`${at}: missing "letters".`);
        if (!isNonEmptyString(q.clue)) errors.push(`${at}: missing "clue".`);
        if (isNonEmptyString(q.letters) && isNonEmptyString(q.answer) && letterSignature(q.letters) !== letterSignature(q.answer)) {
          errors.push(`${at}: jumbled letters "${q.letters}" are not an anagram of "${q.answer}".`);
        }
      } else if (q.kind === 'saying') {
        if (!isNonEmptyString(q.jumbled)) errors.push(`${at}: missing "jumbled".`);
        if (isNonEmptyString(q.jumbled) && isNonEmptyString(q.answer) && jumbleSignature(q.jumbled) !== jumbleSignature(q.answer)) {
          errors.push(`${at}: jumbled words do not match the answer "${q.answer}".`);
        }
      } else if (q.kind === 'visual') {
        for (const field of ['set', 'prompt', 'image', 'hint']) {
          if (!isNonEmptyString(q[field])) errors.push(`${at}: missing "${field}".`);
        }
        if (q.set !== 'miracle' && q.set !== 'parable') errors.push(`${at}: "set" must be "miracle" or "parable".`);
        if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some((o) => !isNonEmptyString(o))) {
          errors.push(`${at}: "options" must contain four answers.`);
        }
        if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 3) {
          errors.push(`${at}: "correctIndex" must be 0, 1, 2 or 3.`);
        } else if (Array.isArray(q.options) && q.options.length === 4 && isNonEmptyString(q.answer)) {
          const marked = String(q.options[q.correctIndex] || '').trim().toLowerCase();
          if (marked !== q.answer.trim().toLowerCase()) {
            errors.push(`${at}: options[correctIndex] should match the answer "${q.answer}".`);
          }
        }
        if (isNonEmptyString(q.image)) {
          if (!q.image.startsWith('/images/')) errors.push(`${at}: "image" must be a path under /images/.`);
          else if (!imageExists(q.image)) errors.push(`${at}: image file not found: ${q.image}`);
        }
      }
    });
    if (idx === 0) {
      LABELS.forEach((t) => {
        if (teamCounts[t] !== 2) errors.push(`${where}: Team ${t} must have exactly 2 questions (found ${teamCounts[t]}).`);
      });
    } else if (idx === 1) {
      LABELS.forEach((t) => {
        if ((teamKinds[t].word || 0) !== 1 || (teamKinds[t].saying || 0) !== 1) {
          errors.push(`${where}: Team ${t} must have one word and one saying question.`);
        }
      });
    } else if (idx === 3) {
      LABELS.forEach((t) => {
        if ((teamKinds[t].miracle || 0) !== 1 || (teamKinds[t].parable || 0) !== 1) {
          errors.push(`${where}: Team ${t} must have one miracle and one parable question.`);
        }
      });
    }
  });
  return errors;
}

function createState() {
  return {
    schema: SCHEMA,
    phase: 'lobby',
    roundIndex: 0,
    qIndex: 0,
    teams: LABELS.map((label, seat) => ({
      seat,
      label,
      joined: false,
      name: '',
      captain: '',
      token: null,
      awaitingLaptop: false,
      faithCards: 2,
      faithArmed: false,
      rapidPoints: 0,
    })),
    results: {},
    bonuses: {},
    roundTimers: {},
    rapidLog: [],
    corrections: [],
    history: [],
    tiebreak: null,
    winner: null,
    current: null,
  };
}

function normalizeState(state) {
  if (!state || typeof state !== 'object') return createState();
  const fresh = createState();
  const merged = { ...fresh, ...state };
  merged.teams = fresh.teams.map((base, seat) => ({ ...base, ...(Array.isArray(state.teams) ? state.teams[seat] : {}) }));
  if (!merged.results || typeof merged.results !== 'object') merged.results = {};
  if (!merged.bonuses || typeof merged.bonuses !== 'object') merged.bonuses = {};
  if (!merged.roundTimers || typeof merged.roundTimers !== 'object' || Array.isArray(merged.roundTimers)) merged.roundTimers = {};
  if (!Array.isArray(merged.rapidLog)) merged.rapidLog = [];
  if (!Array.isArray(merged.corrections)) merged.corrections = [];
  if (!Array.isArray(merged.history)) merged.history = [];
  while (merged.history.length > HISTORY_LIMIT) merged.history.shift();
  merged.schema = SCHEMA;
  return merged;
}

function reset(state) {
  const fresh = createState();
  Object.keys(state).forEach((key) => {
    delete state[key];
  });
  Object.assign(state, fresh);
  return state;
}

function cleanName(value, label) {
  if (typeof value !== 'string') throw new EngineError(`${label} is required.`, 400);
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const length = Array.from(cleaned).length;
  if (length < 1 || length > 24) throw new EngineError(`${label} must be 1 to 24 characters.`, 400);
  return cleaned;
}

function teamAt(state, seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat >= SEAT_COUNT) throw new EngineError('Invalid team.', 400);
  return state.teams[seat];
}

function authTeam(state, seat, token) {
  if (!Number.isInteger(seat) || seat < 0 || seat >= SEAT_COUNT) throw new EngineError('Invalid session.', 401);
  const team = state.teams[seat];
  if (!team.joined || !team.token || typeof token !== 'string' || team.token !== token) {
    throw new EngineError('Invalid session. Please join again.', 401);
  }
  return team;
}

function join(state, { seat, teamName, captain }, makeToken) {
  if (state.phase !== 'lobby') throw new EngineError('The quiz has already started. Joining is closed.', 409);
  const team = teamAt(state, seat);
  if (team.joined) throw new EngineError(`Team ${LABELS[seat]} has already been taken. Please choose another team.`, 409);
  const name = cleanName(teamName, "Team name");
  const cap = cleanName(captain, "Captain's name");
  team.joined = true;
  team.name = name;
  team.captain = cap;
  team.token = makeToken();
  team.faithCards = 2;
  team.faithArmed = false;
  team.rapidPoints = 0;
  return team;
}

function renameSeat(state, { seat, teamName, captain }) {
  if (state.phase !== 'lobby') throw new EngineError('Teams can only be renamed in the lobby.', 409);
  const team = teamAt(state, seat);
  if (!team.joined) throw new EngineError('That team has not joined yet.', 409);
  team.name = cleanName(teamName, 'Team name');
  team.captain = cleanName(captain, "Captain's name");
}

function releaseSeat(state, { seat }) {
  if (state.phase !== 'lobby') throw new EngineError('Teams can only be freed in the lobby.', 409);
  const team = teamAt(state, seat);
  if (!team.joined) throw new EngineError('That team has not joined yet.', 409);
  team.joined = false;
  team.name = '';
  team.captain = '';
  team.token = null;
  team.awaitingLaptop = false;
  team.faithCards = 2;
  team.faithArmed = false;
  team.rapidPoints = 0;
}

// A broken laptop can be swapped at any point in the quiz: the seat keeps its
// name, score, Faith Cards and turn, and waits for a new laptop to tap in.
function replaceLaptop(state, { seat }) {
  const team = teamAt(state, seat);
  if (!team.joined) throw new EngineError('That team has not joined yet.', 409);
  if (team.awaitingLaptop) throw new EngineError('That team is already waiting for a new laptop.', 409);
  team.token = null;
  team.awaitingLaptop = true;
}

function rejoin(state, { seat }, makeToken) {
  const team = teamAt(state, seat);
  if (!team.joined || !team.awaitingLaptop || team.token) {
    throw new EngineError('That team is not waiting for a new laptop.', 409);
  }
  team.token = makeToken();
  team.awaitingLaptop = false;
  return team;
}

// One copy of the whole quiz before each Quizmaster step, so any mistake can
// be undone later. The history itself is never part of a copy.
function historySnapshot(state) {
  const copy = { ...state };
  delete copy.history;
  return clone(copy);
}

function pushHistory(state, label, at, snapshot) {
  if (!Array.isArray(state.history)) state.history = [];
  state.history.push({ label, at, state: snapshot });
  while (state.history.length > HISTORY_LIMIT) state.history.shift();
}

function undoLast(state, now) {
  if (!Array.isArray(state.history) || !state.history.length) throw new EngineError('There is nothing to undo.', 409);
  const entry = state.history.pop();
  const restored = clone(entry.state);
  const keepHistory = state.history;
  Object.keys(state).forEach((key) => {
    delete state[key];
  });
  Object.assign(state, restored);
  state.history = keepHistory;
  const c = state.current;
  if (c && c.timer && !c.timer.paused) {
    // A restored countdown comes back paused, never running into the past.
    c.timer = { durationSec: c.timer.durationSec, paused: true, pausedRemainingMs: Math.max(0, c.timer.endsAt - entry.at) };
  }
  return entry.label;
}

function correctScore(state, { seat, delta }) {
  const team = teamAt(state, seat);
  if (!team.joined) throw new EngineError('That team has not joined.', 409);
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1000) {
    throw new EngineError('Points must be a whole number from -1000 to 1000, other than zero.', 400);
  }
  if (!Array.isArray(state.corrections)) state.corrections = [];
  state.corrections.push({ seat, delta });
}

function correctionPointsFor(state, seat) {
  let sum = 0;
  for (const entry of state.corrections || []) {
    if (entry.seat === seat) sum += entry.delta;
  }
  return sum;
}

function publicView(state) {
  return {
    phase: state.phase,
    seats: state.teams.map((team) => ({
      seat: team.seat,
      label: LABELS[team.seat],
      joined: team.joined,
      awaiting: !!team.awaitingLaptop,
      name: team.joined ? team.name : null,
    })),
  };
}

function needQuestion(state) {
  if (state.phase !== 'question' || !state.current) throw new EngineError('There is no open question.', 409);
  return state.current;
}

function roundAt(state, rounds) {
  const round = rounds && rounds[state.roundIndex];
  if (!round) throw new EngineError('That round is not available.', 409);
  return round;
}

function currentQuestion(state, rounds) {
  const round = rounds && rounds[state.roundIndex];
  if (!round || !round.questions) return null;
  return round.questions[state.qIndex] || null;
}

function addressedSeat(state) {
  const c = state.current;
  if (!c) return null;
  return c.buzzedTeam != null ? c.buzzedTeam : c.teamId;
}

function resultFor(state, questionId, seat) {
  const entry = state.results[questionId];
  return entry && entry.bySeat && entry.bySeat[seat] ? entry.bySeat[seat] : null;
}

function setResult(state, questionId, seat, value) {
  let entry = state.results[questionId];
  if (!entry || !entry.bySeat) {
    entry = { bySeat: {} };
    state.results[questionId] = entry;
  }
  if (value) entry.bySeat[seat] = value;
  else delete entry.bySeat[seat];
  if (!Object.keys(entry.bySeat).length) delete state.results[questionId];
}

// Rounds that define seconds for a step run their countdown automatically the
// moment that step opens, so every team screen shows it without a manual start.
function timerConfigFor(state, round) {
  const defaults = (round && round.seconds) || {};
  const override = (round && state.roundTimers && state.roundTimers[round.key]) || {};
  const seconds = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const value = override.seconds && override.seconds[key];
    if (Number.isInteger(value) && value >= 5 && value <= 300) seconds[key] = value;
  }
  return { enabled: override.enabled !== false, seconds, defaults };
}

function setRoundTimer(state, rounds, { enabled, seconds }) {
  if (state.phase !== 'round-intro') throw new EngineError('The countdown can only be adjusted before the round starts.', 409);
  const round = roundAt(state, rounds);
  const keys = Object.keys(round.seconds || {});
  if (!keys.length) throw new EngineError('This round has no countdown to adjust.', 409);
  const entry = state.roundTimers[round.key] || {};
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') throw new EngineError('The countdown switch must be on or off.', 400);
    entry.enabled = enabled;
  }
  if (seconds !== undefined) {
    if (!seconds || typeof seconds !== 'object' || Array.isArray(seconds)) throw new EngineError('Timer values are required.', 400);
    const clean = { ...(entry.seconds || {}) };
    for (const key of Object.keys(seconds)) {
      if (!keys.includes(key)) throw new EngineError('Unknown timer step.', 400);
      const value = seconds[key];
      if (!Number.isInteger(value) || value < 5 || value > 300) throw new EngineError('Each timer must be a whole number from 5 to 300 seconds.', 400);
      clean[key] = value;
    }
    entry.seconds = clean;
  }
  state.roundTimers[round.key] = entry;
}

function autoTimer(state, rounds, now) {
  if (now == null) return;
  const c = state.current;
  if (!c || c.timer) return;
  if (!KIND_INFO[c.kind].timed.includes(c.stage)) return;
  const config = timerConfigFor(state, roundAt(state, rounds));
  if (!config.enabled) return;
  const secs = Number(config.seconds[secondsKey(c.stage)]);
  if (!Number.isInteger(secs) || secs < 5 || secs > 300) return;
  // The buzz window opens before any team is addressed, so status is still null.
  if (c.status !== 'answering' && !(c.kind === 'reference' && c.stage === 'buzzing')) return;
  c.timer = { durationSec: secs, endsAt: now + secs * 1000 };
}

function startRound(state) {
  if (state.phase !== 'lobby') throw new EngineError('The quiz has already started.', 409);
  const missing = state.teams.filter((t) => !t.joined);
  if (missing.length > 0) throw new EngineError('All four teams must join before the round starts.', 409);
  state.roundIndex = 0;
  state.qIndex = 0;
  state.current = null;
  state.phase = 'round-intro';
}

function spendFaithCards(state) {
  const doubled = [];
  for (const team of state.teams) {
    if (team.faithArmed) {
      if (team.faithCards > 0) {
        team.faithCards -= 1;
        doubled.push(team.seat);
      }
      team.faithArmed = false;
    }
  }
  return doubled;
}

function beginQuestionInternal(state, rounds, now) {
  const round = roundAt(state, rounds);
  const q = round.questions[state.qIndex];
  if (!q) throw new EngineError('No question is available.', 409);
  const info = KIND_INFO[q.kind];
  const doubled = spendFaithCards(state);
  const isReference = q.kind === 'reference';
  state.current = {
    round: round.round,
    index: state.qIndex,
    questionId: q.id,
    kind: q.kind,
    teamId: isReference ? null : seatOf(q.team),
    stage: info.stages[0],
    status: isReference ? null : 'answering',
    answer: null,
    timedOut: false,
    buzzedTeam: null,
    doubledTeams: doubled,
    timer: null,
    undo: {},
  };
  state.phase = 'question';
  autoTimer(state, rounds, now);
}

function beginQuestion(state, rounds, now) {
  if (state.phase !== 'round-intro') throw new EngineError('A question can only be started from the round introduction.', 409);
  beginQuestionInternal(state, rounds, now);
}

function pushSnapshot(state, seat) {
  const c = state.current;
  const snapshot = {
    stage: c.stage,
    status: c.status,
    timedOut: !!c.timedOut,
    answer: c.answer ? { ...c.answer } : null,
    result: resultFor(state, c.questionId, seat) ? clone(resultFor(state, c.questionId, seat)) : null,
  };
  if (!c.undo) c.undo = {};
  if (!c.undo[seat]) c.undo[seat] = [];
  c.undo[seat].push(snapshot);
}

function bonusFor(state, roundKey, seat) {
  const roundBonus = state.bonuses && state.bonuses[roundKey];
  return roundBonus && typeof roundBonus[seat] === 'number' ? roundBonus[seat] : 0;
}

function questionPointsForRound(state, rounds, roundIndex, seat) {
  const round = rounds[roundIndex];
  if (!round) return 0;
  let points = 0;
  for (const q of round.questions) {
    const result = resultFor(state, q.id, seat);
    if (result) points += result.points;
  }
  return points;
}

function roundPointsFor(state, rounds, roundIndex, seat) {
  const round = rounds[roundIndex];
  if (!round) return 0;
  return questionPointsForRound(state, rounds, roundIndex, seat) + bonusFor(state, round.key, seat);
}

function enterRoundSummary(state, rounds) {
  const round = roundAt(state, rounds);
  state.phase = 'round-summary';
  if (state.current) {
    state.current.timer = null;
    state.current.undo = {};
  }
  for (const team of state.teams) team.faithArmed = false;
  if ([1, 2, 4].includes(round.round)) {
    const bonuses = {};
    for (const team of state.teams) {
      const own = round.questions.filter((q) => q.kind !== 'reference' && q.team === LABELS[team.seat]);
      const allScored = own.length > 0 && own.every((q) => {
        const result = resultFor(state, q.id, team.seat);
        return result && result.points > 0;
      });
      if (allScored) bonuses[team.seat] = 10;
    }
    state.bonuses[round.key] = bonuses;
  }
}

function nextQuestion(state, rounds, now) {
  if (state.phase !== 'revealed') throw new EngineError('Move to the next question only after the reveal.', 409);
  const round = roundAt(state, rounds);
  if (state.qIndex + 1 < round.questions.length) {
    state.qIndex += 1;
    beginQuestionInternal(state, rounds, now);
  } else {
    enterRoundSummary(state, rounds);
  }
}

function nextRound(state, rounds) {
  if (state.phase !== 'round-summary') throw new EngineError('There is no round summary to continue from.', 409);
  if (state.roundIndex < rounds.length - 1) {
    state.roundIndex += 1;
    state.qIndex = 0;
    state.current = null;
    state.phase = 'round-intro';
  } else {
    state.current = null;
    state.phase = 'rapid-fire';
  }
}

function finishRound(state, rounds) {
  if (state.phase === 'rapid-fire') {
    state.winner = null;
    state.phase = 'final';
    return;
  }
  if (state.phase === 'revealed') {
    const round = roundAt(state, rounds);
    if (state.qIndex === round.questions.length - 1) {
      enterRoundSummary(state, rounds);
      return;
    }
    throw new EngineError('Finish the round after the last question has been revealed.', 409);
  }
  throw new EngineError('The round cannot be finished right now.', 409);
}

// Quizmaster exits: end the open round early (skipped questions score nothing
// and block the Clean Sweep bonus), or stop the whole quiz at the final board.
function endRoundNow(state, rounds) {
  if (!['round-intro', 'question', 'revealed'].includes(state.phase)) {
    throw new EngineError('A round can only be ended while it is open.', 409);
  }
  enterRoundSummary(state, rounds);
}

function endQuizNow(state) {
  if (state.phase === 'lobby' || state.phase === 'final') throw new EngineError('The quiz is not running.', 409);
  state.current = null;
  state.tiebreak = null;
  state.winner = null;
  for (const team of state.teams) team.faithArmed = false;
  state.phase = 'final';
}

// Replay just this round: wipe its results + Clean Sweep bonus, keep all other
// scoring (other rounds, Rapid Fire, corrections, Faith Cards); re-opening voids any winner/tie-break.
function goToRound(state, rounds, { round }) {
  if (state.phase === 'lobby') throw new EngineError('Start the quiz before going to a round.', 409);
  if (!Number.isInteger(round) || round < 1 || round > rounds.length) {
    throw new EngineError('Choose a round from I to IV.', 400);
  }
  const idx = round - 1;
  const target = rounds[idx];
  for (const q of target.questions) delete state.results[q.id];
  delete state.bonuses[target.key];
  state.winner = null;
  state.tiebreak = null;
  for (const team of state.teams) team.faithArmed = false;
  state.roundIndex = idx;
  state.qIndex = 0;
  state.current = null;
  state.phase = 'round-intro';
}

function advanceStage(state, rounds, nextStage, now) {
  const c = state.current;
  c.stage = nextStage;
  c.status = 'answering';
  c.answer = null;
  c.timedOut = false;
  c.timer = null;
  c.undo = {};
  autoTimer(state, rounds, now);
}

function releaseClue(state, rounds, now) {
  const c = needQuestion(state);
  const allowed = (c.kind === 'place' && c.stage === 'clue1')
    || (c.kind === 'word' && c.stage === 'letters');
  if (!allowed || c.status !== 'missed') {
    throw new EngineError('The next clue can only be released after a Wrong verdict.', 409);
  }
  advanceStage(state, rounds, KIND_INFO[c.kind].stages[1], now);
}

function showHint(state, rounds, now) {
  const c = needQuestion(state);
  if (!(c.kind === 'visual' && c.stage === 'open') || c.status !== 'missed') {
    throw new EngineError('The hint can only be shown after a Wrong verdict on the open question.', 409);
  }
  advanceStage(state, rounds, 'hint', now);
}

function showOptions(state, rounds, now) {
  const c = needQuestion(state);
  if (!(c.kind === 'visual' && c.stage === 'hint') || c.status !== 'missed') {
    throw new EngineError('The four options can only be shown after a Wrong verdict on the hint.', 409);
  }
  advanceStage(state, rounds, 'options', now);
}

function submitAnswer(state, { seat, text }) {
  const c = needQuestion(state);
  const addressed = addressedSeat(state);
  if (addressed == null || seat !== addressed) throw new EngineError('It is not your turn to answer.', 409);
  if (!TYPED_STAGES.has(c.stage)) throw new EngineError('The answer cannot be typed at this step.', 409);
  if (c.timedOut) throw new EngineError("Time's up — the answer box is closed.", 409);
  const status = c.status;
  if (status !== 'answering') throw new EngineError('An answer has already been received for this step.', 409);
  if (typeof text !== 'string') throw new EngineError('Please type an answer.', 400);
  const trimmed = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed) throw new EngineError('Please type an answer.', 400);
  if (Array.from(trimmed).length > 500) throw new EngineError('The answer is too long (500 characters at most).', 400);
  const answer = { stage: c.stage, text: trimmed };
  c.answer = answer;
  c.status = 'pending';
  c.timedOut = false;
  // The clock stops once the answer is in: judging time is not answer time.
  c.timer = null;
}

function pickOption(state, rounds, { seat, index }) {
  const c = needQuestion(state);
  const q = currentQuestion(state, rounds);
  if (c.kind !== 'visual' || c.stage !== 'options') throw new EngineError('The four options are not open at this step.', 409);
  const addressed = addressedSeat(state);
  if (addressed == null || seat !== addressed) throw new EngineError('It is not your turn to answer.', 409);
  if (c.timedOut) throw new EngineError("Time's up — the options are closed.", 409);
  if (c.status !== 'answering') throw new EngineError('An option has already been chosen for this step.', 409);
  if (!Number.isInteger(index) || index < 0 || index >= q.options.length) throw new EngineError('Choose one of the four options.', 400);
  const doubled = c.doubledTeams.includes(seat);
  if (index === q.correctIndex) {
    setResult(state, c.questionId, seat, { points: 2 * (doubled ? 2 : 1), stage: 'options', faithCard: doubled });
    c.status = 'correct';
  } else {
    c.status = 'missed';
  }
  c.timedOut = false;
  c.timer = null;
}

function acceptBuzz(state, seat, rounds, now) {
  const c = state.current;
  c.buzzedTeam = seat;
  c.teamId = seat;
  c.stage = 'answering';
  c.status = 'answering';
  c.answer = null;
  c.timedOut = false;
  c.timer = null;
  c.undo = {};
  autoTimer(state, rounds, now);
}

function buzz(state, { seat }, rounds, now) {
  const c = needQuestion(state);
  if (c.kind !== 'reference' || c.stage !== 'buzzing') throw new EngineError('The buzzers are not open.', 409);
  if (c.timedOut) throw new EngineError('The buzz window has closed — no team buzzed in time.', 409);
  const team = teamAt(state, seat);
  if (c.buzzedTeam != null) throw new EngineError(`Team ${LABELS[c.buzzedTeam]} buzzed first.`, 409);
  if (!team.joined) throw new EngineError('Join the quiz before buzzing in.', 409);
  acceptBuzz(state, seat, rounds, now);
}

function pickTeam(state, { seat }, rounds, now) {
  const c = needQuestion(state);
  if (c.kind !== 'reference' || c.stage !== 'buzzing') throw new EngineError('A team can only be picked while the buzzers are open.', 409);
  if (c.timedOut) throw new EngineError('The buzz window has closed — no team buzzed in time.', 409);
  const team = teamAt(state, seat);
  if (c.buzzedTeam != null) throw new EngineError(`Team ${LABELS[c.buzzedTeam]} already has the attempt.`, 409);
  if (!team.joined) throw new EngineError('That team has not joined.', 409);
  acceptBuzz(state, seat, rounds, now);
}

function judge(state, { seat, correct }) {
  const c = needQuestion(state);
  const addressed = addressedSeat(state);
  if (addressed == null) throw new EngineError('No team is answering this question.', 409);
  if (seat !== addressed) throw new EngineError('That team is not answering this question.', 409);
  if (typeof correct !== 'boolean') throw new EngineError('A verdict is required.', 400);
  // Spoken answers count in every round: Correct/Wrong works even with nothing
  // typed, including after time runs out (the Captain may have spoken in time).
  const oralReply = c.status === 'answering';
  if (!(c.status === 'pending' || oralReply)) throw new EngineError('There is no submitted answer to check.', 409);
  // Points follow the step the answer was sent at, which may differ from the
  // current step when the Quizmaster released the next clue early.
  const stage = c.answer ? c.answer.stage : c.stage;
  const base = KIND_INFO[c.kind].points[stage];
  if (!base) throw new EngineError('Points are not defined for this step.', 409);
  pushSnapshot(state, seat);
  if (correct) {
    const doubled = c.doubledTeams.includes(seat);
    setResult(state, c.questionId, seat, { points: base * (doubled ? 2 : 1), stage, faithCard: doubled });
    c.status = 'correct';
  } else {
    setResult(state, c.questionId, seat, null);
    c.status = 'missed';
  }
  c.timedOut = false;
  c.timer = null;
}

function noAnswer(state, { seat }) {
  const c = needQuestion(state);
  const addressed = addressedSeat(state);
  if (addressed == null || seat !== addressed) throw new EngineError('That team is not answering this question.', 409);
  if (c.status !== 'answering') throw new EngineError('Pass can only be recorded while the team is answering.', 409);
  pushSnapshot(state, seat);
  c.status = 'missed';
  c.timedOut = false;
  c.timer = null;
}

function undoJudge(state, { seat }) {
  const c = needQuestion(state);
  const addressed = addressedSeat(state);
  if (addressed == null || seat !== addressed) throw new EngineError('There is nothing to undo for that team.', 409);
  const stack = (c.undo && c.undo[seat]) || [];
  if (!stack.length) throw new EngineError('There is nothing to undo at this step.', 409);
  const snapshot = stack.pop();
  c.status = snapshot.status;
  c.answer = snapshot.answer;
  c.timedOut = !!snapshot.timedOut;
  setResult(state, c.questionId, seat, snapshot.result);
}

function canReveal(state) {
  if (state.phase !== 'question' || !state.current) return false;
  const c = state.current;
  if (c.kind === 'reference' && c.stage === 'buzzing') return c.buzzedTeam == null;
  if (c.status === 'correct') return true;
  const stages = KIND_INFO[c.kind].stages;
  return c.status === 'missed' && c.stage === stages[stages.length - 1];
}

function reveal(state) {
  needQuestion(state);
  if (!canReveal(state)) throw new EngineError('The answer cannot be revealed yet. Release the next clue or hint first.', 409);
  const c = state.current;
  c.timer = null;
  c.undo = {};
  state.phase = 'revealed';
}

function nextQuestionContext(state, rounds) {
  if (state.phase !== 'round-intro' && state.phase !== 'revealed') return null;
  const round = rounds && rounds[state.roundIndex];
  if (!round) return null;
  const index = state.phase === 'round-intro' ? 0 : state.qIndex + 1;
  const q = round.questions[index];
  return q ? { index, q } : null;
}

function canArmFaith(state, rounds, seat) {
  if (state.phase !== 'round-intro' && state.phase !== 'revealed') return false;
  const team = state.teams[seat];
  if (!team || !team.joined || team.faithCards <= 0) return false;
  const ctx = nextQuestionContext(state, rounds);
  if (!ctx) return false;
  // Rounds I, II and IV: only the team whose question comes next may play a
  // card. Round III is open to any team because anyone can buzz.
  if (ctx.q.kind !== 'reference' && seat !== seatOf(ctx.q.team)) return false;
  return true;
}

function setFaithCard(state, rounds, { seat, armed }) {
  if (state.phase !== 'round-intro' && state.phase !== 'revealed') {
    throw new EngineError('Faith Cards can only be played before a question starts.', 409);
  }
  const team = teamAt(state, seat);
  if (typeof armed !== 'boolean') throw new EngineError('A card state is required.', 400);
  if (!team.joined) throw new EngineError('That team has not joined.', 409);
  const ctx = nextQuestionContext(state, rounds);
  if (!ctx) throw new EngineError('There is no next question for a Faith Card.', 409);
  if (ctx.q.kind !== 'reference' && seat !== seatOf(ctx.q.team)) {
    throw new EngineError(`Only Team ${ctx.q.team} can play a Faith Card before this question.`, 409);
  }
  if (armed) {
    if (team.faithCards <= 0) throw new EngineError('No Faith Cards are left.', 409);
  }
  team.faithArmed = armed;
}

function canStartTimer(state) {
  if (state.phase !== 'question' || !state.current) return false;
  const c = state.current;
  if (!KIND_INFO[c.kind].timed.includes(c.stage)) return false;
  if (c.kind === 'reference' && c.stage === 'buzzing') return c.buzzedTeam == null;
  return c.status === 'answering' && addressedSeat(state) != null;
}

function startTimer(state, rounds, { seconds }, now) {
  if (state.phase !== 'question' || !state.current) throw new EngineError('A timer can only run during a question.', 409);
  if (!canStartTimer(state)) throw new EngineError('The timer is not available at this step.', 409);
  const c = state.current;
  const round = roundAt(state, rounds);
  let secs;
  if (seconds === undefined || seconds === null) {
    secs = Number(timerConfigFor(state, round).seconds[secondsKey(c.stage)]) || 30;
  } else {
    secs = seconds;
  }
  if (!Number.isInteger(secs) || secs < 5 || secs > 300) throw new EngineError('The timer must be a whole number from 5 to 300 seconds.', 400);
  c.timedOut = false;
  c.timer = { durationSec: secs, endsAt: now + secs * 1000 };
}

function extendTimer(state, now) {
  const c = needQuestion(state);
  if (!c.timer) throw new EngineError('No timer is running.', 409);
  if (c.timer.paused) {
    c.timer.pausedRemainingMs += 15000;
    c.timer.durationSec += 15;
    return;
  }
  c.timer.endsAt += 15000;
  c.timer.durationSec += 15;
}

function resumeTimer(state, now) {
  const c = needQuestion(state);
  if (!c.timer || !c.timer.paused) throw new EngineError('There is no paused countdown to continue.', 409);
  c.timer = { durationSec: c.timer.durationSec, endsAt: now + c.timer.pausedRemainingMs };
}

function cancelTimer(state) {
  const c = needQuestion(state);
  if (!c.timer) throw new EngineError('No timer is running.', 409);
  c.timer = null;
}

function expireTimer(state, now) {
  if (state.phase !== 'question' || !state.current || !state.current.timer || state.current.timer.paused) return false;
  const c = state.current;
  if (now < c.timer.endsAt) return false;
  if (c.kind === 'reference' && c.stage === 'buzzing' && c.buzzedTeam == null) {
    // Nobody buzzed in time: the question closes with no points for anyone.
    // The undo snapshot carries a full paused window so Undo reopens the
    // buzzers ready to run again, instead of restoring an already-elapsed clock.
    const before = historySnapshot(state);
    before.current.timer = { durationSec: c.timer.durationSec, paused: true, pausedRemainingMs: c.timer.durationSec * 1000 };
    c.timedOut = true;
    c.timer = null;
    pushHistory(state, 'buzz-window', now, before);
    return true;
  }
  const addressed = addressedSeat(state);
  if (addressed != null && c.status === 'answering') {
    pushSnapshot(state, addressed);
    // Time out closes the answer box but never marks the team wrong: the
    // Captain may have spoken just in time, so the Quizmaster still decides.
    c.timedOut = true;
  }
  c.timer = null;
  return true;
}

function rapidPoints(state, { seat, delta }) {
  if (state.phase !== 'rapid-fire') throw new EngineError('The Rapid Fire score pad is only open during Round V.', 409);
  const team = teamAt(state, seat);
  if (!team.joined) throw new EngineError('That team has not joined.', 409);
  // The Quizmaster alone decides what each answer is worth; only typos are refused.
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1000) throw new EngineError('Points must be a whole number from -1000 to 1000, other than zero.', 400);
  team.rapidPoints += delta;
  state.rapidLog.push({ seat, delta });
}

function rapidUndo(state) {
  if (state.phase !== 'rapid-fire') throw new EngineError('The Rapid Fire score pad is only open during Round V.', 409);
  if (!state.rapidLog.length) throw new EngineError('There is nothing to undo.', 409);
  const last = state.rapidLog.pop();
  state.teams[last.seat].rapidPoints -= last.delta;
}

function totalFor(state, seat) {
  let total = 0;
  for (const qid of Object.keys(state.results)) {
    const result = resultFor(state, qid, seat);
    if (result) total += result.points;
  }
  for (const key of Object.keys(state.bonuses || {})) total += bonusFor(state, key, seat);
  const team = state.teams[seat];
  total += team.rapidPoints || 0;
  total += correctionPointsFor(state, seat);
  if (state.tiebreak && state.tiebreak.points && typeof state.tiebreak.points[seat] === 'number') {
    total += state.tiebreak.points[seat];
  }
  return total;
}

function standings(state, rounds) {
  const rows = state.teams.map((team) => ({
    seat: team.seat,
    label: LABELS[team.seat],
    name: team.name,
    captain: team.captain,
    joined: team.joined,
    total: totalFor(state, team.seat),
    rapidPoints: team.rapidPoints || 0,
    correctionPoints: correctionPointsFor(state, team.seat),
    tiebreakPoints: state.tiebreak && state.tiebreak.points ? state.tiebreak.points[team.seat] || 0 : 0,
  }));
  rows.sort((a, b) => b.total - a.total || a.seat - b.seat);
  rows.forEach((row) => {
    row.rank = 1 + rows.filter((other) => other.total > row.total).length;
  });
  return rows;
}

function leaderboardFor(state, rounds, roundIndex) {
  const rows = standings(state, rounds);
  if (roundIndex == null) return rows;
  const round = rounds[roundIndex];
  return rows.map((row) => ({
    ...row,
    roundPoints: round ? roundPointsFor(state, rounds, roundIndex, row.seat) : 0,
    previousPoints: row.total - (round ? roundPointsFor(state, rounds, roundIndex, row.seat) : 0),
    bonus: round ? bonusFor(state, round.key, row.seat) : 0,
    cleanSweep: round ? bonusFor(state, round.key, row.seat) > 0 : false,
  }));
}

function tiebreakStart(state, rounds) {
  if (state.phase !== 'final') throw new EngineError('The tie-break can only start after Round V.', 409);
  if (state.tiebreak) throw new EngineError('The tie-break has already been played.', 409);
  const rows = standings(state, rounds);
  const top = rows.length ? rows[0].total : 0;
  const tied = rows.filter((r) => r.total === top).map((r) => r.seat).sort((a, b) => a - b);
  if (tied.length < 2) throw new EngineError('There is no tie for first place.', 409);
  const points = {};
  for (const seat of tied) points[seat] = 0;
  state.tiebreak = { teams: tied, index: 0, cycle: 1, points, log: [] };
  state.winner = null;
  state.phase = 'tiebreak';
}

function tiebreakAward(state, { seat, correct }) {
  if (state.phase !== 'tiebreak' || !state.tiebreak) throw new EngineError('The tie-break is not running.', 409);
  const tb = state.tiebreak;
  const expected = tb.teams[tb.index];
  if (seat !== expected) throw new EngineError(`It is Team ${LABELS[expected]}'s turn in the tie-break.`, 409);
  if (typeof correct !== 'boolean') throw new EngineError('A verdict is required.', 400);
  if (correct) tb.points[seat] += 10;
  tb.log.push({ seat, correct });
  tb.index += 1;
  if (tb.index >= tb.teams.length) {
    tb.index = 0;
    const best = Math.max(...tb.teams.map((s) => tb.points[s]));
    const leaders = tb.teams.filter((s) => tb.points[s] === best);
    if (leaders.length === 1) {
      state.winner = leaders[0];
      state.phase = 'final';
    } else {
      tb.cycle += 1;
    }
  }
}

function tiebreakUndo(state) {
  if (!state.tiebreak || !state.tiebreak.log || !state.tiebreak.log.length) {
    throw new EngineError('There is nothing to undo in the tie-break.', 409);
  }
  if (state.phase !== 'tiebreak' && state.phase !== 'final') throw new EngineError('There is nothing to undo in the tie-break.', 409);
  const tb = state.tiebreak;
  const last = tb.log.pop();
  if (last.correct) tb.points[last.seat] -= 10;
  state.winner = null;
  state.phase = 'tiebreak';
  tb.index = tb.log.length % tb.teams.length;
  tb.cycle = Math.floor(tb.log.length / tb.teams.length) + 1;
}

function tiebreakCancel(state) {
  if (state.phase !== 'tiebreak') throw new EngineError('The tie-break is not running.', 409);
  state.tiebreak = null;
  state.winner = null;
  state.phase = 'final';
}

function tiebreakView(state) {
  const tb = state.tiebreak;
  if (!tb) return null;
  return {
    teams: tb.teams.map((seat) => ({ seat, label: LABELS[seat], name: state.teams[seat].name, points: tb.points[seat] || 0 })),
    current: state.phase === 'tiebreak' ? tb.teams[tb.index] : null,
    currentLabel: state.phase === 'tiebreak' ? LABELS[tb.teams[tb.index]] : null,
    index: tb.index,
    cycle: tb.cycle,
    log: tb.log.map((entry) => ({ seat: entry.seat, label: LABELS[entry.seat], correct: entry.correct })),
    winner: state.winner,
  };
}

function timerView(timer, now) {
  if (!timer) return null;
  if (timer.paused) {
    return { durationSec: timer.durationSec, paused: true, endsAt: null, remainingMs: Math.max(0, timer.pausedRemainingMs) };
  }
  return { durationSec: timer.durationSec, endsAt: timer.endsAt, remainingMs: Math.max(0, timer.endsAt - now) };
}

function addressedPayload(state, rounds, seat, now) {
  const c = state.current;
  const q = currentQuestion(state, rounds);
  const round = rounds[state.roundIndex];
  const status = c.status;
  const answer = c.answer;
  const locked = c.stage === 'options' && (status === 'correct' || status === 'missed');
  const payload = {
    kind: c.kind,
    stage: c.stage,
    status: locked ? 'locked' : status,
    teamLabel: LABELS[seat],
    questionNumber: c.index + 1,
    totalQuestions: round.questions.length,
    timer: status === 'correct' ? null : timerView(c.timer, now),
    canSubmit: TYPED_STAGES.has(c.stage) && status === 'answering' && !c.timedOut,
    submitted: answer && (answer.stage === c.stage || status === 'pending') ? answer.text : null,
    timedOut: !!c.timedOut,
  };
  if (c.kind === 'place') {
    payload.riddle = q.clue1;
    if (c.stage === 'clue2' && status !== 'correct') payload.emoji = q.clue2Emoji;
  } else if (c.kind === 'word') {
    payload.letters = q.letters;
    if (c.stage === 'clue') payload.referenceClue = q.clue;
  } else if (c.kind === 'saying') {
    payload.jumbled = q.jumbled;
  } else if (c.kind === 'visual') {
    payload.prompt = q.prompt;
    payload.image = q.image;
    if (c.stage === 'hint' || c.stage === 'options') payload.hint = q.hint;
    if (c.stage === 'options') payload.options = q.options.slice();
  }
  // Round III is oral: the verse is heard, never shown, until the reveal.
  if (status === 'correct' && c.stage !== 'options') {
    const result = resultFor(state, c.questionId, seat);
    if (result) payload.award = { points: result.points, faithCard: result.faithCard };
  }
  return payload;
}

// The three watching teams see the same question, released clues and timer,
// but never the answer box, the owner's typed answer or anything unreleased.
function spectatorPayload(state, rounds, now) {
  const c = state.current;
  const q = currentQuestion(state, rounds);
  const round = rounds[state.roundIndex];
  const payload = {
    kind: c.kind,
    stage: c.stage,
    status: 'watching',
    watching: true,
    turnTeam: LABELS[addressedSeat(state)],
    questionNumber: c.index + 1,
    totalQuestions: round.questions.length,
    timer: timerView(c.timer, now),
    canSubmit: false,
    submitted: null,
    timedOut: false,
  };
  if (c.kind === 'place') {
    payload.riddle = q.clue1;
    if (c.stage === 'clue2') payload.emoji = q.clue2Emoji;
  } else if (c.kind === 'word') {
    payload.letters = q.letters;
    if (c.stage === 'clue') payload.referenceClue = q.clue;
  } else if (c.kind === 'saying') {
    payload.jumbled = q.jumbled;
  } else if (c.kind === 'visual') {
    payload.prompt = q.prompt;
    payload.image = q.image;
    if (c.stage === 'hint' || c.stage === 'options') payload.hint = q.hint;
    if (c.stage === 'options') payload.options = q.options.slice();
  }
  return payload;
}

function revealPayload(state, rounds, seat) {
  const c = state.current;
  const q = currentQuestion(state, rounds);
  const round = rounds[state.roundIndex];
  const result = resultFor(state, q.id, seat);
  const ownResult = result
    ? { points: result.points, stage: result.stage, faithCard: result.faithCard }
    : { points: 0, stage: null, faithCard: false };
  const scorers = state.teams
    .filter((team) => resultFor(state, q.id, team.seat))
    .map((team) => {
      const entry = resultFor(state, q.id, team.seat);
      return { seat: team.seat, label: LABELS[team.seat], points: entry.points, faithCard: entry.faithCard };
    });
  const addressed = addressedSeat(state);
  const content = {
    kind: c.kind,
    round: round.round,
    roundTitle: round.title,
    addressedTeam: addressed != null ? LABELS[addressed] : null,
    scorers,
    answer: q.answer,
    accepted: q.accepted || [],
    verse: q.verse,
  };
  if (c.kind === 'place') {
    content.riddle = q.clue1;
    content.emoji = q.clue2Emoji;
    content.emojiText = q.clue2Text;
  } else if (c.kind === 'word') {
    content.letters = q.letters;
    content.referenceClue = q.clue;
  } else if (c.kind === 'saying') {
    content.jumbled = q.jumbled;
  } else if (c.kind === 'reference') {
    content.quote = q.quote;
    content.source = q.source || null;
  } else if (c.kind === 'visual') {
    content.prompt = q.prompt;
    content.image = q.image;
    content.hint = q.hint;
    content.options = q.options.slice();
    content.correctIndex = q.correctIndex;
  }
  return { ...content, ownResult, ownTotal: totalFor(state, seat) };
}

function teamView(state, rounds, seat, now) {
  const team = state.teams[seat];
  const round = (rounds && rounds[state.roundIndex]) || null;
  const view = {
    role: 'team',
    seat,
    label: LABELS[seat],
    phase: state.phase,
    serverNow: now,
    team: {
      name: team.name,
      captain: team.captain,
      faithCards: team.faithCards,
      faithArmed: team.faithArmed,
      rapidPoints: team.rapidPoints || 0,
      correctionPoints: correctionPointsFor(state, seat),
      tiebreakPoints: state.tiebreak && state.tiebreak.points ? state.tiebreak.points[seat] || 0 : 0,
      total: totalFor(state, seat),
      roundTotal: round ? roundPointsFor(state, rounds, state.roundIndex, seat) : 0,
    },
    canArmFaith: canArmFaith(state, rounds, seat),
    scores: state.teams.map((team) => ({
      seat: team.seat,
      label: LABELS[team.seat],
      name: team.name,
      joined: team.joined,
      total: totalFor(state, team.seat),
    })),
    round: round ? {
      number: round.round,
      key: round.key,
      title: round.title,
      subtitle: round.subtitle,
      totalQuestions: round.questions.length,
    } : null,
  };
  if (state.phase === 'question') {
    const c = state.current;
    const addressed = addressedSeat(state);
    if (addressed === seat) {
      view.question = addressedPayload(state, rounds, seat, now);
    } else if (c.kind === 'reference' && c.stage === 'buzzing' && c.buzzedTeam == null) {
      view.buzz = { open: !c.timedOut, timer: timerView(c.timer, now), timedOut: !!c.timedOut };
    } else if (addressed != null) {
      view.turn = { team: LABELS[addressed], timer: timerView(c.timer, now) };
      if (c.kind !== 'reference') view.question = spectatorPayload(state, rounds, now);
    }
  } else if (state.phase === 'revealed') {
    view.reveal = revealPayload(state, rounds, seat);
  } else if (state.phase === 'round-summary') {
    view.leaderboard = leaderboardFor(state, rounds, state.roundIndex);
  } else if (state.phase === 'rapid-fire') {
    view.rapidFire = { open: true };
    view.leaderboard = standings(state, rounds);
  } else if (state.phase === 'final') {
    view.leaderboard = standings(state, rounds);
    view.winner = state.winner != null
      ? { seat: state.winner, label: LABELS[state.winner], name: state.teams[state.winner].name }
      : null;
    const top = view.leaderboard.length ? view.leaderboard[0].total : 0;
    const tied = view.leaderboard.filter((row) => row.total === top);
    view.tiedForFirst = !state.winner && tied.length > 1 ? tied.map((row) => row.label) : [];
    if (state.tiebreak) view.tiebreak = tiebreakView(state);
  } else if (state.phase === 'tiebreak') {
    view.leaderboard = standings(state, rounds);
    view.tiebreak = tiebreakView(state);
  }
  return view;
}

function adminView(state, rounds, now) {
  const round = (rounds && rounds[state.roundIndex]) || null;
  const c = state.current;
  const q = c && rounds ? currentQuestion(state, rounds) : null;
  let upcoming = null;
  if (state.phase === 'round-intro' || state.phase === 'revealed') {
    const ctx = nextQuestionContext(state, rounds);
    if (ctx) {
      upcoming = {
        index: ctx.index + 1,
        total: round.questions.length,
        team: ctx.q.kind === 'reference' ? null : ctx.q.team,
        question: clone(ctx.q),
      };
    }
  }
  return {
    role: 'admin',
    phase: state.phase,
    serverNow: now,
    roundIndex: state.roundIndex,
    qIndex: state.qIndex,
    rounds: rounds.map((r) => ({ round: r.round, key: r.key, title: r.title, subtitle: r.subtitle, count: r.questions.length, seconds: r.seconds })),
    round: round ? { number: round.round, key: round.key, title: round.title, subtitle: round.subtitle, seconds: round.seconds, count: round.questions.length, timerConfig: timerConfigFor(state, round) } : null,
    current: c ? {
      ...clone(c),
      timer: timerView(c.timer, now),
      question: q ? clone(q) : null,
      stages: KIND_INFO[c.kind].stages,
      points: KIND_INFO[c.kind].points,
      address: addressedSeat(state),
      revealable: canReveal(state),
      canStartTimer: canStartTimer(state),
      defaultSeconds: round ? timerConfigFor(state, round).seconds[secondsKey(c.stage)] || null : null,
    } : null,
    upcoming,
    teams: state.teams.map((team) => ({
      seat: team.seat,
      label: LABELS[team.seat],
      joined: team.joined,
      awaitingLaptop: !!team.awaitingLaptop,
      name: team.name,
      captain: team.captain,
      faithCards: team.faithCards,
      faithArmed: team.faithArmed,
      rapidPoints: team.rapidPoints || 0,
      correctionPoints: correctionPointsFor(state, team.seat),
      total: totalFor(state, team.seat),
      roundTotal: round ? roundPointsFor(state, rounds, state.roundIndex, team.seat) : 0,
      tiebreakPoints: state.tiebreak && state.tiebreak.points ? state.tiebreak.points[team.seat] || 0 : 0,
      canArmFaith: canArmFaith(state, rounds, team.seat),
    })),
    results: clone(state.results),
    bonuses: clone(state.bonuses),
    rapidLog: clone(state.rapidLog),
    corrections: clone(state.corrections || []),
    historyCount: (state.history || []).length,
    lastHistoryLabel: (state.history || []).length ? state.history[state.history.length - 1].label : null,
    canUndoLast: (state.history || []).length > 0,
    tiebreak: state.tiebreak ? tiebreakView(state) : null,
    winner: state.winner,
    standings: leaderboardFor(state, rounds, state.phase === 'round-summary' ? state.roundIndex : null),
    canReveal: canReveal(state),
  };
}

// The projector / audience screen. A public-only projection: it never carries
// the answer, accepted answers, the verse or quote, an unreleased clue, the
// correct option index, or any team's typed answer before the reveal.
function audienceView(state, rounds, now) {
  const round = (rounds && rounds[state.roundIndex]) || null;
  const c = state.current;
  const q = c && rounds ? currentQuestion(state, rounds) : null;
  const view = {
    role: 'audience',
    phase: state.phase,
    serverNow: now,
    round: round ? { number: round.round, title: round.title, subtitle: round.subtitle, count: round.questions.length } : null,
    teams: state.teams.map((team) => ({
      seat: team.seat,
      label: LABELS[team.seat],
      name: team.name,
      joined: team.joined,
      total: totalFor(state, team.seat),
    })),
    question: null,
    verdict: null,
    buzz: null,
    reveal: null,
    scoreboard: null,
    winner: null,
    tiedForFirst: [],
    tiebreak: null,
  };
  if (state.phase === 'question' && c && q) {
    const addressed = addressedSeat(state);
    const status = c.status;
    if (c.kind === 'reference' && c.stage === 'buzzing' && c.buzzedTeam == null) {
      view.buzz = { open: !c.timedOut, timer: timerView(c.timer, now), timedOut: !!c.timedOut };
    } else {
      const payload = {
        kind: c.kind,
        stage: c.stage,
        status,
        questionNumber: c.index + 1,
        totalQuestions: round.questions.length,
        turn: addressed != null ? LABELS[addressed] : null,
        timer: status === 'correct' ? null : timerView(c.timer, now),
        timedOut: !!c.timedOut,
      };
      if (c.kind === 'place') {
        payload.riddle = q.clue1;
        if (c.stage === 'clue2') payload.emoji = q.clue2Emoji;
      } else if (c.kind === 'word') {
        payload.letters = q.letters;
        if (c.stage === 'clue') payload.referenceClue = q.clue;
      } else if (c.kind === 'saying') {
        payload.jumbled = q.jumbled;
      } else if (c.kind === 'visual') {
        payload.prompt = q.prompt;
        payload.image = q.image;
        if (c.stage === 'hint' || c.stage === 'options') payload.hint = q.hint;
        if (c.stage === 'options') payload.options = q.options.slice();
      }
      view.question = payload;
    }
    if (addressed != null && (status === 'correct' || status === 'missed')) {
      const result = resultFor(state, c.questionId, addressed);
      view.verdict = {
        correct: status === 'correct',
        team: LABELS[addressed],
        points: status === 'correct' && result ? result.points : 0,
        faithCard: status === 'correct' && result ? result.faithCard : false,
      };
    }
  } else if (state.phase === 'revealed' && c && q) {
    const addressed = addressedSeat(state);
    const scorers = state.teams
      .filter((team) => resultFor(state, q.id, team.seat))
      .map((team) => {
        const entry = resultFor(state, q.id, team.seat);
        return { seat: team.seat, label: LABELS[team.seat], points: entry.points, faithCard: entry.faithCard };
      });
    const reveal = {
      kind: c.kind,
      round: round.round,
      roundTitle: round.title,
      addressedTeam: addressed != null ? LABELS[addressed] : null,
      scorers,
      answer: q.answer,
      verse: q.verse,
    };
    if (c.kind === 'place') {
      reveal.riddle = q.clue1;
      reveal.emoji = q.clue2Emoji;
      reveal.emojiText = q.clue2Text;
    } else if (c.kind === 'word') {
      reveal.letters = q.letters;
      reveal.referenceClue = q.clue;
    } else if (c.kind === 'saying') {
      reveal.jumbled = q.jumbled;
    } else if (c.kind === 'reference') {
      reveal.quote = q.quote;
      reveal.source = q.source || null;
    } else if (c.kind === 'visual') {
      reveal.prompt = q.prompt;
      reveal.image = q.image;
      reveal.hint = q.hint;
      reveal.options = q.options.slice();
      reveal.correctIndex = q.correctIndex;
    }
    view.reveal = reveal;
  } else if (state.phase === 'round-summary') {
    view.scoreboard = leaderboardFor(state, rounds, state.roundIndex);
  } else if (state.phase === 'rapid-fire') {
    view.scoreboard = standings(state, rounds);
  } else if (state.phase === 'final') {
    view.scoreboard = standings(state, rounds);
    view.winner = state.winner != null
      ? { seat: state.winner, label: LABELS[state.winner], name: state.teams[state.winner].name }
      : null;
    const top = view.scoreboard.length ? view.scoreboard[0].total : 0;
    const tied = view.scoreboard.filter((row) => row.total === top);
    view.tiedForFirst = !state.winner && tied.length > 1 ? tied.map((row) => row.label) : [];
    if (state.tiebreak) view.tiebreak = tiebreakView(state);
  } else if (state.phase === 'tiebreak') {
    view.scoreboard = standings(state, rounds);
    view.tiebreak = tiebreakView(state);
  }
  return view;
}

module.exports = {
  LABELS,
  SEAT_COUNT,
  SCHEMA,
  KIND_INFO,
  TYPED_STAGES,
  EngineError,
  createState,
  normalizeState,
  reset,
  validateRounds,
  join,
  authTeam,
  renameSeat,
  releaseSeat,
  replaceLaptop,
  rejoin,
  historySnapshot,
  pushHistory,
  undoLast,
  correctScore,
  correctionPointsFor,
  HISTORY_LIMIT,
  publicView,
  startRound,
  setRoundTimer,
  timerConfigFor,
  beginQuestion,
  nextQuestion,
  nextRound,
  finishRound,
  endRoundNow,
  endQuizNow,
  goToRound,
  releaseClue,
  showHint,
  showOptions,
  submitAnswer,
  pickOption,
  buzz,
  pickTeam,
  judge,
  noAnswer,
  undoJudge,
  canReveal,
  reveal,
  setFaithCard,
  canArmFaith,
  canStartTimer,
  startTimer,
  extendTimer,
  resumeTimer,
  cancelTimer,
  expireTimer,
  autoTimer,
  rapidPoints,
  rapidUndo,
  totalFor,
  standings,
  roundPointsFor,
  tiebreakStart,
  tiebreakAward,
  tiebreakUndo,
  tiebreakCancel,
  teamView,
  adminView,
  audienceView,
  addressedSeat,
  resultFor,
};
