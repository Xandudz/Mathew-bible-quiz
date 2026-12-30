'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createQuizServer, lanAddresses } = require('../server.js');
const { loadRounds } = require('./helpers.js');

const IMAGE_NAMES = [
  'visual-1.jpg',
  'visual-2.jpg',
  'visual-3.jpg',
  'visual-4.jpg',
  'visual-5.jpg',
  'visual-6.jpg',
  'visual-7.jpg',
  'visual-8.jpg',
];

function makeSite(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matthew-quiz-server-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const publicDir = path.join(dir, 'public');
  const imagesDir = path.join(dir, 'images');
  fs.mkdirSync(path.join(publicDir, 'css'), { recursive: true });
  fs.mkdirSync(path.join(publicDir, 'js'), { recursive: true });
  fs.mkdirSync(path.join(publicDir, 'fonts'), { recursive: true });
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Team</title><h1>Team app</h1>');
  fs.writeFileSync(path.join(publicDir, 'admin.html'), '<!doctype html><title>Quizmaster</title><h1>Quizmaster console</h1>');
  fs.writeFileSync(path.join(publicDir, 'css', 'styles.css'), 'body { color: #2a211a; }');
  fs.writeFileSync(path.join(publicDir, 'js', 'team.js'), 'console.log("team");');
  fs.writeFileSync(path.join(publicDir, 'fonts', 'serif.woff2'), Buffer.from('wOF2'));
  fs.writeFileSync(path.join(publicDir, 'favicon.ico'), Buffer.from([0, 0, 1, 0]));
  for (const name of IMAGE_NAMES) fs.writeFileSync(path.join(imagesDir, name), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'TOP SECRET');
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
    try {
      json = JSON.parse(text);
    } catch (err) {
      json = null;
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { quiz, base, api };
}

function subscribe(base, routePath) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + routePath, (res) => {
      const stream = {
        status: res.statusCode,
        headers: res.headers,
        events: [],
        pings: 0,
        closed: false,
        errorBody: '',
        buffer: '',
        req,
        mark() {
          return stream.events.length;
        },
        close() {
          req.destroy();
        },
      };
      const eventWaiters = [];
      const closeWaiters = [];

      function deliver(event) {
        stream.events.push(event);
        for (let i = eventWaiters.length - 1; i >= 0; i--) {
          const waiter = eventWaiters[i];
          if (waiter.predicate(event)) {
            eventWaiters.splice(i, 1);
            clearTimeout(waiter.timer);
            waiter.resolve(event);
          }
        }
      }

      stream.waitFor = (predicate, timeoutMs = 3000, since = 0) => {
        for (let i = since; i < stream.events.length; i++) {
          if (predicate(stream.events[i])) return Promise.resolve(stream.events[i]);
        }
        return new Promise((resolveWait, rejectWait) => {
          const waiter = { predicate, resolve: resolveWait, reject: rejectWait, timer: null };
          waiter.timer = setTimeout(() => {
            const index = eventWaiters.indexOf(waiter);
            if (index !== -1) eventWaiters.splice(index, 1);
            const last = stream.events[stream.events.length - 1];
            const tail = last ? JSON.stringify(last.data).slice(0, 300) : 'none';
            rejectWait(new Error(`Timed out waiting for an SSE event (${stream.events.length} events since ${since}; last: ${last ? last.event : 'none'} ${tail})`));
          }, timeoutMs);
          eventWaiters.push(waiter);
        });
      };

      stream.waitForClose = (timeoutMs = 3000) => {
        if (stream.closed) return Promise.resolve();
        return new Promise((resolveWait, rejectWait) => {
          const waiter = { resolve: null };
          const timer = setTimeout(() => {
            const index = closeWaiters.indexOf(waiter);
            if (index !== -1) closeWaiters.splice(index, 1);
            rejectWait(new Error('Timed out waiting for the SSE stream to close'));
          }, timeoutMs);
          waiter.resolve = () => {
            clearTimeout(timer);
            resolveWait();
          };
          closeWaiters.push(waiter);
        });
      };

      stream.lastState = () => {
        for (let i = stream.events.length - 1; i >= 0; i--) {
          if (stream.events[i].event === 'state') return stream.events[i].data;
        }
        return null;
      };

      res.setEncoding('utf8');
      if (res.statusCode !== 200) {
        res.on('data', (chunk) => {
          stream.errorBody += chunk;
        });
        res.on('end', () => {
          stream.closed = true;
          resolve(stream);
        });
        res.on('error', () => {
          stream.closed = true;
          resolve(stream);
        });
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
            if (line.startsWith(':')) isComment = true;
            else if (line.startsWith('event:')) name = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
          }
          if (dataLines.length === 0) {
            if (isComment) stream.pings += 1;
            continue;
          }
          const raw = dataLines.join('\n');
          let data = raw;
          try {
            data = JSON.parse(raw);
          } catch (err) {
            data = raw;
          }
          deliver({ event: name, data, raw });
        }
      });
      res.on('end', () => {
        stream.closed = true;
        for (const waiter of closeWaiters.splice(0)) waiter.resolve();
        for (const waiter of eventWaiters.splice(0)) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error('The SSE stream closed before the expected event arrived'));
        }
      });
      res.on('error', () => {});
      resolve(stream);
    });
    req.on('error', reject);
  });
}

function waitForState(stream, predicate, opts = {}) {
  const { timeoutMs = 3000, since = 0 } = opts;
  return stream.waitFor((e) => e.event === 'state' && predicate(e.data, e), timeoutMs, since).then((e) => e.data);
}

// ---------------------------------------------------------------------------

