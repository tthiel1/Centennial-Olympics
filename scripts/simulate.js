// Plays a whole event night against a running server and checks the scoring.
//
//   npm run simulate                    (server on http://localhost:3000, empty database)
//   node scripts/simulate.js https://your-test-site
//   SIM_API=/api/play node scripts/simulate.js      (if the backend addresses sit under a prefix)
//
// It needs an EMPTY database, because the first account created becomes the host.
// Never point it at the real site: it fills the database with made-up players.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const API = process.env.SIM_API || '/api'; // set SIM_API=/api/play if the backend lives under a prefix
const PLAYERS = Number(process.env.SIM_PLAYERS || 24);
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

class Client {
  constructor(name) { this.name = name; this.cookie = ''; this.id = null; }
  async call(path, body) {
    const res = await fetch(`${BASE}${API}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
    return data;
  }
  async register() {
    const d = await this.call('/register', { username: this.name, password: crypto.randomBytes(9).toString('base64url') });
    this.id = d.user.id; this.isHost = d.user.isHost;
    return this;
  }
}
const fails = async (promise, status, msg) => {
  try { await promise; } catch (e) { eq(e.status, status, `${msg} (got: ${e.message})`); return e.message; }
  assert.fail(`${msg}: expected an error`);
};

/** Listens to the live stream the way a phone does, so we can time how fast changes arrive. */
class Listener {
  constructor(eventId) { this.eventId = eventId; this.snap = null; this.waiters = []; this.frames = 0; }
  async start() {
    this.ctrl = new AbortController();
    const res = await fetch(`${BASE}${API}/events/${this.eventId}/stream`, { signal: this.ctrl.signal });
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i); buf = buf.slice(i + 2);
            const line = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            this.snap = JSON.parse(line.slice(6)); this.frames++;
            this.waiters = this.waiters.filter((w) => { if (w.test(this.snap)) { w.resolve(performance.now()); return false; } return true; });
          }
        }
      } catch { /* stream closed */ }
    })();
    await this.until((s) => !!s);
    return this;
  }
  until(test, ms = 5000) {
    if (this.snap && test(this.snap)) return Promise.resolve(performance.now());
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('The live stream never showed the expected change')), ms);
      this.waiters.push({ test, resolve: (v) => { clearTimeout(t); resolve(v); } });
    });
  }
  stop() { this.ctrl.abort(); }
}

const run = async () => {
  console.log(`Simulating an event with ${PLAYERS} players against ${BASE}\n`);
  const tag = crypto.randomBytes(2).toString('hex');
  const host = await new Client(`Host ${tag}`).register();
  if (process.env.HOST_CODE) { // the server was started with a host code: being first is not enough
    ok(!host.isHost, 'with a host code set, the first account is not automatically a host');
    await fails(host.call('/me/host-code', { code: 'not-the-code' }), 403, 'a wrong host code is refused');
    await host.call('/me/host-code', { code: process.env.HOST_CODE });
    ok((await host.call('/me')).user.isHost, 'the right host code unlocks host tools');
  } else {
    ok(host.isHost, 'The first account should be the host. Is the database empty?');
  }
  const players = await Promise.all(Array.from({ length: PLAYERS }, (_, i) => new Client(`P${String(i + 1).padStart(2, '0')} ${tag}`).register()));
  ok(players.every((p) => !p.isHost), 'later accounts are not hosts');
  await fails(new Client(players[0].name.toUpperCase()).register(), 409, 'duplicate username (any letter case) is refused');
  await fails(players[0].call('/host/events'), 403, 'players cannot reach host tools');

  // games, teams, event
  for (const [name, mode, king] of [['Bucket Golf', 'either'], ['Cornhole', 'team'], ['Mini Golf', 'solo'], ['Sling Puck', 'solo', true]]) await host.call('/host/games', { name, mode, king: !!king });
  const games = (await host.call('/games')).games;
  const G = Object.fromEntries(games.map((g) => [g.slug, g]));
  ok(G['bucket-golf'] && G.cornhole && G['mini-golf'], 'games created with stable slugs');
  const qr = await fetch(`${BASE}${API}/games/bucket-golf/qr.svg`);
  ok(qr.ok && (await qr.text()).includes('<svg'), 'game QR code renders');

  const teamIds = [];
  for (let t = 0; t < 4; t++) {
    const [cap, mate] = [players[t * 2], players[t * 2 + 1]];
    await cap.call('/teams', { name: `Team ${t + 1} ${tag}` });
    const mine = (await cap.call('/me')).teams[0];
    await mate.call('/teams/join', { code: mine.code });
    teamIds.push(mine.id);
  }

  const { id: eventId } = await host.call('/host/events', { name: `Sim Night ${tag}`, venue: 'Test Bar', roundMinutes: 15, startingChips: 100, betWindow: 60 });
  await fails(players[0].call(`/events/${eventId}/matches`, { gameId: G['mini-golf'].id, kind: 'solo', opponentId: players[1].id }), 400, 'no games before the event starts');
  await host.call(`/host/events/${eventId}/start`, {});
  await Promise.all(players.map((p) => p.call(`/events/${eventId}/join`, {})));
  const live = await new Listener(eventId).start();
  await live.until((x) => x.players.length === PLAYERS);
  eq(live.snap.players.length, PLAYERS, 'everyone shows on the board');
  await fails(players[0].call(`/events/${eventId}/matches`, { gameId: G['mini-golf'].id, kind: 'solo', opponentId: players[1].id }), 400, 'no games before a round starts');

  // ---------- round 1: one v one ----------
  await host.call(`/host/events/${eventId}/rounds`, {});
  await live.until((s) => s.round?.status === 'active');
  const start = async (a, b, slug = 'mini-golf') => (await a.call(`/events/${eventId}/matches`, { gameId: G[slug].id, kind: 'solo', opponentId: b.id })).matchId;
  const [p1, p2, p3, p4, p5, p6] = players;

  const m1 = await start(p1, p2);
  await fails(start(p1, p3), 409, 'a player cannot be in two games at once');
  await fails(start(p3, p2), 409, 'cannot challenge someone already in a game');
  await fails(p1.call(`/events/${eventId}/matches`, { gameId: G.cornhole.id, kind: 'solo', opponentId: p3.id }), 400, 'team-only game refuses one v one');
  await fails(p1.call(`/matches/${m1}/bet`, { side: 'a', amount: 10 }), 403, 'cannot bet on your own game');
  await fails(p3.call(`/matches/${m1}/bet`, { side: 'a', amount: 101 }), 400, 'cannot bet more chips than you have');
  await p3.call(`/matches/${m1}/bet`, { side: 'a', amount: 40 });
  await fails(p3.call(`/matches/${m1}/bet`, { side: 'b', amount: 5 }), 409, 'one bet per game');
  await p4.call(`/matches/${m1}/bet`, { side: 'b', amount: 25 });
  await live.until((s) => s.bets.length === 2 && s.players.find((p) => p.id === p3.id).chips === 60);
  await fails(p3.call(`/matches/${m1}/report`, { winner: 'a' }), 403, 'bystanders cannot report a result');

  // p1 claims the win: needs p2 to confirm
  eq((await p1.call(`/matches/${m1}/report`, { winner: 'a' })).status, 'reported', 'a claimed win waits for the other side');
  await fails(p1.call(`/matches/${m1}/confirm`, {}), 403, 'you cannot confirm your own claim');
  await fails(p5.call(`/matches/${m1}/bet`, { side: 'a', amount: 5 }), 409, 'betting closes once a result is reported');
  const t0 = performance.now();
  await p2.call(`/matches/${m1}/confirm`, {});
  const t1 = await live.until((s) => s.feed.some((f) => f.id === m1));
  console.log(`  confirm tap to board update on another device: ${(t1 - t0).toFixed(0)} ms`);
  let s = live.snap;
  const pl = (c) => live.snap.players.find((p) => p.id === c.id);
  eq([pl(p1).w, pl(p1).l, pl(p2).w, pl(p2).l], [1, 0, 0, 1], 'win and loss recorded');
  eq([pl(p1).mmr, pl(p2).mmr], [1016, 984], 'even match moves MMR by 16 each way');
  eq(pl(p3).chips, 60 + 80, 'winning bet at 2.00x pays 80 on 40');
  eq(pl(p4).chips, 75, 'losing bet keeps its stake');

  // conceding a loss counts immediately
  const m2 = await start(p3, p4);
  eq((await p4.call(`/matches/${m2}/report`, { winner: 'a' })).status, 'confirmed', 'reporting your own loss needs no confirmation');
  await live.until((x) => x.feed.some((f) => f.id === m2));

  // dispute, settled by the host
  const m3 = await start(p5, p6);
  await p1.call(`/matches/${m3}/bet`, { side: 'b', amount: 10 });
  await p5.call(`/matches/${m3}/report`, { winner: 'a' });
  await p6.call(`/matches/${m3}/dispute`, {});
  await live.until((x) => x.matches.find((m) => m.id === m3)?.status === 'disputed');
  await fails(p6.call(`/host/matches/${m3}/resolve`, { outcome: 'b' }), 403, 'only a host can settle a dispute');
  await host.call(`/host/matches/${m3}/resolve`, { outcome: 'b' });
  await live.until((x) => x.feed.some((f) => f.id === m3 && f.winner === 'b'));
  eq(pl(p6).w, 1, 'host ruling counts');
  eq(pl(p1).chips, 90 + 20, 'bet on the host-ruled winner pays');

  // calling a game off returns bets
  const m4 = await start(p5, p6);
  await p2.call(`/matches/${m4}/bet`, { side: 'a', amount: 30 });
  await live.until((x) => pl(p2).chips === 70);
  await p6.call(`/matches/${m4}/cancel`, {});
  await live.until((x) => !x.matches.some((m) => m.id === m4));
  eq(pl(p2).chips, 100, 'bets come back when a game is called off');

  // MMR matchup effect: p1 (higher rated) beats p4 (lower rated) for a smaller gain
  const before = pl(p1).mmr;
  const m5 = await start(p1, p4);
  await live.until((x) => x.matches.some((m) => m.id === m5));
  const odds = live.snap.matches.find((m) => m.id === m5).odds;
  ok(odds.a < odds.b, 'the favourite pays less than the underdog');
  await p4.call(`/matches/${m5}/report`, { winner: 'a' });
  await live.until((x) => x.feed.some((f) => f.id === m5));
  ok(pl(p1).mmr - before < 16, `beating a lower-rated player gains less (gained ${pl(p1).mmr - before})`);

  // a busy stretch: every remaining player plays, to time updates under load
  const rest = players.slice(6);
  const lat = [];
  for (let rep = 0; rep < 3; rep++) {
    const ids = await Promise.all(rest.filter((_, i) => i % 2 === 0).map((a, i) => start(a, rest[i * 2 + 1], 'bucket-golf')));
    await Promise.all(ids.map(async (id, i) => {
      const loser = rest[i * 2 + 1];
      const t = performance.now();
      await loser.call(`/matches/${id}/report`, { winner: 'a' });
      lat.push((await live.until((x) => x.feed.some((f) => f.id === id) || !x.matches.some((m) => m.id === id))) - t);
    }));
  }
  lat.sort((a, b) => a - b);
  console.log(`  ${lat.length} results reported at once: median ${lat[Math.floor(lat.length / 2)].toFixed(0)} ms, slowest ${lat.at(-1).toFixed(0)} ms to reach another device`);

  // one game left unanswered when the host scores the round: the reported win stands
  const m6 = await start(p2, p5);
  await p2.call(`/matches/${m6}/report`, { winner: 'a' });
  const round1 = live.snap.round.id;
  await fails(host.call(`/host/rounds/${round1}/score`, {}), 409, 'scoring warns about games still waiting');
  await host.call(`/host/rounds/${round1}/score`, { force: true });
  await live.until((x) => x.round.status === 'final');
  s = live.snap;
  eq(s.matches.length, 0, 'no games left hanging after scoring');
  // Round 1 wins: p1 2-0, p3 1-0, p6 1-0, p2 1-1, six "rest" winners 3-0 each
  const podium = s.podiums[0].solo;
  const winners = rest.filter((_, i) => i % 2 === 0).map((p) => p.id).sort((a, b) => a - b);
  eq(podium.filter((r) => r[1] === 1).map((r) => r[0]).sort((a, b) => a - b), winners, 'players tied on 3 wins share first place');
  ok(podium.filter((r) => r[1] === 1).every((r) => r[2] === 3), 'first place earns 3 points');
  eq(pl(p1).pts, winners.length >= 3 ? 0 : pl(p1).pts, 'places after a big tie for first earn nothing');
  await fails(start(p1, p2), 400, 'no new games between rounds');

  // ---------- round 2: teams ----------
  await host.call(`/host/events/${eventId}/rounds`, {});
  await live.until((x) => x.round.n === 2 && x.round.status === 'active');
  const tm = async (cap, mine, theirs) => (await cap.call(`/events/${eventId}/matches`, { gameId: G.cornhole.id, kind: 'team', teamId: mine, opponentId: theirs })).matchId;
  await fails(players[2].call(`/events/${eventId}/matches`, { gameId: G.cornhole.id, kind: 'team', teamId: teamIds[0], opponentId: teamIds[1] }), 400, 'you can only start games for your own team');
  const t1m = await tm(players[0], teamIds[0], teamIds[1]);
  await fails(players[1].call(`/matches/${t1m}/bet`, { side: 'a', amount: 5 }), 403, 'team mates cannot bet on their own team game');
  await players[10].call(`/matches/${t1m}/bet`, { side: 'a', amount: 20 });
  await players[1].call(`/matches/${t1m}/report`, { winner: 'a' }); // team mate reports the win
  await players[3].call(`/matches/${t1m}/confirm`, {});             // any member of the other team confirms
  const t2m = await tm(players[4], teamIds[2], teamIds[3]);
  await players[6].call(`/matches/${t2m}/report`, { winner: 'a' });  // team 4 concedes
  const t3m = await tm(players[0], teamIds[0], teamIds[2]);
  await players[5].call(`/matches/${t3m}/report`, { winner: 'a' });
  await live.until((x) => x.feed.some((f) => f.id === t3m));

  // ---------- king of the hill (winner stays on, three in a row earns a crown) ----------
  const K = G['sling-puck'].id;
  const [k0, k1, k2, k3, k4, k5] = rest;
  const hill = () => live.snap.hills.find((x) => x.game === K);
  const kstart = async (a, b) => (await a.call(`/events/${eventId}/matches`, { gameId: K, kind: 'solo', opponentId: b.id })).matchId;
  const concede = async (id, loser, winnerSide) => { await loser.call(`/matches/${id}/report`, { winner: winnerSide }); await live.until((x) => !x.matches.some((m) => m.id === id)); };
  const lineUp = (p) => p.call(`/events/${eventId}/hills/${K}/line`, { kind: 'solo' });
  let km = await kstart(k0, k1);
  await fails(kstart(k2, k3), 409, 'one game at a time on a winner-stays-on game');
  await lineUp(k2); await lineUp(k3);
  await concede(km, k1, 'a');
  await live.until(() => hill()?.king === k0.id);
  eq([hill().streak, hill().line.map((l) => l[1])], [1, [k2.id, k3.id]], 'the winner takes the hill and the line waits in order');
  await fails(kstart(k4, k5), 409, 'nobody else can play there while a king holds the hill');
  await fails(kstart(k3, k0), 409, 'the challenger has to be first in line');
  await fails(lineUp(k0), 409, 'the king cannot join the line');
  km = await kstart(k2, k0); // the challenger starts it; the king is side b
  await concede(km, k2, 'b');
  await live.until(() => hill()?.streak === 2);
  eq(hill().line.map((l) => l[1]), [k3.id], 'a challenger leaves the line when their game starts');
  km = await kstart(k0, k3); // the king can also start it against whoever is next
  await concede(km, k3, 'a');
  await live.until((x) => !x.hills.some((h) => h.game === K));
  eq([pl(k0).coins, pl(k0).crowns, pl(k0).chips], [5, 1, 100], 'three wins earn 3 Crown Coins plus 2 for the crown, and no chips');
  ok(live.snap.feed.find((f) => f.id === km)?.crown, 'the crowning win is marked in the results');
  km = await kstart(k4, k5); // the hill is open again
  await concede(km, k4, 'b');
  await live.until(() => hill()?.king === k5.id);
  await fails(k4.call(`/events/${eventId}/hills/${K}/step-down`, {}), 403, 'only the king can step down');
  await k5.call(`/events/${eventId}/hills/${K}/step-down`, {});
  await live.until((x) => !x.hills.some((h) => h.game === K));
  km = await kstart(k1, k2); await concede(km, k2, 'a'); await lineUp(k3);
  await live.until(() => hill()?.line.length === 1);

  await host.call(`/host/rounds/${live.snap.round.id}/stop-clock`, {});
  await live.until((x) => x.round.endsAt <= x.now);
  await fails(tm(players[2], teamIds[1], teamIds[3]), 400, 'no new games after the clock stops');
  await host.call(`/host/rounds/${live.snap.round.id}/score`, {});
  await live.until((x) => x.round.status === 'final' && x.round.n === 2);
  s = live.snap;
  eq(s.hills, [], 'hills and lines reset when a round is scored');
  eq([pl(k5).coins, pl(k1).coins, pl(k2).coins], [1, 1, 0], 'every win on a winner-stays-on game earns one Crown Coin');
  const team = (id) => s.teams.find((t) => t.id === id);
  eq([team(teamIds[0]).pts, team(teamIds[2]).pts, team(teamIds[1]).pts, team(teamIds[3]).pts], [3, 2, 0, 0], 'team round: 2-0 is first, 1-1 is second, winless teams score nothing');
  ok(team(teamIds[0]).mmr > 1000 && team(teamIds[3]).mmr < 1000, 'teams have their own MMR');

  // ---------- books balance ----------
  eq(s.players.reduce((n, p) => n + p.mmr, 0), 1000 * PLAYERS, 'player MMR is zero-sum');
  eq(s.teams.reduce((n, t) => n + t.mmr, 0), 1000 * s.teams.length, 'team MMR is zero-sum');
  let net = 0;
  for (const p of players) for (const b of (await p.call(`/events/${eventId}/my-bets`)).bets) net += b.status === 'won' ? b.payout - b.amount : b.status === 'lost' ? -b.amount : 0;
  eq(s.players.reduce((n, p) => n + p.chips, 0), 100 * PLAYERS + net, 'chips on the board match every bet won and lost');

  // ---------- wrap up ----------
  await host.call(`/host/events/${eventId}/players/${players.at(-1).id}/remove`, {});
  await live.until((x) => x.players.length === PLAYERS - 1);
  await fails(players.at(-1).call(`/events/${eventId}/join`, {}), 403, 'a removed player cannot rejoin by themselves');
  const atEnd = live.snap.players;
  const richest = [...atEnd].sort((a, b) => b.chips - a.chips)[0];
  await host.call(`/host/events/${eventId}/finish`, {});
  await live.until((x) => x.event.status === 'finished');
  const bonus = live.snap.chipBonus;
  ok(richest.chips > 100 && bonus[0][0] === richest.id && bonus[0][2] === 3, 'the top chip holder gets 3 bonus points when the event ends');
  eq(pl(richest).pts, richest.pts + 3, 'the chip bonus is added to their ranking points');
  eq(live.snap.coinBonus.solo.map((b) => [b[0], b[1], b[2]]), [[k0.id, 1, 3], ...[k1.id, k5.id].sort((a, b) => a - b).map((id) => [id, 2, 2])], 'Crown Coin bonus: 3 points for the most coins, tied runners-up share second');
  eq(pl(k0).pts, atEnd.find((p) => p.id === k0.id).pts + 3, 'the Crown Coin bonus is added to ranking points');
  ok(bonus.length <= 3 || bonus.filter((b) => b[1] === 1).length > 1, 'only the top three chip places score');
  ok(bonus.every((b) => atEnd.find((p) => p.id === b[0]).chips > 100), 'only players who finished ahead get a chip bonus');
  const hub = await host.call('/hub');
  const past = hub.past.find((e) => e.id === eventId);
  ok(past?.champs.solo && past.champs.team, 'finished event shows its winners on the home page');
  ok(hub.players[0].mmr >= hub.players[1].mmr, 'all-time rankings are ordered by MMR');
  const temp = (await host.call(`/host/people/${p2.id}/reset-password`, {})).tempPassword;
  await fails(p2.call('/teams', { name: 'x' }), 401, 'a password reset signs the player out');
  ok((await new Client(p2.name).call('/login', { username: p2.name, password: temp })).user.id === p2.id, 'the one-time password works');
  live.stop();
  console.log(`\nAll ${checks} checks passed. ${live.frames} live updates were pushed during the night.`);
};

run().then(() => process.exit(0), (err) => { console.error(`\nFAILED: ${err.message}`); process.exit(1); });
