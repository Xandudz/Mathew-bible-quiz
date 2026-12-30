'use strict';

// Team laptop app for the Gospel of Matthew Bible Quiz.
// Receives its own view over Server-Sent Events. Every team sees the same
// question at the same time and answers on its own laptop.

(function () {
  const STORAGE_KEY = 'quiz-session';
  const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V'];

  const app = document.getElementById('app');
  const announcer = document.getElementById('announcer');

  let session = null; // { seat, token }
  let view = null; // latest state pushed by the server
  let mode = 'boot'; // 'boot' | 'join' | 'team' | 'offline' | 'practise'
  let stream = null;
  let clockOffset = null; // serverNow - Date.now(); least-delayed sample wins
  let connLost = false;
  let notice = null; // { kind, text } shown above the current screen
  let busyAction = false;
  let lastPhase = null;
  let lastAnnounce = '';
  let answerDraft = { key: '', text: '' };
  let checkTimer = null;
  let offlineMessage = '';

  // Join screen state
  let publicSeats = null;
  let chosenSeat = null;
  let joinDraft = { teamName: '', captain: '' };
  let joinNotice = '';
  let joinError = '';
  let joinBusy = false;
  let joinPollHandle = null;

  // Practice sandbox state (local only; nothing is sent to the server)
  let practiseDraft = '';
  let practiseResult = null; // null | 'correct' | 'wrong'
  let practiseBuzzed = false;

  // ---------- Small helpers ----------

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const key of Object.keys(props)) {
        const value = props[key];
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'on') {
          for (const ev of Object.keys(value)) node.addEventListener(ev, value[ev]);
        } else if (key === 'value') node.value = value;
        else if (key === 'disabled') node.disabled = Boolean(value);
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    appendAll(node, children);
    return node;
  }

  function appendAll(node, children) {
    for (const child of children) {
      if (child == null || child === false) continue;
      if (Array.isArray(child)) appendAll(node, child);
      else if (child instanceof Node) node.appendChild(child);
      else node.appendChild(document.createTextNode(String(child)));
    }
  }

  function roman(n) {
    return ROMAN[n] || String(n);
  }

  function formatDuration(ms) {
    const secs = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  async function post(path, body) {
    let res;
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
    } catch (err) {
      const e = new Error('Could not reach the quiz server. Check that the Quizmaster laptop is running the quiz and that both laptops are on the same Wi-Fi.');
      e.network = true;
      throw e;
    }
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    if (!res.ok) {
      const e = new Error((data && data.error) || 'Something went wrong. Please try again.');
      e.status = res.status;
      throw e;
    }
    return data || {};
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (s && Number.isInteger(s.seat) && typeof s.token === 'string' && s.token) return { seat: s.seat, token: s.token };
    } catch (err) {
      // ignore broken storage
    }
    return null;
  }

  function saveSession(s) {
    session = s;
    try {
      if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
      else localStorage.removeItem(STORAGE_KEY);
    } catch (err) {
      // storage may be unavailable; the session still works for this page load
    }
  }

  // ---------- Live stream ----------

  function stopStream() {
    if (stream) {
      try {
        stream.close();
      } catch (err) {
        // ignore
      }
      stream = null;
    }
  }

  function connectStream() {
    stopStream();
    if (!session) return;
    const es = new EventSource('/api/events?role=team&seat=' + encodeURIComponent(session.seat) + '&token=' + encodeURIComponent(session.token));
    stream = es;
    es.addEventListener('state', (ev) => {
      if (stream !== es) return;
      if (connLost) connLost = false;
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch (err) {
        return;
      }
      if (!data || typeof data !== 'object') return;
      applyView(data);
    });
    es.addEventListener('released', (ev) => {
      if (stream !== es) return;
      let reason = 'released';
      try {
        reason = JSON.parse(ev.data).reason || reason;
      } catch (err) {
        // keep default
      }
      handleReleased(reason);
    });
    es.onopen = () => {
      if (stream !== es) return;
      if (connLost) {
        connLost = false;
        if (mode === 'team' && view) render();
      }
    };
    es.onerror = () => {
      if (stream !== es) return;
      if (!connLost) {
        connLost = true;
        if (mode === 'team' && view) render();
      }
      scheduleSessionCheck();
    };
  }

  function scheduleSessionCheck() {
    if (checkTimer) return;
    checkTimer = setTimeout(async () => {
      checkTimer = null;
      if (!session || mode !== 'team') return;
      try {
        const data = await post('/api/session', { seat: session.seat, token: session.token });
        applyView(data.view);
        // One bad HTTP response (401/403) closes an EventSource for good, so a
        // successful check must rebuild the stream, not just refresh the view.
        connectStream();
      } catch (err) {
        if (err.status === 401) handleReleased('expired');
        else scheduleSessionCheck();
      }
    }, 1000);
  }

  function handleReleased(reason) {
    stopStream();
    stopJoinPoll();
    saveSession(null);
    view = null;
    notice = null;
    lastPhase = null;
    answerDraft = { key: '', text: '' };
    let message = 'Your team place was released by the Quizmaster. Please join again.';
    if (reason === 'reset') message = 'The Quizmaster has reset the quiz. Please join again.';
    else if (reason === 'expired') message = 'Your team session has ended. Please join again.';
    else if (reason === 'replaced') message = 'The Quizmaster moved this team to a new laptop. On the new laptop, open the quiz address and tap your team to continue — no names to retype.';
    showJoin(message);
  }

  // ---------- View handling ----------

  function applyView(v) {
    view = v;
    // A delayed push would otherwise make the countdown jump up by the delivery delay.
    const sample = (v.serverNow || Date.now()) - Date.now();
    clockOffset = clockOffset == null ? sample : Math.max(clockOffset, sample);
    if (mode !== 'team') {
      mode = 'team';
      stopJoinPoll();
    }
    if (v.phase !== lastPhase) {
      lastPhase = v.phase;
      notice = null;
    }
    render();
    announceFor(v);
  }

  function announceFor(v) {
    let text = '';
    if (v.phase === 'question') {
      if (v.question) {
        if (v.question.watching) text = 'Team ' + v.question.turnTeam + ' is answering.';
        else if (v.question.status === 'correct') text = 'Correct!' + (v.question.award ? ' Plus ' + v.question.award.points + ' points.' : '');
        else if (v.question.status === 'missed') text = 'Not correct this time.';
        else if (v.question.status === 'pending') text = 'Answer sent. Waiting for the Quizmaster.';
        else if (v.question.status === 'locked') text = 'Your choice is locked in.';
        else if (v.question.timedOut) text = "Time's up. The Quizmaster will mark the answer.";
        else text = 'Your question: ' + stageTitle(v.question);
      } else if (v.buzz) text = v.buzz.timedOut
        ? 'No team buzzed in time — nobody scores this question.'
        : 'Buzzers are open. Press BUZZ if you know the reference.';
      else if (v.turn) text = "Team " + v.turn.team + "'s turn.";
    } else if (v.phase === 'revealed' && v.reveal) {
      text = 'The answer is ' + v.reveal.answer + '. ' + v.reveal.verse + '.';
    } else if (v.phase === 'round-intro' && v.round) {
      text = 'Round ' + roman(v.round.number) + ', ' + v.round.title + '.';
    } else if (v.phase === 'round-summary' && v.round) {
      text = 'Round ' + roman(v.round.number) + ' complete.';
    } else if (v.phase === 'rapid-fire') {
      text = 'Round V, Rapid Fire.';
    } else if (v.phase === 'tiebreak') {
      text = 'Sudden-death tie-break.';
    } else if (v.phase === 'final') {
      const w = finalWinner(v);
      text = w ? 'Final result. Winner: Team ' + w.label + '.' : 'Final standings.';
    } else if (v.phase === 'lobby') {
      text = 'You have joined the lobby. Waiting for the Quizmaster.';
    }
    if (text && text !== lastAnnounce) {
      lastAnnounce = text;
      announcer.textContent = text;
    }
  }

  // The page is rebuilt on every server update; remember where the user was
  // typing so the cursor, selection and focus survive the rebuild.
  function captureFocus() {
    const el = document.activeElement;
    if (!el || !app.contains(el)) return null;
    const snap = {
      tag: el.tagName,
      id: el.id || '',
      label: el.getAttribute('aria-label') || '',
      text: el.textContent,
    };
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      try {
        snap.selStart = el.selectionStart;
        snap.selEnd = el.selectionEnd;
      } catch (err) {
        // some input types (e.g. number) do not expose a selection
      }
    }
    return snap;
  }

  function restoreFocus(snap) {
    if (!snap) return;
    const candidates = app.querySelectorAll(snap.tag.toLowerCase());
    for (const el of candidates) {
      if (el.disabled) continue;
      let match = false;
      if (snap.id && el.id === snap.id) match = true;
      else if (snap.label && el.getAttribute('aria-label') === snap.label) match = true;
      else if (snap.tag === 'BUTTON' && el.textContent === snap.text) match = true;
      if (!match) continue;
      el.focus({ preventScroll: true });
      if (snap.selStart != null && typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(snap.selStart, snap.selEnd);
        } catch (err) {
          // input type may not support a selection
        }
      }
      return;
    }
  }

  function render() {
    const focus = captureFocus();
    app.className = (mode === 'team' && view && session) ? 'team-shell' : 'wrap';
    if (mode === 'team' && view && session) renderTeam();
    else if (mode === 'join') renderJoin();
    else if (mode === 'offline') renderOffline();
    else renderBoot();
    restoreFocus(focus);
  }

  function renderBoot() {
    app.textContent = '';
    app.appendChild(h('section', { class: 'card screen-title' },
      h('p', { class: 'eyebrow' }, 'Gospel of Matthew Bible Quiz'),
      h('h1', null, 'Connecting…'),
      h('p', { class: 'muted' }, 'Reaching the quiz server on the Quizmaster laptop.')));
  }

  // ---------- Join screen ----------

  function showJoin(message) {
    stopStream();
    mode = 'join';
    view = null;
    session = null;
    publicSeats = null;
    chosenSeat = null;
    joinDraft = { teamName: '', captain: '' };
    joinNotice = message || '';
    joinError = '';
    joinBusy = false;
    renderJoin();
    refreshPublic();
    startJoinPoll();
  }

  function startJoinPoll() {
    stopJoinPoll();
    joinPollHandle = setInterval(() => {
      if (mode === 'join') refreshPublic();
    }, 3000);
  }

  function stopJoinPoll() {
    if (joinPollHandle) {
      clearInterval(joinPollHandle);
      joinPollHandle = null;
    }
  }

  async function refreshPublic() {
    try {
      const res = await fetch('/api/public', { headers: { Accept: 'application/json' } });
      if (!res.ok) return;
      const data = await res.json();
      const next = Array.isArray(data.seats) ? data.seats : [];
      if (JSON.stringify(next) === JSON.stringify(publicSeats || [])) return;
      publicSeats = next;
      if (chosenSeat != null) {
        const seat = publicSeats.find((s) => s.seat === chosenSeat);
        if (!seat || seat.joined) {
          chosenSeat = null;
          joinError = 'That team has just been taken. Please choose another team.';
        }
      }
      if (mode === 'join') renderJoinSeats();
    } catch (err) {
      // the join screen keeps working; polling will try again
    }
  }

  function renderJoin() {
    app.textContent = '';
    app.appendChild(h('div', { class: 'join-hero' },
      h('p', { class: 'eyebrow' }, 'Gospel of Matthew Bible Quiz'),
      h('h1', null, 'Team entrance'),
      h('p', { class: 'sub' }, 'Choose your team, then join the quiz.')));
    if (joinNotice) app.appendChild(h('div', { class: 'banner banner-info', role: 'status', text: joinNotice }));
    app.appendChild(h('section', { class: 'card' },
      h('h2', null, 'Choose your team'),
      h('div', { id: 'seat-grid', class: 'seat-grid' }),
      h('div', { id: 'join-area' })));
    renderJoinSeats();
  }

  function renderJoinSeats() {
    const focus = captureFocus();
    renderJoinSeatsInner();
    restoreFocus(focus);
  }

  function renderJoinSeatsInner() {
    const grid = document.getElementById('seat-grid');
    const area = document.getElementById('join-area');
    if (!grid || !area) return;
    grid.textContent = '';
    area.textContent = '';

    if (!publicSeats) {
      grid.appendChild(h('p', { class: 'muted' }, 'Checking which teams are free…'));
      return;
    }

    for (const seat of publicSeats) {
      const taken = Boolean(seat.joined);
      const awaiting = taken && Boolean(seat.awaiting);
      const selected = chosenSeat === seat.seat;
      let stateText;
      if (awaiting) stateText = (seat.name || 'Team ' + seat.label) + ' — tap to continue on this laptop';
      else if (taken) stateText = 'Taken — ' + (seat.name || 'another team');
      else if (selected) stateText = 'Selected — enter your names below';
      else stateText = 'Free — click to choose';
      const btn = h('button', {
        type: 'button',
        class: 'seat-btn' + (selected ? ' selected' : '') + (awaiting ? ' seat-awaiting' : ''),
        disabled: (taken && !awaiting) || joinBusy,
        'aria-pressed': selected ? 'true' : 'false',
        on: {
          click: () => {
            if (awaiting) {
              doRejoin(seat.seat);
              return;
            }
            chosenSeat = seat.seat;
            joinError = '';
            renderJoinSeats();
            const first = document.getElementById('join-team-name');
            if (first) first.focus();
          },
        },
      },
        h('span', { class: 'seat-label' }, 'Team ' + seat.label),
        h('span', { class: 'seat-state' }, stateText));
      grid.appendChild(btn);
    }

    const allTaken = publicSeats.length === 4 && publicSeats.every((s) => s.joined);
    if (chosenSeat == null) {
      const msg = allTaken
        ? 'All four teams have joined. The quiz is about to begin.'
        : 'Click one of the free teams above to join.';
      area.appendChild(h('p', { class: 'muted' }, msg + ' ',
        h('button', { type: 'button', class: 'btn-link', on: { click: enterPractise } }, 'Practise first')));
      if (joinError) area.appendChild(h('div', { class: 'banner banner-error', role: 'alert', text: joinError }));
      return;
    }

    const chosen = publicSeats.find((s) => s.seat === chosenSeat);
    const label = chosen ? chosen.label : '';
    const form = h('form', {
      class: 'join-form',
      novalidate: true,
      on: { submit: onSubmitJoin },
    },
      joinError ? h('div', { class: 'banner banner-error', role: 'alert', text: joinError }) : null,
      h('label', null, 'Team ' + label + ' — Team name',
        h('input', {
          id: 'join-team-name',
          type: 'text',
          value: joinDraft.teamName,
          maxlength: '24',
          autocomplete: 'off',
          placeholder: 'e.g. Faith Builders',
          on: { input: (e) => { joinDraft.teamName = e.target.value; } },
        })),
      h('label', null, "Captain's name",
        h('input', {
          id: 'join-captain',
          type: 'text',
          value: joinDraft.captain,
          maxlength: '24',
          autocomplete: 'off',
          placeholder: 'e.g. Maria',
          on: { input: (e) => { joinDraft.captain = e.target.value; } },
        })),
      h('p', { class: 'muted' }, 'Each name must be 1 to 24 characters. Only one laptop per team, please.'),
      h('button', { class: 'btn btn-burgundy btn-lg btn-block', type: 'submit', disabled: joinBusy },
        joinBusy ? 'Joining…' : 'Join as Team ' + label));
    area.appendChild(form);
  }

  async function onSubmitJoin(e) {
    e.preventDefault();
    if (joinBusy || chosenSeat == null) return;
    const teamName = joinDraft.teamName.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    const captain = joinDraft.captain.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!teamName) {
      joinError = 'Team name is required.';
      renderJoinSeats();
      return;
    }
    if (Array.from(teamName).length > 24) {
      joinError = 'Team name must be 1 to 24 characters.';
      renderJoinSeats();
      return;
    }
    if (!captain) {
      joinError = "Captain's name is required.";
      renderJoinSeats();
      return;
    }
    if (Array.from(captain).length > 24) {
      joinError = "Captain's name must be 1 to 24 characters.";
      renderJoinSeats();
      return;
    }
    joinBusy = true;
    joinError = '';
    renderJoinSeats();
    try {
      const data = await post('/api/join', { seat: chosenSeat, teamName, captain });
      saveSession({ seat: data.seat, token: data.token });
      stopJoinPoll();
      mode = 'team';
      connLost = false;
      applyView(data.view);
      connectStream();
    } catch (err) {
      joinError = err.message;
      joinBusy = false;
      renderJoinSeats();
      refreshPublic();
    }
  }

  // A replacement laptop continues the same team: no names to retype, and the
  // score, Faith Cards and turn are kept. The first laptop to tap wins the seat.
  async function doRejoin(seatIndex) {
    if (joinBusy) return;
    joinBusy = true;
    joinError = '';
    renderJoinSeats();
    try {
      const data = await post('/api/rejoin', { seat: seatIndex });
      saveSession({ seat: data.seat, token: data.token });
      stopJoinPoll();
      mode = 'team';
      connLost = false;
      applyView(data.view);
      connectStream();
    } catch (err) {
      joinError = err.message;
      joinBusy = false;
      renderJoinSeats();
      refreshPublic();
    }
  }

  // ---------- Practice sandbox ----------
  // One made-up question, entirely local: no server calls, no scores, no effect
  // on the real quiz. Lets a team try typing and buzzing before joining.

  function enterPractise() {
    stopJoinPoll();
    mode = 'practise';
    practiseDraft = '';
    practiseResult = null;
    practiseBuzzed = false;
    renderPractise();
    const box = document.getElementById('practise-answer');
    if (box) box.focus();
  }

  function onPractiseSubmit(e) {
    e.preventDefault();
    const answer = practiseDraft.replace(/[\u0000-\u001f\u007f]/g, '').trim().toLowerCase();
    practiseResult = answer === 'bethlehem' ? 'correct' : 'wrong';
    renderPractise();
    const box = document.getElementById('practise-answer');
    if (box) box.focus();
  }

  function renderPractise() {
    app.textContent = '';
    app.appendChild(h('div', { class: 'join-hero' },
      h('p', { class: 'eyebrow' }, 'Gospel of Matthew Bible Quiz'),
      h('h1', null, 'Practice round'),
      h('p', { class: 'sub' }, 'Nothing is scored. Try typing and buzzing before the real quiz.')));
    app.appendChild(h('section', { class: 'card' },
      h('h2', null, 'Practice question'),
      h('p', { class: 'q-prompt' }, 'Where was Jesus born?'),
      h('p', { class: 'muted' }, 'This is a made-up practice question. It is not part of the quiz, and no points are added.'),
      h('form', { class: 'join-form', novalidate: true, on: { submit: onPractiseSubmit } },
        h('label', null, 'Your practice answer',
          h('input', {
            id: 'practise-answer',
            type: 'text',
            value: practiseDraft,
            maxlength: '500',
            autocomplete: 'off',
            placeholder: 'Type here, then send',
            on: { input: (e) => { practiseDraft = e.target.value; } },
          })),
        h('button', { class: 'btn btn-burgundy btn-lg btn-block', type: 'submit' }, 'Send practice answer')),
      practiseResult === 'correct'
        ? h('div', { class: 'card-good practise-feedback', role: 'status' }, 'Correct! +10 — practice only, no points were added.')
        : null,
      practiseResult === 'wrong'
        ? h('div', { class: 'banner banner-error', role: 'alert' }, 'Not quite. The practice answer is Bethlehem — try again.')
        : null,
      practiseBuzzed
        ? h('p', { class: 'muted' }, 'You buzzed first! In the real quiz the Quizmaster sees your team name, and you say the Bible reference aloud.')
        : null,
      h('div', { class: 'action-group' },
        h('button', {
          class: 'btn btn-gold',
          type: 'button',
          disabled: practiseBuzzed,
          on: { click: () => { practiseBuzzed = true; renderPractise(); } },
        }, practiseBuzzed ? 'You buzzed first ✓' : 'Try buzzing (Round III)'),
        h('button', { class: 'btn btn-ghost', type: 'button', on: { click: () => showJoin('') } }, 'Back to joining'))));
  }

  // ---------- Offline screen ----------

  function renderOffline() {
    app.textContent = '';
    app.appendChild(h('div', { class: 'join-hero' },
      h('p', { class: 'eyebrow' }, 'Gospel of Matthew Bible Quiz'),
      h('h1', null, 'Team entrance')));
    app.appendChild(h('section', { class: 'card' },
      h('h2', null, 'Cannot reach the quiz server'),
      h('p', null, offlineMessage || 'Check that the Quizmaster laptop is running the quiz and that this laptop is on the same Wi-Fi.'),
      h('div', { class: 'action-group' },
        h('button', { class: 'btn btn-burgundy btn-lg', type: 'button', on: { click: retryResume } }, 'Try again'),
        h('button', {
          class: 'btn btn-ghost',
          type: 'button',
          on: { click: () => { saveSession(null); showJoin(''); } },
        }, 'Join as a new team'))));
  }

  async function boot() {
    session = loadSession();
    if (!session) {
      showJoin('');
      return;
    }
    mode = 'boot';
    renderBoot();
    await resumeSession();
  }

  async function resumeSession() {
    try {
      const data = await post('/api/session', { seat: session.seat, token: session.token });
      mode = 'team';
      connLost = false;
      stopJoinPoll();
      applyView(data.view);
      connectStream();
    } catch (err) {
      if (err.status === 401) {
        saveSession(null);
        showJoin('Your team session has ended. Please join again.');
      } else {
        offlineMessage = err.message;
        mode = 'offline';
        renderOffline();
      }
    }
  }

  async function retryResume() {
    mode = 'boot';
    renderBoot();
    await resumeSession();
  }

  function refreshIfTeam() {
    if (mode === 'join') {
      refreshPublic();
      return;
    }
    if (mode === 'team' && session) {
      post('/api/session', { seat: session.seat, token: session.token })
        .then((data) => applyView(data.view))
        .catch((err) => {
          if (err.status === 401) handleReleased('expired');
        });
    }
  }

  // ---------- Team screens ----------

  function renderTeam() {
    app.textContent = '';
    app.appendChild(teamHeader());
    const banners = h('div', { class: 'team-banners' });
    if (connLost) {
      banners.appendChild(h('div', { class: 'banner banner-warn', role: 'status' }, 'Connection to the quiz server was interrupted. Reconnecting…'));
    }
    if (notice) {
      banners.appendChild(h('div', {
        class: 'banner ' + (notice.kind === 'error' ? 'banner-error' : 'banner-info'),
        role: notice.kind === 'error' ? 'alert' : 'status',
        text: notice.text,
      }));
    }
    app.appendChild(banners);
    const main = h('main', { class: 'screen team-main' });
    const phase = view.phase;
    let content;
    if (phase === 'lobby') content = screenLobby();
    else if (phase === 'round-intro') content = screenRoundIntro();
    else if (phase === 'question') content = screenQuestion();
    else if (phase === 'revealed') content = screenRevealed();
    else if (phase === 'round-summary') content = screenRoundSummary();
    else if (phase === 'rapid-fire') content = screenRapidFire();
    else if (phase === 'final') content = screenFinal();
    else if (phase === 'tiebreak') content = screenTiebreak();
    else content = h('section', { class: 'card' }, h('p', { class: 'muted' }, 'Waiting…'));
    main.appendChild(content);
    app.appendChild(main);
    app.appendChild(teamScoreStrip());
    updateCountdowns();
    maybeFocusAnswer();
  }

  function teamScoreStrip() {
    const strip = h('div', { class: 'team-scores', 'aria-label': 'All four team scores' });
    for (const s of (view.scores || [])) {
      strip.appendChild(h('div', { class: 'team-score-cell' + (s.seat === view.seat ? ' is-own' : '') },
        h('span', { class: 'team-score-label', text: 'Team ' + s.label }),
        h('span', { class: 'team-score-name', text: s.name || '' }),
        h('span', { class: 'team-score-total', text: String(s.total != null ? s.total : 0) })));
    }
    return strip;
  }

  // On a team's turn, put the cursor straight into the answer box — but never
  // steal focus from a field or button the Captain is already using.
  function maybeFocusAnswer() {
    if (mode !== 'team' || !view || view.phase !== 'question') return;
    const q = view.question;
    if (!q || q.watching || !q.canSubmit) return;
    const input = document.getElementById('answer-input');
    if (!input || input.disabled) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'BUTTON')) return;
    input.focus({ preventScroll: true });
  }

  function teamHeader() {
    const t = view.team || {};
    const who = 'Team ' + view.label + (t.name ? ' — ' + t.name : '') + (t.captain ? ' · Captain: ' + t.captain : '');
    return h('header', { class: 'team-header' },
      h('div', { class: 'brand' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '✝'),
        h('div', null,
          h('div', { class: 'brand-title' }, 'Gospel of Matthew Bible Quiz'),
          h('div', { class: 'brand-sub', text: who }))),
      h('div', { class: 'score-chips' },
        h('span', { class: 'chip chip-total', title: 'Running total' },
          h('span', { class: 'chip-label' }, 'Total'),
          h('span', { class: 'chip-value' }, String(t.total != null ? t.total : 0))),
        h('span', { class: 'chip', title: 'Faith Cards left' },
          h('span', { class: 'chip-label' }, 'Faith Cards'),
          h('span', { class: 'chip-value' }, String(t.faithCards != null ? t.faithCards : 0)))));
  }

  function timerPill(timer) {
    if (!timer) return null;
    if (timer.paused) {
      return h('span', {
        class: 'timer-pill is-paused',
        text: 'Paused ' + formatDuration(Math.max(0, timer.remainingMs || 0)),
      });
    }
    const localDeadline = timer.endsAt - clockOffset;
    const remaining = timer.remainingMs != null ? timer.remainingMs : localDeadline - Date.now();
    return h('span', {
      class: 'timer-pill' + (remaining <= 0 ? ' is-up' : ''),
      dataset: { until: String(localDeadline) },
      text: formatDuration(Math.max(0, remaining)),
    });
  }

  function stageTitle(q) {
    switch (q.stage) {
      case 'clue1': return 'Clue 1 — Riddle';
      case 'clue2': return q.emoji ? 'Clue 2 — Emoji clue' : 'Clue 1 — Riddle';
      case 'letters': return 'Unscramble the word';
      case 'clue': return 'Unscramble the word';
      case 'saying': return 'Unscramble the saying';
      case 'answering': return 'Type the exact Bible reference';
      case 'open': return 'Look at the picture';
      case 'hint': return 'Look at the picture';
      case 'options': return 'Choose the right answer';
      default: return 'Your question';
    }
  }

  function stagePillLabel(q) {
    const map = {
      clue1: 'Clue 1 — riddle',
      clue2: 'Clue 2 — emoji clue',
      letters: 'Jumbled letters',
      clue: 'Jumbled letters + clue',
      saying: 'Jumbled saying',
      buzzing: 'Buzzers open',
      answering: 'Type the reference',
      open: 'Picture',
      hint: 'Picture + hint',
      options: 'Four options',
    };
    if (q.kind === 'place' && q.stage === 'clue2' && !q.emoji) return map.clue1;
    return map[q.stage] || 'Question';
  }

  function faithPanel() {
    if (!view.canArmFaith) return null;
    const t = view.team;
    const armed = Boolean(t.faithArmed);
    const btn = h('button', {
      class: 'btn ' + (armed ? 'btn-gold' : 'btn-burgundy'),
      type: 'button',
      disabled: busyAction,
      on: { click: toggleFaith },
    }, armed ? 'Cancel Faith Card' : 'Play Faith Card (' + t.faithCards + ' left)');
    return h('section', { class: 'card-soft faith-panel' },
      h('div', { class: 'faith-text' },
        h('div', { class: 'faith-title' }, '✦ Faith Card'),
        h('p', { class: 'muted' }, armed
          ? 'Your Faith Card is armed. If your team scores on the next question, the points are doubled.'
          : 'Play a Faith Card before the next question starts to double the points your team scores on it. You have ' + t.faithCards + ' left.')),
      btn);
  }

  async function toggleFaith() {
    if (!session || busyAction) return;
    const armed = !view.team.faithArmed;
    busyAction = true;
    notice = null;
    render();
    try {
      await post('/api/team/faith-card', { seat: session.seat, token: session.token, armed });
    } catch (err) {
      notice = { kind: 'error', text: err.message };
    } finally {
      busyAction = false;
      render();
    }
  }

  function screenLobby() {
    const t = view.team || {};
    return h('section', { class: 'card screen-title' },
      h('p', { class: 'eyebrow' }, 'Lobby'),
      h('h1', null, "You're in, Team " + view.label + '!'),
      h('p', { class: 'sub' }, (t.name || '') + (t.captain ? ' · Captain: ' + t.captain : '')),
      h('p', null, 'Keep this page open. The Quizmaster will start Round I once all four teams have joined.'),
      h('div', { class: 'card-note' },
        'Faith Cards: you have ' + (t.faithCards != null ? t.faithCards : 2) + '. A Faith Card doubles the points your team scores on the next question — play it on this laptop just before the question starts.'));
  }

  function screenRoundIntro() {
    const round = view.round;
    const card = h('section', { class: 'card screen-title' },
      h('p', { class: 'eyebrow' }, 'Round ' + roman(round.number)),
      h('h1', null, round.title),
      h('p', { class: 'sub' }, round.subtitle),
      h('p', null, 'Question 1 of ' + round.totalQuestions + ' is coming up. Every question appears on all four team laptops, but only the team whose turn it is answers. Watch for your turn on this laptop.'));
    if (round.key === 'unscramble') {
      card.appendChild(h('p', { class: 'sub' }, 'Questions 1–4 are single words: a Bible-reference clue follows a Wrong verdict. Questions 5–8 are sayings of Jesus: one attempt, no clue — a Wrong verdict or time-out reveals the answer.'));
    }
    const faith = faithPanel();
    if (faith) card.appendChild(faith);
    return card;
  }

  function screenQuestion() {
    if (view.question) return addressedCard(view.question);
    if (view.buzz) return buzzCard();
    if (view.turn) return turnCard(view.turn.team);
    return h('section', { class: 'card' }, h('p', { class: 'muted' }, 'Waiting for the Quizmaster…'));
  }

  function addressedCard(q) {
    const card = h('section', { class: 'card' + (q.kind === 'visual' && q.stage === 'options' ? ' q-visual-options' : '') });
    if (!q.watching && q.status === 'answering' && !q.timedOut) {
      card.appendChild(h('div', { class: 'your-turn', role: 'status' }, 'Your turn — Team ' + view.label));
    }
    const meta = h('div', { class: 'q-meta' },
      h('span', { class: 'eyebrow' }, 'Round ' + roman(view.round.number) + ' · ' + view.round.title),
      h('span', { class: 'pill pill-royal' }, 'Question ' + q.questionNumber + ' of ' + q.totalQuestions),
      h('span', { class: 'pill' }, stagePillLabel(q)));
    if (q.timer) {
      meta.appendChild(h('span', { class: 'spacer' }));
      meta.appendChild(timerPill(q.timer));
    }
    card.appendChild(meta);
    card.appendChild(h('h1', null, stageTitle(q)));

    if (q.kind === 'place') {
      card.appendChild(h('p', { class: 'riddle', text: q.riddle }));
      if (q.emoji) {
        card.appendChild(h('h3', null, 'Emoji clue'));
        card.appendChild(h('div', { class: 'emoji-clue', role: 'img', 'aria-label': 'Emoji clue', text: q.emoji }));
      }
    } else if (q.kind === 'word') {
      card.appendChild(h('h3', null, 'Jumbled letters'));
      card.appendChild(letterTiles(q.letters));
      if (q.referenceClue) {
        card.appendChild(h('div', { class: 'clue-box' },
          h('strong', null, 'Clue: '),
          q.referenceClue));
      }
    } else if (q.kind === 'saying') {
      card.appendChild(h('h3', null, 'Jumbled saying'));
      card.appendChild(h('p', { class: 'jumbled', text: q.jumbled }));
      card.appendChild(h('p', { class: 'muted' }, 'This is a saying — one attempt, no clue. If it is wrong or time runs out, the answer is revealed.'));
    } else if (q.kind === 'reference') {
      card.appendChild(h('p', { class: 'muted' }, 'Listen to the verse read aloud by the Quizmaster, then give the exact Bible reference, for example: Matthew 5:3'));
    } else if (q.kind === 'visual') {
      card.appendChild(h('p', { class: 'q-prompt', text: q.prompt }));
      if (q.image) card.appendChild(h('img', { class: 'q-image', src: q.image, alt: 'Picture for the question' }));
      if (q.hint) {
        card.appendChild(h('div', { class: 'clue-box' },
          h('strong', null, 'Hint: '),
          q.hint));
      }
    }

    if (q.watching) {
      card.appendChild(h('div', { class: 'answer-form watching-box' },
        h('div', { class: 'timeout-banner', role: 'status' },
          h('span', { class: 'big' }, 'Team ' + q.turnTeam + ' is answering'),
          h('div', null, 'Watch and listen — the answer box opens on this laptop when it is your turn.'))));
      return card;
    }
    if (q.timedOut && q.status !== 'correct') {
      card.appendChild(timeoutBox(q));
    } else if (q.stage === 'options' && Array.isArray(q.options)) {
      card.appendChild(optionGrid(q));
    } else if (q.canSubmit) {
      card.appendChild(q.kind === 'saying' ? oralBox() : answerForm(q));
    }

    const fb = feedbackBlock(q);
    if (fb) card.appendChild(fb);
    return card;
  }

  function letterTiles(letters) {
    const text = String(letters || '').trim();
    const tokens = text.includes(' ') ? text.split(/\s+/) : text.split('');
    const wrap = h('div', { class: 'letters-tiles', role: 'img', 'aria-label': 'Jumbled letters: ' + tokens.join(', ') });
    for (const token of tokens) {
      wrap.appendChild(h('span', { class: 'letter-tile', 'aria-hidden': 'true', text: token }));
    }
    return wrap;
  }

  function timeoutBox(q) {
    if (q.kind === 'saying') {
      return h('div', { class: 'answer-form timeout-box' },
        h('div', { class: 'timeout-banner', role: 'status' },
          h('span', { class: 'big' }, "⏰ Time's up"),
          h('div', null, 'The Quizmaster will mark your spoken answer — you may have said it just in time.')));
    }
    return h('div', { class: 'answer-form timeout-box' },
      h('div', { class: 'timeout-banner', role: 'status' },
        h('span', { class: 'big' }, "⏰ Time's up"),
        h('div', null, 'The answer box is closed. The Quizmaster will still mark the answer — the Captain may have spoken just in time.')),
      h('label', { for: 'answer-input' }, q.kind === 'reference' ? 'Bible reference' : 'Your answer'),
      h('input', {
        id: 'answer-input',
        type: 'text',
        value: q.submitted || '',
        disabled: true,
        placeholder: 'No answer sent in time',
        'aria-label': 'Answer box closed — time out',
      }),
      h('button', { class: 'btn btn-burgundy btn-lg', type: 'button', disabled: true }, 'Submit answer'));
  }

  function oralBox() {
    return h('div', { class: 'answer-form oral-box', role: 'status' },
      h('span', { class: 'big' }, 'Answer orally'),
      h('div', { class: 'muted' }, 'Say your answer aloud to the Quizmaster — the clock is running. No typing needed.'));
  }

  function answerForm(q) {
    const key = q.questionNumber + ':' + q.stage + ':' + q.kind;
    if (answerDraft.key !== key) answerDraft = { key, text: '' };
    const input = h('input', {
      id: 'answer-input',
      type: 'text',
      value: answerDraft.text,
      maxlength: '500',
      autocomplete: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      placeholder: q.kind === 'reference' ? 'e.g. Matthew 5:3' : 'Type your answer…',
      'aria-label': q.kind === 'reference' ? 'Bible reference' : 'Your answer',
      on: { input: (e) => { answerDraft.text = e.target.value; } },
    });
    return h('form', {
      class: 'answer-form',
      on: {
        submit: (e) => {
          e.preventDefault();
          submitTyped(input);
        },
      },
    },
      h('label', { for: 'answer-input' }, q.kind === 'reference' ? 'Bible reference' : 'Your answer'),
      input,
      h('button', { class: 'btn btn-burgundy btn-lg', type: 'submit', disabled: busyAction },
        busyAction ? 'Sending…' : 'Submit answer'));
  }

  async function submitTyped(input) {
    if (!session || busyAction) return;
    const text = input.value;
    if (!text.trim()) {
      notice = { kind: 'error', text: 'Please type an answer before submitting.' };
      render();
      return;
    }
    busyAction = true;
    notice = null;
    render();
    try {
      await post('/api/team/answer', { seat: session.seat, token: session.token, text });
      answerDraft = { key: '', text: '' };
    } catch (err) {
      notice = { kind: 'error', text: err.message };
    } finally {
      busyAction = false;
      render();
    }
  }

  function optionGrid(q) {
    const enabled = q.status === 'answering' && !busyAction;
    const grid = h('div', { class: 'option-grid', role: 'group', 'aria-label': 'Four options' });
    q.options.forEach((text, index) => {
      const letter = 'ABCD'[index] || String(index + 1);
      const btn = h('button', {
        type: 'button',
        class: 'option-btn',
        disabled: !enabled,
        'aria-label': 'Option ' + letter + ': ' + text,
        on: { click: () => pickOption(index) },
      },
        h('span', { class: 'option-letter', 'aria-hidden': 'true', text: letter }),
        h('span', { class: 'option-text', text }));
      grid.appendChild(btn);
    });
    return grid;
  }

  async function pickOption(index) {
    if (!session || busyAction) return;
    busyAction = true;
    notice = null;
    render();
    try {
      await post('/api/team/option', { seat: session.seat, token: session.token, index });
    } catch (err) {
      notice = { kind: 'error', text: err.message };
    } finally {
      busyAction = false;
      render();
    }
  }

  function missedHint(q) {
    if (q.kind === 'place' && q.stage === 'clue1') return 'Keep listening — the Quizmaster may release the emoji clue next.';
    if (q.kind === 'word' && q.stage === 'letters') return 'Keep listening — the Quizmaster may release a Bible-reference clue next.';
    if (q.kind === 'visual' && q.stage === 'open') return 'Keep watching — the Quizmaster may show a hint next.';
    if (q.kind === 'visual' && q.stage === 'hint') return 'Keep watching — the Quizmaster may show the four options next.';
    return 'Waiting for the Quizmaster to reveal the answer.';
  }

  function feedbackBlock(q) {
    if (q.status === 'pending') {
      const box = h('div', { class: 'feedback pending' },
        h('span', { class: 'big' }, 'Answer sent'),
        h('div', null, 'Waiting for the Quizmaster to check it…'));
      if (q.submitted) box.appendChild(h('div', null, h('span', { class: 'submitted-text', text: q.submitted })));
      return box;
    }
    if (q.status === 'correct') {
      let title = '✓ Correct!';
      if (q.award) title += ' +' + q.award.points + (q.award.points === 1 ? ' point' : ' points');
      return h('div', { class: 'feedback correct' },
        h('span', { class: 'big', text: title }),
        h('div', null, q.award && q.award.faithCard
          ? 'Your Faith Card doubled the points! Wait for the reveal.'
          : 'Well done. Waiting for the Quizmaster to reveal the answer.'));
    }
    if (q.status === 'missed') {
      return h('div', { class: 'feedback missed' },
        h('span', { class: 'big' }, '✗ Not correct this time'),
        h('div', null, missedHint(q)));
    }
    if (q.status === 'locked') {
      return h('div', { class: 'feedback locked' },
        h('span', { class: 'big' }, 'Your choice is locked in'),
        h('div', null, 'Waiting for the Quizmaster to reveal the answer.'));
    }
    return null;
  }

  function buzzCard() {
    if (view.buzz && view.buzz.timedOut) {
      return h('section', { class: 'card buzz-screen' },
        h('p', { class: 'eyebrow' }, 'Round ' + roman(view.round.number) + ' · ' + view.round.title),
        h('h1', null, 'The buzz window has closed'),
        h('p', { class: 'muted' }, 'No team buzzed in time — nobody scores this question. The Quizmaster will show the answer and move on.'));
    }
    const card = h('section', { class: 'card buzz-screen' },
      h('p', { class: 'eyebrow' }, 'Round ' + roman(view.round.number) + ' · ' + view.round.title),
      h('h1', null, 'Listen to the verse — know the reference? Buzz in!'),
      h('p', { class: 'muted' }, 'The Quizmaster reads the verse aloud. Listen carefully: if you know the exact Bible reference, press BUZZ before the other teams. The first press wins the attempt.'),
      h('button', {
        class: 'buzz-btn',
        type: 'button',
        disabled: busyAction,
        'aria-label': 'Buzz in',
        on: { click: buzzIn },
      }, 'BUZZ!'),
      h('p', { class: 'muted' }, 'The first team to press BUZZ answers within 60 seconds.'));
    if (view.buzz && view.buzz.timer) card.appendChild(timerPill(view.buzz.timer));
    return card;
  }

  async function buzzIn() {
    if (!session || busyAction) return;
    busyAction = true;
    notice = null;
    render();
    try {
      await post('/api/team/buzz', { seat: session.seat, token: session.token });
    } catch (err) {
      notice = { kind: 'error', text: err.message };
    } finally {
      busyAction = false;
      render();
    }
  }

  function turnCard(teamLabel) {
    const card = h('section', { class: 'card screen-title' },
      h('p', { class: 'eyebrow' }, 'Round ' + roman(view.round.number) + ' · ' + view.round.title),
      h('h1', null, 'Team ' + teamLabel + ' buzzed first'),
      h('p', { class: 'sub' }, 'Team ' + teamLabel + ' is giving the Bible reference. Listen to the Quizmaster.'),
      h('p', { class: 'muted' }, 'Keep this page open — it updates by itself.'));
    if (view.turn && view.turn.timer) card.appendChild(timerPill(view.turn.timer));
    return card;
  }

  function screenRevealed() {
    const r = view.reveal;
    const card = h('section', { class: 'card' });
    card.appendChild(h('p', { class: 'eyebrow' }, 'Round ' + roman(r.round) + ' · ' + r.roundTitle + ' — Answer'));
    card.appendChild(h('h1', null, 'The answer is…'));
    card.appendChild(h('p', { class: 'jumbled', text: r.answer }));
    card.appendChild(h('p', null, h('strong', null, 'Bible reference: '), r.verse));
    if (r.kind === 'reference' && r.quote) {
      card.appendChild(h('blockquote', { class: 'quote', text: r.quote }));
    }
    if (r.scorers && r.scorers.length) {
      card.appendChild(h('p', { class: 'muted' }, 'Scored: ' + r.scorers.map((s) => 'Team ' + s.label + ' +' + s.points + (s.faithCard ? ' (Faith Card × 2)' : '')).join('  ·  ')));
    } else if (r.kind === 'reference') {
      card.appendChild(h('p', { class: 'muted' }, r.addressedTeam
        ? 'Team ' + r.addressedTeam + ' buzzed but did not score.'
        : 'No team buzzed on this question.'));
    } else {
      card.appendChild(h('p', { class: 'muted' }, 'No points scored on this question.'));
    }

    if (r.kind === 'visual' && Array.isArray(r.options)) {
      const list = h('ul', { class: 'options-key', 'aria-label': 'The four options' });
      r.options.forEach((text, i) => {
        list.appendChild(h('li', { class: i === r.correctIndex ? 'correct-option' : null },
          h('span', { class: 'opt-letter', text: 'ABCD'[i] + '.' }),
          h('span', { text }),
          i === r.correctIndex ? h('span', { class: 'pill pill-good' }, '✓ Correct') : null));
      });
      card.appendChild(h('div', { class: 'q-block' }, h('h3', null, 'The options'), list));
    }

    const own = r.ownResult || { points: 0, stage: null, faithCard: false };
    if (own.points > 0) {
      card.appendChild(h('div', { class: 'feedback correct' },
        h('span', { class: 'big' }, 'Your team scored +' + own.points + (own.points === 1 ? ' point' : ' points')),
        h('div', null, own.faithCard ? 'Your Faith Card doubled these points!' : 'Well done!')));
    } else {
      card.appendChild(h('div', { class: 'feedback locked' },
        h('span', { class: 'big' }, 'No points for your team on this question'),
        h('div', null, 'Stay ready for the next question.')));
    }
    card.appendChild(h('p', { class: 'muted' }, 'Your running total: ' + r.ownTotal));
    const faith = faithPanel();
    if (faith) card.appendChild(faith);
    card.appendChild(h('p', { class: 'muted' }, 'Waiting for the Quizmaster to continue…'));
    return card;
  }

  function leaderboardTable(rows, opts) {
    opts = opts || {};
    const table = h('table', { class: 'lb-table' });
    table.appendChild(h('thead', null,
      h('tr', null,
        h('th', null, 'Rank'),
        h('th', null, 'Team'),
        opts.roundSummary ? h('th', { class: 'num' }, 'Previous rounds') : null,
        opts.roundSummary ? h('th', { class: 'num' }, 'This round') : null,
        opts.roundSummary ? h('th', null, 'Bonus') : null,
        opts.showRapid ? h('th', { class: 'num' }, 'Rapid Fire') : null,
        opts.showCorrections ? h('th', { class: 'num' }, 'Corrections') : null,
        opts.showTiebreak ? h('th', { class: 'num' }, 'Tie-break') : null,
        h('th', { class: 'num' }, 'Total'))));
    const body = h('tbody');
    for (const row of rows || []) {
      const tr = h('tr', { class: row.seat === opts.ownSeat ? 'own-row' : null });
      tr.appendChild(h('td', null,
        h('span', { class: 'rank-badge' + (row.rank === 1 ? ' rank-1' : ''), text: String(row.rank) })));
      tr.appendChild(h('td', null,
        h('span', { class: 'team-name', text: 'Team ' + row.label + (row.name ? ' — ' + row.name : '') })));
      if (opts.roundSummary) {
        // roundPoints already includes the Clean Sweep bonus; show question points only so the columns add up
        const questionPoints = (row.roundPoints != null ? row.roundPoints : 0) - (row.bonus || 0);
        tr.appendChild(h('td', { class: 'num', text: String(row.previousPoints != null ? row.previousPoints : 0) }));
        tr.appendChild(h('td', { class: 'num', text: String(questionPoints) }));
        tr.appendChild(h('td', null, row.cleanSweep
          ? h('span', { class: 'badge-clean-sweep' }, '★ Clean Sweep +' + (row.bonus || 10))
          : h('span', { class: 'muted' }, '—')));
      }
      if (opts.showRapid) tr.appendChild(h('td', { class: 'num', text: String(row.rapidPoints || 0) }));
      if (opts.showCorrections) tr.appendChild(h('td', { class: 'num', text: String(row.correctionPoints || 0) }));
      if (opts.showTiebreak) tr.appendChild(h('td', { class: 'num', text: String(row.tiebreakPoints || 0) }));
      tr.appendChild(h('td', { class: 'num total-cell', text: String(row.total) }));
      body.appendChild(tr);
    }
    table.appendChild(body);
    return table;
  }

  function hasCorrections(rows) {
    return (rows || []).some((r) => (r.correctionPoints || 0) !== 0);
  }

  function screenRoundSummary() {
    const round = view.round;
    const card = h('section', { class: 'card' });
    card.appendChild(h('p', { class: 'eyebrow' }, 'Round ' + roman(round.number) + ' complete'));
    card.appendChild(h('h1', null, round.title + ' — Standings'));
    card.appendChild(leaderboardTable(view.leaderboard, { roundSummary: true, ownSeat: view.seat, showCorrections: hasCorrections(view.leaderboard) }));
    card.appendChild(h('p', { class: 'muted' }, 'Waiting for the Quizmaster to open the next round…'));
    return card;
  }

  function screenRapidFire() {
    const card = h('section', { class: 'card' });
    card.appendChild(h('p', { class: 'eyebrow' }, 'Round V'));
    card.appendChild(h('h1', null, 'Rapid Fire'));
    card.appendChild(h('p', null, 'The Quizmaster is running the Rapid Fire round. Points appear here as soon as they are awarded.'));
    card.appendChild(leaderboardTable(view.leaderboard, { ownSeat: view.seat, showRapid: true, showCorrections: hasCorrections(view.leaderboard) }));
    return card;
  }

  function tiebreakBlock(tb) {
    const box = h('div', { class: 'card-soft' });
    box.appendChild(h('h3', null, 'Sudden-death tie-break'));
    if (tb.winner != null) {
      const won = (tb.teams || []).find((t) => t.seat === tb.winner);
      box.appendChild(h('p', null, h('strong', null, 'Won by Team ' + (won ? won.label : '?'))));
    } else if (tb.currentLabel) {
      box.appendChild(h('p', null, 'Cycle ' + tb.cycle + ' — Team ' + tb.currentLabel + ' is answering now.'));
    }
    for (const team of tb.teams || []) {
      box.appendChild(h('div', { class: 'tb-row' + (team.seat === tb.current ? ' current' : '') },
        h('span', null, 'Team ' + team.label + (team.name ? ' — ' + team.name : '') + (team.seat === tb.current ? '  ◀ answering now' : '')),
        h('span', { class: 'tb-points', text: String(team.points) })));
    }
    if (tb.log && tb.log.length) {
      const list = h('ul', { class: 'log-list', 'aria-label': 'Tie-break so far' });
      for (const entry of tb.log) {
        list.appendChild(h('li', null, 'Team ' + entry.label + ' — ' + (entry.correct ? '✓ correct (+10)' : '✗ not correct')));
      }
      box.appendChild(list);
    }
    return box;
  }

  // The engine leaves winner null for a clear leader; derive it like /screen does.
  function finalWinner(v) {
    if (v.winner) return v.winner;
    const rows = v.leaderboard || [];
    if (v.phase !== 'final' || !rows.length) return null;
    const leaders = rows.filter((r) => r.total === rows[0].total);
    return leaders.length === 1 ? leaders[0] : null;
  }

  function screenFinal() {
    const card = h('section', { class: 'card' });
    card.appendChild(h('p', { class: 'eyebrow' }, 'Final result'));
    card.appendChild(h('h1', null, 'Final standings'));
    const winner = finalWinner(view);
    if (winner) {
      card.appendChild(h('div', { class: 'winner-banner' },
        h('span', { class: 'trophy', 'aria-hidden': 'true' }, '🏆'),
        h('div', { class: 'winner-name', text: 'Winner: Team ' + winner.label + (winner.name ? ' — ' + winner.name : '') }),
        h('div', { class: 'winner-sub' }, 'Congratulations!')));
    } else if (view.tiedForFirst && view.tiedForFirst.length > 1) {
      card.appendChild(h('div', { class: 'banner banner-info' },
        'Tied for first place: ' + view.tiedForFirst.map((l) => 'Team ' + l).join(' and ') + '. A sudden-death tie-break can decide the winner.'));
    } else if (!view.tiebreak) {
      card.appendChild(h('p', { class: 'muted' }, 'The Quizmaster is finalising the result…'));
    }
    if (view.tiebreak) card.appendChild(tiebreakBlock(view.tiebreak));
    const rows = view.leaderboard || [];
    const anyRapid = rows.some((r) => (r.rapidPoints || 0) !== 0);
    const anyTb = rows.some((r) => r.tiebreakPoints > 0);
    card.appendChild(leaderboardTable(rows, { ownSeat: view.seat, showRapid: anyRapid, showTiebreak: anyTb, showCorrections: hasCorrections(rows) }));
    return card;
  }

  function screenTiebreak() {
    const tb = view.tiebreak;
    const card = h('section', { class: 'card' });
    card.appendChild(h('p', { class: 'eyebrow' }, 'Sudden-death tie-break'));
    card.appendChild(h('h1', null, 'Tie-break'));
    card.appendChild(h('p', { class: 'muted' }, 'The Quizmaster asks each tied team a question aloud. A correct answer earns 10 points. The first team to lead alone wins.'));
    if (tb) card.appendChild(tiebreakBlock(tb));
    card.appendChild(leaderboardTable(view.leaderboard, { ownSeat: view.seat, showTiebreak: true, showCorrections: hasCorrections(view.leaderboard) }));
    return card;
  }

  // ---------- Countdown ticker ----------

  function updateCountdowns() {
    const now = Date.now();
    document.querySelectorAll('[data-until]').forEach((el) => {
      const until = Number(el.getAttribute('data-until'));
      if (!Number.isFinite(until)) return;
      const ms = until - now;
      el.textContent = formatDuration(Math.max(0, ms));
      if (el.classList.contains('timer-pill')) el.classList.toggle('is-up', ms <= 0);
    });
  }
  setInterval(updateCountdowns, 250);

  window.addEventListener('focus', refreshIfTeam);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshIfTeam();
  });

  boot();
})();
