// The live event screen players use on their phones.
import { S, L, h, api, toast, openSheet, closeSheet, serverNow, clock, when, nameOf, gameName, mySide, meInEvent, standing } from './core.js';

const ordinal = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
const bettingOpen = (m) => m.status === 'open' && m.betsCloseAt > serverNow();
const roundRunning = () => S.snap.round?.status === 'active' && S.snap.round.endsAt > serverNow();

/** Changes when the clock crosses something that alters the screen, so we know to redraw. */
export function timeSignature() {
  const s = S.snap;
  if (!s) return '';
  return `${roundRunning()}|${s.matches.filter(bettingOpen).map((m) => m.id).join(',')}`;
}

function needsMe() {
  return S.snap.matches.filter((m) => {
    const side = mySide(m);
    return side && (m.status === 'open' || (m.status === 'reported' && m.reportedSide !== side));
  }).length;
}

export function statusLine() {
  const { event, round } = S.snap;
  if (event.status === 'scheduled') return `Starts ${when(event.startsAt)}`;
  if (event.status === 'finished') return 'Final results';
  if (!round) return 'Waiting for the host to start round 1';
  if (round.status === 'final') return `Round ${round.n} is scored. Next round starts soon.`;
  if (round.endsAt <= serverNow()) return 'Time. Finish the game you are in and report it.';
  return 'Challenge anyone. Most wins takes the round.';
}

export function headClock() {
  const { event, round } = S.snap;
  const running = event.status === 'live' && round?.status === 'active';
  const left = running ? round.endsAt - serverNow() : 0;
  return h`<div class="clock-row">
    <div class="clock ${running && left <= 60_000 ? 'hot' : ''}" data-clock="${running ? round.endsAt : ''}">${running ? clock(left) : event.status === 'finished' ? 'Final' : '–:––'}</div>
    <div class="clock-meta"><strong>${round ? `Round ${round.n}` : event.status === 'scheduled' ? 'Not started' : 'Round 1'}</strong><span>${statusLine()}</span></div>
  </div>`;
}

export function viewEventPage() {
  const s = S.snap;
  if (!s) return h`<p class="boot">Loading the board…</p>`;
  const me = meInEvent();
  const badge = S.me ? needsMe() : 0;
  const tabs = [['board', 'Board'], ['matches', 'Games'], ['play', 'Play'], ['me', 'Me']];
  return h`
  <header class="ev-head">
    <div class="ev-top"><a href="/" data-link class="mini-mark">Centennial <span>Games</span></a>${!S.online ? h`<span class="offline">Reconnecting…</span>` : ''}</div>
    <h1 class="ev-title">${s.event.name}</h1>
    ${headClock()}
    ${me ? h`<dl class="my-strip">
      <div><dt>Points</dt><dd>${me.pts}</dd></div>
      <div><dt>Tonight</dt><dd>${me.w}–${me.l}</dd></div>
      <div><dt>Chips</dt><dd>${me.chips}</dd></div>
      ${hasHills() ? h`<div><dt>Coins</dt><dd>${me.coins}</dd></div>` : ''}
    </dl>` : ''}
  </header>
  <main class="ev-main">${S.tab === 'board' ? boardTab() : S.tab === 'matches' ? matchesTab() : S.tab === 'play' ? playTab() : meTab()}</main>
  <nav class="tabbar" aria-label="Event sections">
    ${tabs.map(([id, label]) => h`<button data-act="tab" data-tab="${id}" class="${S.tab === id ? 'on' : ''}" ${S.tab === id ? h`aria-current="page"` : ''}>${label}${id === 'matches' && badge ? h`<i class="badge">${badge}</i>` : ''}</button>`)}
  </nav>`;
}