test('static files: pages, assets, MIME types, traversal blocked and unknown routes 404', async (t) => {
  const site = makeSite(t);
  const { api } = await startQuiz(t, site);

  const home = await api('/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /^text\/html/);
  assert.match(home.text, /Team app/);

  const adminPage = await api('/admin');
  assert.equal(adminPage.status, 200);
  assert.match(adminPage.text, /Quizmaster console/);
  assert.equal((await api('/admin/')).status, 200);

  const css = await api('/css/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
  assert.match(css.text, /#2a211a/);

  const js = await api('/js/team.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);

  const font = await api('/fonts/serif.woff2');
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.match(font.headers.get('cache-control'), /no-cache/);

  const ico = await api('/favicon.ico');
  assert.equal(ico.status, 200);
  assert.equal(ico.headers.get('content-type'), 'image/x-icon');

  const image = await api('/images/visual-1.jpg');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');

  assert.equal((await api('/images/missing.png')).status, 404);
  assert.equal((await api('/css/missing.css')).status, 404);
  assert.equal((await api('/js')).status, 404);
  assert.equal((await api('/nope')).status, 404);
  assert.equal((await api('/api/nope')).status, 404);
  assert.equal((await api('/api/admin/nope', { method: 'POST', body: {} })).status, 404);

  // A file outside the public folders is never served, however the path is written.
  const secretPaths = [
    '/images/..%2Fsecret.txt',
    '/images/%2e%2e%2fsecret.txt',
    '/css/..%2F..%2Fsecret.txt',
    '/images/..%5Csecret.txt',
    '/images/../secret.txt',
    '/..%2Fsecret.txt',
    '/secret.txt',
    '/images/%00.png',
  ];
  for (const secretPath of secretPaths) {
    const res = await api(secretPath);
    assert.notEqual(res.status, 200, secretPath);
    assert.doesNotMatch(res.text, /TOP SECRET/, secretPath);
  }
});

test('non-loopback requests: team pages work, admin page, admin API and admin stream are refused', async (t) => {
  const site = makeSite(t);
  const { quiz, api } = await startQuiz(t, site, { host: '0.0.0.0' });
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

  // Team-facing routes are served to other laptops on the same Wi-Fi.
  const home = await fetch(lanBase + '/');
  assert.equal(home.status, 200);
  assert.equal((await fetch(lanBase + '/api/public')).status, 200);

  // The Quizmaster console, its API and its live stream are loopback only.
  assert.equal((await fetch(lanBase + '/admin')).status, 403);
  assert.equal((await fetch(lanBase + '/admin/')).status, 403);
  const adminApi = await fetch(lanBase + '/api/admin/start-round', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(adminApi.status, 403);
  assert.match((await adminApi.json()).error, /Quizmaster laptop/);
  const adminStream = await fetch(lanBase + '/api/events?role=admin');
  assert.equal(adminStream.status, 403);
  await adminStream.text();
  assert.equal(quiz.state.phase, 'lobby');

  // The same admin route works from this laptop (409 = reached the engine, teams missing).
  const localAdmin = await api('/api/admin/start-round', { method: 'POST', body: {} });
  assert.equal(localAdmin.status, 409);
  assert.match(localAdmin.json.error, /All four teams must join/);
});

test('join and session: tokens, validation, error codes and lazy saving', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);

  // Fresh state is not written until something happens.
  assert.equal(fs.existsSync(site.dataFile), false);

  const pub0 = await api('/api/public');
  assert.equal(pub0.status, 200);
  assert.equal(pub0.json.phase, 'lobby');
  assert.deepEqual(pub0.json.seats.map((s) => [s.label, s.joined, s.name]), [
    ['A', false, null],
    ['B', false, null],
    ['C', false, null],
    ['D', false, null],
  ]);

  // Invalid bodies.
  assert.equal((await api('/api/join', { method: 'POST', body: '{not json' })).status, 400);
  assert.equal((await api('/api/join', { method: 'POST', body: '[]' })).status, 400);
  assert.equal((await api('/api/join', { method: 'POST', body: '"Team A"' })).status, 400);
  assert.equal((await api('/api/join', { method: 'POST', body: '' })).status, 400);
  assert.equal((await api('/api/join', { method: 'POST', body: { seat: 9, teamName: 'X', captain: 'Y' } })).status, 400);
  assert.equal((await api('/api/join', { method: 'POST', body: { seat: 0, teamName: '', captain: 'Y' } })).status, 400);
  assert.equal((await api('/api/join', { method: 'POST', body: { seat: 0, teamName: 'X', captain: 'Y'.repeat(25) } })).status, 400);
  assert.equal((await api('/api/join', { method: 'POST', body: { seat: 0, teamName: 'A'.repeat(501), captain: 'Y' } })).status, 400);

  // Oversized bodies are refused with 413.
  const huge = await api('/api/join', { method: 'POST', body: { seat: 0, teamName: 'X'.repeat(17 * 1024), captain: 'Y' } });
  assert.equal(huge.status, 413);
  const hugeRaw = await api('/api/join', { method: 'POST', body: `{"pad":"${'a'.repeat(17 * 1024)}"}` });
  assert.equal(hugeRaw.status, 413);
  assert.equal(fs.existsSync(site.dataFile), false);

  // Join Team A.
  const joined = await api('/api/join', { method: 'POST', body: { seat: 0, teamName: '  Team A  ', captain: 'Asha' } });
  assert.equal(joined.status, 200);
  assert.equal(joined.json.seat, 0);
  assert.match(joined.json.token, /^[0-9a-f]{32,}$/);
  assert.equal(joined.json.view.role, 'team');
  assert.equal(joined.json.view.team.name, 'Team A');
  assert.equal(joined.json.view.team.captain, 'Asha');
  assert.equal(joined.json.view.phase, 'lobby');
  const tokenA = joined.json.token;

  // The state file is written after the first change.
  const saved = JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  assert.equal(saved.teams[0].joined, true);
  assert.equal(saved.teams[0].token, tokenA);

  // The same seat cannot be taken twice.
  const taken = await api('/api/join', { method: 'POST', body: { seat: 0, teamName: 'Copycat', captain: 'X' } });
  assert.equal(taken.status, 409);
  assert.match(taken.json.error, /already been taken/);

  // Session check.
  const session = await api('/api/session', { method: 'POST', body: { seat: 0, token: tokenA } });
  assert.equal(session.status, 200);
  assert.equal(session.json.view.team.name, 'Team A');
  assert.equal((await api('/api/session', { method: 'POST', body: { seat: 0, token: 'nope' } })).status, 401);
  assert.equal((await api('/api/session', { method: 'POST', body: { seat: 1, token: tokenA } })).status, 401);
  assert.equal((await api('/api/session', { method: 'POST', body: { seat: 'A', token: tokenA } })).status, 401);

  // Team actions need a valid session, and so does the stream.
  for (const route of ['/api/team/answer', '/api/team/option', '/api/team/buzz', '/api/team/faith-card']) {
    const res = await api(route, { method: 'POST', body: { seat: 1, token: tokenA, text: 'x', index: 0, armed: true } });
    assert.equal(res.status, 401, route);
  }
  const badStream = await subscribe(base, '/api/events?role=team&seat=1&token=nope');
  assert.equal(badStream.status, 401);
  assert.match(badStream.errorBody, /Invalid session/);
  const badStreamRole = await subscribe(base, '/api/events?role=referee');
  assert.equal(badStreamRole.status, 400);

  // Out-of-order admin actions are 409 with a plain message.
  const earlyBegin = await api('/api/admin/begin-question', { method: 'POST', body: {} });
  assert.equal(earlyBegin.status, 409);
  assert.equal(typeof earlyBegin.json.error, 'string');
  const earlyReveal = await api('/api/admin/reveal', { method: 'POST', body: {} });
  assert.equal(earlyReveal.status, 409);

  // Joining closes once the quiz starts.
  for (const seat of [1, 2, 3]) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    assert.equal(res.status, 200);
  }
  assert.equal((await api('/api/admin/start-round', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.phase, 'round-intro');
  const lateJoin = await api('/api/join', { method: 'POST', body: { seat: 0, teamName: 'Late', captain: 'X' } });
  assert.equal(lateJoin.status, 409);
  assert.match(lateJoin.json.error, /already started/);
});

test('SSE: admin and every team receive only their own view of the same question', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site, { heartbeatMs: 40 });
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `Captain ${seat}` } });
    assert.equal(res.status, 200);
    tokens.push(res.json.token);
  }

  const adminStream = await subscribe(base, '/api/events?role=admin');
  assert.equal(adminStream.status, 200);
  assert.match(adminStream.headers['content-type'], /^text\/event-stream/);
  let mark;
  const initialAdmin = await waitForState(adminStream, (v) => v.role === 'admin');
  assert.equal(initialAdmin.phase, 'lobby');
  assert.equal(initialAdmin.port, quiz.port);
  assert.equal(Array.isArray(initialAdmin.joinUrls), true);
  assert.equal(initialAdmin.teams.every((team) => team.online === false), true);

  const streamA = await subscribe(base, `/api/events?role=team&seat=0&token=${tokens[0]}`);
  const streamB = await subscribe(base, `/api/events?role=team&seat=1&token=${tokens[1]}`);
  const connected = await waitForState(adminStream, (v) => v.teams[0].online === true && v.teams[1].online === true);
  assert.equal(connected.teams[2].online, false);
  const initialA = await waitForState(streamA, (v) => v.role === 'team');
  assert.equal(initialA.seat, 0);

  await api('/api/admin/start-round', { method: 'POST', body: {} });
  const introA = await waitForState(streamA, (v) => v.phase === 'round-intro');  assert.equal(introA.canArmFaith, true);
  assert.equal(introA.team.faithCards, 2);

  await api('/api/admin/begin-question', { method: 'POST', body: {} });

  // Every team sees the riddle at the same time, but not the emoji clue or the answer.
  const qA = await streamA.waitFor((e) => e.event === 'state' && e.data.question);
  assert.equal(qA.data.question.kind, 'place');
  assert.equal(qA.data.question.stage, 'clue1');
  assert.match(qA.data.question.riddle, /^I am a district in the far north/);
  assert.equal(qA.data.question.emoji, undefined);
  assert.doesNotMatch(qA.raw, /Caesarea Philippi/);
  assert.doesNotMatch(qA.raw, /A rock, a key and a church/);

  // Team B watches the same question: no answer box, just "Team A is answering".
  const qB = await streamB.waitFor((e) => e.event === 'state' && e.data.question);
  assert.equal(qB.data.question.kind, 'place');
  assert.equal(qB.data.question.stage, 'clue1');
  assert.match(qB.data.question.riddle, /^I am a district in the far north/);
  assert.equal(qB.data.question.watching, true);
  assert.equal(qB.data.question.turnTeam, 'A');
  assert.equal(qB.data.question.canSubmit, false);
  assert.equal(qB.data.turn.team, 'A');
  assert.doesNotMatch(qB.raw, /Caesarea/);
  assert.doesNotMatch(qB.raw, /A rock, a key and a church/);

  // The admin sees the whole question, including the answer and verse.
  const qAdmin = await waitForState(adminStream, (v) => v.phase === 'question' && Boolean(v.current));
  assert.equal(qAdmin.current.question.answer, 'Caesarea Philippi');
  assert.equal(qAdmin.current.address, 0);
  assert.equal(qAdmin.role, 'admin');

  // Heartbeat comments arrive on every open stream.
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.ok(adminStream.pings >= 1, `admin pings: ${adminStream.pings}`);
  assert.ok(streamA.pings >= 1, `team pings: ${streamA.pings}`);

  // Closing Team B's stream marks Team B offline again.
  mark = adminStream.mark();
  streamB.close();
  const offline = await waitForState(adminStream, (v) => v.teams[1].online === false, { since: mark });
  assert.equal(offline.teams[0].online, true);

  streamA.close();
  adminStream.close();
});

