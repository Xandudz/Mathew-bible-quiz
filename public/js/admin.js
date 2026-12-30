'use strict';

// Quizmaster console for the Gospel of Matthew Bible Quiz.
// Available only on the Quizmaster laptop (the server rejects other machines).
// Step 3 layout: one instruction, one main button, rare controls under "More options".

(function () {
  const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V'];

  const app = document.getElementById('app');
  const announcer = document.getElementById('announcer');

  let view = null;
  let clockOffset = null; // serverNow - Date.now(); least-delayed sample wins
  let connLost = false;
  let stream = null;
  let busy = false;
  let notice = null; // { kind: 'error', text }
  let modal = null; // { title, body, confirmLabel, danger, requireText, onConfirm }
  let renameDraft = {}; // seat -> { teamName, captain }
  let timerDraft = { key: '', value: '' };
  let rapidDraft = {}; // seat -> typed points text, survives live updates
  let timerConfigDraft = { key: '', enabled: null, seconds: {} };
  let correctionOpen = false;
  let correctionDraft = { seat: 0, delta: '' };
  let moreOpen = false;
  let renameSeatOpen = null;
  let otherPointsOpen = {}; // seat -> bool (Rapid Fire "Other points")
  let lastStateKey = '';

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

  async function postAdmin(action, payload) {
    let res;
    try {
      res = await fetch('/api/admin/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
      });
    } catch (err) {
      throw new Error('Could not reach the quiz server. Check that the server window (Start Quiz) is still open.');
    }
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    if (!res.ok) {
      throw new Error((data && data.error) || 'Something went wrong. Please try again.');
    }
    return data || {};
  }

  async function act(action, payload) {
    if (busy) return false;
    busy = true;
    notice = null;
    render();
    let ok = false;
    try {
      await postAdmin(action, payload);
      ok = true;
    } catch (err) {
      notice = { kind: 'error', text: err.message };
    } finally {
      busy = false;
      render();
    }
    return ok;
  }

  // Ignore a second press of the SAME main button within one second so a
  // double-click cannot skip a question. A different main action that follows
  // (e.g. "Show the answer" then "Next question") is allowed straight away.
  let lastMain = { label: '', time: 0 };
  function guardedMain(label) {
    const now = Date.now();
    if (busy) return false;
    if (lastMain.label === label && now - lastMain.time < 1000) return false;
    lastMain = { label, time: now };
    return true;
  }

  // ---------- Confirm dialog ----------

  function openConfirm(opts) {
    modal = opts;
    renderModal();
  }

  function closeModal() {
    modal = null;
    renderModal();
  }

  function renderModal() {
    let root = document.getElementById('modal-root');
    if (!root) {
      root = h('div', { id: 'modal-root' });
      document.body.appendChild(root);
    }
    root.textContent = '';
    if (!modal) return;
    let typeInput = null;
    const confirmBtn = h('button', {
      class: 'btn ' + (modal.danger ? 'btn-bad' : 'btn-burgundy'),
      type: 'button',
      disabled: Boolean(modal.requireText),
      on: {
        click: () => {
          const m = modal;
          closeModal();
          if (m && m.onConfirm) m.onConfirm();
        },
      },
    }, modal.confirmLabel || 'Confirm');
    if (modal.requireText) {
      typeInput = h('input', {
        class: 'text-input modal-type-input',
        type: 'text',
        autocomplete: 'off',
        'aria-label': 'Type ' + modal.requireText + ' to confirm',
        placeholder: 'Type ' + modal.requireText,
        on: {
          input: (e) => { confirmBtn.disabled = e.target.value.trim() !== modal.requireText; },
        },
      });
    }
    const cancelBtn = h('button', {
      class: 'btn btn-ghost',
      type: 'button',
      on: { click: closeModal },
    }, 'Cancel');
    const backdrop = h('div', {
      class: 'modal-backdrop',
      on: {
        click: (e) => {
          if (e.target === e.currentTarget) closeModal();
        },
      },
    },
      h('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': modal.title },
        h('h2', null, modal.title),
        h('p', null, modal.body),
        typeInput,
        h('div', { class: 'modal-actions' }, cancelBtn, confirmBtn)));
    root.appendChild(backdrop);
    if (typeInput) typeInput.focus();
    else (modal.danger ? cancelBtn : confirmBtn).focus();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal) closeModal();
  });

  // ---------- Live stream ----------

  function applyView(v) {
    view = v;
    // A delayed push would otherwise make the countdown jump up by the delivery delay.
    const sample = (v.serverNow || Date.now()) - Date.now();
    clockOffset = clockOffset == null ? sample : Math.max(clockOffset, sample);
    const key = [
      v.phase,
      v.roundIndex,
      v.qIndex,
      v.current ? v.current.questionId : '',
      v.current ? v.current.stage : '',
      v.current ? v.current.status : '',
      v.current ? v.current.address : '',
      v.current && v.current.timedOut ? 'timeout' : '',
    ].join('|');
    if (key !== lastStateKey) {
      lastStateKey = key;
      if (notice) notice = null;
      const info = momentInfo();
      if (info && info.text !== announcer.textContent) announcer.textContent = info.text;
    }
    render();
  }

  function connect() {
    const es = new EventSource('/api/events?role=admin');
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
    es.onopen = () => {
      if (stream !== es) return;
      if (connLost) {
        connLost = false;
        render();
      }
    };
    es.onerror = () => {
      if (stream !== es) return;
      if (!connLost) {
        connLost = true;
        render();
      }
    };
  }

  // ---------- Plain-word labels ----------

  function teamLabelOf(seat) {
    const team = view.teams.find((t) => t.seat === seat);
    return team ? team.label : '?';
  }

  function teamNameOf(seat) {
    const team = view.teams.find((t) => t.seat === seat);
    return team ? 'Team ' + team.label + (team.name ? ' — ' + team.name : '') : 'Team ?';
  }

  function stageReadText(cur) {
    switch (cur.kind) {
      case 'place':
        return cur.stage === 'clue2' ? 'Team ' + teamLabelOf(cur.address) + ' is trying again with the emoji clue.'
          : 'Read the riddle aloud. Team ' + teamLabelOf(cur.address) + ' is answering.';
      case 'word':
        return cur.stage === 'clue' ? 'Team ' + teamLabelOf(cur.address) + ' is trying again with the Bible reference.'
          : 'Read the jumbled letters aloud. Team ' + teamLabelOf(cur.address) + ' is answering.';
      case 'saying':
        return 'Read the jumbled saying aloud. Team ' + teamLabelOf(cur.address) + ' is answering.';
      case 'visual':
        if (cur.stage === 'hint') return 'Team ' + teamLabelOf(cur.address) + ' is trying again with the hint.';
        if (cur.stage === 'options') return 'Team ' + teamLabelOf(cur.address) + ' is choosing from the four options.';
        return 'Read the question aloud. Team ' + teamLabelOf(cur.address) + ' is answering.';
      default:
        return 'Team ' + teamLabelOf(cur.address) + ' is answering.';
    }
  }

  // The next clue a Wrong verdict unlocks, with its button label and points.
  function nextClueFor(cur) {
    if (cur.kind === 'place' && cur.stage === 'clue1') {
      return { action: 'release-clue', label: 'Show the emoji clue', points: 5, phrase: 'Show the emoji clue so Team ' + teamLabelOf(cur.address) + ' can try again for 5 points.' };
    }
    if (cur.kind === 'word' && cur.stage === 'letters') {
      return { action: 'release-clue', label: 'Show the Bible reference', points: 5, phrase: 'Show the Bible reference so Team ' + teamLabelOf(cur.address) + ' can try again for 5 points.' };
    }
    if (cur.kind === 'visual' && cur.stage === 'open') {
      return { action: 'show-hint', label: 'Show the hint', points: 5, phrase: 'Show the hint so Team ' + teamLabelOf(cur.address) + ' can try again for 5 points.' };
    }
    if (cur.kind === 'visual' && cur.stage === 'hint') {
      return { action: 'show-options', label: 'Show the four options', points: 2, phrase: 'Show the four options so Team ' + teamLabelOf(cur.address) + ' can try again for 2 points.' };
    }
    return null;
  }

  function upcomingOwner() {
    return view.upcoming && view.upcoming.team ? view.upcoming.team : null;
  }

  // One instruction + one main button for every moment of the quiz.
  function momentInfo() {
    if (!view) return { text: 'Connecting to the quiz server…', main: null };
    const round = view.round;
    switch (view.phase) {
      case 'lobby': {
        const joined = view.teams.filter((t) => t.joined).length;
        return {
          text: 'Ask each team to open the address shown and join. ' + joined + ' of 4 are ready.',
          main: joined === 4 ? { label: 'Start the quiz', action: 'start-round' } : null,
        };
      }
      case 'round-intro': {
        const owner = upcomingOwner();
        const first = view.upcoming;
        const text = owner
          ? 'Introduce Round ' + roman(round.number) + '. Team ' + owner + ' goes first. Does Team ' + owner + ' want to play a Faith Card?'
          : 'Introduce Round ' + roman(round.number) + '. Any team can buzz first. Does any team want to play a Faith Card?';
        return { text, main: { label: 'Show question ' + (first ? first.index : 1), action: 'begin-question' } };
      }
      case 'question': {
        const cur = view.current;
        if (cur.kind === 'reference' && cur.stage === 'buzzing' && cur.buzzedTeam == null) {
          if (cur.timedOut) {
            return { text: 'No team buzzed in time — nobody scores this question. Show the answer, then move on.', main: { label: 'Show the answer', action: 'reveal' } };
          }
          return { text: 'Read the verse aloud — the buzz window is counting down. The first team to press BUZZ answers.', main: { label: 'Nobody knows: show the answer', action: 'reveal' } };
        }
        if (cur.kind === 'reference' && cur.stage === 'answering' && cur.status === 'answering' && !cur.timedOut) {
          return { text: 'Team ' + teamLabelOf(cur.address) + ' buzzed first. Ask them for the Bible reference.', main: null };
        }
        const L = teamLabelOf(cur.address);
        if (cur.timedOut && cur.status === 'answering') {
          return { text: "Time's up. Did Team " + L + ' give the right answer?', main: null };
        }
        if (cur.status === 'pending') {
          return { text: 'Team ' + L + ' has answered. Is it right?', main: null };
        }
        if (cur.status === 'answering') {
          return { text: stageReadText(cur), main: null };
        }
        if (cur.status === 'missed') {
          const clue = nextClueFor(cur);
          if (clue) return { text: 'Not correct. ' + clue.phrase, main: { label: clue.label, action: clue.action } };
          return { text: 'Show everyone the answer.', main: { label: 'Show the answer', action: 'reveal' } };
        }
        if (cur.status === 'correct') {
          return { text: 'Show everyone the answer.', main: { label: 'Show the answer', action: 'reveal' } };
        }
        return { text: 'Give the answering team a verdict: Correct or Wrong.', main: null };
      }
      case 'revealed': {
        const last = view.qIndex >= round.count - 1;
        if (last) {
          return { text: 'Read out the answer. That was the last question of this round.', main: { label: 'Show the scores', action: 'finish-round' } };
        }
        const owner = upcomingOwner();
        const text = owner
          ? 'Read out the answer. Team ' + owner + ' is next. Does Team ' + owner + ' want to play a Faith Card?'
          : 'Read out the answer. Next any team can buzz. Does any team want to play a Faith Card?';
        return { text, main: { label: 'Next question', action: 'next-question' } };
      }
      case 'round-summary': {
        const next = view.rounds[view.roundIndex + 1];
        const text = next
          ? 'Read out the scores. Round ' + roman(next.round) + ' is next.'
          : 'Read out the scores. Round V — Rapid Fire is next.';
        const label = next ? 'Go to Round ' + roman(next.round) : 'Go to Round V — Rapid Fire';
        return { text, main: { label, action: 'next-round' } };
      }
      case 'rapid-fire':
        return { text: "Ask your questions aloud. Tap a team's button to add points.", main: { label: 'Finish and show the winner', action: 'finish-round', confirm: 'rapid' } };
      case 'final': {
        const outcome = finalOutcome();
        if (outcome.kind === 'tied' && !view.tiebreak) {
          return { text: 'Teams ' + outcome.labels.join(' and ') + ' are tied. Ask each one a question.', main: { label: 'Start the tie-break', action: 'tiebreak/start' } };
        }
        if (outcome.kind === 'winner') {
          return { text: 'Announce the winner: Team ' + outcome.label + '!', main: null };
        }
        return { text: 'The quiz is complete.', main: null };
      }
      case 'tiebreak': {
        const tb = view.tiebreak;
        return { text: 'Ask Team ' + (tb ? tb.currentLabel : '?') + ' one question.', main: null };
      }
      default:
        return { text: '…', main: null };
    }
  }

  // ---------- Page shell ----------

  function headerContext() {
    if (!view) return 'Connecting…';
    const round = view.round;
    switch (view.phase) {
      case 'lobby': {
        const joined = view.teams.filter((t) => t.joined).length;
        return 'Teams joining — ' + joined + ' of 4 ready';
      }
      case 'round-intro': return 'Round ' + roman(round.number) + ' — ' + round.title;
      case 'question':
      case 'revealed': return 'Round ' + roman(round.number) + ' — ' + round.title + '  ·  Question ' + (view.qIndex + 1) + ' of ' + round.count;
      case 'round-summary': return 'Round ' + roman(round.number) + ' — complete';
      case 'rapid-fire': return 'Round V — Rapid Fire';
      case 'tiebreak': return 'Sudden-death tie-break';
      case 'final': return 'Final result';
      default: return '';
    }
  }

  function adminHeader() {
    const cur = view && view.phase === 'question' ? view.current : null;
    const bits = [];
    if (cur && cur.timer) {
      bits.push(timerReadout(cur.timer));
      bits.push(h('button', {
        class: 'btn btn-ghost btn-sm header-plus',
        type: 'button',
        disabled: busy,
        'aria-label': 'Add 15 seconds to the countdown',
        on: { click: () => act('timer/extend') },
      }, '+15 sec'));
    } else if (cur && cur.timedOut) {
      bits.push(h('span', { class: 'header-timesup' }, "⏰ Time's up"));
    }
    return h('header', { class: 'admin-header' },
      h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '✝'),
      h('span', { class: 'admin-context', text: headerContext() }),
      h('span', { class: 'spacer' }),
      bits,
      h('span', { class: 'conn-dot' + (connLost ? ' offline' : ''), text: connLost ? 'Reconnecting…' : 'Live' }));
  }

  function disconnectBanners() {
    const list = [];
    if (connLost) {
      list.push(h('div', { class: 'banner banner-warn disconnect-banner', role: 'alert' },
        'This laptop lost contact with the quiz server. Check that the black server window is still open. Retrying…'));
    }
    if (view && view.phase !== 'lobby') {
      const offline = view.teams.filter((t) => t.joined && !t.online && !t.awaitingLaptop);
      if (offline.length === 1) {
        list.push(h('div', { class: 'banner banner-warn disconnect-banner', role: 'alert' },
          "Team " + offline[0].label + "'s laptop is disconnected. Check its Wi-Fi."));
      } else if (offline.length > 1) {
        list.push(h('div', { class: 'banner banner-warn disconnect-banner', role: 'alert' },
          'The laptops of Teams ' + offline.map((t) => t.label).join(' and ') + ' are disconnected. Check their Wi-Fi.'));
      }
      const waiting = view.teams.filter((t) => t.awaitingLaptop);
      for (const team of waiting) {
        list.push(h('div', { class: 'banner banner-info disconnect-banner' },
          'Team ' + team.label + ' is waiting for a new laptop. On the new laptop, open the quiz address and tap "Team ' + team.label + ' — ' + (team.name || '') + ' · tap to continue".'));
      }
    }
    return list;
  }

  function faithInlineButtons() {
    if (!view || (view.phase !== 'round-intro' && view.phase !== 'revealed')) return [];
    const buttons = [];
    for (const team of view.teams) {
      if (!team.canArmFaith) continue;
      buttons.push(h('button', {
        class: 'btn faith-inline ' + (team.faithArmed ? 'btn-good' : 'btn-gold'),
        type: 'button',
        disabled: busy,
        'aria-label': team.faithArmed ? 'Cancel the Faith Card played by Team ' + team.label : 'Team ' + team.label + ' plays a Faith Card',
        on: { click: () => act('faith-card', { seat: team.seat, armed: !team.faithArmed }) },
      }, team.faithArmed
        ? '✓ Team ' + team.label + "'s Faith Card is played — press to cancel"
        : 'Team ' + team.label + ' plays a Faith Card (' + team.faithCards + ' left)'));
    }
    return buttons;
  }

  function instructionBar() {
    const info = momentInfo();
    const bar = h('div', { class: 'instruction-bar' },
      h('span', { class: 'instruction-label' }, 'DO THIS NOW:'),
      h('span', { class: 'instruction-text', text: info.text }));
    const faith = faithInlineButtons();
    if (faith.length) bar.appendChild(h('span', { class: 'instruction-faith' }, faith));
    return bar;
  }

  function mainButton() {
    const info = momentInfo();
    if (!info.main) return h('span', { class: 'main-placeholder' });
    const m = info.main;
    return h('button', {
      class: 'btn btn-burgundy btn-main',
      type: 'button',
      disabled: busy,
      on: {
        click: () => {
          if (!guardedMain(m.label)) return;
          if (m.confirm === 'rapid') confirmFinishRapid();
          else act(m.action, m.payload);
        },
      },
    }, m.label);
  }

  function footer() {
    return h('footer', { class: 'admin-footer' },
      h('button', {
        class: 'btn btn-ghost btn-foot',
        type: 'button',
        disabled: busy || !view.canUndoLast,
        title: (view.canUndoLast ? 'Undo: ' + (view.lastHistoryLabel || 'last step') : 'Nothing to undo yet')
          + (view.historyCount ? ' (' + view.historyCount + ' steps kept)' : ''),
        on: { click: () => act('undo-last') },
      }, 'Undo last step'),
      h('button', {
        class: 'btn btn-ghost btn-foot',
        type: 'button',
        'aria-expanded': moreOpen ? 'true' : 'false',
        on: { click: () => { moreOpen = !moreOpen; render(); } },
      }, 'More options'),
      h('span', { class: 'spacer' }),
      mainButton());
  }

  function scoreStrip() {
    const strip = h('div', { class: 'score-strip', 'aria-label': 'Team scores' });
    const cur = view.phase === 'question' ? view.current : null;
    const tbCurrent = view.tiebreak && view.phase === 'tiebreak' ? view.tiebreak.current : null;
    for (const team of view.teams) {
      const isTurn = (cur && cur.address === team.seat) || tbCurrent === team.seat;
      const dotClass = team.awaitingLaptop ? 'offline' : (team.online ? 'online' : (team.joined ? 'offline' : ''));
      const cell = h('div', { class: 'score-cell' + (isTurn ? ' is-turn' : '') },
        h('span', { class: 'status-dot ' + dotClass, 'aria-hidden': 'true' }),
        h('span', { class: 'score-name', text: team.label + (team.name ? ' · ' + team.name : '') }),
        isTurn ? h('span', { class: 'score-turn' }, '(answering)') : null,
        h('span', { class: 'score-total', text: String(team.total) }));
      strip.appendChild(cell);
    }
    return strip;
  }

  // The page is rebuilt on every server update; remember where the Quizmaster
  // was typing so the cursor, selection and focus survive the rebuild.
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
    app.textContent = '';
    const shell = h('div', { class: 'admin-shell' });
    app.appendChild(shell);
    shell.appendChild(adminHeader());
    const banners = h('div', { class: 'admin-banners' });
    for (const banner of disconnectBanners()) banners.appendChild(banner);
    if (notice) {
      banners.appendChild(h('div', { class: 'banner banner-error disconnect-banner', role: 'alert', text: notice.text }));
    }
    shell.appendChild(banners);
    if (!view) {
      shell.appendChild(h('div', { class: 'admin-content' },
        h('section', { class: 'card' },
          h('p', { class: 'muted', text: connLost ? 'Connection to the quiz server was lost. Retrying…' : 'Connecting to the quiz server…' }))));
      updateCountdowns();
      restoreFocus(focus);
      return;
    }
    shell.appendChild(instructionBar());
    const content = h('main', { class: 'admin-content' });
    shell.appendChild(content);
    switch (view.phase) {
      case 'lobby': buildLobby(content); break;
      case 'round-intro': buildRoundIntro(content); break;
      case 'question': buildQuestion(content, false); break;
      case 'revealed': buildQuestion(content, true); break;
      case 'round-summary': buildRoundSummary(content); break;
      case 'rapid-fire': buildRapidFire(content); break;
      case 'final': buildFinal(content); break;
      case 'tiebreak': buildTiebreak(content); break;
      default:
        content.appendChild(h('section', { class: 'card' }, h('p', { class: 'muted', text: 'Unknown stage of the quiz.' })));
    }
    if (view.phase !== 'lobby') shell.appendChild(scoreStrip());
    shell.appendChild(footer());
    if (moreOpen) app.appendChild(moreDrawer());
    updateCountdowns();
    restoreFocus(focus);
  }

  function timerReadout(timer) {
    if (timer.paused) {
      return h('span', {
        class: 'timer-readout is-paused',
        text: 'Paused ' + formatDuration(Math.max(0, timer.remainingMs || 0)),
      });
    }
    const localDeadline = timer.endsAt - clockOffset;
    const remaining = timer.remainingMs != null ? timer.remainingMs : localDeadline - Date.now();
    return h('span', {
      class: 'timer-readout' + (remaining <= 0 ? ' is-up' : ''),
      dataset: { until: String(localDeadline) },
      text: formatDuration(Math.max(0, remaining)),
    });
  }

  // ---------- Shared question blocks ----------

  function letterTiles(letters) {
    const text = String(letters || '').trim();
    const tokens = text.includes(' ') ? text.split(/\s+/) : text.split('');
    const wrap = h('div', { class: 'letters-tiles', role: 'img', 'aria-label': 'Jumbled letters: ' + tokens.join(', ') });
    for (const token of tokens) {
      wrap.appendChild(h('span', { class: 'letter-tile', 'aria-hidden': 'true', text: token }));
    }
    return wrap;
  }

  // stage is the live step of the question on screen; null means preview or
  // reveal, so show every clue.
  function questionDetails(q, stage) {
    const box = h('div', { class: 'q-block' });
    if (q.kind === 'place') {
      box.appendChild(h('h3', null, 'Riddle — 10 points'));
      box.appendChild(h('p', { class: 'riddle', text: q.clue1 }));
      if (stage == null || stage === 'clue2') {
        box.appendChild(h('h3', null, 'Emoji clue — 5 points'));
        box.appendChild(h('div', { class: 'emoji-clue', role: 'img', 'aria-label': 'Emoji clue for the Quizmaster', text: q.clue2Emoji }));
        if (q.clue2Text) box.appendChild(h('p', { class: 'muted', text: 'Emoji description: ' + q.clue2Text }));
      } else {
        box.appendChild(h('p', { class: 'muted', text: 'The emoji clue stays hidden until you press "Show the emoji clue" after a Wrong verdict.' }));
      }
    } else if (q.kind === 'word') {
      box.appendChild(h('h3', null, 'Jumbled letters — 10 points'));
      box.appendChild(letterTiles(q.letters));
      if (q.clue) {
        if (stage == null || stage === 'clue') {
          box.appendChild(h('div', { class: 'clue-box' }, h('strong', null, 'Bible reference — 5 points: '), q.clue));
        } else {
          box.appendChild(h('p', { class: 'muted', text: 'The Bible reference stays hidden until you press "Show the Bible reference" after a Wrong verdict.' }));
        }
      }
    } else if (q.kind === 'saying') {
      box.appendChild(h('h3', null, 'Jumbled saying — 10 points'));
      box.appendChild(h('p', { class: 'jumbled', text: q.jumbled }));
      box.appendChild(h('p', { class: 'card-note' }, 'Saying — one attempt. No clue after a Wrong verdict; the answer is revealed instead.'));
    } else if (q.kind === 'reference') {
      box.appendChild(h('h3', null, 'Verse to read aloud — 10 points'));
      box.appendChild(h('blockquote', { class: 'quote', text: q.quote }));
      if (q.source) box.appendChild(h('p', { class: 'muted', text: 'Source: ' + q.source }));
    } else if (q.kind === 'visual') {
      box.appendChild(h('p', { class: 'q-prompt', text: q.prompt }));
      if (q.image) box.appendChild(h('img', { class: 'q-image-thumb', src: q.image, alt: 'Picture for the question' }));
      const hintOpen = stage == null || stage === 'hint' || stage === 'options';
      const optionsOpen = stage == null || stage === 'options';
      if (q.hint && hintOpen) {
        box.appendChild(h('div', { class: 'clue-box' }, h('strong', null, 'Hint — 5 points: '), q.hint));
      }
      if (Array.isArray(q.options) && optionsOpen) {
        box.appendChild(h('h3', null, 'Four options — 2 points'));
        const list = h('ul', { class: 'options-key', 'aria-label': 'Four options' });
        q.options.forEach((text, i) => {
          list.appendChild(h('li', { class: i === q.correctIndex ? 'correct-option' : null },
            h('span', { class: 'opt-letter', text: 'ABCD'[i] + '.' }),
            h('span', { text }),
            i === q.correctIndex ? h('span', { class: 'pill pill-good' }, '✓ Correct') : null));
        });
        box.appendChild(list);
      }
      if (!hintOpen) {
        box.appendChild(h('p', { class: 'muted', text: 'The hint and four options stay hidden until you press "Show the hint" and "Show the four options" after Wrong verdicts.' }));
      } else if (!optionsOpen) {
        box.appendChild(h('p', { class: 'muted', text: 'The four options stay hidden until you press "Show the four options" after a Wrong verdict on the hint.' }));
      }
    }
    return box;
  }

  function answerKey(q) {
    const key = h('div', { class: 'answer-key' },
      h('div', { class: 'ak-label' }, 'Answer — only you can see this'),
      h('div', { class: 'ak-answer', text: q.answer }));
    if (Array.isArray(q.accepted) && q.accepted.length) {
      key.appendChild(h('div', { class: 'ak-row' }, h('strong', null, 'Accepted: '), q.accepted.join('  ·  ')));
    }
    if (q.verse) key.appendChild(h('div', { class: 'ak-row' }, h('strong', null, 'Bible reference: '), q.verse));
    if (q.clue2Explanation) {
      key.appendChild(h('div', { class: 'ak-row ak-derive' }, h('strong', null, 'How the emoji clue leads to the answer: '), q.clue2Explanation));
    }
    return key;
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
      const tr = h('tr', null);
      const rank = row.dispRank != null ? row.dispRank : row.rank;
      tr.appendChild(h('td', null,
        h('span', { class: 'rank-badge' + (rank === 1 ? ' rank-1' : ''), text: String(rank) })));
      tr.appendChild(h('td', null,
        h('span', { class: 'team-name', text: 'Team ' + row.label + (row.name ? ' — ' + row.name : '') }),
        h('span', { class: 'team-sub', text: 'Captain: ' + (row.captain || '—') })));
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

  function withFinalOrder(rows) {
    const copy = (rows || []).map((r) => ({ ...r }));
    copy.sort((a, b) => {
      return b.total - a.total || a.seat - b.seat;
    });
    // Competition ranking: teams level on points share the same rank (2, 2, 2).
    copy.forEach((r) => { r.dispRank = 1 + copy.filter((o) => o.total > r.total).length; });
    return copy;
  }

  function hasCorrections(rows) {
    return (rows || []).some((r) => (r.correctionPoints || 0) !== 0);
  }

  // ---------- Lobby ----------

  function openAudienceScreen() {
    window.open('/screen', 'quiz-audience', 'width=1280,height=800');
  }

  function buildLobby(main) {
    const card = h('section', { class: 'card lobby-card' });
    card.appendChild(h('p', null, 'On each team laptop, open Chrome or Edge and type one of these addresses. The team laptops must be on the same Wi-Fi as this laptop:'));
    const urlBox = h('div', { class: 'join-urls' });
    for (const url of view.joinUrls || []) {
      urlBox.appendChild(h('div', { class: 'join-url', text: url }));
    }
    card.appendChild(urlBox);
    const grid = h('div', { class: 'team-cards' });
    for (const team of view.teams) grid.appendChild(lobbyTeamCard(team));
    card.appendChild(grid);
    card.appendChild(h('p', { class: 'muted' }, 'Each team picks its own letter (A, B, C or D) and enters a team name and Captain name. To fix a name or remove a team, use More options below.'));
    card.appendChild(h('div', { class: 'admin-form-row' },
      h('button', {
        class: 'btn btn-gold',
        type: 'button',
        on: { click: openAudienceScreen },
      }, 'Open the audience screen')));
    main.appendChild(card);
  }

  function lobbyTeamCard(team) {
    const card = h('div', { class: 'tcard' });
    const dotClass = team.awaitingLaptop ? 'offline' : (team.online ? 'online' : (team.joined ? 'offline' : ''));
    const dotText = team.awaitingLaptop ? 'Waiting for new laptop' : (team.online ? 'Online' : (team.joined ? 'Offline' : 'Not joined'));
    card.appendChild(h('div', { class: 'tcard-head' },
      h('span', { class: 'tcard-team' }, 'Team ' + team.label),
      h('span', { class: 'status-dot ' + dotClass }, dotText)));
    if (!team.joined) {
      card.appendChild(h('p', { class: 'tcard-sub' }, 'Waiting for this team to join from its laptop…'));
      return card;
    }
    card.appendChild(h('div', { class: 'tcard-name', text: team.name }));
    card.appendChild(h('div', { class: 'tcard-sub', text: 'Captain: ' + team.captain }));
    card.appendChild(h('div', { class: 'tcard-stats' },
      h('span', { class: 'pill pill-gold' }, 'Faith Cards: ' + team.faithCards)));
    return card;
  }

  // ---------- Round intro ----------

  function roundInstruction(round) {
    switch (round.key) {
      case 'pehchaan':
        return 'Each question belongs to one team — A, B, C, D in order, twice round. Read the riddle aloud (10 points). After a Wrong verdict you can show the emoji clue (5 points) and the same team tries again. Spoken answers count: press Correct or Wrong at any time.';
      case 'unscramble':
        return 'Each question belongs to one team — A, B, C, D in order, twice round. Questions 1–4 are single words: 30 seconds for 10 points, then the Bible reference for 5 after a Wrong verdict. Questions 5–8 are sayings of Jesus: 60 seconds for 10 points, no clue — a Wrong verdict or time-out reveals the answer. Spoken answers count.';
      case 'fastest-finger':
        return 'Read the verse aloud — the teams only hear it. The first team to press BUZZ gives the Bible reference within 60 seconds for 10 points. Spoken answers count. If nobody buzzes, pick a team under More options.';
      case 'visual':
        return 'Each picture belongs to one team — A, B, C, D in order, twice round. Open answer (10 points), then the hint (5) and the four options (2) after Wrong verdicts. A tap on an option is marked automatically; a spoken choice can be marked too.';
      default:
        return '';
    }
  }

  function buildRoundIntro(main) {
    const round = view.round;
    const card = h('section', { class: 'card' });
    card.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Round ' + roman(round.number) + ' — ' + round.title),
      h('h2', null, round.subtitle)));
    const rules = roundInstruction(round);
    if (rules) card.appendChild(h('div', { class: 'card-note' }, rules));
    if (view.upcoming) {
      const up = view.upcoming;
      const preview = h('div', { class: 'card-soft preview-box' });
      preview.appendChild(h('p', { class: 'eyebrow' }, 'Question ' + up.index + ' of ' + up.total + (up.team ? ' — Team ' + up.team + ' answers' : ' — all teams buzz')));
      preview.appendChild(questionDetails(up.question, null));
      preview.appendChild(answerKey(up.question));
      card.appendChild(preview);
    }
    main.appendChild(card);
  }

  // ---------- Question / revealed ----------

  function verdictWorth(cur) {
    const stage = cur.answer ? cur.answer.stage : cur.stage;
    const base = cur.points[stage];
    if (base == null) return null;
    const doubled = cur.address != null && (cur.doubledTeams || []).includes(cur.address);
    return base * (doubled ? 2 : 1);
  }

  function verdictButtons(cur, seat, correctLabel) {
    const worth = verdictWorth(cur);
    return h('div', { class: 'verdict-buttons' },
      h('button', {
        class: 'btn btn-good btn-verdict',
        type: 'button',
        disabled: busy,
        on: { click: () => act('judge', { seat, correct: true }) },
      }, correctLabel || ('✓ Correct' + (worth != null ? ' +' + worth : ''))),
      h('button', {
        class: 'btn btn-bad btn-verdict',
        type: 'button',
        disabled: busy,
        on: { click: () => act('judge', { seat, correct: false }) },
      }, '✗ Wrong'));
  }

  function teamPanel(cur, revealed) {
    const panel = h('section', { class: 'card team-panel' });
    if (cur.kind === 'reference' && cur.stage === 'buzzing' && cur.buzzedTeam == null && !revealed) {
      if (cur.timedOut) {
        panel.appendChild(h('h2', null, 'Buzz window closed'));
        panel.appendChild(h('div', { class: 'card-bad' }, 'No team buzzed in time — no points on this question.'));
        return panel;
      }
      panel.appendChild(h('h2', null, 'Buzzers open'));
      panel.appendChild(h('p', null, 'The first team to press BUZZ on its laptop answers. If nobody buzzes before the window closes, nobody scores. You can also pick a team under More options, or press "Nobody knows: show the answer".'));
      return panel;
    }
    const team = view.teams.find((t) => t.seat === cur.address);
    panel.appendChild(h('h2', null, team ? 'Team ' + team.label + (team.name ? ' — ' + team.name : '') : 'Team'));
    if (revealed) {
      const entry = view.results && view.results[cur.questionId] && view.results[cur.questionId].bySeat
        ? view.results[cur.questionId].bySeat[cur.address] : null;
      panel.appendChild(entry
        ? h('div', { class: 'card-good' }, h('strong', null, 'Correct! +' + entry.points + ' points' + (entry.faithCard ? ' (Faith Card × 2)' : '')))
        : h('div', { class: 'card-soft' }, 'No points on this question.'));
      panel.appendChild(h('p', { class: 'muted' }, 'The answer is now shown on every team screen.'));
      return panel;
    }
    if (cur.answer && cur.answer.text) {
      panel.appendChild(h('div', { class: 'submitted-box' },
        h('div', { class: 'eyebrow' }, 'They typed:'),
        h('div', { class: 'sb-text', text: '“' + cur.answer.text + '”' })));
    } else {
      panel.appendChild(h('p', { class: 'muted' }, 'Nothing typed yet — a spoken answer counts too.'));
    }
    if (cur.timedOut && cur.status === 'answering') {
      panel.appendChild(h('div', { class: 'card-bad' }, "⏰ Time's up — the answer box is closed. You still decide: the Captain may have spoken just in time."));
    }
    if ((cur.doubledTeams || []).includes(cur.address)) {
      panel.appendChild(h('p', { class: 'faith-armed-note' }, 'Faith Card played — a correct answer is worth double points.'));
    }
    if (cur.status === 'answering' || cur.status === 'pending') {
      panel.appendChild(verdictButtons(cur, cur.address));
      if (cur.kind === 'visual' && cur.stage === 'options') {
        panel.appendChild(h('p', { class: 'muted' }, 'A tap on one of the four options is marked automatically. You can also mark a spoken choice here.'));
      }
    } else if (cur.status === 'correct') {
      const worth = verdictWorth(cur);
      panel.appendChild(h('div', { class: 'card-good' }, h('strong', null, 'Correct!' + (worth != null ? ' +' + worth + ' points' : ''))));
    } else if (cur.status === 'missed') {
      panel.appendChild(h('div', { class: 'card-bad' }, h('strong', null, 'Wrong — no points at this step.')));
    }
    return panel;
  }

  function buildQuestion(main, revealed) {
    const cur = view.current;
    const q = cur.question;
    const grid = h('div', { class: 'question-grid' });

    const read = h('section', { class: 'card read-panel' });
    read.appendChild(h('p', { class: 'eyebrow' }, 'Read aloud'));
    read.appendChild(questionDetails(q, revealed ? null : cur.stage));
    read.appendChild(answerKey(q));
    if (revealed) {
      const res = view.results && view.results[cur.questionId];
      const entry = res && res.bySeat ? res.bySeat[cur.address] : null;
      read.appendChild(entry
        ? h('div', { class: 'card-good' }, h('strong', null, 'Scored: '), 'Team ' + teamLabelOf(cur.address) + ' +' + entry.points + (entry.faithCard ? ' (Faith Card × 2)' : ''))
        : h('div', { class: 'card-soft' }, h('strong', null, 'Scored: '), 'No team scored on this question.'));
    }
    grid.appendChild(read);
    grid.appendChild(teamPanel(cur, revealed));
    main.appendChild(grid);
  }

  // ---------- Round summary ----------

  function buildRoundSummary(main) {
    const card = h('section', { class: 'card' });
    card.appendChild(h('p', { class: 'muted' },
      'Previous rounds = points carried in. This round = points scored now, plus any Clean Sweep bonus (+10 for getting every own question right). The same table shows on every team screen.'));
    card.appendChild(leaderboardTable(view.standings || [], { roundSummary: true, showCorrections: hasCorrections(view.standings) }));
    main.appendChild(card);
  }

  // ---------- Rapid Fire ----------

  function buildRapidFire(main) {
    const grid = h('div', { class: 'rapid-grid' });
    for (const team of view.teams) {
      const rc = h('div', { class: 'rapid-card' });
      rc.appendChild(h('div', { class: 'rapid-label' }, 'Team ' + team.label + (team.name ? ' — ' + team.name : '')));
      rc.appendChild(h('div', { class: 'rapid-points', text: (team.rapidPoints > 0 ? '+' : '') + team.rapidPoints }));
      rc.appendChild(h('div', { class: 'tcard-sub', text: 'Rapid Fire points · Overall total ' + team.total }));
      rc.appendChild(h('div', { class: 'rapid-buttons' },
        h('button', {
          class: 'btn btn-good btn-rapid',
          type: 'button',
          disabled: busy,
          on: { click: () => act('rapid/points', { seat: team.seat, delta: 10 }) },
        }, '+10'),
        h('button', {
          class: 'btn btn-rapid',
          type: 'button',
          disabled: busy,
          on: { click: () => act('rapid/points', { seat: team.seat, delta: 5 }) },
        }, '+5'),
        h('button', {
          class: 'btn btn-bad btn-rapid',
          type: 'button',
          disabled: busy,
          on: { click: () => act('rapid/points', { seat: team.seat, delta: -5 }) },
        }, '−5')));
      const open = Boolean(otherPointsOpen[team.seat]);
      rc.appendChild(h('button', {
        class: 'btn btn-ghost btn-sm',
        type: 'button',
        'aria-expanded': open ? 'true' : 'false',
        on: { click: () => { otherPointsOpen[team.seat] = !open; render(); } },
      }, open ? 'Hide other points' : 'Other points'));
      if (open) {
        const pointsInput = h('input', {
          class: 'rapid-input',
          type: 'number',
          step: '1',
          placeholder: 'e.g. 7 or -2',
          value: rapidDraft[team.seat] || '',
          'aria-label': 'Other points for Team ' + team.label,
          on: { input: (e) => { rapidDraft[team.seat] = e.target.value; } },
        });
        rc.appendChild(h('div', { class: 'rapid-custom' },
          pointsInput,
          h('button', {
            class: 'btn',
            type: 'button',
            disabled: busy,
            on: {
              click: async () => {
                const ok = await act('rapid/points', { seat: team.seat, delta: Number(rapidDraft[team.seat] || '') });
                if (ok) {
                  rapidDraft[team.seat] = '';
                  render();
                }
              },
            },
          }, 'Add points')));
      }
      grid.appendChild(rc);
    }
    main.appendChild(grid);
    const log = view.rapidLog || [];
    if (log.length) {
      const recent = log.slice(-4).reverse();
      main.appendChild(h('p', { class: 'muted rapid-recent' },
        'Recent: ' + recent.map((entry) => 'Team ' + teamLabelOf(entry.seat) + ' ' + (entry.delta > 0 ? '+' : '') + entry.delta).join('  ·  ')));
    }
  }

  function confirmFinishRapid() {
    openConfirm({
      title: 'Finish Round V?',
      body: 'The final standings will be shown on all team screens. If two teams are tied for first place, you can run a sudden-death tie-break next.',
      confirmLabel: 'Show final standings',
      onConfirm: () => act('finish-round'),
    });
  }

  // ---------- Final / tie-break ----------

  function finalOutcome() {
    if (view.winner != null) {
      const team = view.teams.find((t) => t.seat === view.winner);
      return { kind: 'winner', seat: view.winner, label: team ? team.label : '?', name: team ? team.name : '' };
    }
    const rows = view.standings || [];
    if (!rows.length) return { kind: 'none' };
    const top = rows[0].total;
    const tiedRows = rows.filter((r) => r.total === top);
    if (tiedRows.length > 1) {
      return { kind: 'tied', labels: tiedRows.map((r) => r.label), seats: tiedRows.map((r) => r.seat), total: top };
    }
    return { kind: 'winner', seat: rows[0].seat, label: rows[0].label, name: rows[0].name };
  }

  function tiebreakSummary(tb) {
    const box = h('div', { class: 'card-soft' });
    if (tb.winner != null) {
      box.appendChild(h('p', null, h('strong', null, 'Tie-break won by ' + teamNameOf(tb.winner))));
    }
    for (const team of tb.teams || []) {
      box.appendChild(h('div', { class: 'tb-row' + (team.seat === tb.current ? ' current' : '') },
        h('span', null, 'Team ' + team.label + (team.name ? ' — ' + team.name : '') + (team.seat === tb.current ? '  ◀ answering now' : '')),
        h('span', { class: 'tb-points', text: String(team.points) })));
    }
    if (tb.log && tb.log.length) {
      const list = h('ul', { class: 'log-list' });
      tb.log.slice(-6).forEach((entry, i) => {
        list.appendChild(h('li', null, (i + 1) + '. Team ' + entry.label + ' — ' + (entry.correct ? '✓ correct (+10)' : '✗ wrong')));
      });
      box.appendChild(list);
    }
    return box;
  }

  function buildFinal(main) {
    const card = h('section', { class: 'card' });
    const outcome = finalOutcome();
    if (outcome.kind === 'winner') {
      card.appendChild(h('div', { class: 'winner-banner' },
        h('span', { class: 'trophy', 'aria-hidden': 'true' }, '🏆'),
        h('div', { class: 'winner-name', text: 'Winner: Team ' + outcome.label + (outcome.name ? ' — ' + outcome.name : '') }),
        h('div', { class: 'winner-sub' }, 'The quiz is complete. Well done, everyone!')));
    } else if (outcome.kind === 'tied') {
      card.appendChild(h('div', { class: 'card-gold' },
        h('h2', null, 'Tied for first place'),
        h('p', null,
          'Team ' + outcome.labels.join(' and Team ') + ' are level on ' + outcome.total + ' points. '
          + 'Start the tie-break to decide a single winner, or leave it as a shared first place.')));
    }
    if (view.tiebreak) card.appendChild(tiebreakSummary(view.tiebreak));
    const rows = withFinalOrder(view.standings);
    const anyRapid = rows.some((r) => (r.rapidPoints || 0) !== 0);
    const anyTb = rows.some((r) => r.tiebreakPoints > 0);
    card.appendChild(leaderboardTable(rows, { showRapid: anyRapid, showTiebreak: anyTb, showCorrections: hasCorrections(rows) }));
    main.appendChild(card);
  }

  function buildTiebreak(main) {
    const tb = view.tiebreak;
    const grid = h('div', { class: 'question-grid' });
    const left = h('section', { class: 'card read-panel' });
    left.appendChild(h('h2', null, 'Sudden-death tie-break — cycle ' + tb.cycle));
    left.appendChild(h('p', null, 'Ask this team one question aloud. A team wins as soon as it leads alone at the end of a full cycle.'));
    for (const team of tb.teams || []) {
      left.appendChild(h('div', { class: 'tb-row' + (team.seat === tb.current ? ' current' : '') },
        h('span', null, 'Team ' + team.label + (team.name ? ' — ' + team.name : '') + (team.seat === tb.current ? '  ◀ answering now' : '')),
        h('span', { class: 'tb-points', text: String(team.points) })));
    }
    if (tb.log && tb.log.length) {
      const list = h('ul', { class: 'log-list' });
      tb.log.slice(-6).forEach((entry, i) => {
        list.appendChild(h('li', null, (i + 1) + '. Team ' + entry.label + ' — ' + (entry.correct ? '✓ correct (+10)' : '✗ wrong')));
      });
      left.appendChild(list);
    }
    grid.appendChild(left);
    const right = h('section', { class: 'card team-panel' });
    const curTeam = view.teams.find((t) => t.seat === tb.current);
    right.appendChild(h('h2', null, 'Team ' + tb.currentLabel + (curTeam && curTeam.name ? ' — ' + curTeam.name : '')));
    right.appendChild(h('p', { class: 'muted' }, 'Spoken answer — mark it here.'));
    if (tb.current != null) {
      right.appendChild(h('div', { class: 'verdict-buttons' },
        h('button', {
          class: 'btn btn-good btn-verdict',
          type: 'button',
          disabled: busy,
          on: { click: () => act('tiebreak/award', { seat: tb.current, correct: true }) },
        }, '✓ Correct +10'),
        h('button', {
          class: 'btn btn-bad btn-verdict',
          type: 'button',
          disabled: busy,
          on: { click: () => act('tiebreak/award', { seat: tb.current, correct: false }) },
        }, '✗ Wrong')));
    }
    grid.appendChild(right);
    main.appendChild(grid);
  }

  // ---------- More options drawer ----------

  function drawerSection(title, ...children) {
    const box = h('div', { class: 'drawer-section' });
    box.appendChild(h('h3', null, title));
    appendAll(box, children);
    return box;
  }

  function moreDrawer() {
    const drawer = h('div', { class: 'more-drawer', role: 'dialog', 'aria-label': 'More options' });
    drawer.appendChild(h('div', { class: 'drawer-head' },
      h('h2', null, 'More options'),
      h('button', {
        class: 'btn btn-ghost btn-sm',
        type: 'button',
        on: { click: () => { moreOpen = false; render(); } },
      }, 'Close')));
    const body = h('div', { class: 'drawer-body' });
    drawer.appendChild(body);

    // Teams: laptop swap always; rename and remove in the lobby.
    const teamBits = [];
    for (const team of view.teams) {
      if (!team.joined) continue;
      teamBits.push(h('div', { class: 'drawer-team-row' },
        h('span', { class: 'drawer-team-name', text: 'Team ' + team.label + (team.name ? ' — ' + team.name : '') }),
        team.awaitingLaptop
          ? h('span', { class: 'muted' }, 'Waiting for the new laptop to tap in.')
          : h('button', {
            class: 'btn btn-sm',
            type: 'button',
            disabled: busy,
            on: { click: () => confirmReplaceLaptop(team) },
          }, 'Use a new laptop')));
      if (!team.online && !team.awaitingLaptop) {
        teamBits.push(h('div', { class: 'drawer-team-row' },
          h('span', { class: 'muted' }, 'Offline. An open team window reconnects by itself. If its window was closed, press "Use a new laptop", then on that laptop open the quiz address and tap the gold continue button — score and Faith Cards are kept.')));
      }
      if (view.phase === 'lobby') {
        teamBits.push(h('div', { class: 'drawer-team-row' },
          h('button', {
            class: 'btn btn-ghost btn-sm',
            type: 'button',
            on: { click: () => { renameSeatOpen = renameSeatOpen === team.seat ? null : team.seat; render(); } },
          }, renameSeatOpen === team.seat ? 'Hide name change' : 'Change a team name'),
          h('button', {
            class: 'btn btn-ghost btn-sm',
            type: 'button',
            disabled: busy,
            on: { click: () => confirmRemoveTeam(team) },
          }, 'Remove this team')));
        if (renameSeatOpen === team.seat) teamBits.push(renameForm(team));
      }
    }
    if (teamBits.length) body.appendChild(drawerSection('Teams', teamBits));

    // Audience / projector screen.
    body.appendChild(drawerSection('Audience screen',
      h('p', { class: 'muted' }, 'Opens the projector view in a separate window — drag it onto the big screen. It also works from any laptop on the same Wi-Fi at /screen.'),
      h('button', {
        class: 'btn btn-sm btn-gold',
        type: 'button',
        on: { click: openAudienceScreen },
      }, 'Open the audience screen')));

    // Correct a score.
    body.appendChild(drawerSection('Correct a score',
      h('p', { class: 'muted' }, 'Add or take away points for any team at any time. Use a negative number to take points away.'),
      h('button', {
        class: 'btn btn-sm',
        type: 'button',
        on: { click: () => { correctionOpen = !correctionOpen; render(); } },
      }, correctionOpen ? 'Hide score correction' : 'Open score correction'),
      correctionOpen ? correctionPanel() : null));

    // Round countdown settings (round intro only).
    if (view.phase === 'round-intro') {
      const timerBox = roundTimerControls(view.round);
      if (timerBox) body.appendChild(drawerSection('Countdown for this round', timerBox));
    }

    // Timer controls during a question.
    if (view.phase === 'question') {
      const cur = view.current;
      const tkey = cur.questionId + ':' + cur.stage;
      if (timerDraft.key !== tkey) {
        timerDraft = { key: tkey, value: cur.defaultSeconds != null ? String(cur.defaultSeconds) : '' };
      }
      const secondsInput = h('input', {
        class: 'text-input text-input-narrow',
        type: 'number',
        min: '5',
        max: '300',
        step: '1',
        value: timerDraft.value,
        'aria-label': 'Timer seconds',
        disabled: busy,
        on: { input: (e) => { timerDraft.value = e.target.value; } },
      });
      const timerBits = [];
      if (cur.canStartTimer) {
        timerBits.push(h('div', { class: 'admin-form-row' },
          secondsInput,
          h('button', {
            class: 'btn btn-sm',
            type: 'button',
            disabled: busy,
            on: { click: startTimer },
          }, 'Start the timer')));
      }
      if (cur.timer && cur.timer.paused) {
        timerBits.push(h('button', {
          class: 'btn btn-sm btn-gold',
          type: 'button',
          disabled: busy,
          on: { click: () => act('timer/resume') },
        }, 'Continue timer'));
      }
      if (cur.timer) {
        timerBits.push(h('button', {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          disabled: busy,
          on: { click: () => act('timer/cancel') },
        }, 'Stop the timer'));
      }
      if (timerBits.length) body.appendChild(drawerSection('Timer', timerBits));

      if (cur.kind === 'reference' && cur.stage === 'buzzing' && cur.buzzedTeam == null) {
        const pick = [];
        for (const team of view.teams) {
          if (!team.joined) continue;
          pick.push(h('button', {
            class: 'btn btn-sm',
            type: 'button',
            disabled: busy,
            on: { click: () => { moreOpen = false; act('pick-team', { seat: team.seat }); } },
          }, 'Team ' + team.label));
        }
        body.appendChild(drawerSection('No team buzzed? Pick the team that answers', h('div', { class: 'admin-form-row' }, pick)));
      }
    }

    // Rapid Fire undo.
    if (view.phase === 'rapid-fire') {
      body.appendChild(drawerSection('Rapid Fire',
        h('button', {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          disabled: busy || !(view.rapidLog || []).length,
          on: { click: () => act('rapid/undo') },
        }, 'Undo last press')));
    }

    // Tie-break fixes.
    if (view.tiebreak && (view.phase === 'tiebreak' || view.phase === 'final')) {
      const tbBits = [];
      if (view.tiebreak.log && view.tiebreak.log.length) {
        tbBits.push(h('button', {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          disabled: busy,
          on: { click: () => act('tiebreak/undo') },
        }, 'Undo last tie-break answer'));
      }
      if (view.phase === 'tiebreak') {
        tbBits.push(h('button', {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          disabled: busy,
          on: { click: confirmCancelTiebreak },
        }, 'Cancel tie-break'));
      }
      if (tbBits.length) body.appendChild(drawerSection('Tie-break', tbBits));
    }

    // Go to a round: replay just that round from its introduction.
    if (view.phase !== 'lobby') {
      const goBits = view.rounds.map((r) => h('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        disabled: busy,
        on: { click: () => confirmGoToRound(r) },
      }, 'Round ' + roman(r.round) + ' · ' + r.title));
      body.appendChild(drawerSection('Go to a round', goBits,
        h('p', { class: 'muted' }, 'Replay a question round from its first question. Only that round’s points and Clean Sweep bonus are cleared — every other round, Rapid Fire points, Faith Cards and score corrections are kept. Each button asks for a confirmation, and "Undo last step" puts it back.')));
    }

    // Endings.
    const endBits = [];
    if (view.phase === 'round-intro' || view.phase === 'question' || view.phase === 'revealed') {
      endBits.push(h('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        disabled: busy,
        on: { click: confirmEndRound },
      }, 'End this round early'));
    }
    if (view.phase !== 'lobby' && view.phase !== 'final') {
      endBits.push(h('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        disabled: busy,
        on: { click: confirmEndQuiz },
      }, 'End the whole quiz early'));
    }
    endBits.push(h('button', {
      class: 'btn btn-sm btn-ghost',
      type: 'button',
      disabled: busy,
      on: { click: confirmReset },
    }, 'Start again from the beginning'));
    body.appendChild(drawerSection('End or restart', endBits,
      h('p', { class: 'muted' }, 'Each of these asks for a confirmation first. "Start again from the beginning" also asks you to type RESET.')));

    const backdrop = h('div', {
      class: 'drawer-backdrop',
      on: { click: () => { moreOpen = false; render(); } },
    });
    const wrap = h('div', { class: 'drawer-wrap' }, backdrop, drawer);
    return wrap;
  }

  function renameForm(team) {
    if (!renameDraft[team.seat]) {
      renameDraft[team.seat] = { teamName: team.name || '', captain: team.captain || '' };
    }
    const draft = renameDraft[team.seat];
    const nameInput = h('input', {
      class: 'text-input text-input-name',
      type: 'text',
      maxlength: '24',
      autocomplete: 'off',
      value: draft.teamName,
      'aria-label': 'Team ' + team.label + ' name',
      disabled: busy,
      on: { input: (e) => { draft.teamName = e.target.value; } },
    });
    const capInput = h('input', {
      class: 'text-input text-input-name',
      type: 'text',
      maxlength: '24',
      autocomplete: 'off',
      value: draft.captain,
      'aria-label': 'Team ' + team.label + " Captain's name",
      disabled: busy,
      on: { input: (e) => { draft.captain = e.target.value; } },
    });
    return h('div', { class: 'card-soft rename-form' },
      h('div', { class: 'admin-form-row' },
        nameInput,
        capInput,
        h('button', {
          class: 'btn btn-sm',
          type: 'button',
          disabled: busy,
          on: { click: () => saveRename(team.seat) },
        }, 'Save names')));
  }

  async function saveRename(seat) {
    const draft = renameDraft[seat];
    if (!draft || busy) return;
    const teamName = draft.teamName.trim();
    const captain = draft.captain.trim();
    if (!teamName || !captain) {
      notice = { kind: 'error', text: 'Team name and Captain name are both required.' };
      render();
      return;
    }
    if (Array.from(teamName).length > 24 || Array.from(captain).length > 24) {
      notice = { kind: 'error', text: 'Names must be 1 to 24 characters.' };
      render();
      return;
    }
    const ok = await act('rename-seat', { seat, teamName, captain });
    if (ok) delete renameDraft[seat];
    render();
  }

  function confirmReplaceLaptop(team) {
    openConfirm({
      title: 'Move Team ' + team.label + ' to a new laptop?',
      body: 'The old laptop is signed out. On the new laptop, open the quiz address and tap "Team ' + team.label + ' — ' + (team.name || '') + ' · tap to continue". The team name, score, Faith Cards and turn are kept — nothing to retype.',
      confirmLabel: 'Use a new laptop',
      onConfirm: () => act('replace-laptop', { seat: team.seat }),
    });
  }

  function confirmRemoveTeam(team) {
    openConfirm({
      title: 'Remove Team ' + team.label + '?',
      body: 'Team ' + team.label + ' — ' + team.name + ' will be removed from the lobby and its laptop will go back to the join screen. Its name and Faith Cards are cleared.',
      confirmLabel: 'Remove this team',
      danger: true,
      onConfirm: () => {
        delete renameDraft[team.seat];
        act('release-seat', { seat: team.seat });
      },
    });
  }

  function correctionPanel() {
    const box = h('div', { class: 'card-soft correction-panel' });
    const select = h('select', {
      class: 'text-input',
      'aria-label': 'Team to correct',
      on: { change: (e) => { correctionDraft.seat = Number(e.target.value); } },
    });
    for (const team of view.teams) {
      if (!team.joined) continue;
      select.appendChild(h('option', {
        value: String(team.seat),
        selected: team.seat === correctionDraft.seat,
      }, 'Team ' + team.label + (team.name ? ' — ' + team.name : '')));
    }
    const input = h('input', {
      class: 'text-input text-input-narrow',
      type: 'number',
      step: '1',
      value: correctionDraft.delta,
      placeholder: 'e.g. 5 or -3',
      'aria-label': 'Points to add or take away',
      on: { input: (e) => { correctionDraft.delta = e.target.value; } },
    });
    box.appendChild(h('div', { class: 'admin-form-row' },
      select,
      input,
      h('button', {
        class: 'btn btn-sm',
        type: 'button',
        disabled: busy,
        on: { click: applyCorrection },
      }, 'Apply correction')));
    return box;
  }

  async function applyCorrection() {
    const ok = await act('correct-score', { seat: correctionDraft.seat, delta: Number(correctionDraft.delta) });
    if (ok) {
      correctionDraft.delta = '';
      render();
    }
  }

  const TIMER_STAGE_LABELS = {
    clue1: 'Riddle',
    clue2: 'Emoji clue',
    letters: 'Jumbled letters',
    clue: 'Bible-reference clue',
    saying: 'Jumbled saying',
    buzz: 'Buzz window',
    answer: 'Buzzer answer',
    open: 'Open picture',
    hint: 'Hint',
    options: 'Four options',
  };

  function roundTimerControls(round) {
    const cfg = round.timerConfig;
    if (!cfg || !Object.keys(cfg.defaults).length) return null;
    const key = String(round.number);
    if (timerConfigDraft.key !== key) {
      timerConfigDraft = { key, enabled: cfg.enabled, seconds: { ...cfg.seconds } };
    }
    const draft = timerConfigDraft;
    const box = h('div', { class: 'timer-config' });
    box.appendChild(h('p', { class: 'muted' }, 'These seconds apply to every question in this round and show on all four team screens.'));
    const toggle = h('input', {
      type: 'checkbox',
      checked: draft.enabled,
      'aria-label': 'Automatic countdown on team screens',
      on: { change: (e) => { draft.enabled = e.target.checked; } },
    });
    box.appendChild(h('label', { class: 'timer-config-toggle' }, toggle,
      h('span', null, 'Automatic countdown on team screens')));
    const rows = h('div', { class: 'timer-config-rows' });
    const inputs = {};
    for (const key2 of Object.keys(cfg.defaults)) {
      const input = h('input', {
        type: 'number',
        min: '5',
        max: '300',
        step: '1',
        class: 'timer-input',
        value: String(draft.seconds[key2] != null ? draft.seconds[key2] : cfg.seconds[key2]),
        'aria-label': 'Seconds for ' + (TIMER_STAGE_LABELS[key2] || key2),
        on: { input: (e) => { draft.seconds[key2] = e.target.value; } },
      });
      inputs[key2] = input;
      rows.appendChild(h('label', { class: 'timer-config-row' },
        h('span', { class: 'timer-config-name' }, TIMER_STAGE_LABELS[key2] || key2),
        input,
        h('span', { class: 'muted' }, 'sec · default ' + cfg.defaults[key2])));
    }
    box.appendChild(rows);
    box.appendChild(h('div', { class: 'timer-config-actions' },
      h('button', {
        class: 'btn btn-sm',
        type: 'button',
        disabled: busy,
        on: {
          click: () => {
            const seconds = {};
            for (const k of Object.keys(inputs)) seconds[k] = Number(draft.seconds[k] != null ? draft.seconds[k] : inputs[k].value);
            act('round-timer', { enabled: draft.enabled, seconds });
          },
        },
      }, 'Save countdown'),
      h('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        disabled: busy,
        on: {
          click: () => {
            timerConfigDraft = { key: '', enabled: null, seconds: {} };
            act('round-timer', { enabled: true, seconds: { ...cfg.defaults } });
          },
        },
      }, 'Back to defaults')));
    return box;
  }

  function startTimer() {
    if (busy) return;
    const raw = String(timerDraft.value == null ? '' : timerDraft.value).trim();
    const seconds = Number(raw);
    if (!raw || !Number.isInteger(seconds) || seconds < 5 || seconds > 300) {
      notice = { kind: 'error', text: 'Timer seconds must be a whole number from 5 to 300.' };
      render();
      return;
    }
    act('timer/start', { seconds });
  }

  function confirmGoToRound(r) {
    const name = 'Round ' + roman(r.round) + ' · ' + r.title;
    openConfirm({
      title: 'Go to ' + name + '?',
      body: 'Replay ' + r.title + ' from question 1. This clears ' + name + '’s points and its Clean Sweep bonus only. All other rounds, Rapid Fire points, Faith Cards and score corrections stay exactly as they are. The quiz returns to the ' + name + ' introduction. You can put everything back with "Undo last step".',
      confirmLabel: 'Go to ' + name,
      danger: true,
      onConfirm: () => { moreOpen = false; act('go-to-round', { round: r.round }); },
    });
  }

  function confirmEndRound() {
    openConfirm({
      title: 'End this round early?',
      body: 'The remaining questions of this round are skipped. They score nothing and block the Clean Sweep bonus. The round summary is shown next.',
      confirmLabel: 'End this round early',
      danger: true,
      onConfirm: () => { moreOpen = false; act('end-round'); },
    });
  }

  function confirmEndQuiz() {
    openConfirm({
      title: 'End the whole quiz early?',
      body: 'The quiz jumps straight to the final standings. Remaining rounds and questions are skipped and score nothing.',
      confirmLabel: 'End the whole quiz early',
      danger: true,
      onConfirm: () => { moreOpen = false; act('end-quiz'); },
    });
  }

  function confirmReset() {
    openConfirm({
      title: 'Start again from the beginning?',
      body: 'All four team laptops are signed out, every score, answer and Faith Card is erased, and the quiz returns to the joining screen. This cannot be undone.',
      confirmLabel: 'Start again from the beginning',
      danger: true,
      requireText: 'RESET',
      onConfirm: () => {
        renameDraft = {};
        timerDraft = { key: '', value: '' };
        rapidDraft = {};
        timerConfigDraft = { key: '', enabled: null, seconds: {} };
        correctionOpen = false;
        correctionDraft = { seat: 0, delta: '' };
        moreOpen = false;
        renameSeatOpen = null;
        otherPointsOpen = {};
        notice = null;
        act('reset');
      },
    });
  }

  function confirmCancelTiebreak() {
    openConfirm({
      title: 'Cancel the tie-break?',
      body: 'The tie-break answers so far are discarded and the quiz goes back to the final standings, with the teams still tied for first place.',
      confirmLabel: 'Cancel tie-break',
      danger: true,
      onConfirm: () => act('tiebreak/cancel'),
    });
  }

  // ---------- Countdown ticker ----------

  function updateCountdowns() {
    const now = Date.now();
    document.querySelectorAll('[data-until]').forEach((el) => {
      const until = Number(el.getAttribute('data-until'));
      if (!Number.isFinite(until)) return;
      const ms = until - now;
      el.textContent = formatDuration(Math.max(0, ms));
      if (el.classList.contains('timer-pill') || el.classList.contains('timer-readout')) {
        el.classList.toggle('is-up', ms <= 0);
      }
    });
  }
  setInterval(updateCountdowns, 250);

  render();
  connect();
})();