// ---------- gate shown when a player still has to sign in or join ----------
function gate(what) {
  const s = S.snap;
  if (!S.me) return h`<div class="gate"><p>Sign in to ${what}.</p><a class="btn primary" data-link href="/login?next=${encodeURIComponent(location.pathname)}">Sign in or create an account</a></div>`;
  if (!meInEvent() && s.event.status !== 'finished') return h`<div class="gate"><p>Join ${s.event.name} to ${what}. You start with ${s.event.startingChips} chips.</p><button class="btn primary" data-act="join-event">Join this event</button></div>`;
  return null;
}

// ---------- Board ----------
function boardTab() {
  const s = S.snap;
  const seg = [['solo', 'Players'], ['team', 'Teams'], ['chips', 'Chips']];
  if (hasHills()) seg.push(['coins', 'Crowns']);
  let rows;
  if (S.board === 'coins') {
    rows = coinsBoard();
  } else if (S.board === 'chips') {
    const list = [...s.players].sort((x, y) => y.chips - x.chips || x.name.localeCompare(y.name));
    rows = list.length ? h`<ol class="board">${list.map((p, i) => h`<li class="${p.id === S.me?.id ? 'me' : ''}">
        <span class="rank">${i + 1}</span><span class="who">${p.name}</span><span class="pts chips">${p.chips}</span></li>`)}</ol>
        <p class="note pad">${s.chipBonus.length ? 'The top chip holders earned bonus points, shown under Players.' : `When the night ends, the top three chip holders who finished above ${s.event.startingChips} get 3, 2 and 1 bonus points.`}</p>`
      : h`<p class="empty">Nobody has joined yet.</p>`;
  } else {
    const isTeam = S.board === 'team';
    const list = standing(isTeam ? s.teams.filter((t) => t.w + t.l + t.pts > 0 || L.myTeams.has(t.id)) : s.players);
    rows = list.length ? h`
      <div class="board-key"><span>Round wins</span><span>Tonight</span><span>Points</span></div>
      <ol class="board">${list.map((p, i) => h`<li class="${(isTeam ? L.myTeams.has(p.id) : p.id === S.me?.id) ? 'me' : ''}">
        <span class="rank">${i + 1}</span>
        <span class="who">${p.name}<small>${p.mmr} MMR${p.crowns ? `, ${p.crowns} ${p.crowns === 1 ? 'crown' : 'crowns'}` : ''}</small></span>
        <span class="rw">${s.round?.status === 'active' ? p.rw : '–'}</span>
        <span class="wl">${p.w}–${p.l}</span>
        <span class="pts">${p.pts}</span></li>`)}</ol>`
      : h`<p class="empty">${isTeam ? 'No teams have played yet. Create a team from the Me tab, then challenge another team.' : 'Nobody has joined yet.'}</p>`;
  }
  const kind = S.board === 'team' ? 'team' : 'solo';
  return h`
  ${S.me && !meInEvent() && s.event.status !== 'finished' ? h`<div class="gate slim"><button class="btn primary" data-act="join-event">Join this event</button></div>` : ''}
  ${!S.me && s.event.status !== 'finished' ? h`<div class="gate slim"><a class="btn primary" data-link href="/login?next=${encodeURIComponent(location.pathname)}">Sign in to play</a></div>` : ''}
  <div class="seg" role="tablist">${seg.map(([id, label]) => h`<button role="tab" data-act="board" data-board="${id}" class="${S.board === id ? 'on' : ''}" aria-selected="${String(S.board === id)}">${label}</button>`)}</div>
  ${rows}
  ${(S.board === 'solo' || S.board === 'team') && s.podiums.length ? h`<h2>Rounds so far</h2><ul class="rounds">${s.podiums.map((r) => h`<li><strong>Round ${r.n}</strong>
      ${r[kind].length ? h`<span>${r[kind].map(([id, place, pts]) => h`<em>${ordinal(place)} ${nameOf(kind, id)} <b>+${pts}</b></em>`)}</span>` : h`<span>No ${kind === 'team' ? 'team' : 'player'} games</span>`}</li>`)}
      ${kind === 'solo' && s.chipBonus.length ? h`<li><strong>Chip bonus</strong><span>${s.chipBonus.map(([id, place, pts]) => h`<em>${ordinal(place)} ${nameOf('solo', id)} <b>+${pts}</b></em>`)}</span></li>` : ''}
      ${s.coinBonus[kind].length ? h`<li><strong>Coin bonus</strong><span>${s.coinBonus[kind].map(([id, place, pts]) => h`<em>${ordinal(place)} ${nameOf(kind, id)} <b>+${pts}</b></em>`)}</span></li>` : ''}</ul>` : ''}
  ${s.feed.length ? h`<h2>Latest results</h2><ul class="feed">${s.feed.map((m) => {
    const w = m.winner === 'a' ? m.a : m.b, l = m.winner === 'a' ? m.b : m.a;
    return h`<li><span><strong>${nameOf(m.kind, w)}</strong> beat ${nameOf(m.kind, l)}</span><small>${gameName(m.game)}, +${Math.abs(m.da)} MMR${m.crown ? ', crown' : ''}</small></li>`;
  })}</ul>` : ''}`;
}

