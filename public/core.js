// Shared plumbing: safe HTML, requests, navigation, the live connection, sheets and toasts.

export const S = {
  me: null, teams: [],          // signed-in player and their teams
  snap: null, eventId: null,    // live snapshot of the event on screen
  offset: 0, online: true,      // server clock offset (ms), connection health
  tab: 'board', board: 'solo',
  play: { gameId: null, kind: null, teamId: null, q: '' },
};

// ----- safe HTML -----
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const val = (v) => (v == null || v === false || v === true ? '' : v instanceof Safe ? v.s : Array.isArray(v) ? v.map(val).join('') : esc(v));
/** Tagged template: everything interpolated is escaped unless it is itself h`…` output. */
export function h(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += val(vals[i]) + strings[i + 1];
  return new Safe(out);
}

// ----- requests -----
export async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, body === undefined ? { credentials: 'same-origin' } : {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection. Check your signal and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || 'That did not work. Try again.'); e.status = res.status; throw e; }
  return data;
}

export async function loadMe() {
  const d = await api('/me');
  S.me = d.user; S.teams = d.teams; S.hostCodeOn = !!d.hostCodeOn;
}

// ----- toasts -----
export function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 4500 : 2500);
}

// ----- bottom sheet -----
const sheetEl = () => document.getElementById('sheet');
export function openSheet(content) {
  const el = sheetEl();
  el.innerHTML = `<div class="sheet-back" data-act="sheet-close"></div><div class="sheet-body" role="dialog" aria-modal="true">${val(content)}</div>`;
  el.hidden = false;
  el.querySelector('button, input')?.focus({ preventScroll: true });
}
export function closeSheet() { const el = sheetEl(); el.hidden = true; el.innerHTML = ''; }
export const sheetOpen = () => !sheetEl().hidden;

// ----- rendering -----
let lastHtml = '';
/** Replace the page. Skips identical output, and keeps what the user has typed and where they are. */
export function mount(content, theme) {
  const html = val(content);
  document.body.className = theme;
  if (html === lastHtml) return;
  lastHtml = html;
  const app = document.getElementById('app');
  const keep = new Map();
  for (const el of app.querySelectorAll('input[id], select[id], textarea[id]')) {
    keep.set(el.id, el.type === 'checkbox' ? { checked: el.checked } : { value: el.value });
  }
  const active = document.activeElement?.id && app.contains(document.activeElement) ? document.activeElement : null;
  const focus = active && { id: active.id, start: active.selectionStart, end: active.selectionEnd };
  app.innerHTML = html;
  for (const [id, v] of keep) {
    const el = document.getElementById(id);
    if (!el || el.dataset.fresh !== undefined) continue;
    if ('checked' in v) el.checked = v.checked; else el.value = v.value;
  }
  if (focus) {
    const el = document.getElementById(focus.id);
    if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(focus.start, focus.end); } catch { /* not a text field */ } }
  }
}
export const forgetHtml = () => { lastHtml = ''; };

// ----- time -----
export const serverNow = () => Date.now() + S.offset;
export function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export function when(ts) {
  if (!ts) return 'Date to be announced';
  const d = new Date(ts);
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export const day = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');

// ----- live connection -----
// Updates are pushed over one long-lived stream. If a venue's network blocks or stalls
// the stream, we notice and fall back to asking every couple of seconds until it returns.
let es = null, streamUp = false, lastOk = 0, lastBeat = 0, poll = null;
let onSnap = () => {};
export function setSnapHandler(fn) { onSnap = fn; }

function take(snap) {
  lastOk = Date.now();
  if (S.snap && S.snap.event.id === snap.event.id && snap.now < S.snap.now) return; // an older copy arrived late
  S.snap = snap;
  S.offset = snap.now - Date.now();
  S.online = true;
  index(snap);
  onSnap();
}
async function pull() {
  if (!S.eventId || document.hidden) return;
  const id = S.eventId;
  try { const snap = await api(`/events/${id}/state`); if (S.eventId === id) take(snap); } catch { /* keep trying */ }
}
function startPoll() { if (!poll) poll = setInterval(pull, 2500); }
function stopPoll() { clearInterval(poll); poll = null; }

function open(eventId) {
  es?.close();
  lastBeat = Date.now();
  es = new EventSource(`/api/events/${eventId}/stream`);
  es.onopen = () => { streamUp = true; lastBeat = Date.now(); stopPoll(); };
  es.onmessage = (e) => { streamUp = true; lastBeat = Date.now(); take(JSON.parse(e.data)); };
  es.addEventListener('ping', () => { lastBeat = Date.now(); });
  es.onerror = () => {
    streamUp = false;
    startPoll();
    // The browser retries by itself. If it has given up (closed), start again shortly.
    if (es && es.readyState === EventSource.CLOSED) setTimeout(() => S.eventId === eventId && !streamUp && open(eventId), 2000);
  };
}
export function connect(eventId) {
  if (S.eventId === eventId && es && es.readyState !== EventSource.CLOSED) return;
  disconnect();
  S.eventId = eventId;
  lastOk = Date.now();
  open(eventId);
}
export function disconnect() {
  es?.close(); es = null; streamUp = false; stopPoll();
  S.eventId = null; S.snap = null; S.online = true;
}
/** Called a few times a second. Returns true when the "Reconnecting" notice should change. */
export function checkConnection() {
  if (!S.eventId) return false;
  if (es && Date.now() - lastBeat > 45_000) { streamUp = false; startPoll(); open(S.eventId); } // stream went quiet
  const online = streamUp || Date.now() - lastOk < 7000;
  if (online === S.online) return false;
  S.online = online;
  return true;
}
/** Pull the latest state right now (after waking the phone, or when the network returns). */
export async function refresh() {
  if (!S.eventId) return;
  await pull();
  if (S.eventId && (!es || es.readyState === EventSource.CLOSED)) open(S.eventId);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('online', refresh);

// ----- lookups built from the snapshot -----
export const L = { players: new Map(), teams: new Map(), games: new Map(), myTeams: new Set() };
function index(snap) {
  L.players = new Map(snap.players.map((p) => [p.id, p]));
  L.teams = new Map(snap.teams.map((t) => [t.id, t]));
  L.games = new Map(snap.games.map((g) => [g.id, g]));
  L.myTeams = new Set(S.me ? snap.teams.filter((t) => t.members.includes(S.me.id)).map((t) => t.id) : []);
}
export const nameOf = (kind, id) => (kind === 'solo' ? L.players.get(id)?.name : L.teams.get(id)?.name) || (kind === 'solo' ? 'A player' : 'A team');
export const gameName = (id) => L.games.get(id)?.name || 'Game';
/** Which side of a match the signed-in player is on. */
export function mySide(m) {
  if (!S.me) return null;
  if (m.kind === 'solo') return m.a === S.me.id ? 'a' : m.b === S.me.id ? 'b' : null;
  return L.myTeams.has(m.a) ? 'a' : L.myTeams.has(m.b) ? 'b' : null;
}
export const meInEvent = () => (S.me && S.snap ? L.players.get(S.me.id) : null);
export const standing = (list) => [...list].sort((x, y) => y.pts - x.pts || y.rw - x.rw || y.w - x.w || x.l - y.l || y.mmr - x.mmr || x.name.localeCompare(y.name));
