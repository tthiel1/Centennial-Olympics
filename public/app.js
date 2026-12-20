// Entry point: pages, navigation and every button.
import {
  S, h, api, loadMe, toast, openSheet, closeSheet, sheetOpen, mount, forgetHtml, serverNow, clock, when,
  connect, disconnect, setSnapHandler, checkConnection,
} from './core.js';
import { viewEventPage, timeSignature, betSheet, startSheet, loadBetHistory } from './event.js';
import { H, loadHostEvents, loadGames, loadPeople, viewHostHome, viewHostEvent, viewHostGames, viewHostPeople, viewTv } from './host.js';

const P = { hub: null, hubBoard: 'players', auth: 'in', scan: null };
let current = null; // { view, params }

// ---------- pages ----------
const wordmark = h`<a href="/" data-link class="wordmark">Centennial<span>Games</span></a>`;

function viewHub() {
  const d = P.hub;
  const account = S.me
    ? h`<a class="btn" data-link href="/me">${S.me.username}</a>`
    : h`<a class="btn primary" data-link href="/login">Sign in</a>`;
  if (!d) return h`<header class="hub-head">${wordmark}${account}</header><p class="boot">Loading…</p>`;
  const list = P.hubBoard === 'players' ? d.players : d.teams;
  return h`
  <header class="hub-head">${wordmark}${account}</header>
  <main class="page hub">
    ${d.live.map((e) => h`<a class="live-block" data-link href="/e/${e.id}">
        <span class="live-tag">Playing now</span>
        <strong>${e.name}</strong>
        <span>${e.venue ? `${e.venue}, ` : ''}${e.players} ${e.players === 1 ? 'player' : 'players'} in</span>
        <span class="btn primary">Open the board</span></a>`)}
    ${!d.live.length && !d.upcoming.length ? h`<div class="hero-empty"><h1>Game nights, scored live.</h1><p>No event is on the calendar yet. When one is, you will join it here, scan a code on any game, and watch the board update as results come in.</p></div>` : ''}

    ${d.upcoming.length ? h`<h2>Coming up</h2><ul class="list">${d.upcoming.map((e) => h`<li>
        <a data-link href="/e/${e.id}"><strong>${e.name}</strong><small>${when(e.startsAt)}${e.venue ? `, ${e.venue}` : ''}</small></a>
        <a class="btn" data-link href="/e/${e.id}">${e.players} in</a></li>`)}</ul>` : ''}

    <h2>All-time rankings</h2>
    <div class="seg"><button data-act="hub-board" data-board="players" class="${P.hubBoard === 'players' ? 'on' : ''}">Players</button><button data-act="hub-board" data-board="teams" class="${P.hubBoard === 'teams' ? 'on' : ''}">Teams</button></div>
    ${list.length ? h`<ol class="board lightboard">${list.map((p, i) => h`<li class="${P.hubBoard === 'players' && p.id === S.me?.id ? 'me' : ''}"><span class="rank">${i + 1}</span><span class="who">${p.name}</span><span class="wl">${p.wins}–${p.losses}</span><span class="pts">${p.mmr}</span></li>`)}</ol>`
      : h`<p class="empty">Rankings appear after the first event. Everyone starts at 1000 and moves with every win and loss.</p>`}

    ${d.past.length ? h`<h2>Past nights</h2><ul class="list">${d.past.map((e) => h`<li>
        <a data-link href="/e/${e.id}"><strong>${e.name}</strong><small>${[e.champs.solo && `${e.champs.solo.name} won`, e.champs.team && `top team ${e.champs.team.name}`].filter(Boolean).join(', ') || 'No results recorded'}</small></a>
        <a class="btn" data-link href="/e/${e.id}">Results</a></li>`)}</ul>` : ''}

    <footer class="foot">
      ${S.me ? h`<a data-link href="/teams">Your teams</a>` : ''}
      ${S.me?.isHost ? h`<a data-link href="/host">Host tools</a>` : ''}
    </footer>
  </main>`;
}

