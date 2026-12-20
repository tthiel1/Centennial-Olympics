// Live state for an event.
//
// Every change to an event calls touch(eventId). We rebuild one public snapshot
// (a few fast queries, coalesced so a burst of taps becomes one rebuild) and push
// that same snapshot to every connected phone over Server-Sent Events. Phones
// never have to ask "what changed?", so they cannot drift out of sync.

import { q } from './db.js';
import { payoutMultiplier, COINS_PER_HILL_WIN, COINS_FOR_CROWN } from './logic.js';

const rooms = new Map(); // eventId -> { clients:Set<res>, json, version, timer, building, again }
const COALESCE_MS = 40;

function room(eventId) {
  let r = rooms.get(eventId);
  if (!r) { r = { clients: new Set(), json: null, version: 0, timer: null, building: false, again: false }; rooms.set(eventId, r); }
  return r;
}

export async function buildSnapshot(eventId) {
  const [ev, rounds, players, teams, confirmed, active, bets, feed, games, results, hills, line, bonuses] = await Promise.all([
    q('SELECT id, name, venue, starts_at, status, round_minutes, starting_chips, bet_window_seconds, king_streak FROM events WHERE id = $1', [eventId]),
    q('SELECT id, number, status, started_at, ends_at FROM rounds WHERE event_id = $1 ORDER BY number', [eventId]),
    q(`SELECT u.id, u.username, u.mmr, u.is_host, ep.chips
         FROM event_players ep JOIN users u ON u.id = ep.user_id
        WHERE ep.event_id = $1 AND NOT ep.removed ORDER BY u.username_lower`, [eventId]),
    q(`SELECT t.id, t.name, t.mmr, array_agg(tm.user_id ORDER BY tm.user_id) AS members
         FROM teams t JOIN team_members tm ON tm.team_id = t.id
        WHERE t.id IN (SELECT tm2.team_id FROM team_members tm2
                         JOIN event_players ep ON ep.user_id = tm2.user_id AND ep.event_id = $1 AND NOT ep.removed)
        GROUP BY t.id ORDER BY t.name_lower`, [eventId]),
    q(`SELECT kind, round_id, a_id, b_id, winner, crown, coins FROM matches WHERE event_id = $1 AND status = 'confirmed'`, [eventId]),
    q(`SELECT id, game_id, kind, a_id, b_id, status, winner, reported_side, created_at, bets_close_at
         FROM matches WHERE event_id = $1 AND status IN ('open','reported','disputed') ORDER BY created_at`, [eventId]),
    q(`SELECT match_id, user_id, side, amount, multiplier FROM bets WHERE event_id = $1 AND status = 'open'`, [eventId]),
    q(`SELECT id, game_id, kind, a_id, b_id, winner, a_delta, b_delta, resolved_at, crown, coins
         FROM matches WHERE event_id = $1 AND status = 'confirmed' ORDER BY resolved_at DESC LIMIT 12`, [eventId]),
    q('SELECT id, slug, name, mode, king_mode FROM games WHERE active ORDER BY name'),
    q('SELECT round_id, kind, entrant_id, wins, place, points FROM round_results WHERE event_id = $1', [eventId]),
    q('SELECT game_id, kind, king_id, streak FROM hills WHERE event_id = $1', [eventId]),
    q('SELECT game_id, kind, entrant_id FROM hill_line WHERE event_id = $1 ORDER BY joined_at, entrant_id', [eventId]),
    q('SELECT kind, entrant_id, reason, place, points FROM event_bonuses WHERE event_id = $1 ORDER BY place, entrant_id', [eventId]),
  ]);
  if (!ev.rows[0]) return null;
  const e = ev.rows[0];
  const lastRound = rounds.rows[rounds.rows.length - 1] || null;
  const liveRoundId = lastRound && lastRound.status === 'active' ? lastRound.id : null;

  // Tally wins and losses for the night and for the round in progress.
  const tally = { solo: new Map(), team: new Map() };
  const bump = (kind, id, won, inRound) => {
    const m = tally[kind];
    const t = m.get(id) || { w: 0, l: 0, rw: 0, rl: 0, pts: 0, crowns: 0, coins: 0 };
    if (won) { t.w++; if (inRound) t.rw++; } else { t.l++; if (inRound) t.rl++; }
    m.set(id, t);
  };
  for (const m of confirmed.rows) {
    const inRound = m.round_id === liveRoundId;
    bump(m.kind, m.a_id, m.winner === 'a', inRound);
    bump(m.kind, m.b_id, m.winner === 'b', inRound);
    const won = tally[m.kind].get(m.winner === 'a' ? m.a_id : m.b_id);
    won.coins += m.coins;
    if (m.crown) won.crowns++;
  }
  for (const r of [...results.rows, ...bonuses.rows]) {
    const m = tally[r.kind];
    const t = m.get(r.entrant_id) || { w: 0, l: 0, rw: 0, rl: 0, pts: 0, crowns: 0, coins: 0 };
    t.pts += r.points;
    m.set(r.entrant_id, t);
  }
  const zero = { w: 0, l: 0, rw: 0, rl: 0, pts: 0, crowns: 0, coins: 0 };
  const mmrOf = { solo: new Map(players.rows.map((p) => [p.id, p.mmr])), team: new Map(teams.rows.map((t) => [t.id, t.mmr])) };

  const roundNumber = new Map(rounds.rows.map((r) => [r.id, r.number]));
  const podiums = rounds.rows.filter((r) => r.status === 'final').map((r) => ({
    n: r.number,
    solo: results.rows.filter((x) => x.round_id === r.id && x.kind === 'solo' && x.points > 0)
      .sort((x, y) => x.place - y.place).map((x) => [x.entrant_id, x.place, x.points, x.wins]),
    team: results.rows.filter((x) => x.round_id === r.id && x.kind === 'team' && x.points > 0)
      .sort((x, y) => x.place - y.place).map((x) => [x.entrant_id, x.place, x.points, x.wins]),
  }));

  return {
    event: {
      id: e.id, name: e.name, venue: e.venue, status: e.status, startsAt: e.starts_at ? +e.starts_at : null,
      roundMinutes: e.round_minutes, startingChips: e.starting_chips, betWindow: e.bet_window_seconds,
      kingStreak: e.king_streak, coinsPerWin: COINS_PER_HILL_WIN, coinsForCrown: COINS_FOR_CROWN,
    },
    round: lastRound && { id: lastRound.id, n: lastRound.number, status: lastRound.status, endsAt: +lastRound.ends_at },
    podiums,
    players: players.rows.map((p) => ({ id: p.id, name: p.username, mmr: p.mmr, chips: p.chips, host: p.is_host, ...(tally.solo.get(p.id) || zero) })),
    teams: teams.rows.map((t) => ({ id: t.id, name: t.name, mmr: t.mmr, members: t.members, ...(tally.team.get(t.id) || zero) })),
    matches: active.rows.map((m) => {
      const a = mmrOf[m.kind].get(m.a_id) ?? 1000, b = mmrOf[m.kind].get(m.b_id) ?? 1000;
      return {
        id: m.id, game: m.game_id, kind: m.kind, a: m.a_id, b: m.b_id, status: m.status,
        winner: m.winner, reportedSide: m.reported_side, at: +m.created_at, betsCloseAt: +m.bets_close_at,
        odds: { a: payoutMultiplier(a, b), b: payoutMultiplier(b, a) },
      };
    }),
    bets: bets.rows.map((b) => [b.match_id, b.user_id, b.side, b.amount, b.multiplier]),
    feed: feed.rows.map((m) => ({ id: m.id, game: m.game_id, kind: m.kind, a: m.a_id, b: m.b_id, winner: m.winner, da: m.a_delta, db: m.b_delta, at: +m.resolved_at, crown: m.crown, coins: m.coins })),
    games: games.rows.map((g) => ({ id: g.id, slug: g.slug, name: g.name, mode: g.mode, king: g.king_mode })),
    // One entry per king-of-the-hill game that has a king or a line. line: [[kind, entrantId], ...] front first.
    hills: games.rows.filter((g) => g.king_mode).map((g) => {
      const hill = hills.rows.find((x) => x.game_id === g.id);
      return {
        game: g.id, kind: hill?.kind ?? null, king: hill?.king_id ?? null, streak: hill?.streak ?? 0,
        line: line.rows.filter((x) => x.game_id === g.id).map((x) => [x.kind, x.entrant_id]),
      };
    }).filter((x) => x.king !== null || x.line.length),
    // End-of-night bonus points: [entrantId, place, points], best first.
    chipBonus: bonuses.rows.filter((b) => b.reason === 'chips').map((b) => [b.entrant_id, b.place, b.points]),
    coinBonus: {
      solo: bonuses.rows.filter((b) => b.reason === 'coins' && b.kind === 'solo').map((b) => [b.entrant_id, b.place, b.points]),
      team: bonuses.rows.filter((b) => b.reason === 'coins' && b.kind === 'team').map((b) => [b.entrant_id, b.place, b.points]),
    },
    roundCount: roundNumber.size,
  };
}

