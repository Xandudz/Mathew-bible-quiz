'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const engine = require('./lib/quiz-engine.js');
const { createStore } = require('./lib/store.js');

const ROOT = __dirname;
const QUESTION_FILES = [
  'round-1-places.json',
  'round-2-unscramble.json',
  'round-3-fastest-finger.json',
  'round-4-visual.json',
];
const MAX_BODY_BYTES = 16 * 1024;
const HEARTBEAT_MS = 15000;
const PORT_TRIES = 11;
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const ADMIN_ONLY_MESSAGE = 'The Quizmaster console is only available on the Quizmaster laptop.';
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function loadRounds(questionsDir = path.join(ROOT, 'questions')) {
  return QUESTION_FILES.map((file) => JSON.parse(fs.readFileSync(path.join(questionsDir, file), 'utf8')));
}

function isLoopbackRequest(req) {
  const address = (req.socket && req.socket.remoteAddress) || '';
  return LOOPBACK_ADDRESSES.has(address);
}

function privateRank(address) {
  if (address.startsWith('192.168.')) return 0;
  if (address.startsWith('10.')) return 1;
  const match = /^172\.(\d+)\./.exec(address);
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return 2;
  return 3;
}

function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list || []) {
      const family = typeof info.family === 'string' ? info.family : info.family === 4 ? 'IPv4' : 'IPv6';
      if (family === 'IPv4' && !info.internal) found.push(info.address);
    }
  }
  return found.sort((a, b) => privateRank(a) - privateRank(b));
}

function requestError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.isRequestError = true;
  return error;
}

