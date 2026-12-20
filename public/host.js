// Host tools and the big-screen board.
import { S, L, h, api, serverNow, clock, when, nameOf, gameName, standing } from './core.js';
import { headClock, statusLine } from './event.js';

export const H = { events: null, games: null, people: null, peopleQ: '' };

export async function loadHostEvents() { H.events = (await api('/host/events')).events; }
export async function loadGames() { H.games = (await api('/games')).games; }
export async function loadPeople() { H.people = (await api(`/host/people?q=${encodeURIComponent(H.peopleQ)}`)).people; }

const hostNav = (on) => h`
  <header class="page-head">
    <a href="/" data-link class="wordmark small">Centennial<span>Games</span></a>
    <nav class="subnav">
      <a data-link href="/host" class="${on === 'events' ? 'on' : ''}">Events</a>
      <a data-link href="/host/games" class="${on === 'games' ? 'on' : ''}">Games and QR codes</a>
      <a data-link href="/host/people" class="${on === 'people' ? 'on' : ''}">People</a>
    </nav>
  </header>`;

export function viewHostHome() {
  const ev = H.events;
  return h`${hostNav('events')}<main class="page">
    <h1>Events</h1>
    ${!ev ? h`<p class="empty">Loading…</p>` : ev.length ? h`<ul class="list">${ev.map((e) => h`<li>
        <a data-link href="/host/e/${e.id}"><strong>${e.name}</strong><small>${e.status === 'live' ? 'Running now' : e.status === 'finished' ? 'Finished' : when(e.startsAt)}${e.venue ? `, ${e.venue}` : ''}, ${e.players} joined</small></a>
        <a class="btn ${e.status === 'live' ? 'primary' : ''}" data-link href="/host/e/${e.id}">${e.status === 'finished' ? 'Review' : 'Run it'}</a></li>`)}</ul>`
      : h`<p class="empty">No events yet. Create your first one below.</p>`}
    <h2>New event</h2>
    <form class="form" data-form="event-create">
      <label>Event name<input id="ev-name" name="name" required maxlength="60" placeholder="Thursday Game Night"></label>
      <label>Venue<input id="ev-venue" name="venue" maxlength="60" placeholder="Where it is happening"></label>
      <label>Starts<input id="ev-starts" name="startsAt" type="datetime-local"></label>
      <div class="row3">
        <label>Round length, minutes<input id="ev-round" name="roundMinutes" type="number" min="1" max="120" value="15" inputmode="numeric"></label>
        <label>Starting chips<input id="ev-chips" name="startingChips" type="number" min="0" value="100" inputmode="numeric"></label>
        <label>Betting window, seconds<input id="ev-bet" name="betWindow" type="number" min="0" value="60" inputmode="numeric"></label>
      </div>
      <div class="row2">
        <label>Winner stays on: wins in a row for a crown<input id="ev-king" name="kingStreak" type="number" min="2" max="10" value="3" inputmode="numeric"></label>
        <label>Chips paid for a crown<input id="ev-crown" name="crownChips" type="number" min="0" value="25" inputmode="numeric"></label>
      </div>
      <p class="hint">When the event ends, the top three chip holders who finished ahead get 3, 2 and 1 bonus points.</p>
      <button class="btn primary">Create event</button>
    </form>
  </main>`;
}

