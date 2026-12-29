'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createQuizServer, lanAddresses } = require('../server.js');
const engine = require('../lib/quiz-engine.js');
const { loadRounds, playRound } = require('./helpers.js');

function makeSite(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matthew-audience-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const publicDir = path.join(dir, 'public');
  const imagesDir = path.join(dir, 'images');
  fs.mkdirSync(path.join(publicDir, 'js'), { recursive: true });
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Team</title>');
  fs.writeFileSync(path.join(publicDir, 'admin.html'), '<!doctype html><title>Quizmaster</title>');
  fs.writeFileSync(path.join(publicDir, 'screen.html'), '<!doctype html><title>Audience Screen</title><div id="screen-app"></div><script src="/js/screen.js"></script>');
  fs.writeFileSync(path.join(publicDir, 'js', 'screen.js'), 'console.log("screen");');
  for (let i = 1; i <= 8; i++) fs.writeFileSync(path.join(imagesDir, `visual-${i}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  return { dir, publicDir, imagesDir, dataFile: path.join(dir, 'data', 'results.json'), rounds: loadRounds() };
}

async function startQuiz(t, site, overrides = {}) {
  const quiz = createQuizServer({
    dataFile: site.dataFile,
    startPort: 0,
    rounds: site.rounds,
    publicDir: site.publicDir,
    imagesDir: site.imagesDir,
    host: '127.0.0.1',
    ...overrides,
  });
  await quiz.start();
  t.after(() => quiz.stop());
  const base = `http://127.0.0.1:${quiz.port}`;
  const api = async (route, options = {}) => {
    const init = { method: options.method || 'GET' };
    if (options.body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    }
    const res = await fetch(base + route, init);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (err) { json = null; }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { quiz, base, api };
}

async function joinAll(api) {
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const label = engine.LABELS[seat];
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${label}`, captain: `Captain ${seat}` } });
    assert.equal(res.status, 200);
    tokens.push(res.json.token);
  }
  return tokens;
}

function subscribe(base, routePath) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + routePath, (res) => {
      const stream = {
        status: res.statusCode, events: [], buffer: '', req, closed: false,
        mark() { return stream.events.length; },
        close() { req.destroy(); },
        lastState() {
          for (let i = stream.events.length - 1; i >= 0; i--) if (stream.events[i].event === 'state') return stream.events[i].data;
          return null;
        },
      };
      const waiters = [];
      stream.waitFor = (predicate, timeoutMs = 3000, since = 0) => {
        for (let i = since; i < stream.events.length; i++) if (predicate(stream.events[i])) return Promise.resolve(stream.events[i]);
        return new Promise((resolveWait, rejectWait) => {
          const waiter = { predicate, resolve: resolveWait, reject: rejectWait, timer: null };
          waiter.timer = setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index !== -1) waiters.splice(index, 1);
            rejectWait(new Error('Timed out waiting for an audience SSE event'));
          }, timeoutMs);
          waiters.push(waiter);
        });
      };
      res.setEncoding('utf8');
      if (res.statusCode !== 200) {
        res.on('data', () => {});
        res.on('end', () => { stream.closed = true; resolve(stream); });
        res.on('error', () => { stream.closed = true; resolve(stream); });
        return;
      }
      res.on('data', (chunk) => {
        stream.buffer += chunk;
        let index;
        while ((index = stream.buffer.indexOf('\n\n')) !== -1) {
          const block = stream.buffer.slice(0, index);
          stream.buffer = stream.buffer.slice(index + 2);
          let name = 'message';
          const dataLines = [];
          let isComment = false;
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) { isComment = true; continue; }
            if (line.startsWith('event:')) name = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (isComment && dataLines.length === 0) continue;
          let data = null;
          if (dataLines.length) { try { data = JSON.parse(dataLines.join('\n')); } catch (err) { data = dataLines.join('\n'); } }
          const event = { event: name, data };
          stream.events.push(event);
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].predicate(event)) {
              const waiter = waiters.splice(i, 1)[0];
              clearTimeout(waiter.timer);
              waiter.resolve(event);
            }
          }
        }
      });
      res.on('end', () => { stream.closed = true; });
      res.on('error', () => { stream.closed = true; });
      resolve(stream);
    });
    req.on('error', reject);
  });
}

test('audience view never leaks the answer, an unreleased clue or a typed answer before the reveal', async (t) => {
  const site = makeSite(t);
  const { api } = await startQuiz(t, site);
  const tokens = await joinAll(api);
  await api('/api/admin/start-round', { method: 'POST', body: {} });
  await api('/api/admin/begin-question', { method: 'POST', body: {} });

  // Clue 1 is public; the answer, emoji clue and derivation note are not.
  let aud = await api('/api/audience');
  assert.equal(aud.status, 200);
  assert.equal(aud.json.role, 'audience');
  assert.equal(aud.json.phase, 'question');
  assert.equal(aud.json.question.turn, 'A');
  assert.ok(aud.text.includes('I am a district in the far north'));
  assert.ok(!aud.text.includes('Caesarea Philippi'));
  assert.ok(!aud.text.includes('🪨'));
  assert.ok(!aud.text.includes('clue2Explanation'));
  assert.equal(aud.json.verdict, null);

  // A typed answer must reach neither the audience nor another team.
  await api('/api/team/answer', { method: 'POST', body: { seat: 0, token: tokens[0], text: 'Jerusalem' } });
  aud = await api('/api/audience');
  assert.ok(!aud.text.includes('Jerusalem'));
  const teamB = await api('/api/session', { method: 'POST', body: { seat: 1, token: tokens[1] } });
  assert.ok(!teamB.text.includes('Jerusalem'));

  // Wrong, then release the emoji clue: the clue becomes public, the answer stays hidden.
  await api('/api/admin/judge', { method: 'POST', body: { seat: 0, correct: false } });
  await api('/api/admin/release-clue', { method: 'POST', body: {} });
  aud = await api('/api/audience');
  assert.ok(aud.text.includes('🪨'));
  assert.ok(!aud.text.includes('Caesarea Philippi'));

  // A Correct verdict shows the team and points, still not the answer.
  await api('/api/admin/judge', { method: 'POST', body: { seat: 0, correct: true } });
  aud = await api('/api/audience');
  assert.deepEqual(aud.json.verdict, { correct: true, team: 'A', points: 5, faithCard: false });
  assert.ok(!aud.text.includes('Caesarea Philippi'));

  // Only the reveal publishes the answer and Bible reference.
  await api('/api/admin/reveal', { method: 'POST', body: {} });
  aud = await api('/api/audience');
  assert.equal(aud.json.phase, 'revealed');
  assert.ok(aud.text.includes('Caesarea Philippi'));
  assert.ok(aud.text.includes('Matthew 16:13'));
});

test('Round III audience hides the verse until the reveal and names the buzzing team', async (t) => {
  const site = makeSite(t);
  const { quiz, api } = await startQuiz(t, site);
  await joinAll(api);
  const state = quiz.state;
  const rounds = site.rounds;

  // Fast-forward through Rounds I and II to the first Round III question.
  engine.startRound(state);
  playRound(state, rounds);
  engine.nextRound(state, rounds);
  playRound(state, rounds);
  engine.nextRound(state, rounds);
  engine.beginQuestion(state, rounds);
  quiz.broadcast();

  let aud = await api('/api/audience');
  assert.equal(aud.json.phase, 'question');
  assert.ok(aud.json.buzz && aud.json.buzz.open);
  assert.ok(!aud.text.includes('Blessed are the poor in spirit'));
  assert.ok(!aud.text.includes('Matthew 5:3'));

  engine.buzz(state, { seat: 2 });
  quiz.broadcast();
  aud = await api('/api/audience');
  assert.equal(aud.json.question.turn, 'C');
  assert.ok(!aud.text.includes('Blessed are the poor in spirit'));
  assert.ok(!aud.text.includes('Matthew 5:3'));

  engine.judge(state, { seat: 2, correct: true });
  quiz.broadcast();
  aud = await api('/api/audience');
  assert.deepEqual(aud.json.verdict, { correct: true, team: 'C', points: 10, faithCard: false });
  assert.ok(!aud.text.includes('Blessed are the poor in spirit'));

  engine.reveal(state);
  quiz.broadcast();
  aud = await api('/api/audience');
  assert.equal(aud.json.phase, 'revealed');
  assert.ok(aud.text.includes('Blessed are the poor in spirit'));
  assert.ok(aud.text.includes('Matthew 5:3'));
});

test('the /screen page and audience stream are watch-only, with no action route', async (t) => {
  const site = makeSite(t);
  const { base, api } = await startQuiz(t, site);
  await joinAll(api);

  const page = await api('/screen');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('screen.js'));

  const stream = await subscribe(base, '/api/events?role=audience');
  assert.equal(stream.status, 200);
  const state = await stream.waitFor((e) => e.event === 'state');
  assert.equal(state.data.role, 'audience');
  assert.equal(state.data.phase, 'lobby');
  stream.close();

  // There is no audience action route — the page cannot type, join or judge.
  const post = await api('/api/audience', { method: 'POST', body: {} });
  assert.equal(post.status, 404);
});

test('the audience screen is reachable from another laptop on the LAN, while admin stays loopback-only', async (t) => {
  const site = makeSite(t);
  const { quiz } = await startQuiz(t, site, { host: '0.0.0.0' });
  const lan = lanAddresses().find((address) => /^\d+\.\d+\.\d+\.\d+$/.test(address));
  if (!lan) {
    t.skip('No LAN IPv4 address is available on this machine.');
    return;
  }
  const lanBase = `http://${lan}:${quiz.port}`;
  let reachable = true;
  try {
    const probe = await fetch(lanBase + '/api/public', { signal: AbortSignal.timeout(4000) });
    reachable = probe.status === 200;
  } catch (err) {
    reachable = false;
  }
  if (!reachable) {
    t.skip('This machine cannot reach its own LAN address.');
    return;
  }
  const screen = await fetch(lanBase + '/screen');
  assert.equal(screen.status, 200);
  assert.ok((await screen.text()).includes('screen.js'));
  assert.equal((await fetch(lanBase + '/api/audience')).status, 200);
  assert.equal((await fetch(lanBase + '/admin')).status, 403);
});