test('releasing or resetting a seat tells its stream it was released and closes it', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  const adminStream = await subscribe(base, '/api/events?role=admin');
  await waitForState(adminStream, (v) => v.role === 'admin');
  const streamB = await subscribe(base, `/api/events?role=team&seat=1&token=${tokens[1]}`);
  const streamC = await subscribe(base, `/api/events?role=team&seat=2&token=${tokens[2]}`);
  await waitForState(streamB, (v) => v.role === 'team');
  await waitForState(streamC, (v) => v.role === 'team');

  // Rename keeps the session alive.
  assert.equal((await api('/api/admin/rename-seat', { method: 'POST', body: { seat: 1, teamName: 'Redeemed', captain: 'Ruth' } })).status, 200);
  const renamedView = await waitForState(streamB, (v) => v.team.name === 'Redeemed');
  assert.equal(renamedView.team.captain, 'Ruth');
  assert.equal(streamB.closed, false);

  // Releasing Team B sends "released" and closes only Team B's stream.
  assert.equal((await api('/api/admin/release-seat', { method: 'POST', body: { seat: 1 } })).status, 200);
  const releasedEvent = await streamB.waitFor((e) => e.event === 'released');
  assert.deepEqual(releasedEvent.data, { reason: 'released' });
  await streamB.waitForClose();
  assert.equal(streamC.closed, false);

  const afterRelease = await waitForState(adminStream, (v) => v.teams[1].joined === false && v.teams[1].online === false);
  assert.equal(afterRelease.teams[1].name, '');
  assert.equal((await api('/api/session', { method: 'POST', body: { seat: 1, token: tokens[1] } })).status, 401);

  // The seat can be taken again, with a fresh token.
  const rejoined = await api('/api/join', { method: 'POST', body: { seat: 1, teamName: 'Team B', captain: 'New' } });
  assert.equal(rejoined.status, 200);
  assert.notEqual(rejoined.json.token, tokens[1]);
  const streamB2 = await subscribe(base, `/api/events?role=team&seat=1&token=${rejoined.json.token}`);
  await waitForState(streamB2, (v) => v.role === 'team');

  // Reset sends "released" with reason "reset" to every team stream and returns to the lobby.
  assert.equal((await api('/api/admin/reset', { method: 'POST', body: {} })).status, 200);
  const resetC = await streamC.waitFor((e) => e.event === 'released');
  assert.deepEqual(resetC.data, { reason: 'reset' });
  await streamC.waitForClose();
  const resetB = await streamB2.waitFor((e) => e.event === 'released');
  assert.deepEqual(resetB.data, { reason: 'reset' });
  await streamB2.waitForClose();
  assert.equal(quiz.state.phase, 'lobby');
  assert.equal(quiz.state.teams.every((team) => !team.joined), true);
  const lobby = await waitForState(adminStream, (v) => v.phase === 'lobby' && v.teams.every((team) => !team.joined));
  assert.equal(lobby.teams.every((team) => team.online === false), true);
  assert.equal(adminStream.closed, false);
  adminStream.close();
});