export function viewHostEvent() {
  const s = S.snap;
  if (!s) return h`${hostNav('events')}<main class="page"><p class="empty">Loading…</p></main>`;
  const { event, round } = s;
  const waiting = s.matches;
  const nextN = (round?.n || 0) + 1;
  let controls;
  if (event.status === 'scheduled') {
    controls = h`<p>${s.players.length} joined so far. Starting the event lets players in; games open when you start round 1.</p>
      <div class="row2"><button class="btn primary" data-act="host-start-event">Start the event</button>
      <button class="btn danger" data-act="host-delete-event">Delete event</button></div>`;
  } else if (event.status === 'finished') {
    controls = h`<p>This event has finished. Results stay on the site.</p><a class="btn" data-link href="/e/${event.id}">See final results</a>`;
  } else if (round?.status === 'active') {
    const over = round.endsAt <= serverNow();
    controls = h`<div class="row2">
        ${over ? '' : h`<button class="btn" data-act="host-stop-clock" data-id="${round.id}">Stop the clock now</button>`}
        <button class="btn" data-act="host-add-time" data-id="${round.id}">Add 1 minute</button>
      </div>
      <button class="btn primary wide" data-act="host-score-round" data-id="${round.id}" data-waiting="${waiting.length}" data-over="${String(over)}">Score round ${round.n} and hand out points</button>
      <p class="hint">Scoring gives 3, 2 and 1 points to the top three by wins, for players and for teams.${waiting.length ? ` ${waiting.length} ${waiting.length === 1 ? 'game is' : 'games are'} still waiting on a result.` : ''}</p>`;
  } else {
    controls = h`<button class="btn primary wide" data-act="host-start-round">Start round ${nextN} (${event.roundMinutes} minutes)</button>
      <button class="btn wide" data-act="host-finish-event">End the event</button>`;
  }
  const top = standing(s.players).slice(0, 5);
  return h`${hostNav('events')}<main class="page">
    <p class="crumbs"><a data-link href="/host">Events</a></p>
    <h1>${event.name}</h1>
    <section class="panel dark">${headClock()}${!S.online ? h`<p class="offline">Reconnecting…</p>` : ''}</section>
    <section class="stack">${controls}</section>

    ${event.status !== 'finished' ? h`<h2>Waiting on a result</h2>
    ${waiting.length ? h`<ul class="list tall">${waiting.map((m) => h`<li class="${m.status === 'disputed' ? 'flag' : ''}">
        <div><strong>${nameOf(m.kind, m.a)} v ${nameOf(m.kind, m.b)}</strong>
          <small>${gameName(m.game)}. ${m.status === 'disputed' ? `Disputed: ${nameOf(m.kind, m[m.winner])} claimed the win.` : m.status === 'reported' ? `${nameOf(m.kind, m[m.winner])} reported a win, not yet confirmed.` : 'In play.'}</small></div>
        <div class="row3 tight">
          <button class="btn" data-act="host-resolve" data-id="${m.id}" data-outcome="a">${nameOf(m.kind, m.a)} won</button>
          <button class="btn" data-act="host-resolve" data-id="${m.id}" data-outcome="b">${nameOf(m.kind, m.b)} won</button>
          <button class="btn" data-act="host-resolve" data-id="${m.id}" data-outcome="cancel">Call it off</button>
        </div></li>`)}</ul>` : h`<p class="empty">Nothing waiting. Every game in play has a result.</p>`}` : ''}

    ${s.hills.length ? h`<h2>Winner stays on</h2><ul class="list">${s.hills.map((x) => h`<li>
        <span><strong>${gameName(x.game)}</strong><small>${x.king !== null ? `${nameOf(x.kind, x.king)} has won ${x.streak} in a row` : 'Nobody holds it'}, ${x.line.length} in line</small></span>
        <button class="btn" data-act="host-clear-hill" data-game="${x.game}">Clear</button></li>`)}</ul>` : ''}

    <h2>Leaders</h2>
    ${top.length ? h`<ol class="list">${top.map((p) => h`<li><span><strong>${p.name}</strong><small>${p.w}–${p.l} tonight, ${p.chips} chips${p.crowns ? `, ${p.crowns} ${p.crowns === 1 ? 'crown' : 'crowns'}` : ''}</small></span><b>${p.pts} pts</b></li>`)}</ol>` : h`<p class="empty">No players yet.</p>`}

    <h2>Get people in</h2>
    <div class="join-box">
      <img src="/api/events/${event.id}/qr.svg" alt="QR code that opens this event" width="160" height="160">
      <div><p>Players scan this to open the event, or scan the code on any game.</p>
        <a class="btn" href="/tv/${event.id}" target="_blank" rel="noopener">Open the big-screen board</a>
        <a class="btn" data-link href="/e/${event.id}">Open the player view</a></div>
    </div>

    <h2>Players (${s.players.length})</h2>
    ${s.players.length ? h`<ul class="list">${s.players.map((p) => h`<li><span><strong>${p.name}</strong><small>${p.mmr} MMR, ${p.chips} chips</small></span>
      ${event.status !== 'finished' ? h`<button class="btn" data-act="host-remove-player" data-id="${p.id}" data-name="${p.name}">Remove</button>` : ''}</li>`)}</ul>` : h`<p class="empty">Nobody has joined yet.</p>`}
  </main>`;
}