function viewAuth() {
  const up = P.auth === 'up';
  return h`<main class="page narrow">
    ${wordmark}
    <h1>${up ? 'Create your account' : 'Sign in'}</h1>
    <form class="form" data-form="${up ? 'register' : 'login'}">
      <label>Username<input id="auth-user" name="username" required minlength="3" maxlength="20" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
      <label>Password<input id="auth-pass" name="password" type="password" required minlength="6" maxlength="100" autocomplete="${up ? 'new-password' : 'current-password'}"></label>
      ${up ? h`<p class="hint">Your username is the name on the board. Password needs 6 characters or more.</p>` : ''}
      <button class="btn primary">${up ? 'Create account' : 'Sign in'}</button>
    </form>
    <button class="link" data-act="auth-switch">${up ? 'I already have an account' : 'New here? Create an account'}</button>
    ${!up ? h`<p class="hint">Forgot your password? Ask the host to reset it.</p>` : ''}
  </main>`;
}

function viewScan() {
  const d = P.scan;
  if (!d) return h`<p class="boot">Finding your game…</p>`;
  if (d.error) return h`<main class="page narrow">${wordmark}<h1>${d.error}</h1><a class="btn primary" data-link href="/">Go to the home page</a></main>`;
  if (!d.events.length) return h`<main class="page narrow">${wordmark}<h1>${d.game.name}</h1><p>No event is running right now, so there is nothing to score. Check the home page for the next one.</p><a class="btn primary" data-link href="/">See upcoming events</a></main>`;
  return h`<main class="page narrow">${wordmark}<h1>${d.game.name}</h1><p>More than one event is running. Which one are you at?</p>
    <ul class="list">${d.events.map((e) => h`<li><span><strong>${e.name}</strong><small>${e.venue}</small></span><button class="btn primary" data-act="scan-pick" data-id="${e.id}">This one</button></li>`)}</ul></main>`;
}