/** True once this event has a winner-stays-on game, or anyone holds a Crown Coin. */
const hasHills = () => S.snap.games.some((g) => g.king) || S.snap.players.some((p) => p.coins) || S.snap.teams.some((t) => t.coins);

function coinsBoard() {
  const s = S.snap;
  const rank = (list) => list.filter((p) => p.coins > 0).sort((x, y) => y.coins - x.coins || x.name.localeCompare(y.name));
  const players = rank(s.players), teams = rank(s.teams);
  const rows = (list, isTeam) => h`<ol class="board">${list.map((p, i) => h`<li class="${(isTeam ? L.myTeams.has(p.id) : p.id === S.me?.id) ? 'me' : ''}">
    <span class="rank">${i + 1}</span><span class="who">${p.name}${p.crowns ? h`<small>${p.crowns} ${p.crowns === 1 ? 'crown' : 'crowns'}</small>` : ''}</span><span class="pts chips">${p.coins}</span></li>`)}</ol>`;
  const done = s.coinBonus.solo.length || s.coinBonus.team.length;
  return h`${players.length ? rows(players, false) : h`<p class="empty">Nobody has a Crown Coin yet. Win on a winner-stays-on game to earn one.</p>`}
    ${teams.length ? h`<h2>Teams</h2>${rows(teams, true)}` : ''}
    <p class="note pad">${done ? 'The top Crown Coin holders earned bonus points, shown under Players and Teams.'
      : `Every win on a winner-stays-on game earns ${s.event.coinsPerWin} Crown Coin, and ${s.event.kingStreak} in a row earns a crown worth ${s.event.coinsForCrown} more. When the night ends, the top three coin holders get 3, 2 and 1 bonus points.`}</p>`;
}

// ---------- Games in play ----------
function matchesTab() {
  const s = S.snap;
  const mine = s.matches.filter((m) => mySide(m));
  const others = s.matches.filter((m) => !mySide(m));
  const canBet = !!meInEvent();
  return h`
  ${mine.length ? h`<h2 class="hot">Your games</h2><ul class="cards">${mine.map(myMatch)}</ul>` : ''}
  <h2>On the tables</h2>
  ${others.length ? h`<ul class="cards">${others.map((m) => otherMatch(m, canBet))}</ul>`
    : h`<p class="empty">${s.matches.length ? 'No other games in play.' : 'No games in play. Scan the code on a game, or open Play to start one.'}</p>`}`;
}