async function rebuild(eventId) {
  const r = room(eventId);
  if (r.building) { r.again = true; return; }
  r.building = true;
  try {
    const snap = await buildSnapshot(eventId);
    if (snap) {
      snap.v = ++r.version;
      r.json = JSON.stringify(snap);
      const frame = `data: ${stamp(r.json)}\n\n`;
      for (const res of r.clients) res.write(frame);
    }
  } catch (err) {
    console.error('[live] rebuild failed', err.message);
  } finally {
    r.building = false;
    if (r.again) { r.again = false; rebuild(eventId); }
  }
}

/** Call after any change to an event. Cheap to call many times. */
export function touch(eventId) {
  const r = room(eventId);
  if (r.timer) return;
  r.timer = setTimeout(() => { r.timer = null; rebuild(eventId); }, COALESCE_MS);
}

// The cached JSON has no clock in it; stamp the server time on as it goes out so
// every phone can correct for its own clock and show the same countdown.
const stamp = (json) => `{"now":${Date.now()},${json.slice(1)}`;

/** Latest snapshot as a JSON string (built on demand the first time). */
export async function currentJson(eventId) {
  const json = await cachedJson(eventId);
  return json && stamp(json);
}
async function cachedJson(eventId) {
  const r = room(eventId);
  if (!r.json) {
    const snap = await buildSnapshot(eventId);
    if (!snap) return null;
    snap.v = ++r.version;
    r.json = JSON.stringify(snap);
  }
  return r.json;
}

/** Server-Sent Events stream: sends the snapshot now and again on every change. */
export async function subscribe(eventId, req, res) {
  const json = await cachedJson(eventId);
  if (!json) { res.status(404).json({ error: 'Event not found.' }); return; }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`retry: 1500\n\ndata: ${stamp(room(eventId).json)}\n\n`);
  const r = room(eventId);
  r.clients.add(res);
  req.on('close', () => r.clients.delete(res));
}

// A heartbeat keeps idle connections open through proxies and lets phones spot a stalled stream.
setInterval(() => {
  for (const r of rooms.values()) for (const res of r.clients) res.write('event: ping\ndata: 1\n\n');
}, 20_000).unref();

export const liveStats = () => ({ rooms: rooms.size, clients: [...rooms.values()].reduce((n, r) => n + r.clients.size, 0) });