function createQuizServer(options = {}) {
  const dataFile = options.dataFile || path.join(ROOT, 'data', 'results.json');
  const startPort = options.startPort == null ? 3000 : options.startPort;
  const host = options.host || '0.0.0.0';
  const publicDir = path.resolve(options.publicDir || path.join(ROOT, 'public'));
  const imagesDir = path.resolve(options.imagesDir || path.join(ROOT, 'images'));
  const heartbeatMs = options.heartbeatMs == null ? HEARTBEAT_MS : options.heartbeatMs;

  let rounds = options.rounds;
  if (!rounds) {
    try {
      rounds = loadRounds();
    } catch (err) {
      throw new Error(`A question file could not be read: ${err.message}`);
    }
  }
  const problems = engine.validateRounds(rounds, {
    imageExists: (urlPath) => fs.existsSync(path.join(imagesDir, urlPath.replace(/^\/images\//, ''))),
  });
  if (problems.length > 0) {
    const error = new Error(`The question files need fixing:\n${problems.join('\n')}`);
    error.problems = problems;
    throw error;
  }

  const store = createStore(dataFile);
  const loaded = store.load();
  let state;
  if (loaded && loaded.schema !== engine.SCHEMA) {
    // The save format changed (one team answers each question). Keep the old
    // scores as a backup file and start a fresh lobby.
    const dir = path.dirname(dataFile);
    const base = path.basename(dataFile, '.json');
    let backup = path.join(dir, `${base}.backup.json`);
    let n = 1;
    while (fs.existsSync(backup)) {
      n += 1;
      backup = path.join(dir, `${base}.backup-${n}.json`);
    }
    fs.renameSync(dataFile, backup);
    state = engine.createState();
    store.save(state);
    console.log(`Old save format found. Kept it as ${path.basename(backup)} and started a fresh lobby.`);
  } else {
    state = engine.normalizeState(loaded || engine.createState());
  }
  const clients = new Set();
  const onlineCount = engine.LABELS.map(() => 0);
  let timerHandle = null;
  let heartbeatHandle = null;
  let stopping = false;

  function saveState() {
    store.save(state);
  }

  function joinUrls() {
    const port = api.port;
    if (!port) return [];
    return lanAddresses().map((address) => `http://${address}:${port}/`);
  }

  function adminPayload(now) {
    const view = engine.adminView(state, rounds, now);
    view.teams = view.teams.map((team) => ({ ...team, online: onlineCount[team.seat] > 0 }));
    view.joinUrls = joinUrls();
    view.port = api.port || null;
    return view;
  }

  function audiencePayload(now) {
    const view = engine.audienceView(state, rounds, now);
    view.teams = view.teams.map((team) => ({ ...team, online: onlineCount[team.seat] > 0 }));
    return view;
  }

  function sendEvent(client, name, data) {
    const res = client.res;
    if (!res || res.writableEnded || res.destroyed) return;
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  function removeClient(client) {
    if (!clients.delete(client)) return false;
    if (client.role === 'team') {
      onlineCount[client.seat] = Math.max(0, onlineCount[client.seat] - 1);
    }
    return true;
  }

  function kickClient(client, reason) {
    sendEvent(client, 'released', { reason });
    removeClient(client);
    if (client.res && !client.res.writableEnded) client.res.end();
  }

  function broadcast() {
    if (stopping) return;
    const now = Date.now();
    for (const client of [...clients]) {
      if (client.role === 'admin') {
        sendEvent(client, 'state', adminPayload(now));
        continue;
      }
      if (client.role === 'audience') {
        sendEvent(client, 'state', audiencePayload(now));
        continue;
      }
      const team = state.teams[client.seat];
      if (!team || !team.joined || team.token !== client.token) {
        kickClient(client, 'released');
        continue;
      }
      sendEvent(client, 'state', engine.teamView(state, rounds, client.seat, now));
    }
  }

  function clearTimerHandle() {
    if (timerHandle) {
      clearTimeout(timerHandle);
      timerHandle = null;
    }
  }

  function scheduleTimer() {
    clearTimerHandle();
    if (stopping) return;
    const timer = state.current && state.current.timer;
    if (!timer || timer.paused) return;
    const delay = Math.max(0, Math.min(timer.endsAt - Date.now(), 2147483647));
    timerHandle = setTimeout(() => {
      timerHandle = null;
      expireNow();
    }, delay);
    if (typeof timerHandle.unref === 'function') timerHandle.unref();
  }

  function expireNow() {
    const changed = engine.expireTimer(state, Date.now());
    if (changed) {
      saveState();
      broadcast();
    }
    scheduleTimer();
    return changed;
  }

  function apply(action, snapshotLabel) {
    const now = Date.now();
    const expired = engine.expireTimer(state, now);
    const before = snapshotLabel ? engine.historySnapshot(state) : null;
    let ok = false;
    try {
      action(now);
      ok = true;
    } finally {
      if (ok || expired) {
        if (ok && before) engine.pushHistory(state, snapshotLabel, now, before);
        saveState();
        broadcast();
      }
      scheduleTimer();
    }
  }

  function kickTeamSeat(seat, reason) {
    for (const client of [...clients]) {
      if (client.role === 'team' && client.seat === seat) kickClient(client, reason);
    }
  }

  function kickAllTeams(reason) {
    for (const client of [...clients]) {
      if (client.role === 'team') kickClient(client, reason);
    }
  }

  // Steps worth remembering for "Undo last step". Signing laptops in or out,
  // swapping a laptop and resetting are deliberately NOT undoable.
  const SNAPSHOT_ACTIONS = new Set([
    'start-round', 'round-timer', 'begin-question', 'release-clue', 'show-hint', 'show-options',
    'judge', 'no-answer', 'reveal', 'next-question', 'next-round', 'go-to-round', 'faith-card', 'pick-team',
    'timer/start', 'timer/extend', 'timer/cancel', 'timer/resume', 'rapid/points', 'rapid/undo',
    'finish-round', 'end-round', 'end-quiz', 'tiebreak/start', 'tiebreak/award', 'tiebreak/undo',
    'tiebreak/cancel', 'correct-score', 'rename-seat',
  ]);

  let lastUndoLabel = null;

  const ADMIN_ACTIONS = {
    'start-round': () => engine.startRound(state),
    'round-timer': (p) => engine.setRoundTimer(state, rounds, { enabled: p.enabled, seconds: p.seconds }),
    'begin-question': (p, now) => engine.beginQuestion(state, rounds, now),
    'release-clue': (p, now) => engine.releaseClue(state, rounds, now),
    'show-hint': (p, now) => engine.showHint(state, rounds, now),
    'show-options': (p, now) => engine.showOptions(state, rounds, now),
    judge: (p) => engine.judge(state, { seat: p.seat, correct: p.correct }),
    'no-answer': (p) => engine.noAnswer(state, { seat: p.seat }),
    undo: (p) => engine.undoJudge(state, { seat: p.seat }),
    'undo-last': () => { lastUndoLabel = engine.undoLast(state, Date.now()); },
    reveal: () => engine.reveal(state),
    'next-question': (p, now) => engine.nextQuestion(state, rounds, now),
    'next-round': () => engine.nextRound(state, rounds),
    'go-to-round': (p) => engine.goToRound(state, rounds, { round: p.round }),
    'faith-card': (p) => engine.setFaithCard(state, rounds, { seat: p.seat, armed: p.armed }),
    'pick-team': (p, now) => engine.pickTeam(state, { seat: p.seat }, rounds, now),
    'timer/start': (p, now) => engine.startTimer(state, rounds, { seconds: p.seconds }, now),
    'timer/extend': (p, now) => engine.extendTimer(state, now),
    'timer/resume': (p, now) => engine.resumeTimer(state, now),
    'timer/cancel': () => engine.cancelTimer(state),
    'rapid/points': (p) => engine.rapidPoints(state, { seat: p.seat, delta: p.delta }),
    'rapid/undo': () => engine.rapidUndo(state),
    'correct-score': (p) => engine.correctScore(state, { seat: p.seat, delta: p.delta }),
    'finish-round': () => engine.finishRound(state, rounds),
    'end-round': () => engine.endRoundNow(state, rounds),
    'end-quiz': () => engine.endQuizNow(state),
    'tiebreak/start': () => engine.tiebreakStart(state, rounds),
    'tiebreak/award': (p) => engine.tiebreakAward(state, { seat: p.seat, correct: p.correct }),
    'tiebreak/undo': () => engine.tiebreakUndo(state),
    'tiebreak/cancel': () => engine.tiebreakCancel(state),
    'rename-seat': (p) => engine.renameSeat(state, { seat: p.seat, teamName: p.teamName, captain: p.captain }),
    'release-seat': (p) => {
      engine.releaseSeat(state, { seat: p.seat });
      kickTeamSeat(p.seat, 'released');
    },
    'replace-laptop': (p) => {
      engine.replaceLaptop(state, { seat: p.seat });
      kickTeamSeat(p.seat, 'replaced');
    },
    reset: () => {
      engine.reset(state);
      kickAllTeams('reset');
    },
  };

  const TEAM_ROUTES = {
    '/api/team/answer': (p) => {
      engine.authTeam(state, p.seat, p.token);
      engine.submitAnswer(state, { seat: p.seat, text: p.text });
    },
    '/api/team/option': (p) => {
      engine.authTeam(state, p.seat, p.token);
      engine.pickOption(state, rounds, { seat: p.seat, index: p.index });
    },
    '/api/team/buzz': (p, now) => {
      engine.authTeam(state, p.seat, p.token);
      engine.buzz(state, { seat: p.seat }, rounds, now);
    },
    '/api/team/faith-card': (p) => {
      engine.authTeam(state, p.seat, p.token);
      engine.setFaithCard(state, rounds, { seat: p.seat, armed: p.armed });
    },
  };

  function sendJson(res, status, payload, extraHeaders) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(extraHeaders || {}),
    });
    res.end(body);
  }

  function sendError(res, status, message, extraHeaders) {
    sendJson(res, status, { error: message }, extraHeaders);
  }

  function handleError(res, err) {
    if (res.headersSent) {
      if (!res.writableEnded) res.destroy();
      return;
    }
    if (err instanceof engine.EngineError) {
      sendError(res, err.status, err.message);
      return;
    }
    if (err && err.isRequestError) {
      const headers = err.status === 413 ? { Connection: 'close' } : null;
      sendError(res, err.status, err.message, headers);
      return;
    }
    console.error('[quiz server]', err);
    sendError(res, 500, 'Something went wrong on the server. Please try again.');
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        req.resume();
        reject(requestError(413, 'The request is too large.'));
        return;
      }
      const chunks = [];
      let size = 0;
      let done = false;
      req.on('data', (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          done = true;
          reject(requestError(413, 'The request is too large.'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch (err) {
          reject(requestError(400, 'The request must be valid JSON.'));
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(requestError(400, 'The request must be a JSON object.'));
          return;
        }
        resolve(parsed);
      });
      req.on('error', () => {
        if (done) return;
        done = true;
        reject(requestError(400, 'The request could not be read.'));
      });
    });
  }

  function serveFile(res, baseDir, relativePath, method, cacheControl) {
    let decoded;
    try {
      decoded = decodeURIComponent(relativePath);
    } catch (err) {
      return sendError(res, 400, 'Bad request.');
    }
    if (decoded.includes('\0')) return sendError(res, 400, 'Bad request.');
    const resolved = path.resolve(baseDir, decoded);
    if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
      return sendError(res, 404, 'Not found.');
    }
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch (err) {
      return sendError(res, 404, 'Not found.');
    }
    if (!stat.isFile()) return sendError(res, 404, 'Not found.');
    const type = MIME_TYPES[path.extname(resolved).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': cacheControl || 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(resolved);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  function serveStatic(req, res, method, pathname) {
    if (method !== 'GET' && method !== 'HEAD') return false;
    if (pathname === '/') {
      serveFile(res, publicDir, 'index.html', method);
      return true;
    }
    if (pathname === '/admin' || pathname === '/admin/') {
      if (!isLoopbackRequest(req)) sendError(res, 403, ADMIN_ONLY_MESSAGE);
      else serveFile(res, publicDir, 'admin.html', method);
      return true;
    }
    if (pathname === '/screen' || pathname === '/screen/') {
      serveFile(res, publicDir, 'screen.html', method);
      return true;
    }
    if (pathname.startsWith('/css/') || pathname.startsWith('/js/') || pathname.startsWith('/fonts/')) {
      serveFile(res, publicDir, pathname.slice(1), method);
      return true;
    }
    if (pathname === '/favicon.ico') {
      serveFile(res, publicDir, 'favicon.ico', method);
      return true;
    }
    if (pathname.startsWith('/images/')) {
      serveFile(res, imagesDir, pathname.slice('/images/'.length), method, 'public, max-age=3600');
      return true;
    }
    return false;
  }

  function openStream(req, res, client) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (req.socket && typeof req.socket.setNoDelay === 'function') req.socket.setNoDelay(true);
    client.res = res;
    res.write('retry: 2000\n\n');
    clients.add(client);
    if (client.role === 'team') onlineCount[client.seat] += 1;
    res.on('close', () => {
      if (removeClient(client) && !stopping) broadcast();
    });
    broadcast();
  }

  function handleEvents(req, res, url) {
    const role = url.searchParams.get('role');
    if (role === 'admin') {
      if (!isLoopbackRequest(req)) return sendError(res, 403, ADMIN_ONLY_MESSAGE);
      return openStream(req, res, { role: 'admin', res: null });
    }
    if (role === 'team') {
      const seatParam = url.searchParams.get('seat') || '';
      const seat = /^\d+$/.test(seatParam) ? Number(seatParam) : NaN;
      const token = url.searchParams.get('token');
      try {
        engine.authTeam(state, seat, token);
      } catch (err) {
        if (err instanceof engine.EngineError) return sendError(res, err.status, err.message);
        throw err;
      }
      return openStream(req, res, { role: 'team', seat, token, res: null });
    }
    if (role === 'audience') {
      return openStream(req, res, { role: 'audience', res: null });
    }
    return sendError(res, 400, 'Unknown stream role.');
  }

  async function handlePost(req, res, pathname) {
    if (pathname.startsWith('/api/admin/')) {
      if (!isLoopbackRequest(req)) return sendError(res, 403, ADMIN_ONLY_MESSAGE);
      const action = pathname.slice('/api/admin/'.length);
      const handler = ADMIN_ACTIONS[action];
      if (!handler) return sendError(res, 404, 'Unknown admin action.');
      const payload = await readJsonBody(req);
      lastUndoLabel = null;
      apply((now) => handler(payload, now), SNAPSHOT_ACTIONS.has(action) ? action : null);
      if (action === 'undo-last') return sendJson(res, 200, { ok: true, undone: lastUndoLabel });
      return sendJson(res, 200, { ok: true });
    }
    if (pathname === '/api/join') {
      const payload = await readJsonBody(req);
      let token = null;
      apply(() => {
        const team = engine.join(
          state,
          { seat: payload.seat, teamName: payload.teamName, captain: payload.captain },
          () => crypto.randomBytes(24).toString('hex')
        );
        token = team.token;
      });
      return sendJson(res, 200, {
        seat: payload.seat,
        token,
        view: engine.teamView(state, rounds, payload.seat, Date.now()),
      });
    }
    if (pathname === '/api/rejoin') {
      const payload = await readJsonBody(req);
      let token = null;
      apply(() => {
        const team = engine.rejoin(state, { seat: payload.seat }, () => crypto.randomBytes(24).toString('hex'));
        token = team.token;
      });
      return sendJson(res, 200, {
        seat: payload.seat,
        token,
        view: engine.teamView(state, rounds, payload.seat, Date.now()),
      });
    }
    if (pathname === '/api/session') {
      const payload = await readJsonBody(req);
      engine.authTeam(state, payload.seat, payload.token);
      return sendJson(res, 200, {
        seat: payload.seat,
        view: engine.teamView(state, rounds, payload.seat, Date.now()),
      });
    }
    const teamRoute = TEAM_ROUTES[pathname];
    if (teamRoute) {
      const payload = await readJsonBody(req);
      apply((now) => teamRoute(payload, now));
      return sendJson(res, 200, { ok: true });
    }
    return sendError(res, 404, 'Not found.');
  }

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (err) {
      return sendError(res, 400, 'Bad request.');
    }
    const method = req.method || 'GET';
    const pathname = url.pathname;
    try {
      if (serveStatic(req, res, method, pathname)) return;
      if (method === 'GET' && pathname === '/api/public') {
        return sendJson(res, 200, engine.publicView(state));
      }
      if (method === 'GET' && pathname === '/api/audience') {
        return sendJson(res, 200, audiencePayload(Date.now()));
      }
      if (method === 'GET' && pathname === '/api/events') {
        return handleEvents(req, res, url);
      }
      if (method === 'POST' && pathname.startsWith('/api/')) {
        return await handlePost(req, res, pathname);
      }
      return sendError(res, 404, 'Not found.');
    } catch (err) {
      return handleError(res, err);
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => handleError(res, err));
  });

  function listenOnce(port) {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  function restoreTimer() {
    if (state.current && state.current.timer) {
      if (engine.expireTimer(state, Date.now())) saveState();
    } else if (state.current && state.current.kind === 'reference' && state.current.stage === 'buzzing' && state.current.buzzedTeam == null && !state.current.timedOut && state.phase === 'question') {
      // Saves made before the buzz window existed reopen with a fresh window.
      engine.autoTimer(state, rounds, Date.now());
      saveState();
    }
    scheduleTimer();
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatHandle = setInterval(() => {
      for (const client of clients) {
        const res = client.res;
        if (res && !res.writableEnded && !res.destroyed) res.write(': ping\n\n');
      }
    }, heartbeatMs);
    if (typeof heartbeatHandle.unref === 'function') heartbeatHandle.unref();
  }

  function stopHeartbeat() {
    if (heartbeatHandle) {
      clearInterval(heartbeatHandle);
      heartbeatHandle = null;
    }
  }

  async function start() {
    if (startPort === 0) {
      await listenOnce(0);
    } else {
      let lastError = null;
      for (let offset = 0; offset < PORT_TRIES; offset++) {
        try {
          await listenOnce(startPort + offset);
          lastError = null;
          break;
        } catch (err) {
          lastError = err;
          if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
        }
      }
      if (lastError) throw lastError;
    }
    api.port = server.address().port;
    stopping = false;
    startHeartbeat();
    restoreTimer();
    return { port: api.port };
  }

  async function stop() {
    stopping = true;
    clearTimerHandle();
    stopHeartbeat();
    for (const client of [...clients]) {
      removeClient(client);
      if (client.res && !client.res.writableEnded) client.res.end();
    }
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }

  const api = {
    server,
    port: null,
    get state() {
      return state;
    },
    start,
    stop,
    broadcast,
    expireNow,
    joinUrls,
  };
  return api;
}

