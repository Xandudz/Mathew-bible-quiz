'use strict';

// Audience / projector screen for the Gospel of Matthew Bible Quiz.
// Watching only: no buttons, no typing, no joining. It receives a public-only
// view over Server-Sent Events that never contains an answer, an unreleased
// clue or a typed answer before the reveal. Designed for 1920x1080; long
// question text shrinks to fit instead of scrolling.

(function () {
  const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V'];
  const app = document.getElementById('screen-app');

  let view = null;
  let clockOffset = 0;
  let connLost = false;
  let fitPending = null;

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const key of Object.keys(props)) {
        const value = props[key];
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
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

  function roman(n) { return ROMAN[n] || String(n); }

  function formatDuration(ms) {
    const secs = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function timerPill(timer) {
    if (!timer) return null;
    if (timer.paused) {
      return h('span', { class: 'screen-timer is-paused', text: 'Paused ' + formatDuration(Math.max(0, timer.remainingMs || 0)) });
    }
    const localDeadline = timer.endsAt - clockOffset;
    const remaining = timer.remainingMs != null ? timer.remainingMs : localDeadline - Date.now();
    return h('span', {
      class: 'screen-timer' + (remaining <= 0 ? ' is-up' : ''),
      dataset: { until: String(localDeadline) },
      text: formatDuration(Math.max(0, remaining)),
    });
  }

  // Shrink long question text so it fits the box without scrolling.
  function fitText(el, box, start, min) {
    let size = start;
    el.style.fontSize = size + 'px';
    while (size > min && (el.scrollHeight > box.clientHeight || el.scrollWidth > box.clientWidth)) {
      size -= 4;
      el.style.fontSize = size + 'px';
    }
  }

  function scheduleFit(el, box) {
    fitPending = { el, box };
    requestAnimationFrame(() => {
      if (fitPending && fitPending.el === el) {
        fitText(el, box, 64, 48);
        fitPending = null;
      }
    });
  }

  // Shrink a whole card's content as one unit so nothing is clipped on short
  // projector windows. keepHeight also shrinks the layout box (standings board,
  // whose children are plain blocks); question cards keep their natural layout
  // height so the inner question box never re-clips the scaled text.
  let cardFit = null;
  function fitCard() {
    if (!cardFit) return;
    const card = cardFit.card;
    const wrap = cardFit.wrap;
    wrap.style.transform = '';
    wrap.style.height = '';
    const pad = getComputedStyle(card);
    const avail = card.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
    const natural = wrap.scrollHeight;
    if (avail > 0 && natural > avail) {
      const scale = avail / natural;
      wrap.style.transform = 'scale(' + scale + ')';
      if (cardFit.keepHeight) wrap.style.height = Math.floor(natural * scale) + 'px';
    }
  }
  function scheduleCardFit(card, wrap, keepHeight) {
    cardFit = { card, wrap, keepHeight: !!keepHeight };
    requestAnimationFrame(() => {
      if (cardFit && cardFit.wrap === wrap) fitCard();
    });
  }

  function letterTiles(letters) {
    const text = String(letters || '').trim();
    const tokens = text.includes(' ') ? text.split(/\s+/) : text.split('');
    const wrap = h('div', { class: 'screen-letters', role: 'img', 'aria-label': 'Jumbled letters: ' + tokens.join(', ') });
    for (const token of tokens) wrap.appendChild(h('span', { class: 'screen-letter', 'aria-hidden': 'true', text: token }));
    return wrap;
  }

  function teamStrip() {
    const strip = h('div', { class: 'screen-teams' });
    for (const team of (view && view.teams) || []) {
      strip.appendChild(h('div', { class: 'screen-team' + (team.online ? ' is-online' : '') },
        h('span', { class: 'screen-team-label', text: 'Team ' + team.label }),
        h('span', { class: 'screen-team-name', text: team.name || (team.joined ? '' : 'Not joined') }),
        h('span', { class: 'screen-team-total', text: String(team.total != null ? team.total : 0) })));
    }
    return strip;
  }

  function head() {
    const round = view && view.round;
    const left = h('div', { class: 'screen-head-left' },
      h('span', { class: 'screen-brand' }, 'Gospel of Matthew Bible Quiz'));
    if (round) {
      const label = view.phase === 'rapid-fire' ? 'Round V — Rapid Fire'
        : view.phase === 'tiebreak' ? 'Sudden-death tie-break'
        : view.phase === 'final' ? 'Final result'
        : 'Round ' + roman(round.number) + ' — ' + round.title;
      left.appendChild(h('span', { class: 'screen-round', text: label }));
    }
    const right = h('div', { class: 'screen-head-right' });
    const q = view && view.question;
    if (q) {
      right.appendChild(h('span', { class: 'screen-qnum', text: 'Question ' + q.questionNumber + ' of ' + q.totalQuestions }));
      if (q.turn) right.appendChild(h('span', { class: 'screen-turn-chip', text: 'Team ' + q.turn + "'s turn" }));
      const pill = timerPill(q.timer);
      if (pill) right.appendChild(pill);
    } else if (view && view.buzz && view.buzz.timer) {
      const pill = timerPill(view.buzz.timer);
      if (pill) right.appendChild(pill);
    }
    return h('header', { class: 'screen-head' }, left, right);
  }

  function questionMain() {
    const card = h('div', { class: 'screen-card' });
    if (view.buzz) {
      if (view.buzz.timedOut) {
        card.appendChild(h('div', { class: 'screen-big-center' },
          h('h1', { class: 'screen-title-big' }, 'No team buzzed in time'),
          h('p', { class: 'screen-sub-big' }, 'Nobody scores this question. The answer is coming next.')));
        return card;
      }
      card.appendChild(h('div', { class: 'screen-big-center' },
        h('h1', { class: 'screen-title-big' }, 'Listen to the verse'),
        h('p', { class: 'screen-sub-big' }, 'The Quizmaster is reading the verse aloud. The first team to buzz gives the Bible reference.')));
      return card;
    }
    const q = view.question;
    if (!q) {
      card.appendChild(h('p', { class: 'screen-sub-big' }, 'Waiting for the Quizmaster…'));
      return card;
    }
    const wrap = h('div', { class: 'screen-card-fit' });
    const box = h('div', { class: 'screen-question-box' });
    let textEl = null;
    if (q.kind === 'place') {
      textEl = h('p', { class: 'screen-question', text: q.riddle });
      box.appendChild(textEl);
    } else if (q.kind === 'word') {
      box.appendChild(letterTiles(q.letters));
    } else if (q.kind === 'saying') {
      textEl = h('p', { class: 'screen-question', text: q.jumbled });
      box.appendChild(textEl);
      box.appendChild(h('p', { class: 'screen-question-small' }, 'Saying — one attempt, no clue.'));
    } else if (q.kind === 'reference') {
      textEl = h('p', { class: 'screen-question' }, 'Listen to the verse — then give the exact Bible reference.');
      box.appendChild(textEl);
    } else if (q.kind === 'visual') {
      if (q.image) box.appendChild(h('img', { class: 'screen-image', src: q.image, alt: 'Picture for the question' }));
      if (q.prompt) {
        textEl = h('p', { class: 'screen-question screen-question-small', text: q.prompt });
        box.appendChild(textEl);
      }
    }
    wrap.appendChild(box);
    if (textEl) scheduleFit(textEl, box);

    if (q.kind === 'place' && q.emoji) {
      wrap.appendChild(h('div', { class: 'screen-emoji', role: 'img', 'aria-label': 'Emoji clue', text: q.emoji }));
    }
    if (q.kind === 'word' && q.referenceClue) {
      wrap.appendChild(h('div', { class: 'screen-clue' }, h('strong', null, 'Bible reference clue: '), q.referenceClue));
    }
    if (q.kind === 'visual' && q.hint) {
      wrap.appendChild(h('div', { class: 'screen-clue' }, h('strong', null, 'Hint: '), q.hint));
    }
    if (q.kind === 'visual' && Array.isArray(q.options)) {
      const grid = h('div', { class: 'screen-options', role: 'group', 'aria-label': 'Four options' });
      q.options.forEach((text, i) => {
        grid.appendChild(h('div', { class: 'screen-option' },
          h('span', { class: 'screen-option-letter', text: 'ABCD'[i] + '.' }),
          h('span', { class: 'screen-option-text', text })));
      });
      wrap.appendChild(grid);
    }

    if (q.timedOut && (!view.verdict || !view.verdict.correct)) {
      wrap.appendChild(h('div', { class: 'screen-verdict is-timeout' }, "⏰ Time's up"));
    }
    if (view.verdict) {
      const v = view.verdict;
      if (v.correct) {
        wrap.appendChild(h('div', { class: 'screen-verdict is-correct' },
          '✓ Correct! +' + v.points + (v.points === 1 ? ' point' : ' points') + ' — Team ' + v.team + (v.faithCard ? ' (Faith Card ×2)' : '')));
      } else {
        wrap.appendChild(h('div', { class: 'screen-verdict is-wrong' }, '✗ Not correct — Team ' + v.team));
      }
    }
    card.appendChild(wrap);
    scheduleCardFit(card, wrap);
    return card;
  }

  function revealMain() {
    const r = view.reveal;
    const card = h('div', { class: 'screen-card' });
    const wrap = h('div', { class: 'screen-card-fit' });
    wrap.appendChild(h('p', { class: 'screen-eyebrow' }, 'Round ' + roman(r.round) + ' — ' + r.roundTitle));
    const box = h('div', { class: 'screen-question-box' });
    const answerEl = h('p', { class: 'screen-question screen-answer', text: r.answer });
    box.appendChild(answerEl);
    wrap.appendChild(box);
    scheduleFit(answerEl, box);
    wrap.appendChild(h('p', { class: 'screen-verse' }, h('strong', null, 'Bible reference: '), r.verse));
    if (r.kind === 'reference' && r.quote) {
      wrap.appendChild(h('blockquote', { class: 'screen-quote', text: r.quote }));
    }
    if (r.kind === 'place' && r.emoji) {
      wrap.appendChild(h('div', { class: 'screen-emoji', role: 'img', 'aria-label': 'Emoji clue', text: r.emoji }));
    }
    if (r.kind === 'visual' && Array.isArray(r.options)) {
      const grid = h('div', { class: 'screen-options', role: 'group', 'aria-label': 'The four options' });
      r.options.forEach((text, i) => {
        grid.appendChild(h('div', { class: 'screen-option' + (i === r.correctIndex ? ' is-correct' : '') },
          h('span', { class: 'screen-option-letter', text: 'ABCD'[i] + '.' }),
          h('span', { class: 'screen-option-text', text }),
          i === r.correctIndex ? h('span', { class: 'screen-option-mark' }, '✓') : null));
      });
      wrap.appendChild(grid);
    }
    if (r.scorers && r.scorers.length) {
      wrap.appendChild(h('p', { class: 'screen-scorers' }, 'Scored: ' + r.scorers.map((s) => 'Team ' + s.label + ' +' + s.points + (s.faithCard ? ' (×2)' : '')).join('   ·   ')));
    } else {
      wrap.appendChild(h('p', { class: 'screen-scorers' }, 'No points scored on this question.'));
    }
    card.appendChild(wrap);
    scheduleCardFit(card, wrap);
    return card;
  }

  function scoreboardTable(rows, opts) {
    opts = opts || {};
    const table = h('table', { class: 'screen-board' });
    table.appendChild(h('thead', null, h('tr', null,
      h('th', null, 'Rank'),
      h('th', null, 'Team'),
      opts.roundSummary ? h('th', { class: 'num' }, 'Previous') : null,
      opts.roundSummary ? h('th', { class: 'num' }, 'This round') : null,
      opts.roundSummary ? h('th', null, 'Bonus') : null,
      h('th', { class: 'num' }, 'Total'))));
    const body = h('tbody');
    for (const row of rows || []) {
      const rank = row.dispRank != null ? row.dispRank : row.rank;
      const tr = h('tr', null);
      tr.appendChild(h('td', null, h('span', { class: 'screen-rank' + (rank === 1 ? ' rank-1' : ''), text: String(rank) })));
      tr.appendChild(h('td', { class: 'screen-board-team', text: 'Team ' + row.label + (row.name ? ' — ' + row.name : '') }));
      if (opts.roundSummary) {
        const questionPoints = (row.roundPoints != null ? row.roundPoints : 0) - (row.bonus || 0);
        tr.appendChild(h('td', { class: 'num', text: String(row.previousPoints != null ? row.previousPoints : 0) }));
        tr.appendChild(h('td', { class: 'num', text: String(questionPoints) }));
        tr.appendChild(h('td', null, row.cleanSweep ? h('span', { class: 'screen-sweep' }, '★ Clean Sweep +' + (row.bonus || 10)) : h('span', { class: 'muted' }, '—')));
      }
      tr.appendChild(h('td', { class: 'num screen-board-total', text: String(row.total) }));
      body.appendChild(tr);
    }
    table.appendChild(body);
    return table;
  }

  function withFinalOrder(rows) {
    const copy = (rows || []).map((r) => ({ ...r }));
    copy.sort((a, b) => b.total - a.total || a.seat - b.seat);
    copy.forEach((r) => { r.dispRank = 1 + copy.filter((o) => o.total > r.total).length; });
    return copy;
  }

  function boardMain() {
    const card = h('div', { class: 'screen-card screen-board-card' });
    const wrap = h('div', { class: 'screen-board-fit' });
    const rows = view.phase === 'final' ? withFinalOrder(view.scoreboard) : view.scoreboard;
    let winner = view.winner;
    if (view.phase === 'final' && !winner && rows && rows.length) {
      const top = rows[0].total;
      const leaders = rows.filter((r) => r.total === top);
      if (leaders.length === 1) winner = { label: leaders[0].label, name: leaders[0].name };
    }
    if (view.phase === 'final' && winner) {
      wrap.appendChild(h('div', { class: 'screen-winner' },
        h('span', { class: 'screen-trophy', 'aria-hidden': 'true' }, '🏆'),
        h('div', { class: 'screen-winner-name', text: 'Team ' + winner.label + (winner.name ? ' — ' + winner.name : '') }),
        h('div', { class: 'screen-winner-sub' }, 'Winner!')));
    } else if (view.phase === 'final' && view.tiedForFirst && view.tiedForFirst.length > 1) {
      wrap.appendChild(h('div', { class: 'screen-winner' },
        h('div', { class: 'screen-winner-name', text: 'Tied for first: ' + view.tiedForFirst.map((l) => 'Team ' + l).join(', ') }),
        h('div', { class: 'screen-winner-sub' }, 'A tie-break can decide the winner.')));
    }
    if (view.phase === 'tiebreak' && view.tiebreak) {
      wrap.appendChild(h('p', { class: 'screen-sub-big' }, 'Tie-break — Team ' + view.tiebreak.currentLabel + ' is answering.'));
    }
    const title = view.phase === 'round-summary' ? 'Round ' + roman(view.round.number) + ' — Standings'
      : view.phase === 'rapid-fire' ? 'Rapid Fire — Standings'
      : view.phase === 'tiebreak' ? 'Tie-break — Standings'
      : 'Final Standings';
    wrap.appendChild(h('h1', { class: 'screen-board-title', text: title }));
    wrap.appendChild(scoreboardTable(rows, { roundSummary: view.phase === 'round-summary' }));
    card.appendChild(wrap);
    scheduleCardFit(card, wrap, true);
    return card;
  }

  function lobbyMain() {
    const joined = (view.teams || []).filter((t) => t.joined).length;
    return h('div', { class: 'screen-card screen-big-center' },
      h('h1', { class: 'screen-title-big' }, 'Gospel of Matthew Bible Quiz'),
      h('p', { class: 'screen-sub-big' }, 'Waiting for teams to join — ' + joined + ' of 4 ready.'),
      h('p', { class: 'screen-sub-big' }, 'The quiz begins once all four teams have joined.'));
  }

  function introMain() {
    const round = view.round;
    const card = h('div', { class: 'screen-card screen-big-center' },
      h('p', { class: 'screen-eyebrow' }, 'Round ' + roman(round.number)),
      h('h1', { class: 'screen-title-big', text: round.title }),
      h('p', { class: 'screen-sub-big', text: round.subtitle }),
      h('p', { class: 'screen-sub-big' }, 'Question 1 of ' + round.count + ' is coming up.'));
    // Round II is the word/saying round; the audience payload carries no round key.
    if (round.number === 2) {
      card.appendChild(h('p', { class: 'screen-sub-big' }, 'Questions 1–4 are single words: a Bible-reference clue follows a Wrong verdict. Questions 5–8 are sayings of Jesus: one attempt, no clue — a Wrong verdict or time-out reveals the answer.'));
    }
    return card;
  }

  function render() {
    app.textContent = '';
    cardFit = null;
    if (!view) {
      app.appendChild(h('div', { class: 'screen-card screen-big-center' },
        h('p', { class: 'screen-sub-big' }, connLost ? 'Reconnecting to the quiz server…' : 'Connecting to the quiz server…')));
      return;
    }
    app.appendChild(head());
    const main = h('main', { class: 'screen-main' });
    if (connLost) main.appendChild(h('div', { class: 'screen-conn' }, 'Connection lost — reconnecting…'));
    switch (view.phase) {
      case 'lobby': main.appendChild(lobbyMain()); break;
      case 'round-intro': main.appendChild(introMain()); break;
      case 'question': main.appendChild(questionMain()); break;
      case 'revealed': main.appendChild(revealMain()); break;
      case 'round-summary':
      case 'rapid-fire':
      case 'final':
      case 'tiebreak': main.appendChild(boardMain()); break;
      default: main.appendChild(h('div', { class: 'screen-card' }, h('p', { class: 'screen-sub-big' }, 'Waiting…')));
    }
    app.appendChild(main);
    app.appendChild(teamStrip());
    updateCountdowns();
  }

  function updateCountdowns() {
    const now = Date.now();
    document.querySelectorAll('[data-until]').forEach((el) => {
      const until = Number(el.getAttribute('data-until'));
      if (!Number.isFinite(until)) return;
      const ms = until - now;
      el.textContent = formatDuration(Math.max(0, ms));
      if (el.classList.contains('screen-timer')) el.classList.toggle('is-up', ms <= 0);
    });
  }
  setInterval(updateCountdowns, 250);
  window.addEventListener('resize', fitCard);

  function applyView(next) {
    if (!next) return;
    if (next.serverNow) clockOffset = next.serverNow - Date.now();
    view = next;
    connLost = false;
    render();
  }

  const stream = new EventSource('/api/events?role=audience');
  stream.addEventListener('state', (e) => {
    try { applyView(JSON.parse(e.data)); } catch (err) { /* ignore malformed frame */ }
  });
  stream.onerror = () => {
    if (stream.readyState === EventSource.CONNECTING) {
      connLost = true;
      render();
    }
  };

  render();
})();