function myMatch(m) {
  const side = mySide(m), other = side === 'a' ? 'b' : 'a';
  const them = nameOf(m.kind, m[other]);
  const we = m.kind === 'team' ? 'We' : 'I';
  let body;
  if (m.status === 'open') {
    body = h`<div class="row2">
        <button class="btn primary" data-act="report" data-id="${m.id}" data-winner="${side}">${we} won</button>
        <button class="btn" data-act="report" data-id="${m.id}" data-winner="${other}">${we} lost</button>
      </div><button class="link" data-act="cancel" data-id="${m.id}">Call this game off</button>`;
  } else if (m.status === 'reported' && m.reportedSide === side) {
    body = h`<p class="note">Waiting for ${them} to confirm your win.</p>`;
  } else if (m.status === 'reported') {
    body = h`<p class="note">${them} reported a win.</p><div class="row2">
        <button class="btn primary" data-act="confirm" data-id="${m.id}">Confirm, they won</button>
        <button class="btn" data-act="dispute" data-id="${m.id}">Dispute</button></div>`;
  } else {
    body = h`<p class="note">In dispute. A host will settle it.</p>`;
  }
  return h`<li class="card mine"><div class="card-top"><span>${gameName(m.game)}</span><span>${m.kind === 'team' ? nameOf('team', m[side]) : 'You'} v ${them}</span></div>${body}</li>`;
}

function otherMatch(m, canBet) {
  const s = S.snap;
  const open = bettingOpen(m);
  const bets = s.bets.filter((b) => b[0] === m.id);
  const myBet = S.me && bets.find((b) => b[1] === S.me.id);
  const total = bets.reduce((n, b) => n + b[3], 0);
  const sideBtn = (side) => {
    const picked = myBet && myBet[2] === side;
    return open && canBet && !myBet
      ? h`<button class="pick" data-act="bet-open" data-id="${m.id}" data-side="${side}"><span>${nameOf(m.kind, m[side])}</span><b>pays ${m.odds[side].toFixed(2)}×</b></button>`
      : h`<div class="pick static ${picked ? 'picked' : ''}"><span>${nameOf(m.kind, m[side])}</span><b>${picked ? `your ${myBet[3]} chips` : `${m.odds[side].toFixed(2)}×`}</b></div>`;
  };
  const state = m.status === 'disputed' ? 'In dispute' : m.status === 'reported' ? `${nameOf(m.kind, m[m.winner])} reported a win` : open
    ? h`Betting closes in <span data-clock="${m.betsCloseAt}">${clock(m.betsCloseAt - serverNow())}</span>` : 'Betting closed, game in play';
  const hill = s.hills.find((x) => x.game === m.game && x.kind === m.kind && (x.king === m.a || x.king === m.b));
  return h`<li class="card"><div class="card-top"><span>${gameName(m.game)}</span><span>${state}</span></div>
    <div class="versus">${sideBtn('a')}<i>v</i>${sideBtn('b')}</div>
    ${hill ? h`<p class="note">Winner stays on. ${nameOf(m.kind, hill.king)} has won ${hill.streak} in a row here.</p>` : ''}
    ${myBet ? h`<p class="note">You win ${Math.floor(myBet[3] * myBet[4])} chips if ${nameOf(m.kind, m[myBet[2]])} wins.</p>` : total ? h`<p class="note">${total} chips riding on this from ${bets.length} ${bets.length === 1 ? 'player' : 'players'}.</p>` : ''}</li>`;
}

export function betSheet(matchId, side) {
  const m = S.snap.matches.find((x) => x.id === matchId);
  const me = meInEvent();
  if (!m || !me) return;
  if (me.chips < 1) return toast('You are out of chips.', 'err');
  const amounts = [...new Set([5, 10, 25, 50].filter((n) => n <= me.chips).concat(me.chips))];
  openSheet(h`<h2>Back ${nameOf(m.kind, m[side])}</h2>
    <p>${gameName(m.game)} against ${nameOf(m.kind, m[side === 'a' ? 'b' : 'a'])}. A win pays ${m.odds[side].toFixed(2)} chips for each chip you put in. You have ${me.chips}.</p>
    <div class="amounts">${amounts.map((n) => h`<button class="btn primary" data-act="bet-place" data-id="${m.id}" data-side="${side}" data-amount="${n}">${n === me.chips ? `All ${n}` : n}<small>wins ${Math.floor(n * m.odds[side])}</small></button>`)}</div>
    <button class="btn wide" data-act="sheet-close">Not this one</button>`);
}

