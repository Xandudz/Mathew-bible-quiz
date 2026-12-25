'use strict';

// Quizmaster console for the Gospel of Matthew Bible Quiz.
// Available only on the Quizmaster laptop (the server rejects other machines).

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
  let modal = null; // { title, body, confirmLabel, danger, onConfirm }
  let renameDraft = {}; // seat -> { teamName, captain }
  let timerDraft = { key: '', value: '' };
  let barCollapsed = false;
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
    const confirmBtn = h('button', {
      class: 'btn ' + (modal.danger ? 'btn-bad' : 'btn-burgundy'),
      type: 'button',
      on: {
        click: () => {
          const m = modal;
          closeModal();
          if (m && m.onConfirm) m.onConfirm();
        },
      },
    }, modal.confirmLabel || 'Confirm');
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
        h('div', { class: 'modal-actions' }, cancelBtn, confirmBtn)));
    root.appendChild(backdrop);
    (modal.danger ? cancelBtn : confirmBtn).focus();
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
      v.current && v.current.seats ? v.current.seats.map((s) => s.status).join(',') : '',
    ].join('|');
    if (key !== lastStateKey) {
      lastStateKey = key;
      if (notice) notice = null;
      const chip = phaseChip();
      if (chip && chip !== announcer.textContent) announcer.textContent = chip;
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

  // ---------- Labels ----------

  function stageName(stage) {
    const map = {
      clue1: 'Clue 1 (riddle)',
      clue2: 'Clue 2 (emoji clue)',
      letters: 'Jumbled letters',
      clue: 'Jumbled letters + clue',
      saying: 'Jumbled saying',
      buzzing: 'Buzzers',
      answering: 'Answer',
      open: 'Picture',
      hint: 'Picture + hint',
      options: 'Four options',
    };
    return map[stage] || stage;
  }

  function kindLabel(kind) {
    switch (kind) {
      case 'place': return 'Pehchaan Kahan — place';
      case 'word': return 'Unscramble — word';
      case 'saying': return 'Unscramble — saying';
      case 'reference': return 'Fastest Finger First';
      case 'visual': return 'Visual Round';
      default: return kind;
    }
  }

  function stepLabel(cur) {
    if (cur.kind === 'reference') {
      if (cur.stage === 'buzzing') return 'Buzzers open';
      if (cur.stage === 'answering') return 'Buzz winner answers aloud';
    }
    if (cur.stage === 'answering') return 'Typed answer';
    return stageName(cur.stage);
  }

  function statusWord(status) {
    if (status === 'answering') return 'Waiting for answer';
    if (status === 'pending') return 'Answer submitted';
    if (status === 'correct') return 'Correct';
    if (status === 'missed') return 'Missed';
    return 'Ready';
  }

  function statusPillClass(status) {
    if (status === 'correct') return 'pill-good';
    if (status === 'missed') return 'pill-bad';
    if (status === 'pending') return 'pill-gold';
    return 'pill-grey';
  }

  function seatSummary(cur) {
    const counts = { correct: 0, missed: 0, pending: 0, answering: 0 };
    for (const slot of cur.seats) counts[slot.status] = (counts[slot.status] || 0) + 1;
    const bits = [];
    if (counts.correct) bits.push(counts.correct + ' correct');
    if (counts.pending) bits.push(counts.pending + ' to check');
    if (counts.missed) bits.push(counts.missed + ' missed');
    if (counts.answering) bits.push(counts.answering + ' answering');
    return bits.join(' · ') || 'Ready';
  }

  function anySeatMissed(cur) {
    return cur.seats.some((s) => s.status === 'missed');
  }

  function phaseChip() {
    if (!view) return 'Connecting…';
    const round = view.round;
    switch (view.phase) {
      case 'lobby': return 'Lobby';
      case 'round-intro': return 'Round ' + roman(round.number) + ' — ' + round.title + ' · Ready';
      case 'question': {
        const cur = view.current;
        let txt = 'Round ' + roman(round.number) + ' · Q' + (view.qIndex + 1) + '/' + round.count;
        if (cur) {
          if (cur.kind === 'reference' && cur.stage === 'buzzing' && cur.buzzedTeam == null) txt += ' · Buzzers open';
          else if (cur.seats) txt += ' · ' + seatSummary(cur);
          else if (cur.status === 'correct') txt += ' · Correct';
          else if (cur.status === 'missed') txt += ' · Missed';
          else if (cur.status === 'pending') txt += ' · Submitted';
          else txt += ' · ' + stepLabel(cur);
        }
        return txt;
      }
      case 'revealed': return 'Round ' + roman(round.number) + ' · Q' + (view.qIndex + 1) + '/' + round.count + ' · Revealed';
      case 'round-summary': return 'Round ' + roman(round.number) + ' · Summary';
      case 'rapid-fire': return 'Round V · Rapid Fire';
      case 'tiebreak': return 'Tie-break';
      case 'final': return view.winner != null ? 'Final result' : 'Final standings';
      default: return view.phase;
    }
  }

  // ---------- Page shell ----------

  function adminHeader() {
    return h('header', { class: 'admin-header' },
      h('div', { class: 'brand' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '✝'),
        h('div', null,
          h('div', { class: 'brand-title' }, 'Quizmaster Console'),
          h('div', { class: 'brand-sub' }, 'Gospel of Matthew Bible Quiz'))),
      h('span', { class: 'spacer' }),
      h('span', { class: 'phase-chip', text: phaseChip() }),
      h('span', { class: 'conn-dot' + (connLost ? ' offline' : ''), text: connLost ? 'Reconnecting…' : 'Live' }),
      h('button', {
        class: 'btn btn-ghost btn-sm',
        type: 'button',
        disabled: busy,
        on: { click: confirmReset },
      }, 'Reset quiz'));
  }

  function render() {
    app.textContent = '';
    app.appendChild(adminHeader());
    const main = h('main', { class: 'admin-main' });
    app.appendChild(main);
    if (notice) {
      main.appendChild(h('div', {
        class: 'banner banner-error',
        role: 'alert',
        text: notice.text,
      }));
    }
    if (!view) {
      main.appendChild(h('section', { class: 'card' },
        h('p', { class: 'muted', text: connLost ? 'Connection to the quiz server was lost. Retrying…' : 'Connecting to the quiz server…' })));
      return;
    }
    switch (view.phase) {
      case 'lobby': buildLobby(main); break;
      case 'round-intro': buildRoundIntro(main); break;
      case 'question': buildQuestion(main, false); break;
      case 'revealed': buildQuestion(main, true); break;
      case 'round-summary': buildRoundSummary(main); break;
      case 'rapid-fire': buildRapidFire(main); break;
      case 'final': buildFinal(main); break;
      case 'tiebreak': buildTiebreak(main); break;
      default:
        main.appendChild(h('section', { class: 'card' }, h('p', { class: 'muted', text: 'Unknown phase: ' + view.phase })));
    }
    updateCountdowns();
  }

  function timerReadout(timer) {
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

  // stage is the live step of the question on screen; null/undefined means the
  // question is not being answered right now (preview or reveal), so show all.
  function questionDetails(q, stage) {
    const box = h('div', { class: 'q-block' });
    const bits = [];
    if (q.team) bits.push('All four teams answer · Clean Sweep counts for Team ' + q.team);
    if (q.kind === 'reference') bits.push('All teams buzz');
    if (q.set) bits.push(q.set === 'miracle' ? 'Miracle' : 'Parable');
    if (q.type) bits.push(q.type);
    if (q.id) bits.push(q.id);
    box.appendChild(h('p', { class: 'muted', text: bits.join(' · ') }));

    if (q.kind === 'place') {
      box.appendChild(h('h3', null, 'Riddle — Clue 1 (10 points)'));
      box.appendChild(h('p', { class: 'riddle', text: q.clue1 }));
      box.appendChild(h('h3', null, 'Emoji clue — Clue 2 (5 points)'));
      if (stage == null || stage === 'clue2') {
        box.appendChild(h('div', { class: 'emoji-clue', role: 'img', 'aria-label': 'Emoji clue for the Quizmaster', text: q.clue2Emoji }));
        if (q.clue2Text) box.appendChild(h('p', { class: 'muted', text: 'Emoji description: ' + q.clue2Text }));
      } else {
        box.appendChild(h('p', { class: 'muted', text: 'Hidden while teams answer the riddle. It appears here and on every team screen once you press “Release emoji clue (Clue 2)” after a wrong or unanswered first answer.' }));
      }
    } else if (q.kind === 'word') {
      box.appendChild(h('h3', null, 'Jumbled letters (10 points)'));
      box.appendChild(letterTiles(q.letters));
      if (q.clue) {
        if (stage == null || stage === 'clue') {
          box.appendChild(h('div', { class: 'clue-box' },
            h('strong', null, 'Clue (5 points): '),
            q.clue));
        } else {
          box.appendChild(h('p', { class: 'muted', text: 'Clue (5 points): hidden while teams unscramble. It appears here and on every team screen once you press “Release Bible-reference clue” after a wrong or unanswered first answer.' }));
        }
      }
    } else if (q.kind === 'saying') {
      box.appendChild(h('h3', null, 'Jumbled saying (10 points)'));
      box.appendChild(h('p', { class: 'jumbled', text: q.jumbled }));
    } else if (q.kind === 'reference') {
      box.appendChild(h('h3', null, 'Saying to read aloud (10 points)'));
      box.appendChild(h('blockquote', { class: 'quote', text: q.quote }));
      if (q.source) box.appendChild(h('p', { class: 'muted', text: 'Source: ' + q.source }));
    } else if (q.kind === 'visual') {
      box.appendChild(h('p', { class: 'q-prompt', text: q.prompt }));
      if (q.image) box.appendChild(h('img', { class: 'q-image-thumb', src: q.image, alt: 'Picture for the question' }));
      const hintOpen = stage == null || stage === 'hint' || stage === 'options';
      const optionsOpen = stage == null || stage === 'options';
      if (q.hint && hintOpen) {
        box.appendChild(h('div', { class: 'clue-box' },
          h('strong', null, 'Hint (5 points): '),
          q.hint));
      }
      if (Array.isArray(q.options) && optionsOpen) {
        const list = h('ul', { class: 'options-key', 'aria-label': 'Four options' });
        q.options.forEach((text, i) => {
          list.appendChild(h('li', { class: i === q.correctIndex ? 'correct-option' : null },
            h('span', { class: 'opt-letter', text: 'ABCD'[i] + '.' }),
            h('span', { text }),
            i === q.correctIndex ? h('span', { class: 'pill pill-good' }, '✓ Correct') : null));
        });
        box.appendChild(h('h3', null, 'Options (2 points)'));
        box.appendChild(list);
      }
      if (!hintOpen) {
        box.appendChild(h('p', { class: 'muted', text: 'Hint and four options are hidden while teams answer. They appear here and on every team screen once you press “Show hint” / “Show 4 options” after a wrong or unanswered answer.' }));
      } else if (!optionsOpen) {
        box.appendChild(h('p', { class: 'muted', text: 'The four options stay hidden until you press “Show 4 options” after a wrong or unanswered hint answer.' }));
      }
    }
    return box;
  }

  function answerKey(q) {
    const key = h('div', { class: 'answer-key' },
      h('div', { class: 'ak-label' }, 'Answer key — Quizmaster only'),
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

  function upcomingPreview(up) {
    const box = h('div', { class: 'preview-box' });
    box.appendChild(h('p', { class: 'eyebrow' }, 'Coming up next — not yet shown to teams'));
    box.appendChild(h('div', { class: 'phase-title' },
      h('h2', null, 'Question ' + up.index + ' of ' + up.total),
      h('span', { class: 'pill pill-royal' }, up.team ? 'All four teams answer' : 'All teams buzz'),
      h('span', { class: 'pill' }, kindLabel(up.question.kind))));
    box.appendChild(questionDetails(up.question));
    box.appendChild(answerKey(up.question));
    return box;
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
    copy.forEach((r, i) => { r.dispRank = i + 1; });
    return copy;
  }

  function teamNameOf(seat) {
    const team = view.teams.find((t) => t.seat === seat);
    return team ? 'Team ' + team.label + (team.name ? ' — ' + team.name : '') : 'Team ?';
  }

  function teamLabelOf(seat) {
    const team = view.teams.find((t) => t.seat === seat);
    return team ? team.label : '?';
  }

  // ---------- Lobby ----------

  function getRenameDraft(team) {
    if (!renameDraft[team.seat]) {
      renameDraft[team.seat] = { teamName: team.name || '', captain: team.captain || '' };
    }
    return renameDraft[team.seat];
  }

  function buildLobby(main) {
    const card = h('section', { class: 'card' });
    card.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Lobby'),
      h('h2', null, 'Waiting for all four teams to join')));
    card.appendChild(h('p', null, 'On each team laptop, open Chrome or Edge and type one of these addresses. The team laptops must be on the same Wi-Fi as this laptop:'));
    const urlBox = h('div', { class: 'join-urls' });
    for (const url of view.joinUrls || []) {
      urlBox.appendChild(h('div', { class: 'join-url', text: url }));
    }
    card.appendChild(urlBox);
    card.appendChild(h('p', { class: 'muted' }, 'Each team opens the address, picks its own team letter (A, B, C or D), and enters a team name and Captain name. The /admin page works only on this laptop.'));

    card.appendChild(h('h2', null, 'Teams'));
    const grid = h('div', { class: 'team-cards' });
    let allJoined = true;
    for (const team of view.teams) {
      if (!team.joined) allJoined = false;
      grid.appendChild(lobbyTeamCard(team));
    }
    card.appendChild(grid);
    main.appendChild(card);

    const bar = h('div', { class: 'action-bar' });
    const groups = h('div', { class: 'action-groups' });
    groups.appendChild(h('div', { class: 'action-group' },
      h('span', { class: 'group-label' }, 'Start the quiz'),
      h('button', {
        class: 'btn btn-burgundy btn-lg',
        type: 'button',
        disabled: busy || !allJoined,
        on: { click: () => act('start-round') },
      }, 'Start Round I — Pehchaan Kahan')));
    bar.appendChild(groups);
    if (!allJoined) {
      bar.appendChild(h('p', { class: 'muted' }, 'All four teams must join before Round I can start.'));
    }
    main.appendChild(bar);
  }

  function lobbyTeamCard(team) {
    const card = h('div', { class: 'tcard' });
    const dotClass = team.online ? 'online' : (team.joined ? 'offline' : '');
    const dotText = team.online ? 'Online' : (team.joined ? 'Offline' : 'Not joined');
    card.appendChild(h('div', { class: 'tcard-head' },
      h('span', { class: 'tcard-team' }, 'Team ' + team.label),
      h('span', { class: 'status-dot ' + dotClass }, dotText)));
    if (!team.joined) {
      card.appendChild(h('p', { class: 'tcard-sub' }, 'Waiting for this team to join from its laptop…'));
      return card;
    }
    const draft = getRenameDraft(team);
    card.appendChild(h('div', { class: 'tcard-name', text: team.name }));
    card.appendChild(h('div', { class: 'tcard-sub', text: 'Captain: ' + team.captain }));
    card.appendChild(h('div', { class: 'tcard-stats' },
      h('span', { class: 'pill pill-gold' }, 'Faith Cards: ' + team.faithCards)));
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
      'aria-label': "Team " + team.label + " Captain's name",
      disabled: busy,
      on: { input: (e) => { draft.captain = e.target.value; } },
    });
    card.appendChild(h('div', { class: 'admin-form-row' },
      nameInput,
      capInput,
      h('button', {
        class: 'btn btn-sm',
        type: 'button',
        disabled: busy,
        on: { click: () => saveRename(team.seat) },
      }, 'Save names')));
    card.appendChild(h('div', { class: 'tcard-actions' },
      h('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        disabled: busy,
        on: { click: () => confirmFreeSeat(team) },
      }, 'Free seat')));
    return card;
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

  function confirmFreeSeat(team) {
    openConfirm({
      title: 'Free Team ' + team.label + '?',
      body: 'Team ' + team.label + ' — ' + team.name + ' will be removed from the lobby and its laptop will go back to the join screen.',
      confirmLabel: 'Free seat',
      danger: true,
      onConfirm: () => {
        delete renameDraft[team.seat];
        act('release-seat', { seat: team.seat });
      },
    });
  }

  function confirmReset() {
    openConfirm({
      title: 'Reset the whole quiz?',
      body: 'All four team laptops are signed out, every score and answer is erased, and the quiz returns to the Lobby. Only do this if you want to start again from the beginning.',
      confirmLabel: 'Reset quiz',
      danger: true,
      onConfirm: () => {
        renameDraft = {};
        timerDraft = { key: '', value: '' };
        notice = null;
        act('reset');
      },
    });
  }

  // ---------- Round intro ----------

  function roundInstruction(round) {
    switch (round.key) {
      case 'pehchaan':
        return 'Every question goes to all four teams at once. Read the riddle aloud — each team types the place on its own laptop within 60 seconds (10 points). Judge each team separately. The emoji clue stays hidden while teams answer; as soon as any team\u2019s first answer is wrong or unanswered you may release it (5 points, 30 seconds). Teams still answering move to the emoji clue; a team already judged correct sees neither the emoji nor the countdown. Answers already sent are judged at the clue they were sent at.';
      case 'unscramble':
        return 'Every question goes to all four teams at once. Each team unscrambles the word on its own laptop within 30 seconds (10 points); judge each team separately. As soon as any team\u2019s first answer is wrong or unanswered you may release the Bible-reference clue (5 points); teams still answering move to the clue. Jumbled sayings are worth 10 points with 60 seconds.';
      case 'fastest-finger':
        return 'Read the saying aloud. Teams press BUZZ on their laptops; the first press wins the attempt and answers the exact Bible reference within 60 seconds (10 points). If nobody buzzes, pick a team to answer.';
      case 'visual':
        return 'Every picture goes to all four teams at once (10 points, 30 seconds). Judge each team separately; as soon as any team\u2019s answer is wrong or unanswered you may show the hint (5 points, 30 seconds), then the four options (2 points, 20 seconds). Teams still answering move to the new step; answers already sent are judged at the step they were sent at.';
      default:
        return '';
    }
  }

  function faithControls() {
    const wrap = h('div', { class: 'team-cards' });
    for (const team of view.teams) {
      const card = h('div', { class: 'tcard' });
      card.appendChild(h('div', { class: 'tcard-head' },
        h('span', { class: 'tcard-team' }, 'Team ' + team.label + (team.name ? ' — ' + team.name : '')),
        h('span', { class: 'pill ' + (team.faithArmed ? 'pill-burgundy' : 'pill-grey') }, team.faithArmed ? 'Faith Card armed' : 'No card played')));
      card.appendChild(h('p', { class: 'tcard-sub' }, 'Faith Cards left: ' + team.faithCards));
      if (team.canArmFaith) {
        card.appendChild(h('div', { class: 'tcard-actions' },
          h('button', {
            class: 'btn btn-sm ' + (team.faithArmed ? 'btn-ghost' : 'btn-gold'),
            type: 'button',
            disabled: busy,
            on: { click: () => act('faith-card', { seat: team.seat, armed: !team.faithArmed }) },
          }, team.faithArmed ? 'Cancel Faith Card' : 'Play Faith Card')));
      }
      wrap.appendChild(card);
    }
    return wrap;
  }

  const TIMER_STAGE_LABELS = {
    clue1: 'Clue 1 — riddle',
    clue2: 'Clue 2 — emoji',
    letters: 'Jumbled letters',
    clue: 'Bible-reference clue',
    saying: 'Jumbled saying',
    answer: 'Buzzer answer',
    open: 'Open picture',
    hint: 'Hint',
    options: 'Four options',
  };

  function roundTimerControls(round) {
    const cfg = round.timerConfig;
    if (!cfg || !Object.keys(cfg.defaults).length) return null;
    const box = h('div', { class: 'card-soft timer-config' });
    box.appendChild(h('h2', null, 'Round countdown'));
    box.appendChild(h('p', { class: 'muted' }, 'These seconds apply to every question in this round and the countdown shows on all four team screens. Adjust them here before you press Begin Question.'));
    const toggle = h('input', { type: 'checkbox', checked: cfg.enabled });
    box.appendChild(h('label', { class: 'timer-config-toggle' }, toggle,
      h('span', null, 'Automatic countdown on team screens')));
    const rows = h('div', { class: 'timer-config-rows' });
    const inputs = {};
    for (const key of Object.keys(cfg.defaults)) {
      const input = h('input', { type: 'number', min: '5', max: '300', step: '1', class: 'timer-input', value: String(cfg.seconds[key]) });
      inputs[key] = input;
      rows.appendChild(h('label', { class: 'timer-config-row' },
        h('span', { class: 'timer-config-name' }, TIMER_STAGE_LABELS[key] || key),
        input,
        h('span', { class: 'muted' }, 'sec · default ' + cfg.defaults[key])));
    }
    box.appendChild(rows);
    box.appendChild(h('div', { class: 'timer-config-actions' },
      h('button', {
        class: 'btn',
        type: 'button',
        disabled: busy,
        on: {
          click: () => {
            const seconds = {};
            for (const key of Object.keys(inputs)) seconds[key] = Number(inputs[key].value);
            act('round-timer', { enabled: toggle.checked, seconds });
          },
        },
      }, 'Save countdown'),
      h('button', {
        class: 'btn btn-ghost',
        type: 'button',
        disabled: busy,
        on: { click: () => act('round-timer', { enabled: true, seconds: { ...cfg.defaults } }) },
      }, 'Back to defaults')));
    return box;
  }

  function buildRoundIntro(main) {
    const round = view.round;
    const card = h('section', { class: 'card' });
    card.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Round ' + roman(round.number) + ' — ' + round.title),
      h('h2', null, round.subtitle)));
    card.appendChild(h('p', { class: 'muted' }, 'Questions in this round: ' + round.count + '.'));
    const rules = roundInstruction(round);
    if (rules) card.appendChild(h('div', { class: 'card-note' }, rules));
    const timerBox = roundTimerControls(round);
    if (timerBox) card.appendChild(timerBox);
    if (view.upcoming) {
      card.appendChild(h('div', { class: 'card-soft preview-box' }, upcomingPreview(view.upcoming)));
    }
    card.appendChild(h('h2', null, 'Faith Cards'));
    card.appendChild(h('p', { class: 'muted' }, 'Any team may play a Faith Card just before a question starts. If that team scores on the question, its points are doubled.'));
    card.appendChild(faithControls());
    main.appendChild(card);

    const bar = h('div', { class: 'action-bar' });
    const groups = h('div', { class: 'action-groups' });
    const first = view.upcoming;
    const label = first && first.question.kind === 'reference'
      ? 'Open Question ' + first.index + ' for buzzers'
      : 'Begin Question ' + (first ? first.index : 1);
    groups.appendChild(h('div', { class: 'action-group' },
      h('span', { class: 'group-label' }, 'Next step'),
      h('button', {
        class: 'btn btn-burgundy btn-lg',
        type: 'button',
        disabled: busy,
        on: { click: () => act('begin-question') },
      }, label)));
    groups.appendChild(exitControls(true));
    bar.appendChild(groups);
    main.appendChild(bar);
  }

  // ---------- Question / revealed ----------

  function statusSentence(status, cur) {
    if (cur.kind === 'reference' && cur.stage === 'answering' && status === 'answering') {
      return 'answering by buzzer (oral answer)' + (cur.timer ? ' — timer running' : '');
    }
    if (status === 'answering') return 'waiting for an answer' + (cur.timer ? ' — timer running' : '');
    if (status === 'pending') return 'answer submitted — check it';
    if (status === 'correct') return 'correct';
    if (status === 'missed') return 'missed at this step';
    return '—';
  }

  function teamCard(team, cur, revealed) {
    const slot = cur.seats ? cur.seats[team.seat] : null;
    const addressed = !revealed && (slot ? slot.status === 'pending' || slot.status === 'answering' : cur.address === team.seat);
    const card = h('div', { class: 'tcard' + (addressed ? ' is-addressed' : '') });
    card.appendChild(h('div', { class: 'tcard-head' },
      h('span', { class: 'tcard-team' }, 'Team ' + team.label),
      h('span', { class: 'status-dot ' + (team.online ? 'online' : 'offline') }, team.online ? 'Online' : 'Offline')));
    card.appendChild(h('div', { class: 'tcard-name', text: team.name || '—' }));
    card.appendChild(h('div', { class: 'tcard-sub', text: 'Captain: ' + (team.captain || '—') }));
    card.appendChild(h('div', { class: 'tcard-stats' },
      h('span', null, 'Total '),
      h('span', { class: 'stat-total', text: String(team.total) }),
      h('span', { class: 'pill ' + (team.faithCards > 0 ? 'pill-gold' : 'pill-grey') }, 'Faith Cards: ' + team.faithCards),
      team.faithArmed ? h('span', { class: 'pill pill-burgundy' }, 'Card armed') : null));
    if (revealed) {
      const entry = view.results && view.results[cur.questionId] && view.results[cur.questionId].bySeat
        ? view.results[cur.questionId].bySeat[team.seat] : null;
      card.appendChild(h('div', { class: 'tcard-answer' },
        h('strong', null, 'This question: '),
        entry ? '+' + entry.points + ' pts' + (entry.faithCard ? ' (Faith Card × 2)' : '') : 'no points'));
    } else if (slot) {
      card.appendChild(h('div', { class: 'tcard-answer' },
        h('strong', null, 'Status: '),
        h('span', { class: 'pill ' + statusPillClass(slot.status) }, statusWord(slot.status))));
      if (slot.answer && slot.answer.text) {
        card.appendChild(h('div', { class: 'tcard-answer' },
          h('strong', null, 'Submitted: '),
          h('span', { class: 'sb-text', text: slot.answer.text })));
      }
    } else if (cur.address === team.seat) {
      card.appendChild(h('div', { class: 'tcard-answer' },
        h('strong', null, 'Status: '),
        statusSentence(cur.status, cur)));
      if (cur.answer && cur.answer.text) {
        card.appendChild(h('div', { class: 'tcard-answer' },
          h('strong', null, 'Submitted: '),
          h('span', { class: 'sb-text', text: cur.answer.text })));
      }
    }
    return card;
  }

  function nextStepForStage(cur) {
    if (!cur.seats) return null;
    if (cur.kind === 'place' && cur.stage === 'clue1') {
      return { action: 'release-clue', label: 'Release emoji clue (Clue 2)' };
    }
    if (cur.kind === 'word' && cur.stage === 'letters') {
      return { action: 'release-clue', label: 'Release Bible-reference clue' };
    }
    if (cur.kind === 'visual' && cur.stage === 'open') {
      return { action: 'show-hint', label: 'Show hint' };
    }
    if (cur.kind === 'visual' && cur.stage === 'hint') {
      return { action: 'show-options', label: 'Show 4 options' };
    }
    return null;
  }

  function verdictGroup(team, cur, slot) {
    const status = slot ? slot.status : cur.status;
    const canJudge = status === 'pending'
      || (cur.kind === 'reference' && cur.stage === 'answering' && status === 'answering');
    const canNoAnswer = status === 'answering';
    const undoCount = slot ? slot.undo.length : (cur.undo && cur.undo[team.seat] ? cur.undo[team.seat].length : 0);
    const stateText = status === 'pending' ? 'Answer sent — judge it'
      : status === 'correct' ? 'Correct ✓'
        : status === 'missed' ? 'Missed ✗'
          : status === 'locked' ? 'Locked'
            : status === 'answering' ? 'Answering · ' + stageName(cur.stage)
              : null;
    return h('div', { class: 'action-group' },
      h('span', { class: 'group-label' }, 'Team ' + team.label + ' verdict'),
      stateText ? h('span', { class: 'verdict-state verdict-state-' + status, text: stateText }) : null,
      h('button', {
        class: 'btn btn-good',
        type: 'button',
        disabled: busy || !canJudge,
        on: { click: () => act('judge', { seat: team.seat, correct: true }) },
      }, '✓ Correct'),
      h('button', {
        class: 'btn btn-bad',
        type: 'button',
        disabled: busy || !canJudge,
        on: { click: () => act('judge', { seat: team.seat, correct: false }) },
      }, '✗ Not correct'),
      h('button', {
        class: 'btn',
        type: 'button',
        disabled: busy || !canNoAnswer,
        on: { click: () => act('no-answer', { seat: team.seat }) },
      }, 'Pass'),
      h('button', {
        class: 'btn btn-ghost',
        type: 'button',
        disabled: busy || undoCount === 0,
        on: { click: () => act('undo', { seat: team.seat }) },
      }, 'Undo' + (undoCount > 0 ? ' (' + undoCount + ')' : '')));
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

  function confirmButton(label, confirmLabel, action) {
    const btn = h('button', { class: 'btn btn-ghost', type: 'button', disabled: busy }, label);
    let armed = false;
    let resetTimer = null;
    btn.addEventListener('click', () => {
      if (busy) return;
      if (!armed) {
        armed = true;
        btn.textContent = confirmLabel;
        btn.classList.add('btn-danger');
        resetTimer = setTimeout(() => {
          armed = false;
          btn.textContent = label;
          btn.classList.remove('btn-danger');
        }, 6000);
        return;
      }
      clearTimeout(resetTimer);
      act(action);
    });
    return btn;
  }

  function exitControls(includeRound) {
    const group = h('div', { class: 'action-group exit-group' },
      h('span', { class: 'group-label' }, 'Exit early'));
    if (includeRound) group.appendChild(confirmButton('End this round now', 'Press again to end the round', 'end-round'));
    group.appendChild(confirmButton('End the whole quiz', 'Press again to end the quiz', 'end-quiz'));
    group.appendChild(h('span', { class: 'group-note' }, includeRound
      ? 'Ending the round skips its remaining questions — they score nothing and block the Clean Sweep bonus. Ending the quiz goes straight to the final standings.'
      : 'Ending the quiz goes straight to the final standings.'));
    return group;
  }

  function buildActionBar(revealed) {
    const cur = view.current;
    const round = view.round;
    const bar = h('div', { class: 'action-bar' + (barCollapsed ? ' collapsed' : '') });
    bar.appendChild(h('div', { class: 'action-bar-head' },
      h('span', { class: 'action-bar-title' }, 'Verdicts & controls'),
      h('button', {
        class: 'btn btn-ghost btn-sm',
        type: 'button',
        'aria-expanded': barCollapsed ? 'false' : 'true',
        on: { click: () => { barCollapsed = !barCollapsed; render(); } },
      }, barCollapsed ? 'Slide up — show controls' : 'Slide down — hide controls')));
    const body = h('div', { class: 'action-bar-body' });
    bar.appendChild(body);
    const groups = h('div', { class: 'action-groups' });
    body.appendChild(groups);

    if (revealed) {
      const last = view.qIndex >= round.count - 1;
      groups.appendChild(h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Continue'),
        last
          ? h('button', {
            class: 'btn btn-burgundy btn-lg',
            type: 'button',
            disabled: busy,
            on: { click: () => act('finish-round') },
          }, 'Finish round — show round summary')
          : h('button', {
            class: 'btn btn-burgundy btn-lg',
            type: 'button',
            disabled: busy,
            on: { click: () => act('next-question') },
          }, 'Next question (' + (view.qIndex + 2) + ' of ' + round.count + ')')));
      groups.appendChild(exitControls(true));
      return bar;
    }

    if (cur.kind === 'reference' && cur.stage === 'buzzing' && cur.buzzedTeam == null) {
      const pick = h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'No buzz? Pick the team that answers'));
      for (const team of view.teams) {
        pick.appendChild(h('button', {
          class: 'btn btn-sm',
          type: 'button',
          disabled: busy || !team.joined,
          on: { click: () => act('pick-team', { seat: team.seat }) },
        }, 'Team ' + team.label));
      }
      groups.appendChild(pick);
    }

    if (cur.seats) {
      for (const team of view.teams) {
        groups.appendChild(verdictGroup(team, cur, cur.seats[team.seat]));
      }
    } else {
      const addressed = cur.address;
      const team = addressed != null ? view.teams.find((t) => t.seat === addressed) : null;
      if (addressed != null && team) groups.appendChild(verdictGroup(team, cur, null));
    }

    const nextStep = nextStepForStage(cur);
    if (nextStep) {
      const ready = anySeatMissed(cur);
      groups.appendChild(h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Next step'),
        h('button', {
          class: 'btn btn-burgundy btn-lg',
          type: 'button',
          disabled: busy || !ready,
          on: { click: () => act(nextStep.action) },
        }, nextStep.label),
        ready ? null : h('span', { class: 'group-note', text: 'Unlocks when you mark a team ✗ Not correct or Pass.' })));
    }

    const finishGroup = h('div', { class: 'action-group' },
      h('span', { class: 'group-label' }, 'Finish question'),
      h('button', {
        class: 'btn btn-burgundy',
        type: 'button',
        disabled: busy || !cur.revealable,
        on: { click: () => act('reveal') },
      }, 'Reveal answer'));
    const lastQuestion = view.qIndex >= round.count - 1;
    const continueLabel = lastQuestion
      ? 'Finish round — show round summary'
      : 'Next question (' + (view.qIndex + 2) + ' of ' + round.count + ')';
    finishGroup.appendChild(h('button', {
      class: 'btn btn-burgundy',
      type: 'button',
      disabled: true,
    }, continueLabel));
    let finishNote;
    if (!cur.revealable) {
      const waiting = cur.seats
        ? view.teams.filter((t) => {
          const s = cur.seats[t.seat];
          return s.status === 'answering' || s.status === 'pending';
        }).map((t) => t.label)
        : null;
      finishNote = waiting && waiting.length
        ? 'Give every team a verdict first (✓ Correct, ✗ Not correct or Pass). Waiting on: ' + waiting.join(', ') + '. Then Reveal answer unlocks, and after it, ' + continueLabel + '.'
        : 'Give the answering team a verdict first (✓ Correct, ✗ Not correct or Pass). Then Reveal answer unlocks, and after it, ' + continueLabel + '.';
    } else {
      finishNote = 'Press Reveal answer, then ' + continueLabel + '.';
    }
    finishGroup.appendChild(h('span', { class: 'group-note', text: finishNote }));
    groups.appendChild(finishGroup);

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
    groups.appendChild(h('div', { class: 'action-group timer-group' },
      h('span', { class: 'group-label' }, 'Timer'),
      secondsInput,
      h('button', {
        class: 'btn btn-sm',
        type: 'button',
        disabled: busy || !cur.canStartTimer,
        on: { click: startTimer },
      }, 'Start'),
      h('button', {
        class: 'btn btn-sm',
        type: 'button',
        disabled: busy || !cur.timer,
        on: { click: () => act('timer/extend') },
      }, '+15 s'),
      h('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        disabled: busy || !cur.timer,
        on: { click: () => act('timer/cancel') },
      }, 'Cancel'),
      cur.timer ? timerReadout(cur.timer) : h('span', { class: 'timer-readout' }, '—')));

    groups.appendChild(exitControls(true));
    return bar;
  }

  function buildQuestion(main, revealed) {
    const cur = view.current;
    const round = view.round;
    const q = cur.question;

    const qCard = h('section', { class: 'card' });
    if (revealed) {
      qCard.appendChild(h('div', { class: 'banner banner-info' },
        'Answer revealed on all team screens. Continue to the next question, or finish the round if this was the last question.'));
    }
    qCard.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Round ' + roman(round.number) + ' — ' + round.title),
      h('h2', null, 'Question ' + (view.qIndex + 1) + ' of ' + round.count)));

    const meta = h('div', { class: 'q-meta' },
      h('span', { class: 'pill pill-royal' }, kindLabel(cur.kind)),
      h('span', { class: 'pill' }, stepLabel(cur)));
    const worth = cur.points[cur.stage];
    if (worth != null) {
      const doubledHere = cur.address != null && (cur.doubledTeams || []).includes(cur.address);
      meta.appendChild(h('span', { class: 'pill pill-gold' },
        'Worth ' + worth + (doubledHere ? ' × 2' : '') + ' pts'));
    }
    if (!revealed) {
      if (cur.kind === 'reference' && cur.stage === 'buzzing' && cur.buzzedTeam == null) {
        meta.appendChild(h('span', { class: 'pill pill-burgundy' }, 'Buzzers open'));
      } else if (cur.seats) {
        meta.appendChild(h('span', { class: 'pill pill-royal' }, 'All four teams answering'));
        meta.appendChild(h('span', { class: 'pill' }, seatSummary(cur)));
      } else if (cur.address != null) {
        meta.appendChild(h('span', { class: 'pill pill-royal' }, 'Team ' + teamLabelOf(cur.address) + ' answering'));
        meta.appendChild(h('span', { class: 'pill ' + statusPillClass(cur.status) }, statusWord(cur.status)));
      }
    }
    qCard.appendChild(meta);

    if ((cur.doubledTeams || []).length) {
      const names = cur.doubledTeams.map((s) => 'Team ' + teamLabelOf(s)).join(', ');
      qCard.appendChild(h('p', { class: 'muted' }, 'Faith Card played by ' + names + ' — a correct answer is worth double points.'));
    }

    if (!cur.seats && cur.answer && cur.answer.text) {
      qCard.appendChild(h('div', { class: 'submitted-box' },
        h('div', { class: 'eyebrow' }, 'Answer submitted on the team laptop'),
        h('div', { class: 'sb-text', text: cur.answer.text })));
    }

    qCard.appendChild(questionDetails(q, revealed ? null : cur.stage));
    qCard.appendChild(answerKey(q));

    if (revealed) {
      const res = view.results && view.results[cur.questionId];
      const entries = res && res.bySeat ? Object.keys(res.bySeat).map((s) => ({ seat: Number(s), ...res.bySeat[s] })) : [];
      if (entries.length) {
        const box = h('div', { class: 'card-good' }, h('strong', null, 'Scored: '));
        entries.sort((a, b) => a.seat - b.seat).forEach((entry, i) => {
          box.appendChild(h('span', null,
            (i ? '  ·  ' : '') + 'Team ' + teamLabelOf(entry.seat) + ' +' + entry.points + ' at ' + stageName(entry.stage).toLowerCase() + (entry.faithCard ? ' (Faith Card × 2)' : '')));
        });
        qCard.appendChild(box);
      } else {
        qCard.appendChild(h('div', { class: 'card-soft' },
          h('strong', null, 'Scored: '),
          'No team scored on this question.'));
      }
    }

    const right = h('div', { class: 'admin-stack' });
    const teamsCard = h('section', { class: 'card' });
    teamsCard.appendChild(h('h2', null, 'Teams'));
    const tcGrid = h('div', { class: 'team-cards' });
    for (const team of view.teams) tcGrid.appendChild(teamCard(team, cur, revealed));
    teamsCard.appendChild(tcGrid);
    right.appendChild(teamsCard);
    if (revealed && view.upcoming) {
      const upCard = h('section', { class: 'card' });
      upCard.appendChild(upcomingPreview(view.upcoming));
      right.appendChild(upCard);
    }

    const grid = h('div', { class: 'admin-grid' });
    grid.appendChild(qCard);
    grid.appendChild(right);
    main.appendChild(grid);
    main.appendChild(buildActionBar(revealed));
  }

  // ---------- Round summary ----------

  function buildRoundSummary(main) {
    const round = view.round;
    const card = h('section', { class: 'card' });
    card.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Round ' + roman(round.number) + ' complete'),
      h('h2', null, round.title + ' — round summary')));
    card.appendChild(h('p', { class: 'muted' },
      'Previous rounds = the total carried in before this round. This round = the points scored now, plus any Clean Sweep bonus (+10 for a team that scored on every one of its own questions in Round I, II or IV). Total = previous rounds + this round. The same table is shown on every team screen.'));
    card.appendChild(leaderboardTable(view.standings || [], { roundSummary: true }));
    main.appendChild(card);

    const next = view.rounds[view.roundIndex + 1];
    const label = next
      ? 'Open Round ' + roman(next.round) + ' — ' + next.title
      : 'Open Round V — Rapid Fire';
    const bar = h('div', { class: 'action-bar' });
    bar.appendChild(h('div', { class: 'action-groups' },
      h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Next'),
        h('button', {
          class: 'btn btn-burgundy btn-lg',
          type: 'button',
          disabled: busy,
          on: { click: () => act('next-round') },
        }, label)),
      exitControls(false)));
    main.appendChild(bar);
  }

  // ---------- Rapid Fire ----------

  function buildRapidFire(main) {
    const intro = h('section', { class: 'card' });
    intro.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Round V — Rapid Fire'),
      h('h2', null, 'Run by the Quizmaster · no prepared questions')));
    intro.appendChild(h('p', null,
      'Ask your rapid-fire questions aloud. You decide how many questions each team gets and what each answer is worth: type any points (a negative number takes points away) and press "Add points", or use the quick +10 / +1 / −1 taps. Made a mistake? Use "Undo last press".'));
    main.appendChild(intro);

    const pad = h('section', { class: 'card' });
    pad.appendChild(h('h2', null, 'Score pad'));
    const grid = h('div', { class: 'rapid-grid' });
    for (const team of view.teams) {
      const rc = h('div', { class: 'rapid-card' });
      rc.appendChild(h('div', { class: 'rapid-label' }, 'Team ' + team.label + (team.name ? ' — ' + team.name : '')));
      rc.appendChild(h('div', { class: 'rapid-points', text: (team.rapidPoints > 0 ? '+' : '') + team.rapidPoints }));
      rc.appendChild(h('div', { class: 'tcard-sub', text: 'Rapid Fire points · Overall total ' + team.total }));
      const pointsInput = h('input', {
        class: 'rapid-input',
        type: 'number',
        step: '1',
        placeholder: 'e.g. 5 or -2',
        'aria-label': 'Points for Team ' + team.label,
      });
      rc.appendChild(h('div', { class: 'rapid-custom' },
        pointsInput,
        h('button', {
          class: 'btn',
          type: 'button',
          disabled: busy,
          on: { click: () => act('rapid/points', { seat: team.seat, delta: Number(pointsInput.value) }) },
        }, 'Add points')));
      rc.appendChild(h('div', { class: 'rapid-buttons' },
        h('button', {
          class: 'btn btn-good',
          type: 'button',
          disabled: busy,
          on: { click: () => act('rapid/points', { seat: team.seat, delta: 10 }) },
        }, '+10'),
        h('button', {
          class: 'btn',
          type: 'button',
          disabled: busy,
          on: { click: () => act('rapid/points', { seat: team.seat, delta: 1 }) },
        }, '+1'),
        h('button', {
          class: 'btn btn-bad',
          type: 'button',
          disabled: busy,
          on: { click: () => act('rapid/points', { seat: team.seat, delta: -1 }) },
        }, '−1')));
      grid.appendChild(rc);
    }
    pad.appendChild(grid);
    main.appendChild(pad);

    const grid2 = h('div', { class: 'admin-grid' });
    const logCard = h('section', { class: 'card' });
    logCard.appendChild(h('h2', null, 'Recent presses'));
    const log = view.rapidLog || [];
    if (!log.length) {
      logCard.appendChild(h('p', { class: 'muted' }, 'No points have been awarded yet.'));
    } else {
      const list = h('ul', { class: 'log-list' });
      const recent = log.slice(-12).reverse();
      for (const entry of recent) {
        list.appendChild(h('li', null, 'Team ' + teamLabelOf(entry.seat) + ' — ' + (entry.delta > 0 ? '+' : '') + entry.delta + ' points'));
      }
      logCard.appendChild(list);
      if (log.length > recent.length) {
        logCard.appendChild(h('p', { class: 'muted' }, 'Showing the latest ' + recent.length + ' of ' + log.length + ' presses.'));
      }
    }
    grid2.appendChild(logCard);

    const lbCard = h('section', { class: 'card' });
    lbCard.appendChild(h('h2', null, 'Standings'));
    lbCard.appendChild(leaderboardTable(view.standings || [], { showRapid: true }));
    grid2.appendChild(lbCard);
    main.appendChild(grid2);

    const bar = h('div', { class: 'action-bar' });
    bar.appendChild(h('div', { class: 'action-groups' },
      h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Fixes'),
        h('button', {
          class: 'btn btn-ghost',
          type: 'button',
          disabled: busy || !log.length,
          on: { click: () => act('rapid/undo') },
        }, 'Undo last press')),
      h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Finish Round V'),
        h('button', {
          class: 'btn btn-burgundy btn-lg',
          type: 'button',
          disabled: busy,
          on: { click: confirmFinishRapid },
        }, 'Show final standings'))));
    main.appendChild(bar);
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
    box.appendChild(h('h3', null, 'Sudden-death tie-break'));
    if (tb.winner != null) {
      box.appendChild(h('p', null,
        h('strong', null, 'Won by ' + teamNameOf(tb.winner))));
    }
    for (const team of tb.teams || []) {
      box.appendChild(h('div', { class: 'tb-row' + (team.seat === tb.current ? ' current' : '') },
        h('span', null, 'Team ' + team.label + (team.name ? ' — ' + team.name : '') + (team.seat === tb.current ? '  ◀ answering now' : '')),
        h('span', { class: 'tb-points', text: String(team.points) })));
    }
    if (tb.log && tb.log.length) {
      const list = h('ul', { class: 'log-list' });
      tb.log.forEach((entry, i) => {
        list.appendChild(h('li', null, (i + 1) + '. Team ' + entry.label + ' — ' + (entry.correct ? '✓ correct (+10)' : '✗ not correct')));
      });
      box.appendChild(list);
    }
    return box;
  }

  function buildFinal(main) {
    const card = h('section', { class: 'card' });
    card.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Final result'),
      h('h2', null, 'After Round V — Rapid Fire')));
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
          + 'Run a sudden-death tie-break to decide a single winner, or leave it as a shared first place.')));
    }
    if (view.tiebreak) card.appendChild(tiebreakSummary(view.tiebreak));
    const rows = withFinalOrder(view.standings);
    const anyRapid = rows.some((r) => (r.rapidPoints || 0) !== 0);
    const anyTb = rows.some((r) => r.tiebreakPoints > 0);
    card.appendChild(h('h2', null, 'Final standings'));
    card.appendChild(leaderboardTable(rows, { showRapid: anyRapid, showTiebreak: anyTb }));
    main.appendChild(card);

    const groups = h('div', { class: 'action-groups' });
    if (outcome.kind === 'tied' && !view.tiebreak) {
      groups.appendChild(h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Decide the winner'),
        h('button', {
          class: 'btn btn-burgundy btn-lg',
          type: 'button',
          disabled: busy,
          on: { click: () => act('tiebreak/start') },
        }, 'Start sudden-death tie-break')));
    }
    if (view.tiebreak && view.tiebreak.log && view.tiebreak.log.length) {
      groups.appendChild(h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Fix a mistake'),
        h('button', {
          class: 'btn btn-ghost',
          type: 'button',
          disabled: busy,
          on: { click: () => act('tiebreak/undo') },
        }, 'Undo last tie-break answer')));
    }
    if (groups.childNodes.length) {
      const bar = h('div', { class: 'action-bar' });
      bar.appendChild(groups);
      main.appendChild(bar);
    }
  }

  function buildTiebreak(main) {
    const tb = view.tiebreak;
    const card = h('section', { class: 'card' });
    card.appendChild(h('div', { class: 'phase-title' },
      h('h1', null, 'Sudden-death tie-break'),
      h('h2', null, 'Cycle ' + tb.cycle)));
    if (tb.current != null) {
      const curTeam = view.teams.find((t) => t.seat === tb.current);
      card.appendChild(h('div', { class: 'card-gold' },
        h('h2', null, 'Team ' + tb.currentLabel + (curTeam && curTeam.name ? ' — ' + curTeam.name : '') + ' answers now'),
        h('p', null,
          'Ask this team one question aloud. Tap "Correct (+10)" if they answer correctly, or "Not correct" if they miss. '
          + 'A team wins as soon as it leads alone at the end of a full cycle.')));
    }
    for (const team of tb.teams || []) {
      card.appendChild(h('div', { class: 'tb-row' + (team.seat === tb.current ? ' current' : '') },
        h('span', null, 'Team ' + team.label + (team.name ? ' — ' + team.name : '') + (team.seat === tb.current ? '  ◀ answering now' : '')),
        h('span', { class: 'tb-points', text: String(team.points) })));
    }
    if (tb.log && tb.log.length) {
      card.appendChild(h('h3', null, 'Tie-break so far'));
      const log = h('ul', { class: 'log-list' });
      tb.log.forEach((entry, i) => {
        log.appendChild(h('li', null, (i + 1) + '. Team ' + entry.label + ' — ' + (entry.correct ? '✓ correct (+10)' : '✗ not correct')));
      });
      card.appendChild(log);
    }
    card.appendChild(h('h3', null, 'Overall standings'));
    card.appendChild(leaderboardTable(withFinalOrder(view.standings), { showRapid: true, showTiebreak: true }));
    main.appendChild(card);

    const groups = h('div', { class: 'action-groups' });
    if (tb.current != null) {
      groups.appendChild(h('div', { class: 'action-group' },
        h('span', { class: 'group-label' }, 'Team ' + tb.currentLabel + ' answered'),
        h('button', {
          class: 'btn btn-good',
          type: 'button',
          disabled: busy,
          on: { click: () => act('tiebreak/award', { seat: tb.current, correct: true }) },
        }, '✓ Correct (+10)'),
        h('button', {
          class: 'btn btn-bad',
          type: 'button',
          disabled: busy,
          on: { click: () => act('tiebreak/award', { seat: tb.current, correct: false }) },
        }, '✗ Not correct')));
    }
    groups.appendChild(h('div', { class: 'action-group' },
      h('span', { class: 'group-label' }, 'Fixes'),
      h('button', {
        class: 'btn btn-ghost',
        type: 'button',
        disabled: busy || !(tb.log && tb.log.length),
        on: { click: () => act('tiebreak/undo') },
      }, 'Undo last answer'),
      h('button', {
        class: 'btn btn-ghost',
        type: 'button',
        disabled: busy,
        on: { click: confirmCancelTiebreak },
      }, 'Cancel tie-break')));
    const bar = h('div', { class: 'action-bar' });
    bar.appendChild(groups);
    main.appendChild(bar);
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