test('full game over HTTP: Rounds I-V, Rapid Fire, tie-break, persistence and restart', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `Captain ${seat}` } });
    assert.equal(res.status, 200, res.text);
    tokens.push(res.json.token);
  }
  const savedNow = () => JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  const admin = async (action, body = {}) => {
    const res = await api(`/api/admin/${action}`, { method: 'POST', body });
    assert.equal(res.status, 200, `${action} -> ${res.status} ${res.text}`);
    return res;
  };
  const adminFails = async (action, body, status) => {
    const res = await api(`/api/admin/${action}`, { method: 'POST', body });
    assert.equal(res.status, status, `${action} -> ${res.status} ${res.text}`);
    assert.equal(typeof res.json.error, 'string');
    return res;
  };
  const team = (route, seat, body = {}) => api(`/api/team/${route}`, {
    method: 'POST',
    body: { seat, token: tokens[seat], ...body },
  });
  const teamOk = async (route, seat, body = {}) => {
    const res = await team(route, seat, body);
    assert.equal(res.status, 200, `${route} seat ${seat} -> ${res.status} ${res.text}`);
    return res;
  };
  const adminStream = await subscribe(base, '/api/events?role=admin');
  await waitForState(adminStream, (v) => v.role === 'admin');
  const streamA = await subscribe(base, `/api/events?role=team&seat=0&token=${tokens[0]}`);
  const streamB = await subscribe(base, `/api/events?role=team&seat=1&token=${tokens[1]}`);
  await waitForState(streamA, (v) => v.role === 'team');
  await waitForState(streamB, (v) => v.role === 'team');
  let mark;

  // ---------- Round I: Pehchaan Kahan ----------
  await admin('start-round');
  assert.equal(quiz.state.phase, 'round-intro');

  // Only the team whose question comes next (Team A for r1q1) may arm a Faith Card.
  await teamOk('faith-card', 0, { armed: true });
  assert.equal(quiz.state.teams[0].faithArmed, true);
  assert.equal((await team('faith-card', 1, { armed: true })).status, 409);
  await teamOk('faith-card', 0, { armed: false }); // cancel before the question
  assert.equal(quiz.state.teams[0].faithArmed, false);

  await admin('begin-question'); // r1q1, owned by Team A; the other three teams watch
  assert.equal(quiz.state.current.questionId, 'r1q1');
  assert.equal(quiz.state.current.stage, 'clue1');
  assert.equal((await team('faith-card', 0, { armed: true })).status, 409);

  // Only Team A may answer; blank answers are refused.
  const blank = await team('answer', 0, { text: '   ' });
  assert.equal(blank.status, 400);
  assert.match(blank.json.error, /Please type an answer/);
  assert.equal((await team('answer', 1, { text: 'Nazareth' })).status, 409);
  assert.equal((await team('answer', 2, { text: 'Antioch' })).status, 409);
  await adminFails('judge', { seat: 1, correct: true }, 409);
  await adminFails('no-answer', { seat: 3 }, 409);

  // A Wrong verdict at clue 1 unlocks the emoji clue; the same team tries again.
  mark = streamA.mark();
  await teamOk('answer', 0, { text: 'Jerusalem' });
  await admin('judge', { seat: 0, correct: false });
  await adminFails('reveal', {}, 409);
  await admin('release-clue');
  assert.equal(quiz.state.current.stage, 'clue2');
  assert.equal(quiz.state.current.status, 'answering');
  const clue2View = await streamA.waitFor((e) => e.event === 'state' && e.data.question && e.data.question.stage === 'clue2', 3000, mark);
  assert.equal(clue2View.data.question.emoji, '🪨 🗝️ ⛪');
  assert.equal(clue2View.data.question.canSubmit, true);
  assert.doesNotMatch(clue2View.raw, /Caesarea Philippi/);

  // The "how to derive the answer" note is Quizmaster-only: it rides in the admin
  // view's question copy but must never appear in any team payload.
  const derive1 = site.rounds[0].questions[0].clue2Explanation;
  const derive1Json = JSON.stringify(derive1).slice(1, -1);
  const adminClue2 = await waitForState(adminStream, (v) => v.current && v.current.question && v.current.question.clue2Explanation === derive1);
  assert.equal(adminClue2.current.question.clue2Explanation, derive1);
  assert.equal(clue2View.raw.includes(derive1Json), false);

  assert.equal(quiz.state.results.r1q1, undefined);
  mark = streamA.mark();
  await teamOk('answer', 0, { text: 'Caesarea Philippi' });
  await admin('judge', { seat: 0, correct: true });
  const correctA1 = await streamA.waitFor((e) => e.event === 'state' && e.data.question && e.data.question.status === 'correct', 3000, mark);
  assert.equal(correctA1.data.question.emoji, undefined); // a correct team is never sent the emoji clue
  assert.deepEqual(quiz.state.results.r1q1, { bySeat: { 0: { points: 5, stage: 'clue2', faithCard: false } } });
  assert.deepEqual(savedNow().results.r1q1, { bySeat: { 0: { points: 5, stage: 'clue2', faithCard: false } } });

  await admin('reveal');
  const revealA1 = await streamA.waitFor((e) => e.event === 'state' && e.data.reveal && e.data.reveal.answer === 'Caesarea Philippi');
  assert.deepEqual(revealA1.data.reveal.ownResult, { points: 5, stage: 'clue2', faithCard: false });
  assert.deepEqual(revealA1.data.reveal.scorers, [{ seat: 0, label: 'A', points: 5, faithCard: false }]);
  assert.equal(revealA1.data.reveal.emojiText, 'A rock, a key and a church');
  assert.equal(revealA1.data.reveal.verse, 'Matthew 16:13–20');
  assert.equal(revealA1.raw.includes(derive1Json), false); // derivation stays Quizmaster-only even at the reveal

  // r1q2 (Team B) with a Faith Card armed before the question starts: 10 × 2 = 20.
  await teamOk('faith-card', 1, { armed: true });
  assert.equal((await team('faith-card', 0, { armed: true })).status, 409); // not Team A's question
  await admin('next-question');
  assert.equal(quiz.state.current.questionId, 'r1q2');
  assert.equal(quiz.state.teams[1].faithCards, 1);
  assert.deepEqual(quiz.state.current.doubledTeams, [1]);
  await teamOk('answer', 1, { text: 'Bethlehem' });
  await admin('judge', { seat: 1, correct: true });
  assert.deepEqual(quiz.state.results.r1q2, { bySeat: { 1: { points: 20, stage: 'clue1', faithCard: true } } });
  assert.deepEqual(savedNow().results.r1q2, { bySeat: { 1: { points: 20, stage: 'clue1', faithCard: true } } });

  await admin('reveal');
  const revealB2 = await streamB.waitFor((e) => e.event === 'state' && e.data.reveal && e.data.reveal.answer === 'Bethlehem');
  assert.deepEqual(revealB2.data.reveal.ownResult, { points: 20, stage: 'clue1', faithCard: true });
  assert.equal(revealB2.data.team.faithCards, 1);
  assert.equal(revealB2.data.team.total, 20);
  const revealA2 = await streamA.waitFor((e) => e.event === 'state' && e.data.reveal && e.data.reveal.answer === 'Bethlehem');
  assert.deepEqual(revealA2.data.reveal.ownResult, { points: 0, stage: null, faithCard: false });

  // r1q3 (Team C): misses both clues.
  await admin('next-question');
  await admin('no-answer', { seat: 2 });

  await admin('release-clue');
  await admin('no-answer', { seat: 2 });

  await admin('reveal');
  assert.equal(quiz.state.results.r1q3, undefined);

  // r1q4 (D), r1q5 (A), r1q6 (B), r1q7 (C), r1q8 (D): correct at the first clue.
  const round1Rest = [[3, 'Capernaum'], [0, 'Sea of Galilee'], [1, 'Egypt'], [2, 'Jerusalem'], [3, 'Gethsemane']];
  for (const [seat, text] of round1Rest) {
    await admin('next-question');
    await teamOk('answer', seat, { text });
    await admin('judge', { seat, correct: true });

    await admin('reveal');
  }
  const summary1Mark = adminStream.mark();
  await admin('next-question');
  assert.equal(quiz.state.phase, 'round-summary');
  assert.deepEqual(quiz.state.bonuses.pehchaan, { 0: 10, 1: 10, 3: 10 });
  assert.deepEqual(savedNow().bonuses.pehchaan, { 0: 10, 1: 10, 3: 10 });
  const summary1 = await waitForState(adminStream, (v) => v.phase === 'round-summary', { since: summary1Mark });
  assert.deepEqual(summary1.standings.map((row) => [row.label, row.total, row.roundPoints, row.bonus, row.rank]), [
    ['B', 40, 40, 10, 1],
    ['D', 30, 30, 10, 2],
    ['A', 25, 25, 10, 3],
    ['C', 10, 10, 0, 4],
  ]);

  // ---------- Round II: Unscramble ----------
  await admin('next-round');
  assert.equal(quiz.state.phase, 'round-intro');
  assert.equal(quiz.state.roundIndex, 1);

  // r2q1 (Team A, word): miss the jumbled letters → Bible-reference clue → correct for 5.
  await admin('begin-question');
  assert.equal(quiz.state.current.kind, 'word');
  await adminFails('show-hint', {}, 409);
  await adminFails('release-clue', {}, 409);
  assert.equal((await team('option', 0, { index: 0 })).status, 409);
  await teamOk('answer', 0, { text: 'FORGOT' });
  await admin('judge', { seat: 0, correct: false });
  await adminFails('reveal', {}, 409);

  mark = streamA.mark();
  await admin('release-clue');
  const clueView = await streamA.waitFor((e) => e.event === 'state' && e.data.question && e.data.question.referenceClue, 3000, mark);
  assert.equal(clueView.data.question.referenceClue, 'Matthew 6:14');
  assert.equal(clueView.data.question.letters, 'G V E R O F I');
  assert.equal(clueView.data.question.stage, 'clue');
  await teamOk('answer', 0, { text: 'FORGIVE' });
  await admin('judge', { seat: 0, correct: true });
  assert.deepEqual(quiz.state.results.r2q1, { bySeat: { 0: { points: 5, stage: 'clue', faithCard: false } } });

  await admin('reveal');

  // r2q2 (B), r2q3 (C), r2q4 (D): word at the jumbled letters for 10.
  for (const [seat, text] of [[1, 'DISCIPLE'], [2, 'HARVEST'], [3, 'TALENTS']]) {
    await admin('next-question');
    await teamOk('answer', seat, { text });
    await admin('judge', { seat, correct: true });

    await admin('reveal');
  }

  // r2q5 (Team A, saying): solved directly.
  await admin('next-question');
  assert.equal(quiz.state.current.kind, 'saying');
  assert.equal((await team('option', 0, { index: 0 })).status, 409);
  assert.equal((await team('buzz', 0)).status, 409);
  await teamOk('answer', 0, { text: 'You are the light of the world.' });
  await admin('judge', { seat: 0, correct: true });

  await admin('reveal');

  // r2q6 (Team B, saying): missed at the only step.
  await admin('next-question');
  await teamOk('answer', 1, { text: 'You are the salt' });
  await admin('judge', { seat: 1, correct: false });
  await adminFails('release-clue', {}, 409);

  await admin('reveal');
  assert.equal(quiz.state.results.r2q6, undefined);

  // r2q7 (C), r2q8 (D): sayings solved for 10.
  for (const [seat, text] of [
    [2, 'In everything do to others as you would have them do to you.'],
    [3, 'For where two or three are gathered in my name, I am there among them.'],
  ]) {
    await admin('next-question');
    await teamOk('answer', seat, { text });
    await admin('judge', { seat, correct: true });
    await admin('reveal');
  }
  const summary2Mark = adminStream.mark();
  await admin('next-question');
  assert.equal(quiz.state.phase, 'round-summary');
  assert.deepEqual(quiz.state.bonuses.unscramble, { 0: 10, 2: 10, 3: 10 });
  const summary2 = await waitForState(adminStream, (v) => v.phase === 'round-summary', { since: summary2Mark });
  assert.deepEqual(summary2.standings.map((row) => [row.label, row.total, row.roundPoints, row.bonus, row.rank]), [
    ['D', 60, 30, 10, 1],
    ['A', 50, 25, 10, 2],
    ['B', 50, 10, 0, 2],
    ['C', 40, 30, 10, 4],
  ]);

  // ---------- Round III: Fastest Finger First ----------
  await admin('next-round');
  assert.equal(quiz.state.phase, 'round-intro');
  assert.equal(quiz.state.roundIndex, 2);

  // r3q1: the buzzers open; every team gets the buzz prompt but not the quote.
  mark = streamA.mark();
  await admin('begin-question');
  assert.equal(quiz.state.current.stage, 'buzzing');
  const buzzViewA = await streamA.waitFor((e) => e.event === 'state' && e.data.buzz && e.data.phase === 'question', 3000, mark);
  assert.equal(buzzViewA.data.buzz.open, true);
  assert.equal(buzzViewA.data.buzz.timedOut, false);
  assert.equal(buzzViewA.data.buzz.timer.durationSec, 20);
  assert.equal(buzzViewA.data.question, undefined);
  assert.doesNotMatch(buzzViewA.raw, /Blessed are the poor in spirit/);
  assert.doesNotMatch(buzzViewA.raw, /Matthew 5:3/);

  // Typing is not possible before a buzz; the admin cannot judge without a team.
  assert.equal((await team('answer', 0, { text: 'Matthew 5:3' })).status, 409);
  await adminFails('judge', { seat: 0, correct: true }, 409);

  // Team B buzzes first and locks out everyone else.
  mark = streamB.mark();
  await teamOk('buzz', 1);
  const lateBuzz = await team('buzz', 3);
  assert.equal(lateBuzz.status, 409);
  assert.match(lateBuzz.json.error, /buzzers are not open/);
  await adminFails('pick-team', { seat: 0 }, 409);
  const buzzedView = await waitForState(streamB, (v) => v.question && v.question.kind === 'reference', { since: mark });
  assert.equal(buzzedView.question.quote, undefined); // the verse is heard, not shown, until the reveal
  assert.doesNotMatch(JSON.stringify(buzzedView.question), /Blessed are the poor in spirit/);
  assert.doesNotMatch(JSON.stringify(buzzedView.question), /Matthew 5:3/);
  await admin('judge', { seat: 1, correct: true });
  assert.deepEqual(quiz.state.results.r3q1, { bySeat: { 1: { points: 10, stage: 'answering', faithCard: false } } });
  await admin('reveal');
  const reveal3 = await streamB.waitFor((e) => e.event === 'state' && e.data.reveal && e.data.reveal.kind === 'reference');
  assert.match(reveal3.data.reveal.quote, /^Blessed are the poor in spirit/);

  // r3q2: nobody buzzes — the answer is revealed with no points.
  await admin('next-question');
  await admin('reveal');
  assert.equal(quiz.state.results.r3q2, undefined);

  // r3q3: the Quizmaster picks Team C, who type the reference, then it is judged correct.
  await admin('next-question');
  await admin('pick-team', { seat: 2 });
  await teamOk('answer', 2, { text: 'Matthew 5:44' });
  await admin('judge', { seat: 2, correct: true });
  await admin('reveal');

  // r3q4: Team D buzzes and gives a wrong reference.
  await admin('next-question');
  await teamOk('buzz', 3);
  await admin('judge', { seat: 3, correct: false });
  assert.equal(quiz.state.results.r3q4, undefined);
  await admin('reveal');

  // r3q5-r3q8: Team A sweeps the last four.
  for (let i = 0; i < 4; i++) {
    await admin('next-question');
    await teamOk('buzz', 0);
    await admin('judge', { seat: 0, correct: true });
    await admin('reveal');
  }
  const summary3Mark = adminStream.mark();
  await admin('next-question');
  assert.equal(quiz.state.phase, 'round-summary');
  assert.equal(quiz.state.bonuses['fastest-finger'], undefined);
  const summary3 = await waitForState(adminStream, (v) => v.phase === 'round-summary', { since: summary3Mark });
  assert.deepEqual(summary3.teams.map((tm) => tm.total), [90, 60, 50, 60]);
  assert.deepEqual(summary3.standings.map((row) => [row.label, row.roundPoints, row.bonus]), [
    ['A', 40, 0],
    ['B', 10, 0],
    ['D', 0, 0],
    ['C', 10, 0],
  ]);

  // ---------- Round IV: Visual Round ----------
  await admin('next-round');
  assert.equal(quiz.state.phase, 'round-intro');
  assert.equal(quiz.state.roundIndex, 3);

  // r4q1 (Team A, miracle 1): solved at the open picture for 10.
  mark = streamA.mark();
  await admin('begin-question');
  const openView = await streamA.waitFor(
    (e) => e.event === 'state' && e.data.question && e.data.question.kind === 'visual' && e.data.question.stage === 'open',
    3000,
    mark
  );
  assert.equal(openView.data.question.image, '/images/visual-1.jpg');
  assert.match(openView.data.question.prompt, /^Which miracle of Jesus/);
  assert.equal(openView.data.question.hint, undefined);
  assert.equal(openView.data.question.options, undefined);
  assert.doesNotMatch(openView.raw, /The disciples were terrified/);
  assert.doesNotMatch(openView.raw, /Jesus walks on the water/);
  await teamOk('answer', 0, { text: 'Jesus calms the storm' });
  await admin('judge', { seat: 0, correct: true });
  assert.deepEqual(quiz.state.results.r4q1, { bySeat: { 0: { points: 10, stage: 'open', faithCard: false } } });

  await admin('reveal');
  const reveal4 = await streamA.waitFor((e) => e.event === 'state' && e.data.reveal && e.data.reveal.answer === 'Jesus calms the storm');
  assert.equal(reveal4.data.reveal.correctIndex, 0);
  assert.deepEqual(reveal4.data.reveal.options, [
    'Jesus calms the storm',
    'Jesus walks on the water',
    'The feeding of the five thousand',
    "The coin in the fish's mouth",
  ]);
  assert.deepEqual(reveal4.data.reveal.ownResult, { points: 10, stage: 'open', faithCard: false });

  // r4q2 (Team B, miracle 2): open missed → hint missed → options; right option for 2.
  await admin('next-question');
  await admin('no-answer', { seat: 1 });
  await adminFails('show-options', {}, 409);

  mark = streamB.mark();
  await admin('show-hint');
  const hintView = await streamB.waitFor((e) => e.event === 'state' && e.data.question && e.data.question.hint, 3000, mark);
  assert.match(hintView.data.question.hint, /five loaves and two fish/);
  assert.equal(hintView.data.question.options, undefined);
  await teamOk('answer', 1, { text: 'The stilling of the storm' });
  await admin('judge', { seat: 1, correct: false });
  await adminFails('reveal', {}, 409);

  mark = streamB.mark();
  await admin('show-options');
  const optionsView = await streamB.waitFor((e) => e.event === 'state' && e.data.question && e.data.question.options, 3000, mark);
  assert.equal(optionsView.data.question.options.length, 4);
  assert.equal(optionsView.data.question.hint, hintView.data.question.hint);
  assert.doesNotMatch(optionsView.raw, /correctIndex/);

  const badOption = await team('option', 1, { index: 9 });
  assert.equal(badOption.status, 400);
  assert.match(badOption.json.error, /Choose one of the four options/);
  mark = streamB.mark();
  await teamOk('option', 1, { index: 2 });
  assert.deepEqual(quiz.state.results.r4q2, { bySeat: { 1: { points: 2, stage: 'options', faithCard: false } } });
  assert.deepEqual(savedNow().results.r4q2, { bySeat: { 1: { points: 2, stage: 'options', faithCard: false } } });
  const pickedView = await streamB.waitFor((e) => e.event === 'state' && e.data.question && e.data.question.status === 'locked', 3000, mark);
  assert.equal(pickedView.data.question.options.length, 4);
  assert.doesNotMatch(pickedView.raw, /correctIndex/);
  const secondPick = await team('option', 1, { index: 1 });
  assert.equal(secondPick.status, 409);
  assert.match(secondPick.json.error, /already been chosen/);

  await admin('reveal');
  const revealB4 = await streamB.waitFor((e) => e.event === 'state' && e.data.reveal && e.data.reveal.answer === 'The feeding of the five thousand');
  assert.equal(revealB4.data.reveal.correctIndex, 2);
  assert.deepEqual(revealB4.data.reveal.ownResult, { points: 2, stage: 'options', faithCard: false });

  // r4q3 (Team C, miracle 3): all the way to the options, then a wrong pick for 0.
  await admin('next-question');
  await admin('no-answer', { seat: 2 });

  await admin('show-hint');
  await admin('no-answer', { seat: 2 });

  await admin('show-options');
  await teamOk('option', 2, { index: 0 });
  assert.equal(quiz.state.results.r4q3, undefined);

  await admin('reveal');

  // r4q4 (Team D, miracle 4): solved from the hint for 5.
  await admin('next-question');
  await admin('no-answer', { seat: 3 });

  await admin('show-hint');
  await teamOk('answer', 3, { text: 'The empty tomb' });
  await admin('judge', { seat: 3, correct: true });
  assert.deepEqual(quiz.state.results.r4q4, { bySeat: { 3: { points: 5, stage: 'hint', faithCard: false } } });

  await admin('reveal');

  // r4q5 (Team A, parable 5): solved at the open picture for 10.
  await admin('next-question');
  await teamOk('answer', 0, { text: 'The parable of the sower' });
  await admin('judge', { seat: 0, correct: true });

  await admin('reveal');

  // r4q6 (Team B, parable 6): right option for 2.
  await admin('next-question');
  await admin('no-answer', { seat: 1 });

  await admin('show-hint');
  await admin('no-answer', { seat: 1 });

  await admin('show-options');
  await teamOk('option', 1, { index: 0 });
  assert.deepEqual(quiz.state.results.r4q6, { bySeat: { 1: { points: 2, stage: 'options', faithCard: false } } });

  await admin('reveal');

  // r4q7 (Team C, parable 7): solved at the open picture for 10.
  await admin('next-question');
  await teamOk('answer', 2, { text: 'The parable of the lost sheep' });
  await admin('judge', { seat: 2, correct: true });

  await admin('reveal');

  // r4q8 (Team D, parable 8): right option for 2.
  await admin('next-question');
  await admin('no-answer', { seat: 3 });

  await admin('show-hint');
  await admin('no-answer', { seat: 3 });

  await admin('show-options');
  await teamOk('option', 3, { index: 1 });
  assert.deepEqual(quiz.state.results.r4q8, { bySeat: { 3: { points: 2, stage: 'options', faithCard: false } } });

  await admin('reveal');

  const summary4Mark = adminStream.mark();
  await admin('next-question');
  assert.equal(quiz.state.phase, 'round-summary');
  assert.deepEqual(savedNow().bonuses.visual, { 0: 10, 1: 10, 3: 10 });
  const summary4 = await waitForState(adminStream, (v) => v.phase === 'round-summary', { since: summary4Mark });
  assert.deepEqual(summary4.standings.map((row) => [row.label, row.total, row.roundPoints, row.bonus, row.rank]), [
    ['A', 120, 30, 10, 1],
    ['D', 77, 17, 10, 2],
    ['B', 74, 14, 10, 3],
    ['C', 60, 10, 0, 4],
  ]);

  // ---------- Round V: Rapid Fire ----------
  await admin('next-round');
  assert.equal(quiz.state.phase, 'rapid-fire');

  // The score pad: quick taps, custom points, undo, and typo guards.
  await admin('rapid/points', { seat: 1, delta: 10 });
  assert.equal(quiz.state.teams[1].rapidPoints, 10);
  await admin('rapid/undo');
  assert.equal(quiz.state.teams[1].rapidPoints, 0);
  await admin('rapid/points', { seat: 1, delta: 1 });
  await admin('rapid/points', { seat: 1, delta: -1 });
  assert.equal(quiz.state.teams[1].rapidPoints, 0);
  await admin('rapid/points', { seat: 1, delta: -1 }); // no floor: below zero is the Quizmaster's call
  assert.equal(quiz.state.teams[1].rapidPoints, -1);
  await admin('rapid/points', { seat: 1, delta: 5 }); // custom reward
  assert.equal(quiz.state.teams[1].rapidPoints, 4);
  await adminFails('rapid/points', { seat: 1, delta: 0 }, 400);
  await adminFails('rapid/points', { seat: 1, delta: '5' }, 400);
  await admin('rapid/undo');
  await admin('rapid/undo');
  await admin('rapid/undo');
  await admin('rapid/undo');
  assert.equal(quiz.state.teams[1].rapidPoints, 0);
  await adminFails('rapid/undo', {}, 409);
  assert.equal(quiz.state.rapidLog.length, 0);

  // Lift Team D from 77 to 120 so Teams A and D tie for first place.
  for (let i = 0; i < 4; i++) await admin('rapid/points', { seat: 3, delta: 10 });
  for (let i = 0; i < 3; i++) await admin('rapid/points', { seat: 3, delta: 1 });
  assert.deepEqual(quiz.state.teams.map((tm) => tm.rapidPoints), [0, 0, 0, 43]);

  mark = streamA.mark();
  await admin('finish-round');
  assert.equal(quiz.state.phase, 'final');
  const finalView = await waitForState(streamA, (v) => v.phase === 'final', { since: mark });
  assert.equal(finalView.winner, null);
  assert.deepEqual(finalView.tiedForFirst, ['A', 'D']);
  assert.deepEqual(finalView.leaderboard.map((row) => [row.label, row.total, row.rapidPoints, row.rank]), [
    ['A', 120, 0, 1],
    ['D', 120, 43, 1],
    ['B', 74, 0, 3],
    ['C', 60, 0, 4],
  ]);

  // ---------- Tie-break ----------
  await admin('tiebreak/start');
  assert.equal(quiz.state.phase, 'tiebreak');
  assert.deepEqual(quiz.state.tiebreak.teams, [0, 3]);
  await adminFails('tiebreak/award', { seat: 1, correct: true }, 409);
  await adminFails('tiebreak/award', { seat: 0, correct: 'yes' }, 400);

  // Cancel returns to the tied final without a winner; it can be started again.
  await admin('tiebreak/cancel');
  assert.equal(quiz.state.phase, 'final');
  assert.equal(quiz.state.tiebreak, null);
  assert.equal(quiz.state.winner, null);
  await admin('tiebreak/start');

  // Cycle 1: both correct → still tied → cycle 2 begins.
  await admin('tiebreak/award', { seat: 0, correct: true });
  assert.equal(quiz.state.tiebreak.index, 1);
  await admin('tiebreak/award', { seat: 3, correct: true });
  assert.equal(quiz.state.phase, 'tiebreak');
  assert.equal(quiz.state.tiebreak.cycle, 2);
  assert.equal(quiz.state.tiebreak.index, 0);

  // Undo steps back over Team D's point, then Team D misses: Team A wins.
  await admin('tiebreak/undo');
  assert.deepEqual(quiz.state.tiebreak.points, { 0: 10, 3: 0 });
  assert.equal(quiz.state.tiebreak.index, 1);
  assert.equal(quiz.state.tiebreak.cycle, 1);
  mark = streamA.mark();
  await admin('tiebreak/award', { seat: 3, correct: false });
  assert.equal(quiz.state.phase, 'final');
  assert.equal(quiz.state.winner, 0);
  const winnerView = await waitForState(streamA, (v) => v.phase === 'final' && v.winner, { since: mark });
  assert.deepEqual(winnerView.winner, { seat: 0, label: 'A', name: 'Team A' });
  assert.deepEqual(winnerView.tiedForFirst, []);
  assert.deepEqual(winnerView.leaderboard.map((row) => [row.label, row.total, row.tiebreakPoints, row.rank]), [
    ['A', 130, 10, 1],
    ['D', 120, 0, 2],
    ['B', 74, 0, 3],
    ['C', 60, 0, 4],
  ]);
  await adminFails('tiebreak/start', {}, 409);

  // The saved file matches the live state.
  const finalSaved = savedNow();
  assert.equal(finalSaved.phase, 'final');
  assert.equal(finalSaved.winner, 0);
  assert.deepEqual(finalSaved.results.r1q2, { bySeat: { 1: { points: 20, stage: 'clue1', faithCard: true } } });
  assert.deepEqual(finalSaved.results.r4q2, { bySeat: { 1: { points: 2, stage: 'options', faithCard: false } } });
  assert.deepEqual(finalSaved.bonuses, {
    pehchaan: { 0: 10, 1: 10, 3: 10 },
    unscramble: { 0: 10, 2: 10, 3: 10 },
    visual: { 0: 10, 1: 10, 3: 10 },
  });
  assert.equal(finalSaved.rapidLog.length, 7);
  assert.deepEqual(finalSaved.tiebreak.log.map((entry) => [entry.seat, entry.correct]), [[0, true], [3, false]]);

  // ---------- Restart: the saved game comes back exactly as it was ----------
  streamA.close();
  streamB.close();
  adminStream.close();
  await quiz.stop();
  const second = await startQuiz(t, site);
  assert.equal(second.quiz.state.phase, 'final');
  assert.equal(second.quiz.state.winner, 0);
  assert.deepEqual(second.quiz.state.results.r1q2, { bySeat: { 1: { points: 20, stage: 'clue1', faithCard: true } } });
  const resumed = await second.api('/api/session', { method: 'POST', body: { seat: 0, token: tokens[0] } });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.view.phase, 'final');
  assert.deepEqual(resumed.json.view.winner, { seat: 0, label: 'A', name: 'Team A' });
  const adminStream2 = await subscribe(second.base, '/api/events?role=admin');
  const resumedAdmin = await waitForState(adminStream2, (v) => v.role === 'admin');
  assert.equal(resumedAdmin.winner, 0);
  assert.equal(resumedAdmin.teams[0].total, 130);
  assert.deepEqual(resumedAdmin.teams.map((tm) => tm.online), [false, false, false, false]);
  adminStream2.close();
});