// ---------- Play ----------
function playTab() {
  const s = S.snap;
  const g = gate('start a game');
  if (g) return g;
  if (s.event.status !== 'live') return h`<p class="empty">${s.event.status === 'finished' ? 'This event has finished.' : `You're in. Games open when the host starts the event.`}</p>`;
  if (!roundRunning()) return h`<p class="empty">${statusLine()}</p>`;
  if (!s.games.length) return h`<p class="empty">No games are set up yet. Ask the host to add them.</p>`;

  const P = S.play;
  const game = L.games.get(P.gameId) || null;
  const myTeams = s.teams.filter((t) => L.myTeams.has(t.id));
  const hill = hillOf(game);
  const kind = game ? kindFor(game) : null;
  const kindLocked = !!(hill && (hill.kind || hill.line.length));
  const team = kind === 'team' ? myTeams.find((t) => t.id === P.teamId) || myTeams[0] : null;
  const busy = (k, id) => s.matches.some((m) => m.kind === k && (m.a === id || m.b === id) && (m.status === 'open' || m.status === 'reported'));
  const meBusy = kind && (kind === 'solo' ? busy('solo', S.me.id) : team && busy('team', team.id));

  let picker = '';
  if (game && kind === 'team' && !myTeams.length) {
    picker = h`<div class="gate"><p>${game.name} is played in teams. Create a team or join one with a code first.</p><a class="btn primary" data-link href="/teams">Set up a team</a></div>`;
  } else if (game && meBusy) {
    picker = h`<div class="gate"><p>You already have a game going. Report it before starting another.</p><button class="btn primary" data-act="tab" data-tab="matches">Go to your game</button></div>`;
  } else if (game) {
    picker = h`
      ${kind === 'team' && myTeams.length > 1 ? h`<h2>Playing as</h2><div class="chips-row">${myTeams.map((t) => h`<button data-act="play-team" data-id="${t.id}" class="${team.id === t.id ? 'on' : ''}">${t.name}</button>`)}</div>` : ''}
      ${hill ? hillPanel(game, hill, kind, team, busy) : opponentPicker(kind, team, busy, kind === 'team' ? `Who is ${team.name} playing?` : 'Who are you playing?')}`;
  }
  return h`
    <h2>Pick a game</h2>
    <div class="chips-row">${s.games.map((x) => h`<button data-act="play-game" data-id="${x.id}" class="${game?.id === x.id ? 'on' : ''}">${x.name}</button>`)}</div>
    ${game && game.mode === 'either' && !kindLocked ? h`<div class="seg"><button data-act="play-kind" data-kind="solo" class="${kind === 'solo' ? 'on' : ''}">One v one</button><button data-act="play-kind" data-kind="team" class="${kind === 'team' ? 'on' : ''}">Team v team</button></div>` : ''}
    ${picker}`;
}

function opponentPicker(kind, team, busy, heading) {
  const s = S.snap;
  const term = S.play.q.trim().toLowerCase();
  const pool = (kind === 'solo' ? s.players.filter((p) => p.id !== S.me.id) : s.teams.filter((t) => !L.myTeams.has(t.id)))
    .filter((p) => !term || p.name.toLowerCase().includes(term));
  return h`<h2>${heading}</h2>
    <input id="opp-search" class="field" type="search" placeholder="Search by name" autocomplete="off" value="${S.play.q}" data-input="play-search">
    ${pool.length ? h`<ul class="opps">${pool.map((p) => {
      const b = busy(kind, p.id);
      return h`<li><button ${b ? 'disabled' : ''} data-act="play-opponent" data-id="${p.id}"><span>${p.name}</span><small>${b ? 'In a game' : `${p.mmr} MMR`}</small></button></li>`;
    })}</ul>` : h`<p class="empty">${term ? 'Nobody matches that name.' : kind === 'team' ? 'No other teams are here yet.' : 'Nobody else has joined yet.'}</p>`}`;
}