function viewTeams() {
  return h`<header class="hub-head">${wordmark}<a class="btn" data-link href="/me">${S.me.username}</a></header>
  <main class="page">
    <h1>Your teams</h1>
    ${S.teams.length ? h`<ul class="list tall">${S.teams.map((t) => h`<li>
        <div><strong>${t.name}</strong><small>${t.mmr} MMR, ${t.wins}–${t.losses} all time. ${t.members.map((m) => m.name).join(', ')}</small>
          <p class="code">Join code <b>${t.code}</b></p></div>
        <button class="btn" data-act="team-leave" data-id="${t.id}" data-name="${t.name}">Leave</button></li>`)}</ul>`
      : h`<p class="empty">You are not on a team yet. Start one and share its code, or join a friend's team with theirs.</p>`}
    <h2>Start a team</h2>
    <form class="form inline" data-form="team-create"><label>Team name<input id="team-name" name="name" required minlength="2" maxlength="24"></label><button class="btn primary">Create team</button></form>
    <h2>Join a team</h2>
    <form class="form inline" data-form="team-join"><label>Join code<input id="team-code" name="code" required maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false"></label><button class="btn primary">Join team</button></form>
  </main>`;
}

function viewAccount() {
  const u = S.me;
  return h`<header class="hub-head">${wordmark}</header>
  <main class="page">
    <h1>${u.username}</h1>
    <dl class="facts light"><div><dt>Rating (MMR)</dt><dd>${u.mmr}</dd></div><div><dt>All time</dt><dd>${u.wins}–${u.losses}</dd></div><div><dt>Teams</dt><dd>${S.teams.length}</dd></div></dl>
    <a class="btn wide" data-link href="/teams">Your teams</a>
    ${u.isHost ? h`<a class="btn wide" data-link href="/host">Host tools</a>` : ''}
    ${!u.isHost && S.hostCodeOn ? h`<h2>Running an event?</h2>
    <form class="form inline" data-form="host-code">
      <label>Host code<input id="host-code" name="code" type="password" required autocomplete="off" data-fresh></label>
      <button class="btn">Unlock host tools</button>
    </form>` : ''}
    <h2>Change password</h2>
    <form class="form" data-form="password">
      <label>Current password<input id="pw-cur" name="current" type="password" required autocomplete="current-password"></label>
      <label>New password<input id="pw-new" name="next" type="password" required minlength="6" autocomplete="new-password"></label>
      <button class="btn">Change password</button>
    </form>
    <button class="btn wide danger" data-act="logout">Sign out</button>
  </main>`;
}

const notFound = { theme: 'light', view: () => h`<main class="page narrow">${wordmark}<h1>That page does not exist</h1><p>The link may be old, or the event may have been removed.</p><a class="btn primary" data-link href="/">Go to the home page</a></main>` };

// ---------- routes ----------
const needLogin = () => { go(`/login?next=${encodeURIComponent(location.pathname)}`, true); return false; };
const routes = [
  { re: /^\/$/, view: viewHub, theme: 'light', enter: async () => { P.hub = await api('/hub'); } },
  { re: /^\/login$/, view: viewAuth, theme: 'light', enter: () => { if (S.me) { go(nextUrl(), true); return false; } } },
  { re: /^\/e\/(\d+)$/, view: viewEventPage, theme: 'dark', live: true },
  { re: /^\/tv\/(\d+)$/, view: viewTv, theme: 'dark', live: true },
  { re: /^\/g\/([^/]+)$/, view: viewScan, theme: 'light', enter: enterScan },
  { re: /^\/teams$/, view: viewTeams, theme: 'light', enter: () => (S.me ? loadMe() : needLogin()) },
  { re: /^\/me$/, view: viewAccount, theme: 'light', enter: () => (S.me ? loadMe() : needLogin()) },
  { re: /^\/host$/, view: viewHostHome, theme: 'light', host: true, enter: loadHostEvents },
  { re: /^\/host\/e\/(\d+)$/, view: viewHostEvent, theme: 'light', host: true, live: true },
  { re: /^\/host\/games$/, view: viewHostGames, theme: 'light', host: true, enter: loadGames },
  { re: /^\/host\/people$/, view: viewHostPeople, theme: 'light', host: true, enter: loadPeople },
];

function nextUrl() {
  const n = new URLSearchParams(location.search).get('next');
  return n && n.startsWith('/') && !n.startsWith('//') ? n : '/';
}

function render() {
  if (!current) return;
  mount(current.route.view(), current.route.theme);
}
setSnapHandler(() => {
  // A bet sheet for a game that just closed should not stay open.
  if (sheetOpen() && S.snap) {
    const el = document.querySelector('#sheet [data-act="bet-place"]');
    if (el && !S.snap.matches.some((m) => m.id === Number(el.dataset.id) && m.status === 'open' && m.betsCloseAt > serverNow())) closeSheet();
  }
  render();
});

async function route() {
  const path = location.pathname;
  const hit = routes.map((r) => ({ r, m: path.match(r.re) })).find((x) => x.m);
  closeSheet();
  if (!hit) { current = { route: notFound }; return render(); }
  const { r, m } = hit;
  if (r.host && !S.me?.isHost) { if (!S.me) return needLogin(); return go('/', true); }
  const params = m.slice(1);
  current = { route: r, params };
  if (r.live) {
    const id = Number(params[0]);
    const tab = new URLSearchParams(location.search).get('tab');
    if (S.eventId !== id) { S.betHistory = null; S.tab = 'board'; }
    if (['board', 'matches', 'play', 'me'].includes(tab)) S.tab = tab;
    connect(id);
    api(`/events/${id}/state`).catch((err) => {
      if (err.status === 404 && current.route === r) { disconnect(); current = { route: notFound }; render(); }
    });
  } else {
    disconnect();
  }
  render();
  try {
    if (r.enter && (await r.enter(...params)) === false) return;
  } catch (err) {
    toast(err.message, 'err');
  }
  if (current.route === r) render();
  window.scrollTo(0, 0);
}

export function go(path, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  forgetHtml();
  return route();
}
window.addEventListener('popstate', () => { forgetHtml(); route(); });

/** A scanned game code: sign in if needed, join the running event, and land on the right screen. */
async function enterScan(slug) {
  P.scan = null;
  if (!S.me) return needLogin();
  let d;
  try { d = await api(`/games/${encodeURIComponent(slug)}/scan`); } catch (err) { P.scan = { error: err.message }; return; }
  const mine = d.events.filter((e) => e.joined);
  const target = mine.length === 1 ? mine[0] : d.events.length === 1 ? d.events[0] : null;
  if (!target) { P.scan = d; return; }
  await openGame(target.id, d.game);
  return false;
}
async function openGame(eventId, game) {
  await api(`/events/${eventId}/join`, {}).catch((err) => toast(err.message, 'err'));
  S.play = { gameId: game.id, kind: null, teamId: null, q: '' };
  await go(`/e/${eventId}?tab=play`, true);
}

// ---------- buttons ----------
const confirmSheet = (title, body, label, act, data = {}) => openSheet(h`<h2>${title}</h2><p>${body}</p>
  <button class="btn primary wide" data-act="${act}" ${Object.entries(data).map(([k, v]) => h` data-${k}="${v}"`)} data-sure="1">${label}</button>
  <button class="btn wide" data-act="sheet-close">Go back</button>`);

const actions = {
  'sheet-close': () => closeSheet(),
  tab: (d) => { S.tab = d.tab; render(); window.scrollTo(0, 0); },
  board: (d) => { S.board = d.board; render(); },
  'hub-board': (d) => { P.hubBoard = d.board; render(); },
  'auth-switch': () => { P.auth = P.auth === 'in' ? 'up' : 'in'; render(); },
  print: () => window.print(),
  logout: async () => { await api('/logout', {}); S.me = null; S.teams = []; toast('Signed out'); go('/'); },

  'join-event': async () => { await api(`/events/${S.eventId}/join`, {}); toast('You are in'); },
  report: async (d) => {
    const r = await api(`/matches/${d.id}/report`, { winner: d.winner });
    toast(r.status === 'confirmed' ? 'Result recorded' : 'Reported. Waiting for the other side to confirm.');
  },
  confirm: async (d) => { await api(`/matches/${d.id}/confirm`, {}); toast('Result confirmed'); },
  dispute: async (d) => {
    if (!d.sure) return confirmSheet('Dispute this result?', 'The game is frozen until a host settles it. Use this only if the reported winner is wrong.', 'Dispute the result', 'dispute', { id: d.id });
    closeSheet(); await api(`/matches/${d.id}/dispute`, {}); toast('Disputed. A host will settle it.');
  },
  cancel: async (d) => {
    if (!d.sure) return confirmSheet('Call this game off?', 'It will not count for either side, and any bets on it are returned.', 'Call the game off', 'cancel', { id: d.id });
    closeSheet(); await api(`/matches/${d.id}/cancel`, {}); toast('Game called off');
  },
  'bet-open': (d) => betSheet(Number(d.id), d.side),
  'bet-place': async (d) => { closeSheet(); await api(`/matches/${d.id}/bet`, { side: d.side, amount: Number(d.amount) }); toast(`Bet placed: ${d.amount} chips`); },
  'bet-history': async () => { await loadBetHistory(); render(); },

  'play-game': (d) => { S.play = { gameId: Number(d.id), kind: null, teamId: S.play.teamId, q: '' }; render(); },
  'play-kind': (d) => { S.play.kind = d.kind; render(); },
  'play-team': (d) => { S.play.teamId = Number(d.id); render(); },
  'play-opponent': (d) => startSheet(Number(d.id)),
  'play-start': async (d) => {
    closeSheet();
    await api(`/events/${S.eventId}/matches`, { gameId: Number(d.game), kind: d.kind, opponentId: Number(d.opponent), teamId: d.team ? Number(d.team) : undefined });
    S.play.q = ''; S.tab = 'matches'; render(); toast('Game on');
  },
  'scan-pick': async (d) => openGame(Number(d.id), P.scan.game),

  // king of the hill
  'hill-join': async (d) => { await api(`/events/${S.eventId}/hills/${d.game}/line`, { kind: d.kind, teamId: d.team ? Number(d.team) : undefined }); toast('You are in line'); },
  'hill-leave': async (d) => { await api(`/events/${S.eventId}/hills/${d.game}/leave`, { kind: d.kind, teamId: d.team ? Number(d.team) : undefined }); toast('You left the line'); },
  'hill-step-down': async (d) => {
    if (!d.sure) return confirmSheet('Step down from the hill?', 'Your run ends here without a crown, and the game opens up for the next players.', 'Step down', 'hill-step-down', { game: d.game });
    closeSheet(); await api(`/events/${S.eventId}/hills/${d.game}/step-down`, {}); toast('You stepped down');
  },
  'host-clear-hill': async (d) => { await api(`/host/events/${S.eventId}/hills/${d.game}/clear`, {}); toast('Hill cleared'); },

  'team-leave': async (d) => {
    if (!d.sure) return confirmSheet(`Leave ${d.name}?`, 'You can rejoin later with the team code.', 'Leave team', 'team-leave', { id: d.id, name: d.name });
    closeSheet(); await api(`/teams/${d.id}/leave`, {}); await loadMe(); render();
  },

  // host
  'host-start-event': async () => { await api(`/host/events/${S.eventId}/start`, {}); toast('Event started'); },
  'host-delete-event': async (d) => {
    if (!d.sure) return confirmSheet('Delete this event?', 'It has not started, so nothing is lost. This cannot be undone.', 'Delete event', 'host-delete-event');
    closeSheet(); await api(`/host/events/${S.eventId}/delete`, {}); toast('Event deleted'); go('/host');
  },
  'host-finish-event': async (d) => {
    if (!d.sure) return confirmSheet('End the event?', 'Final standings are locked and shown on the home page. No more rounds can be played.', 'End the event', 'host-finish-event');
    closeSheet(); await api(`/host/events/${S.eventId}/finish`, {}); toast('Event finished');
  },
  'host-start-round': async () => { await api(`/host/events/${S.eventId}/rounds`, {}); toast('Round started'); },
  'host-stop-clock': async (d) => { await api(`/host/rounds/${d.id}/stop-clock`, {}); toast('Clock stopped'); },
  'host-add-time': async (d) => { await api(`/host/rounds/${d.id}/add-time`, { minutes: 1 }); toast('1 minute added'); },
  'host-score-round': async (d) => {
    const waiting = Number(d.waiting);
    if (!d.sure && (waiting || d.over === 'false')) {
      return confirmSheet('Score this round now?',
        `${d.over === 'false' ? 'There is still time on the clock. ' : ''}${waiting ? `${waiting} ${waiting === 1 ? 'game is' : 'games are'} waiting on a result. Reported wins that nobody answered will stand. Games with no result, or in dispute, are called off and bets returned.` : ''}`,
        'Score the round', 'host-score-round', { id: d.id, waiting: 0, over: 'true' });
    }
    closeSheet(); await api(`/host/rounds/${d.id}/score`, { force: true }); toast('Round scored');
  },
  'host-resolve': async (d) => { await api(`/host/matches/${d.id}/resolve`, { outcome: d.outcome }); toast(d.outcome === 'cancel' ? 'Game called off' : 'Result recorded'); },
  'host-remove-player': async (d) => {
    if (!d.sure) return confirmSheet(`Remove ${d.name}?`, 'They leave the board and cannot start games or bet at this event.', 'Remove player', 'host-remove-player', { id: d.id, name: d.name });
    closeSheet(); await api(`/host/events/${S.eventId}/players/${d.id}/remove`, {}); toast('Player removed');
  },
  'host-toggle-host': async (d) => { await api(`/host/people/${d.id}/host`, { isHost: d.make === 'true' }); await loadPeople(); render(); },
  'host-reset-password': async (d) => {
    if (!d.sure) return confirmSheet(`Reset the password for ${d.name}?`, 'Their old password stops working and they are signed out everywhere. You get a one-time password to give them.', 'Reset password', 'host-reset-password', { id: d.id, name: d.name });
    const r = await api(`/host/people/${d.id}/reset-password`, {});
    openSheet(h`<h2>New password for ${d.name}</h2><p class="temp">${r.tempPassword}</p><p>Give this to them now. It is not shown again. They can change it from their account page.</p><button class="btn primary wide" data-act="sheet-close">Done</button>`);
  },
};

document.addEventListener('click', async (e) => {
  const link = e.target.closest('a[data-link]');
  if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); go(link.getAttribute('href')); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (!fn) return;
  e.preventDefault();
  el.disabled = true; // no double taps
  try { await fn(el.dataset, el); } catch (err) { toast(err.message, 'err'); } finally { el.disabled = false; }
});

const forms = {
  login: async (f) => { await api('/login', f); await loadMe(); go(nextUrl(), true); },
  register: async (f) => { await api('/register', f); await loadMe(); toast(`Welcome, ${S.me.username}`); go(nextUrl(), true); },
  'host-code': async (f) => { await api('/me/host-code', f); await loadMe(); toast('Host tools unlocked'); go('/host'); },
  password: async (f, form) => { await api('/me/password', f); form.reset(); toast('Password changed'); },
  'team-create': async (f, form) => { await api('/teams', f); form.reset(); await loadMe(); render(); toast('Team created'); },
  'team-join': async (f, form) => { const r = await api('/teams/join', f); form.reset(); await loadMe(); render(); toast(`Joined ${r.name}`); },
  'event-create': async (f) => {
    if (f.startsAt) f.startsAt = new Date(f.startsAt).toISOString();
    const r = await api('/host/events', f); go(`/host/e/${r.id}`);
  },
  'game-create': async (f, form) => { await api('/host/games', { ...f, king: form.querySelector('[name=king]').checked }); form.reset(); await loadGames(); render(); toast('Game added'); },
  'game-edit': async (f, form) => { await api(`/host/games/${form.dataset.id}/edit`, { ...f, active: form.querySelector('[name=active]').checked, king: form.querySelector('[name=king]').checked }); await loadGames(); render(); toast('Changes saved'); },
};
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const btn = form.querySelector('button:not([type=button])');
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  try { await forms[form.dataset.form](Object.fromEntries(new FormData(form)), form); } catch (err) { toast(err.message, 'err'); } finally { if (btn) btn.disabled = false; }
});

let searchTimer;
document.addEventListener('input', (e) => {
  const kind = e.target.dataset?.input;
  if (kind === 'play-search') { S.play.q = e.target.value; render(); }
  if (kind === 'people-search') {
    H.peopleQ = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => { await loadPeople().catch(() => {}); render(); }, 200);
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetOpen()) closeSheet(); });

// ---------- clocks ----------
let lastSig = '';
setInterval(() => {
  if (checkConnection()) render();
  if (!S.snap) return;
  for (const el of document.querySelectorAll('[data-clock]')) {
    const end = Number(el.dataset.clock);
    if (!end) continue;
    const left = end - serverNow();
    const txt = clock(left);
    if (el.textContent !== txt) el.textContent = txt;
    if (el.classList.contains('clock')) el.classList.toggle('hot', left <= 60_000);
  }
  const sig = timeSignature();
  if (sig !== lastSig) { lastSig = sig; render(); }
}, 250);

// ---------- start ----------
await loadMe().catch(() => {});
route();