function printBanner(quiz) {
  const urls = quiz.joinUrls();
  console.log('');
  console.log('  Gospel of Matthew Bible Quiz - server is running');
  console.log('  -------------------------------------------------');
  console.log(`  Quizmaster console (this laptop only):  http://localhost:${quiz.port}/admin`);
  console.log('  Team join address (type this on each team laptop):');
  if (urls.length === 0) {
    console.log(`    http://localhost:${quiz.port}/   (no network connection was found)`);
  } else {
    for (const url of urls) console.log(`    ${url}`);
  }
  console.log('  Audience screen (open on the projector, or any laptop on the same Wi-Fi):');
  if (urls.length === 0) {
    console.log(`    http://localhost:${quiz.port}/screen`);
  } else {
    for (const url of urls) console.log(`    ${url.replace(/\/$/, '')}/screen`);
  }
  console.log('');
  console.log('  Keep this window open - closing it stops the quiz. Press Ctrl+C to stop.');
  console.log('');
}

async function main() {
  let quiz;
  try {
    quiz = createQuizServer({
      dataFile: path.join(ROOT, 'data', 'results.json'),
      startPort: 3000,
    });
  } catch (err) {
    console.error('');
    console.error('  The quiz server could not start.');
    console.error('');
    for (const line of String(err.message).split('\n')) console.error(`  ${line}`);
    console.error('');
    process.exitCode = 1;
    return;
  }
  try {
    await quiz.start();
  } catch (err) {
    console.error('');
    console.error('  The quiz server could not open a port (3000-3010).');
    console.error(`  ${err.message}`);
    console.error('  Close any other quiz server window that is still open, then try again.');
    console.error('');
    process.exitCode = 1;
    return;
  }
  printBanner(quiz);
  // Normal double-click start only (main never runs inside tests): open the
  // Quizmaster console on the port the server actually got.
  if (process.platform === 'win32') {
    console.log('  Opening the Quizmaster page in your browser...');
    console.log('');
    const opener = spawn('cmd', ['/c', 'start', '', `http://127.0.0.1:${quiz.port}/admin`], {
      detached: true,
      stdio: 'ignore',
    });
    opener.unref();
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  createQuizServer,
  loadRounds,
  lanAddresses,
  isLoopbackRequest,
  QUESTION_FILES,
  MAX_BODY_BYTES,
};