// ---------- king of the hill ----------
const hillOf = (game) => (game?.king ? S.snap.hills.find((x) => x.game === game.id) || { game: game.id, kind: null, king: null, streak: 0, line: [] } : null);
/** One v one or teams for this game. A hill is locked to whichever its king or its line is playing. */
function kindFor(game) {
  const hill = hillOf(game);
  return (hill && (hill.kind || hill.line[0]?.[0])) || (game.mode === 'either' ? S.play.kind || 'solo' : game.mode);
}

function hillPanel(game, hill, kind, team, busy) {
  const s = S.snap;
  const myId = kind === 'solo' ? S.me.id : team.id;
  const cap = s.event.kingStreak;
  const line = hill.line.map(([, id]) => id);
  const pos = line.indexOf(myId);
  const inPlay = s.matches.find((m) => m.game === game.id && (m.status === 'open' || m.status === 'reported'));
  const data = h`data-game="${game.id}" data-kind="${kind}" data-team="${team?.id ?? ''}"`;
  const lineBtn = pos >= 0
    ? h`<button class="btn wide" data-act="hill-leave" ${data}>Leave the line</button>`
    : h`<button class="btn primary wide" data-act="hill-join" ${data}>Get in line</button>`;
  const lineList = line.length ? h`<h2>In line</h2><ol class="line">${line.map((id, i) => h`<li class="${id === myId ? 'me' : ''}"><span>${i + 1}</span>${nameOf(kind, id)}</li>`)}</ol>` : '';
  const playing = inPlay ? h`<p class="note">${nameOf(inPlay.kind, inPlay.a)} v ${nameOf(inPlay.kind, inPlay.b)} is in play.</p>` : '';
  const prize = `a crown, worth ${s.event.coinsForCrown} extra Crown Coins`;

  if (hill.king === null) {
    const intro = h`<div class="hill"><p class="hill-king">Nobody holds ${game.name}</p><p>Winner stays on, and every win here earns ${s.event.coinsPerWin} Crown Coin. Win ${cap} in a row to retire with ${prize}.</p></div>`;
    if (inPlay) return h`${intro}${playing}${lineList}${lineBtn}`;
    if (!line.length || pos === 0) return h`${intro}${lineList}${opponentPicker(kind, team, busy, 'Who are you playing?')}${pos === 0 ? lineBtn : ''}`;
    return h`${intro}${lineList}<p class="note">${nameOf(kind, line[0])} is first in line and picks who they play.</p>${lineBtn}`;
  }

  const king = nameOf(kind, hill.king), iAmKing = hill.king === myId, left = cap - hill.streak;
  const intro = h`<div class="hill"><p class="hill-king">${iAmKing ? 'You hold' : `${king} holds`} ${game.name}</p>
    <p>${hill.streak} ${hill.streak === 1 ? 'win' : 'wins'} in a row. ${left} more and ${iAmKing ? 'you retire' : 'they retire'} with ${prize}.</p></div>`;
  const stepDown = h`<button class="btn wide" data-act="hill-step-down" data-game="${game.id}">Step down</button>`;
  if (inPlay) return h`${intro}${playing}${lineList}${iAmKing ? '' : lineBtn}`;
  if (iAmKing) {
    return line.length
      ? h`${intro}${lineList}<button class="btn primary wide" data-act="play-opponent" data-id="${line[0]}">Play ${nameOf(kind, line[0])}, next in line</button>${stepDown}`
      : h`${intro}${opponentPicker(kind, team, busy, 'Nobody is in line. Pick a challenger')}${stepDown}`;
  }
  if (busy(kind, hill.king)) return h`${intro}<p class="note">${king} is finishing another game.</p>${lineList}${lineBtn}`;
  if (!line.length || pos === 0) return h`${intro}${lineList}<button class="btn primary wide" data-act="play-opponent" data-id="${hill.king}">Challenge ${king}</button>${pos === 0 ? lineBtn : ''}`;
  return h`${intro}${lineList}${lineBtn}`;
}