test('timers over HTTP: default seconds, extend, cancel, expiry, undo and restart', async (t) => {
  const site = makeSite(t);
  const first = await startQuiz(t, site);
  const { quiz, base, api } = first;
  const savedNow = () => JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    assert.equal(res.status, 200);
    tokens.push(res.json.token);
  }
  await api('/api/admin/start-round', { method: 'POST', body: {} });
  await api('/api/admin/begin-question', { method: 'POST', body: {} });

  // The countdown auto-starts when the question opens (Round I clue 1 = 60 s),
  // so every team screen shows it without a manual start.
  assert.ok(quiz.state.current.timer);
  assert.equal(quiz.state.current.timer.durationSec, 60);

  assert.equal((await api('/api/admin/timer/start', { method: 'POST', body: { seconds: 3 } })).status, 400);
  assert.equal((await api('/api/admin/timer/start', { method: 'POST', body: { seconds: 301 } })).status, 400);
  assert.equal((await api('/api/admin/timer/start', { method: 'POST', body: { seconds: 30.5 } })).status, 400);
  // Cancel the auto countdown; with no timer running, extend and cancel are refused.
  assert.equal((await api('/api/admin/timer/cancel', { method: 'POST', body: {} })).status, 200);
  assert.equal((await api('/api/admin/timer/extend', { method: 'POST', body: {} })).status, 409);
  assert.equal((await api('/api/admin/timer/cancel', { method: 'POST', body: {} })).status, 409);

  const adminStream = await subscribe(base, '/api/events?role=admin');
  await waitForState(adminStream, (v) => v.role === 'admin');

  // Default seconds come from the round file (Round I clue 1 = 60 s).
  assert.equal((await api('/api/admin/timer/start', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.current.timer.durationSec, 60);
  const timerEvent = await waitForState(adminStream, (v) => v.current && v.current.timer);
  assert.equal(timerEvent.current.timer.durationSec, 60);
  assert.ok(timerEvent.current.timer.remainingMs > 55000 && timerEvent.current.timer.remainingMs <= 60000);
  assert.equal(timerEvent.current.defaultSeconds, 60);

  // The watching teams see the same countdown on the shared question.
  const sessionA = await api('/api/session', { method: 'POST', body: { seat: 0, token: tokens[0] } });
  assert.equal(sessionA.json.view.question.timer.durationSec, 60);
  assert.ok(sessionA.json.view.question.timer.remainingMs > 0);
  const sessionB = await api('/api/session', { method: 'POST', body: { seat: 1, token: tokens[1] } });
  assert.equal(sessionB.json.view.question.timer.durationSec, 60);
  assert.equal(sessionB.json.view.question.watching, true);
  assert.equal(sessionB.json.view.question.canSubmit, false);
  assert.equal(sessionB.json.view.turn.team, 'A');

  // Extend (+15 s) and cancel.
  assert.equal((await api('/api/admin/timer/extend', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.current.timer.durationSec, 75);
  assert.equal(savedNow().current.timer.durationSec, 75);
  assert.equal((await api('/api/admin/timer/cancel', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.current.timer, null);
  assert.equal(savedNow().current.timer, null);

  // expireNow(): a past-due timer closes the answer box without a Wrong verdict.
  await api('/api/admin/timer/start', { method: 'POST', body: { seconds: 5 } });
  assert.equal(quiz.expireNow(), false);
  assert.equal(quiz.state.current.status, 'answering');
  quiz.state.current.timer.endsAt = Date.now() - 1;
  const mark = adminStream.mark();
  assert.equal(quiz.expireNow(), true);
  assert.equal(quiz.state.current.status, 'answering');
  assert.equal(quiz.state.current.timedOut, true);
  assert.equal(quiz.state.current.stage, 'clue1');
  assert.equal(quiz.state.current.timer, null);
  assert.equal(savedNow().current.timedOut, true);
  const timedOutEvent = await waitForState(adminStream, (v) => v.current && v.current.timedOut === true, { since: mark });
  assert.equal(timedOutEvent.current.questionId, 'r1q1');
  assert.equal(quiz.expireNow(), false);

  // The box is closed to typing, but a spoken answer can still be marked Correct.
  assert.equal((await api('/api/team/answer', { method: 'POST', body: { seat: 0, token: tokens[0], text: 'Caesarea Philippi' } })).status, 409);
  assert.equal((await api('/api/admin/reveal', { method: 'POST', body: {} })).status, 409);
  assert.equal((await api('/api/admin/judge', { method: 'POST', body: { seat: 0, correct: true } })).status, 200);
  assert.deepEqual(quiz.state.results.r1q1, { bySeat: { 0: { points: 10, stage: 'clue1', faithCard: false } } });

  // Undo puts the closed box back exactly as it was: time out, no verdict.
  assert.equal((await api('/api/admin/undo', { method: 'POST', body: { seat: 0 } })).status, 200);
  assert.equal(quiz.state.current.status, 'answering');
  assert.equal(quiz.state.current.timedOut, true);
  assert.equal(quiz.state.results.r1q1, undefined);

  // Restart with a past-due timer: it expires immediately at startup.
  await api('/api/admin/timer/start', { method: 'POST', body: { seconds: 5 } });
  adminStream.close();
  await quiz.stop();
  const file = JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  assert.equal(file.current.timer.durationSec, 5);
  file.current.timer.endsAt = Date.now() - 1000;
  fs.writeFileSync(site.dataFile, JSON.stringify(file, null, 2), 'utf8');

  const second = await startQuiz(t, site);
  assert.equal(second.quiz.state.current.status, 'answering');
  assert.equal(second.quiz.state.current.timedOut, true);
  assert.equal(second.quiz.state.current.timer, null);
  const savedAfterRestart = JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  assert.equal(savedAfterRestart.current.timedOut, true);
  assert.ok(savedAfterRestart.current.undo[0].length >= 1);
  const resumed = await second.api('/api/session', { method: 'POST', body: { seat: 0, token: tokens[0] } });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.view.question.status, 'answering');
  assert.equal(resumed.json.view.question.timedOut, true);
  assert.equal(resumed.json.view.question.timer, null);
  assert.equal(resumed.json.view.question.canSubmit, false);

  // Undo, then restart with a timer that still has a moment to run: it is re-armed.
  assert.equal((await second.api('/api/admin/undo', { method: 'POST', body: { seat: 0 } })).status, 200);
  assert.equal(second.quiz.state.current.timedOut, false);
  assert.equal((await second.api('/api/admin/timer/start', { method: 'POST', body: { seconds: 5 } })).status, 200);
  await second.quiz.stop();
  const file2 = JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  file2.current.timer.endsAt = Date.now() + 2000;
  fs.writeFileSync(site.dataFile, JSON.stringify(file2, null, 2), 'utf8');

  const third = await startQuiz(t, site);
  assert.equal(third.quiz.state.current.status, 'answering');
  assert.ok(third.quiz.state.current.timer);
  const deadline = Date.now() + 4000;
  while (!third.quiz.state.current.timedOut && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(third.quiz.state.current.timedOut, true);
  assert.equal(third.quiz.state.current.status, 'answering'); // never an automatic Wrong verdict
  assert.equal(third.quiz.state.current.timer, null);
  const savedAfterRearm = JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  assert.equal(savedAfterRearm.current.timedOut, true);
});

test('round countdown adjustment over HTTP: before the round only, values validated, teams see it', async (t) => {
  const site = makeSite(t);
  const { quiz, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  assert.equal((await api('/api/admin/start-round', { method: 'POST', body: {} })).status, 200);

  assert.equal((await api('/api/admin/round-timer', { method: 'POST', body: { seconds: { clue1: 4 } } })).status, 400);
  assert.equal((await api('/api/admin/round-timer', { method: 'POST', body: { seconds: { clue1: 301 } } })).status, 400);
  assert.equal((await api('/api/admin/round-timer', { method: 'POST', body: { seconds: { nope: 30 } } })).status, 400);
  assert.equal((await api('/api/admin/round-timer', { method: 'POST', body: { enabled: 'yes' } })).status, 400);
  assert.equal((await api('/api/admin/round-timer', { method: 'POST', body: { enabled: true, seconds: { clue1: 120, clue2: 45 } } })).status, 200);

  await api('/api/admin/begin-question', { method: 'POST', body: {} });
  assert.equal(quiz.state.current.timer.durationSec, 120);
  const sessionA = await api('/api/session', { method: 'POST', body: { seat: 0, token: tokens[0] } });
  assert.equal(sessionA.json.view.question.timer.durationSec, 120);
  // Once the round is running the countdown settings are locked.
  assert.equal((await api('/api/admin/round-timer', { method: 'POST', body: { seconds: { clue1: 60 } } })).status, 409);

  // Reset, then switch the automatic countdown off: questions open without a timer.
  assert.equal((await api('/api/admin/reset', { method: 'POST', body: {} })).status, 200);
  for (let seat = 0; seat < 4; seat++) {
    await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
  }
  await api('/api/admin/start-round', { method: 'POST', body: {} });
  assert.equal((await api('/api/admin/round-timer', { method: 'POST', body: { enabled: false } })).status, 200);
  await api('/api/admin/begin-question', { method: 'POST', body: {} });
  assert.equal(quiz.state.current.timer, null);
  // The manual timer button still works with the round default.
  assert.equal((await api('/api/admin/timer/start', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.current.timer.durationSec, 60);
});

test('exit routes over HTTP: end-round jumps to the summary, end-quiz jumps to the final board', async (t) => {
  const site = makeSite(t);
  const { quiz, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  await api('/api/admin/start-round', { method: 'POST', body: {} });
  await api('/api/admin/begin-question', { method: 'POST', body: {} });
  assert.equal((await api('/api/admin/end-round', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.phase, 'round-summary');
  assert.equal((await api('/api/admin/end-round', { method: 'POST', body: {} })).status, 409);
  const summarySession = await api('/api/session', { method: 'POST', body: { seat: 0, token: tokens[0] } });
  assert.equal(summarySession.json.view.phase, 'round-summary');

  await api('/api/admin/next-round', { method: 'POST', body: {} });
  assert.equal(quiz.state.phase, 'round-intro');
  assert.equal((await api('/api/admin/end-quiz', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.phase, 'final');
  assert.equal(quiz.state.current, null);
  assert.equal((await api('/api/admin/end-quiz', { method: 'POST', body: {} })).status, 409);
  const finalSession = await api('/api/session', { method: 'POST', body: { seat: 1, token: tokens[1] } });
  assert.equal(finalSession.json.view.phase, 'final');
});

test('laptop replacement over HTTP: old laptop kicked, new laptop taps to continue, everything kept', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  const adminStream = await subscribe(base, '/api/events?role=admin');
  await waitForState(adminStream, (v) => v.role === 'admin');
  await api('/api/admin/start-round', { method: 'POST', body: {} });
  await api('/api/admin/begin-question', { method: 'POST', body: {} });
  assert.equal((await api('/api/team/answer', { method: 'POST', body: { seat: 0, token: tokens[0], text: 'Caesarea Philippi' } })).status, 200);
  assert.equal((await api('/api/admin/judge', { method: 'POST', body: { seat: 0, correct: true } })).status, 200);

  const streamA = await subscribe(base, `/api/events?role=team&seat=0&token=${tokens[0]}`);
  await waitForState(streamA, (v) => v.role === 'team');

  assert.equal((await api('/api/admin/replace-laptop', { method: 'POST', body: { seat: 0 } })).status, 200);
  const kicked = await streamA.waitFor((e) => e.event === 'released');
  assert.deepEqual(kicked.data, { reason: 'replaced' });
  await streamA.waitForClose();
  assert.equal((await api('/api/session', { method: 'POST', body: { seat: 0, token: tokens[0] } })).status, 401);
  await waitForState(adminStream, (v) => v.teams[0].awaitingLaptop === true && v.teams[0].joined === true);

  const pub = await api('/api/public');
  assert.equal(pub.json.seats[0].awaiting, true);
  assert.equal(pub.json.seats[0].joined, true);
  assert.equal(pub.json.seats[0].name, 'Team A');

  const rejoin = await api('/api/rejoin', { method: 'POST', body: { seat: 0 } });
  assert.equal(rejoin.status, 200, rejoin.text);
  assert.equal(rejoin.json.seat, 0);
  assert.notEqual(rejoin.json.token, tokens[0]);
  assert.equal(rejoin.json.view.team.name, 'Team A');
  assert.equal(rejoin.json.view.team.total, 10);
  assert.equal((await api('/api/rejoin', { method: 'POST', body: { seat: 0 } })).status, 409);

  const session = await api('/api/session', { method: 'POST', body: { seat: 0, token: rejoin.json.token } });
  assert.equal(session.status, 200);
  assert.equal(session.json.view.team.total, 10);
  const streamA2 = await subscribe(base, `/api/events?role=team&seat=0&token=${rejoin.json.token}`);
  await waitForState(streamA2, (v) => v.role === 'team');
  streamA2.close();
  await waitForState(adminStream, (v) => v.teams[0].awaitingLaptop === false);

  // A seat nobody joined cannot be swapped.
  assert.equal((await api('/api/admin/reset', { method: 'POST', body: {} })).status, 200);
  assert.equal((await api('/api/admin/replace-laptop', { method: 'POST', body: { seat: 3 } })).status, 409);
  adminStream.close();
});

test('undo-last over HTTP: works after reveal and Next question, pauses restored timers, survives restart', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  const adminStream = await subscribe(base, '/api/events?role=admin');
  await waitForState(adminStream, (v) => v.role === 'admin');
  await api('/api/admin/start-round', { method: 'POST', body: {} });
  await api('/api/admin/begin-question', { method: 'POST', body: {} });
  assert.equal((await api('/api/admin/judge', { method: 'POST', body: { seat: 0, correct: true } })).status, 200);

  // Undo a spoken verdict while the question is still open: the countdown was
  // running when the Quizmaster judged, so it must come back paused, with no
  // live deadline. (A typed answer would already have stopped the clock.)
  let undo = await api('/api/admin/undo-last', { method: 'POST', body: {} });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.json.undone, 'judge');
  assert.equal(quiz.state.current.status, 'answering');
  assert.equal(quiz.state.current.timer.paused, true);
  const av = await waitForState(adminStream, (v) => v.current && v.current.timer && v.current.timer.paused === true);
  assert.equal(av.current.timer.endsAt, null);
  assert.equal(av.canUndoLast, true);

  // Undo never signs out laptops.
  for (let seat = 0; seat < 4; seat++) {
    assert.equal((await api('/api/session', { method: 'POST', body: { seat, token: tokens[seat] } })).status, 200);
  }
  assert.equal((await api('/api/admin/timer/resume', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.current.timer.paused, undefined);
  assert.ok(quiz.state.current.timer.endsAt > Date.now());

  // Play the question out, then undo Next question and the reveal itself.
  assert.equal((await api('/api/admin/judge', { method: 'POST', body: { seat: 0, correct: true } })).status, 200);
  assert.equal((await api('/api/admin/reveal', { method: 'POST', body: {} })).status, 200);
  assert.equal((await api('/api/admin/next-question', { method: 'POST', body: {} })).status, 200);
  assert.equal(quiz.state.current.questionId, 'r1q2');

  undo = await api('/api/admin/undo-last', { method: 'POST', body: {} });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.json.undone, 'next-question');
  assert.equal(quiz.state.current.questionId, 'r1q1');
  assert.equal(quiz.state.phase, 'revealed');

  undo = await api('/api/admin/undo-last', { method: 'POST', body: {} });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.json.undone, 'reveal');
  assert.equal(quiz.state.phase, 'question');
  assert.equal(quiz.state.current.status, 'correct');

  // The undo trail is in the save file and survives a restart.
  const saved = JSON.parse(fs.readFileSync(site.dataFile, 'utf8'));
  assert.ok(Array.isArray(saved.history));
  assert.ok(saved.history.length > 0 && saved.history.length <= 20);
  await quiz.stop();
  const second = await startQuiz(t, site);
  const undo2 = await second.api('/api/admin/undo-last', { method: 'POST', body: {} });
  assert.equal(undo2.status, 200, undo2.text);
  assert.equal((await second.api('/api/admin/reset', { method: 'POST', body: {} })).status, 200);
  assert.equal((await second.api('/api/admin/undo-last', { method: 'POST', body: {} })).status, 409);
  adminStream.close();
});

test('typed answer stops the countdown over HTTP; undoing the verdict leaves it stopped', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  const adminStream = await subscribe(base, '/api/events?role=admin');
  await waitForState(adminStream, (v) => v.role === 'admin');
  await api('/api/admin/start-round', { method: 'POST', body: {} });
  await api('/api/admin/begin-question', { method: 'POST', body: {} });
  const running = await waitForState(adminStream, (v) => v.current && v.current.timer && !v.current.timer.paused);
  assert.ok(running.current.timer.endsAt > Date.now(), 'countdown running before the answer');

  assert.equal((await api('/api/team/answer', { method: 'POST', body: { seat: 0, token: tokens[0], text: 'Caesarea Philippi' } })).status, 200);
  assert.equal(quiz.state.current.status, 'pending');
  assert.equal(quiz.state.current.timer, null, 'the typed answer stopped the clock');
  const stopped = await waitForState(adminStream, (v) => v.current && v.current.status === 'pending');
  assert.equal(stopped.current.timer, null, 'console sees the clock stopped');

  assert.equal((await api('/api/admin/judge', { method: 'POST', body: { seat: 0, correct: true } })).status, 200);
  const undo = await api('/api/admin/undo-last', { method: 'POST', body: {} });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.json.undone, 'judge');
  assert.equal(quiz.state.current.status, 'pending');
  assert.equal(quiz.state.current.timer, null, 'no clock to restore: the answer had stopped it');
  adminStream.close();
});

test('correct-score over HTTP: separate column, included in totals, undoable', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  assert.equal((await api('/api/admin/correct-score', { method: 'POST', body: { seat: 2, delta: 5 } })).status, 200);
  const session = await api('/api/session', { method: 'POST', body: { seat: 2, token: tokens[2] } });
  assert.equal(session.json.view.team.total, 5);
  assert.equal(session.json.view.team.correctionPoints, 5);
  const adminStream = await subscribe(base, '/api/events?role=admin');
  const av = await waitForState(adminStream, (v) => v.role === 'admin' && v.corrections.length === 1);
  assert.equal(av.teams[2].correctionPoints, 5);
  assert.equal((await api('/api/admin/correct-score', { method: 'POST', body: { seat: 2, delta: 0 } })).status, 400);
  assert.equal((await api('/api/admin/correct-score', { method: 'POST', body: { seat: 2, delta: 2.5 } })).status, 400);

  const undo = await api('/api/admin/undo-last', { method: 'POST', body: {} });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.json.undone, 'correct-score');
  const after = await api('/api/session', { method: 'POST', body: { seat: 2, token: tokens[2] } });
  assert.equal(after.json.view.team.total, 0);
  assert.equal(after.json.view.team.correctionPoints, 0);
  assert.equal(quiz.state.corrections.length, 0);
  adminStream.close();
});

test('an old-format save is kept as a backup file and the quiz starts a fresh lobby', async (t) => {
  const site = makeSite(t);
  const backupPath = site.dataFile.replace(/results\.json$/, 'results.backup.json');
  const backup2Path = site.dataFile.replace(/results\.json$/, 'results.backup-2.json');
  const oldSave = {
    schema: 2,
    phase: 'question',
    roundIndex: 0,
    teams: [{ seat: 0, joined: true, name: 'Old Team A', captain: 'Old', token: 'old-token', faithCards: 1, rapidPoints: 0 }],
    results: { r1q1: { bySeat: { 0: { points: 10, stage: 'clue1', faithCard: false } } } },
    current: { questionId: 'r1q1', seats: [{ status: 'pending' }] },
  };
  fs.mkdirSync(path.dirname(site.dataFile), { recursive: true });
  fs.writeFileSync(site.dataFile, JSON.stringify(oldSave), 'utf8');

  const { quiz, api } = await startQuiz(t, site);
  assert.equal(quiz.state.phase, 'lobby');
  assert.equal(quiz.state.teams.every((team) => !team.joined), true);
  assert.deepEqual(quiz.state.results, {});
  assert.deepEqual(JSON.parse(fs.readFileSync(backupPath, 'utf8')), oldSave);
  const pub = await api('/api/public');
  assert.equal(pub.json.phase, 'lobby');
  assert.equal(pub.json.seats.every((s) => !s.joined), true);

  // A second old-format save gets its own numbered backup; the first is never overwritten.
  await quiz.stop();
  fs.writeFileSync(site.dataFile, JSON.stringify({ ...oldSave, schema: 1 }), 'utf8');
  const second = await startQuiz(t, site);
  assert.equal(second.quiz.state.phase, 'lobby');
  assert.equal(JSON.parse(fs.readFileSync(backup2Path, 'utf8')).schema, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(backupPath, 'utf8')), oldSave);
});

test('go-to-round over HTTP: replays just that round, keeps the others, and Undo last step restores it', async (t) => {
  const site = makeSite(t);
  const { quiz, base, api } = await startQuiz(t, site);
  const tokens = [];
  for (let seat = 0; seat < 4; seat++) {
    const res = await api('/api/join', { method: 'POST', body: { seat, teamName: `Team ${'ABCD'[seat]}`, captain: `C${seat}` } });
    tokens.push(res.json.token);
  }
  const adminStream = await subscribe(base, '/api/events?role=admin');
  await waitForState(adminStream, (v) => v.role === 'admin');
  await api('/api/admin/start-round', { method: 'POST', body: {} });

  // Drive the open round to its summary: every owner types an answer and is judged correct.
  async function playCurrentRound() {
    await api('/api/admin/begin-question', { method: 'POST', body: {} });
    while (quiz.state.phase !== 'round-summary') {
      const seat = quiz.state.current.teamId;
      await api('/api/team/answer', { method: 'POST', body: { seat, token: tokens[seat], text: 'answer' } });
      await api('/api/admin/judge', { method: 'POST', body: { seat, correct: true } });
      await api('/api/admin/reveal', { method: 'POST', body: {} });
      await api('/api/admin/next-question', { method: 'POST', body: {} });
    }
  }
  const total = async (seat) => (await api('/api/session', { method: 'POST', body: { seat, token: tokens[seat] } })).json.view.team.total;

  await playCurrentRound(); // Round I summary
  await api('/api/admin/next-round', { method: 'POST', body: {} }); // Round II intro
  await playCurrentRound(); // Round II summary
  assert.equal(await total(0), 60); // Round I 30 + Round II 30
  assert.ok(quiz.state.results.r1q1);
  assert.ok(quiz.state.results.r2q1);
  assert.ok(quiz.state.bonuses.pehchaan);
  assert.ok(quiz.state.bonuses.unscramble);

  const go = await api('/api/admin/go-to-round', { method: 'POST', body: { round: 2 } });
  assert.equal(go.status, 200, go.text);
  assert.equal(quiz.state.phase, 'round-intro');
  assert.equal(quiz.state.roundIndex, 1);
  assert.equal(quiz.state.qIndex, 0);
  assert.equal(quiz.state.current, null);
  assert.equal(quiz.state.results.r2q1, undefined);
  assert.equal(quiz.state.bonuses.unscramble, undefined);
  assert.ok(quiz.state.results.r1q1, 'Round I results kept');
  assert.ok(quiz.state.bonuses.pehchaan, 'Round I bonus kept');
  assert.equal(await total(0), 30); // only Round I remains
  const av = await waitForState(adminStream, (v) => v.phase === 'round-intro' && v.round && v.round.number === 2);
  assert.equal(av.canUndoLast, true);

  // A round outside I-IV is refused.
  assert.equal((await api('/api/admin/go-to-round', { method: 'POST', body: { round: 5 } })).status, 400);
  assert.equal((await api('/api/admin/go-to-round', { method: 'POST', body: { round: 0 } })).status, 400);

  // Undo last step puts the round summary, its points and its bonus back.
  const undo = await api('/api/admin/undo-last', { method: 'POST', body: {} });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.json.undone, 'go-to-round');
  assert.equal(quiz.state.phase, 'round-summary');
  assert.equal(quiz.state.roundIndex, 1);
  assert.ok(quiz.state.results.r2q1);
  assert.ok(quiz.state.bonuses.unscramble);
  assert.equal(await total(0), 60);
  adminStream.close();
});