export function viewHostGames() {
  const games = H.games;
  return h`${hostNav('games')}<main class="page">
    <h1>Games and QR codes</h1>
    <p class="lede no-print">Each game gets one code that never changes. Print it, stick it on the game, and players scan it to start a match or report a result.</p>
    <form class="form inline no-print" data-form="game-create">
      <label>Game name<input id="game-name" name="name" required maxlength="40" placeholder="Bucket Golf"></label>
      <label>Played as<select id="game-mode" name="mode"><option value="either">One v one or teams</option><option value="solo">One v one only</option><option value="team">Teams only</option></select></label>
      <label class="check"><input id="game-king" name="king" type="checkbox"> Winner stays on (king of the hill)</label>
      <button class="btn primary">Add game</button>
    </form>
    ${!games ? h`<p class="empty">Loading…</p>` : games.length ? h`
      <button class="btn no-print" data-act="print">Print all QR codes</button>
      <ul class="qr-grid">${games.map((g) => h`<li class="${g.active ? '' : 'off'}">
        <img src="/api/games/${g.slug}/qr.svg" alt="QR code for ${g.name}" width="200" height="200">
        <div class="qr-name">${g.name}</div>
        <div class="qr-hint">${g.king ? 'Winner stays on. Scan to play or get in line' : 'Scan to play or report a result'}</div>
        <form class="form no-print" data-form="game-edit" data-id="${g.id}">
          <label>Name<input id="g-name-${g.id}" name="name" value="${g.name}" maxlength="40" required></label>
          <label>Played as<select id="g-mode-${g.id}" name="mode">
            <option value="either" ${g.mode === 'either' ? 'selected' : ''}>One v one or teams</option>
            <option value="solo" ${g.mode === 'solo' ? 'selected' : ''}>One v one only</option>
            <option value="team" ${g.mode === 'team' ? 'selected' : ''}>Teams only</option></select></label>
          <label class="check"><input id="g-king-${g.id}" name="king" type="checkbox" ${g.king ? 'checked' : ''}> Winner stays on (king of the hill)</label>
          <label class="check"><input id="g-active-${g.id}" name="active" type="checkbox" ${g.active ? 'checked' : ''}> Available at events</label>
          <button class="btn">Save changes</button>
        </form></li>`)}</ul>` : h`<p class="empty">No games yet. Add the first one above.</p>`}
  </main>`;
}

export function viewHostPeople() {
  const people = H.people;
  return h`${hostNav('people')}<main class="page">
    <h1>People</h1>
    <p class="lede">Give another person host access, or reset a password for someone who forgot theirs.</p>
    <input id="people-q" class="field" type="search" placeholder="Search by username" value="${H.peopleQ}" data-input="people-search" autocomplete="off">
    ${!people ? h`<p class="empty">Loading…</p>` : people.length ? h`<ul class="list tall">${people.map((p) => h`<li>
        <div><strong>${p.username}</strong><small>${p.isHost ? 'Host. ' : ''}${p.mmr} MMR, ${p.wins}–${p.losses} all time</small></div>
        <div class="row2 tight">
          ${p.id === S.me.id ? '' : h`<button class="btn" data-act="host-toggle-host" data-id="${p.id}" data-make="${String(!p.isHost)}">${p.isHost ? 'Remove host access' : 'Make host'}</button>`}
          <button class="btn" data-act="host-reset-password" data-id="${p.id}" data-name="${p.username}">Reset password</button>
        </div></li>`)}</ul>` : h`<p class="empty">Nobody matches that search.</p>`}
  </main>`;
}

// ---------- big-screen board for the bar's TV ----------
export function viewTv() {
  const s = S.snap;
  if (!s) return h`<p class="boot">Loading the board…</p>`;
  const players = standing(s.players).slice(0, 10);
  const teams = standing(s.teams.filter((t) => t.w + t.l + t.pts > 0)).slice(0, 8);
  const col = (title, list) => h`<section><div class="tv-key"><h2>${title}</h2><span>${s.round?.status === 'active' ? 'Round wins' : ''}</span><span>Tonight</span><span>Points</span></div>
    ${list.length ? h`<ol class="board big">${list.map((p, i) => h`<li><span class="rank">${i + 1}</span><span class="who">${p.name}</span><span class="rw">${s.round?.status === 'active' ? p.rw : ''}</span><span class="wl">${p.w}–${p.l}</span><span class="pts">${p.pts}</span></li>`)}</ol>` : h`<p class="empty">Waiting for the first result.</p>`}</section>`;
  return h`<div class="tv">
    <header><div><div class="wordmark">Centennial<span>Games</span></div><h1>${s.event.name}</h1></div>
      <div class="tv-clock">${headClock()}</div>
      <div class="tv-join"><img src="/api/events/${s.event.id}/qr.svg" alt="" width="150" height="150"><span>Scan to join</span></div></header>
    <div class="tv-cols">${col('Players', players)}${col('Teams', teams)}</div>
    <footer>${s.matches.length ? s.matches.slice(0, 6).map((m) => h`<span><b>${gameName(m.game)}</b> ${nameOf(m.kind, m.a)} v ${nameOf(m.kind, m.b)}</span>`) : h`<span>${statusLine()}</span>`}</footer>
  </div>`;
}