export function startSheet(opponentId) {
  const s = S.snap, P = S.play;
  const game = L.games.get(P.gameId);
  if (!game) return;
  const kind = kindFor(game);
  const myTeams = s.teams.filter((t) => L.myTeams.has(t.id));
  const team = kind === 'team' ? myTeams.find((t) => t.id === P.teamId) || myTeams[0] : null;
  openSheet(h`<h2>${game.name} against ${nameOf(kind, opponentId)}</h2>
    <p>${kind === 'team' ? `${team.name} takes them on. ` : ''}${game.king ? 'Winner stays on. ' : ''}When the game ends, either side reports who won.${s.event.betWindow ? ` Others get ${s.event.betWindow >= 120 ? `${Math.round(s.event.betWindow / 60)} minutes` : `${s.event.betWindow} seconds`} to bet on it.` : ''}</p>
    <button class="btn primary wide" data-act="play-start" data-opponent="${opponentId}" data-kind="${kind}" data-team="${team?.id ?? ''}" data-game="${game.id}">Start the game</button>
    <button class="btn wide" data-act="sheet-close">Not yet</button>`);
}

// ---------- Me ----------
function meTab() {
  const s = S.snap;
  const g = gate('see your night');
  if (g) return g;
  const me = meInEvent();
  if (!me) return h`<p class="empty">You did not play in this event.</p><a class="btn wide" data-link href="/me">Your account</a>`;
  const rank = standing(s.players).findIndex((p) => p.id === me.id) + 1;
  const open = s.bets.filter((b) => b[1] === me.id);
  const myTeams = s.teams.filter((t) => L.myTeams.has(t.id));
  return h`
    <h2>${me.name}</h2>
    <dl class="facts">
      <div><dt>Place tonight</dt><dd>${ordinal(rank)} of ${s.players.length}</dd></div>
      <div><dt>Rating (MMR)</dt><dd>${me.mmr}</dd></div>
      <div><dt>Chips</dt><dd>${me.chips}</dd></div>
    </dl>
    <h2>Your bets</h2>
    ${open.length ? h`<ul class="feed">${open.map((b) => {
      const m = s.matches.find((x) => x.id === b[0]);
      return m ? h`<li><span>${b[3]} chips on <strong>${nameOf(m.kind, m[b[2]])}</strong></span><small>${gameName(m.game)}, wins ${Math.floor(b[3] * b[4])}</small></li>` : '';
    })}</ul>` : h`<p class="empty">No bets riding right now. Back a side from the Games tab while betting is open.</p>`}
    <div id="bet-history">${S.betHistory ? betHistory() : h`<button class="btn wide" data-act="bet-history">Show settled bets</button>`}</div>
    <h2>Your teams</h2>
    ${myTeams.length ? h`<ul class="feed">${myTeams.map((t) => h`<li><span><strong>${t.name}</strong></span><small>${t.pts} points, ${t.w}–${t.l} tonight</small></li>`)}</ul>` : h`<p class="empty">You are not on a team yet.</p>`}
    <a class="btn wide" data-link href="/teams">Manage teams</a>
    <a class="btn wide" data-link href="/me">Account</a>`;
}

function betHistory() {
  const list = S.betHistory.filter((b) => b.status !== 'open');
  if (!list.length) return h`<p class="empty">No settled bets yet.</p>`;
  return h`<ul class="feed">${list.map((b) => {
    const pick = nameOf(b.kind, b.side === 'a' ? b.a_id : b.b_id);
    const out = b.status === 'won' ? `won ${b.payout}` : b.status === 'lost' ? `lost ${b.amount}` : 'returned';
    return h`<li><span>${b.amount} on <strong>${pick}</strong></span><small class="${b.status}">${b.game}, ${out}</small></li>`;
  })}</ul>`;
}

export async function loadBetHistory() {
  S.betHistory = (await api(`/events/${S.eventId}/my-bets`)).bets;
}
