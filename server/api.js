import crypto from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { q, tx, lockEvent } from './db.js';
import {
  bad, hashPassword, verifyPassword, startSession, endSession, endOtherSessions,
  clearSessionCache, requireUser, requireHost, rateLimit,
} from './auth.js';
import { mmrDeltas, payoutMultiplier, rankRound, rankBonus, COINS_PER_HILL_WIN, COINS_FOR_CROWN } from './logic.js';
import { touch, currentJson, subscribe } from './live.js';

export const api = Router();

// ---------- helpers ----------

const int = (v, name = 'id') => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw bad(`Bad ${name}.`);
  return n;
};
const text = (v, name, min, max) => {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (s.length < min || s.length > max) throw bad(`${name} must be ${min} to ${max} characters.`);
  return s;
};
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game';
const adminNames = () => (process.env.ADMIN_USERNAMES || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
const hostCode = () => (process.env.HOST_CODE || '').trim();
const publicUser = (u) => ({ id: u.id, username: u.username, isHost: u.is_host, mmr: u.mmr, wins: u.wins, losses: u.losses });

async function touchOpenEvents() {
  const { rows } = await q(`SELECT id FROM events WHERE status <> 'finished'`);
  for (const r of rows) touch(r.id);
}

/** Which side of a match this user is on: 'a', 'b' or null. */
async function sideOf(c, m, userId) {
  if (m.kind === 'solo') return m.a_id === userId ? 'a' : m.b_id === userId ? 'b' : null;
  const { rows } = await c.query('SELECT team_id FROM team_members WHERE user_id = $1 AND team_id IN ($2, $3)', [userId, m.a_id, m.b_id]);
  if (rows.some((r) => r.team_id === m.a_id)) return 'a';
  if (rows.some((r) => r.team_id === m.b_id)) return 'b';
  return null;
}

async function lockedMatch(c, matchId) {
  const pre = await c.query('SELECT event_id FROM matches WHERE id = $1', [matchId]);
  if (!pre.rows[0]) throw bad('Match not found.', 404);
  await lockEvent(c, pre.rows[0].event_id);
  const { rows } = await c.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  return rows[0];
}

/** Lock in a result: move MMR, count the win, pay out chip bets. */
async function settle(c, m, winner, byUserId) {
  const table = m.kind === 'solo' ? 'users' : 'teams';
  const { rows } = await c.query(`SELECT id, mmr FROM ${table} WHERE id IN ($1, $2) ORDER BY id FOR UPDATE`, [m.a_id, m.b_id]);
  const a = rows.find((r) => r.id === m.a_id), b = rows.find((r) => r.id === m.b_id);
  if (!a || !b) throw bad('A player in this match no longer exists.');
  const [da, db] = mmrDeltas(a.mmr, b.mmr, winner);
  const upd = `UPDATE ${table} SET mmr = mmr + $2, wins = wins + $3, losses = losses + $4 WHERE id = $1`;
  await c.query(upd, [a.id, da, winner === 'a' ? 1 : 0, winner === 'a' ? 0 : 1]);
  await c.query(upd, [b.id, db, winner === 'b' ? 1 : 0, winner === 'b' ? 0 : 1]);
  await c.query(
    `UPDATE matches SET status = 'confirmed', winner = $2, confirmed_by = $3, a_mmr_before = $4, b_mmr_before = $5,
            a_delta = $6, b_delta = $7, resolved_at = now() WHERE id = $1`,
    [m.id, winner, byUserId, a.mmr, b.mmr, da, db]);
  await c.query(
    `UPDATE bets SET status = CASE WHEN side = $2 THEN 'won' ELSE 'lost' END,
                     payout = CASE WHEN side = $2 THEN floor(amount * multiplier)::int ELSE 0 END
      WHERE match_id = $1 AND status = 'open'`, [m.id, winner]);
  await c.query(
    `UPDATE event_players ep SET chips = ep.chips + b.payout
       FROM bets b WHERE b.match_id = $1 AND b.status = 'won' AND ep.event_id = b.event_id AND ep.user_id = b.user_id`, [m.id]);
  await hillAfterResult(c, m, winner);
  if (m.kind === 'solo') clearSessionCache(); // cached users carry MMR
}

const entrantName = async (c, kind, id) =>
  (await c.query(kind === 'solo' ? 'SELECT username AS name FROM users WHERE id = $1' : 'SELECT name FROM teams WHERE id = $1', [id])).rows[0]?.name || 'They';

/**
 * King of the hill. After a result on a winner-stays-on game, the winner earns a Crown Coin, and:
 *  - the king wins: their run grows; at the event's run length they earn a crown
 *    (extra Crown Coins) and step off so the hill opens up
 *  - the challenger wins, or nobody held the hill: the winner is the new king on 1
 * A late result that does not involve the current king leaves the hill alone.
 */
async function hillAfterResult(c, m, winner) {
  const game = (await c.query('SELECT king_mode FROM games WHERE id = $1', [m.game_id])).rows[0];
  if (!game?.king_mode) return;
  const ev = (await c.query('SELECT king_streak FROM events WHERE id = $1', [m.event_id])).rows[0];
  const hill = (await c.query('SELECT kind, king_id, streak FROM hills WHERE event_id = $1 AND game_id = $2 FOR UPDATE', [m.event_id, m.game_id])).rows[0];
  const winId = winner === 'a' ? m.a_id : m.b_id, loseId = winner === 'a' ? m.b_id : m.a_id;
  const holds = (id) => hill && hill.kind === m.kind && hill.king_id === id;
  let coins = COINS_PER_HILL_WIN, crown = false;
  if (holds(winId)) {
    if (hill.streak + 1 < ev.king_streak) {
      await c.query('UPDATE hills SET streak = streak + 1 WHERE event_id = $1 AND game_id = $2', [m.event_id, m.game_id]);
    } else {
      await c.query('DELETE FROM hills WHERE event_id = $1 AND game_id = $2', [m.event_id, m.game_id]);
      coins += COINS_FOR_CROWN;
      crown = true;
    }
  } else if (!hill || holds(loseId)) {
    await c.query(
      `INSERT INTO hills (event_id, game_id, kind, king_id, streak) VALUES ($1, $2, $3, $4, 1)
       ON CONFLICT (event_id, game_id) DO UPDATE SET kind = EXCLUDED.kind, king_id = EXCLUDED.king_id, streak = 1`,
      [m.event_id, m.game_id, m.kind, winId]);
    await c.query('DELETE FROM hill_line WHERE event_id = $1 AND game_id = $2 AND kind = $3 AND entrant_id = $4', [m.event_id, m.game_id, m.kind, winId]);
  }
  await c.query('UPDATE matches SET coins = $2, crown = $3 WHERE id = $1', [m.id, coins, crown]);
}

/** Winner-stays-on rules for starting a game. Throws if this pairing is not allowed right now. */
async function checkHill(c, eventId, gameId, kind, aId, bId) {
  const playing = await c.query(`SELECT 1 FROM matches WHERE event_id = $1 AND game_id = $2 AND status IN ('open','reported') LIMIT 1`, [eventId, gameId]);
  if (playing.rowCount) throw bad('A game is already in play here, and the winner stays on. Get in line to play them.', 409);
  const hill = (await c.query('SELECT kind, king_id FROM hills WHERE event_id = $1 AND game_id = $2', [eventId, gameId])).rows[0];
  const front = (await c.query('SELECT kind, entrant_id FROM hill_line WHERE event_id = $1 AND game_id = $2 ORDER BY joined_at, entrant_id LIMIT 1', [eventId, gameId])).rows[0];
  const isFront = (id) => front && front.kind === kind && front.entrant_id === id;
  if (hill) {
    if (hill.kind !== kind) throw bad(hill.kind === 'team' ? 'A team holds this hill right now, so it is team games only.' : 'This hill is one against one right now.', 409);
    if (hill.king_id !== aId && hill.king_id !== bId) {
      throw bad(`Winner stays on here. ${await entrantName(c, kind, hill.king_id)} holds the hill, so challenge them or get in line.`, 409);
    }
    const challenger = hill.king_id === aId ? bId : aId;
    if (front && !isFront(challenger)) throw bad(`${await entrantName(c, front.kind, front.entrant_id)} is next in line for this game.`, 409);
  } else if (front && !isFront(aId) && !isFront(bId)) {
    throw bad(`${await entrantName(c, front.kind, front.entrant_id)} is first in line for this game.`, 409);
  }
}

/** Call a match off and hand every bet back. */
async function cancelMatch(c, m) {
  await c.query(
    `UPDATE event_players ep SET chips = ep.chips + b.amount
       FROM bets b WHERE b.match_id = $1 AND b.status = 'open' AND ep.event_id = b.event_id AND ep.user_id = b.user_id`, [m.id]);
  await c.query(`UPDATE bets SET status = 'refunded', payout = amount WHERE match_id = $1 AND status = 'open'`, [m.id]);
  await c.query(`UPDATE matches SET status = 'cancelled', resolved_at = now() WHERE id = $1`, [m.id]);
}

// ---------- accounts ----------

api.post('/register', rateLimit(300, 5 * 60_000), async (req, res) => {
  const username = text(req.body.username, 'Username', 3, 20);
  if (!/^[\p{L}\p{N} _.-]+$/u.test(username)) throw bad('Usernames can use letters, numbers, spaces, dots, dashes and underscores.');
  const password = String(req.body.password ?? '');
  if (password.length < 6 || password.length > 100) throw bad('Password must be at least 6 characters.');
  const hash = await hashPassword(password);
  const lower = username.toLowerCase();
  let user;
  try {
    user = await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(8, 0)');
      // Without a host code or a list of admin usernames (a fresh install), the first account is the host.
      const first = !hostCode() && !adminNames().length && (await c.query('SELECT 1 FROM users LIMIT 1')).rowCount === 0;
      const isHost = first || adminNames().includes(lower);
      const { rows } = await c.query(
        `INSERT INTO users (username, username_lower, password_hash, is_host) VALUES ($1, $2, $3, $4)
         RETURNING id, username, is_host, mmr, wins, losses`, [username, lower, hash, isHost]);
      return rows[0];
    });
  } catch (err) {
    if (err.code === '23505') throw bad('That username is taken. Try another.', 409);
    throw err;
  }
  await startSession(res, user.id);
  res.json({ user: publicUser(user) });
});

api.post('/login', rateLimit(10, 60_000, (req) => String(req.body?.username ?? '').toLowerCase().trim()), async (req, res) => {
  const lower = String(req.body.username ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const { rows } = await q('SELECT * FROM users WHERE username_lower = $1', [lower]);
  const user = rows[0];
  if (!user || !(await verifyPassword(String(req.body.password ?? ''), user.password_hash))) {
    throw bad('Wrong username or password.', 401);
  }
  if (!user.is_host && adminNames().includes(lower)) {
    await q('UPDATE users SET is_host = true WHERE id = $1', [user.id]);
    user.is_host = true;
  }
  await startSession(res, user.id);
  res.json({ user: publicUser(user) });
});

api.post('/logout', async (req, res) => { await endSession(req, res); res.json({ ok: true }); });

api.get('/me', async (req, res) => {
  if (!req.user) return res.json({ user: null, teams: [], hostCodeOn: !!hostCode() });
  const [u, teams] = await Promise.all([
    q('SELECT id, username, is_host, mmr, wins, losses FROM users WHERE id = $1', [req.user.id]),
    q(`SELECT t.id, t.name, t.join_code, t.mmr, t.wins, t.losses,
              (SELECT json_agg(json_build_object('id', u.id, 'name', u.username) ORDER BY u.username_lower)
                 FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = t.id) AS members
         FROM teams t JOIN team_members tm ON tm.team_id = t.id WHERE tm.user_id = $1 ORDER BY t.name_lower`, [req.user.id]),
  ]);
  res.json({ hostCodeOn: !!hostCode(), user: publicUser(u.rows[0]), teams: teams.rows.map((t) => ({ id: t.id, name: t.name, code: t.join_code, mmr: t.mmr, wins: t.wins, losses: t.losses, members: t.members })) });
});

api.post('/me/password', requireUser, async (req, res) => {
  const next = String(req.body.next ?? '');
  if (next.length < 6 || next.length > 100) throw bad('New password must be at least 6 characters.');
  const { rows } = await q('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!(await verifyPassword(String(req.body.current ?? ''), rows[0].password_hash))) throw bad('Current password is wrong.', 401);
  await q('UPDATE users SET password_hash = $2 WHERE id = $1', [req.user.id, await hashPassword(next)]);
  await endOtherSessions(req.user.id);
  await startSession(res, req.user.id);
  res.json({ ok: true });
});

/** Become a host by entering the host code that the owner set on the server (HOST_CODE). */
api.post('/me/host-code', requireUser, rateLimit(5, 60_000, (req) => req.user.id), async (req, res) => {
  const want = Buffer.from(hostCode()), got = Buffer.from(String(req.body.code ?? '').trim());
  if (!want.length) throw bad('Host codes are not set up on this site.');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw bad('That host code is not right.', 403);
  await q('UPDATE users SET is_host = true WHERE id = $1', [req.user.id]);
  clearSessionCache();
  res.json({ ok: true });
});

// ---------- teams ----------

api.post('/teams', requireUser, async (req, res) => {
  const name = text(req.body.name, 'Team name', 2, 24);
  const code = crypto.randomBytes(3).toString('hex').toUpperCase();
  try {
    await tx(async (c) => {
      const { rows } = await c.query('INSERT INTO teams (name, name_lower, join_code, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [name, name.toLowerCase(), code, req.user.id]);
      await c.query('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [rows[0].id, req.user.id]);
    });
  } catch (err) {
    if (err.code === '23505') throw bad('That team name is taken. Try another.', 409);
    throw err;
  }
  await touchOpenEvents();
  res.json({ ok: true });
});

api.post('/teams/join', requireUser, async (req, res) => {
  const code = String(req.body.code ?? '').trim().toUpperCase();
  const { rows } = await q('SELECT id, name FROM teams WHERE join_code = $1', [code]);
  if (!rows[0]) throw bad('No team has that code. Check it with your captain.', 404);
  const count = await q('SELECT count(*) AS n FROM team_members WHERE team_id = $1', [rows[0].id]);
  if (count.rows[0].n >= 8) throw bad('That team is full (8 players).');
  await q('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [rows[0].id, req.user.id]);
  await touchOpenEvents();
  res.json({ ok: true, name: rows[0].name });
});

api.post('/teams/:id/leave', requireUser, async (req, res) => {
  await q('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [int(req.params.id), req.user.id]);
  await touchOpenEvents();
  res.json({ ok: true });
});

// ---------- hub ----------

api.get('/hub', async (_req, res) => {
  const [events, players, teams, champs] = await Promise.all([
    q(`SELECT e.id, e.name, e.venue, e.starts_at, e.status, e.finished_at,
              (SELECT count(*) FROM event_players ep WHERE ep.event_id = e.id AND NOT ep.removed) AS players
         FROM events e
        WHERE e.status <> 'finished' OR e.finished_at > now() - interval '120 days'
        ORDER BY (e.status = 'live') DESC, e.starts_at NULLS LAST, e.id`),
    q('SELECT id, username AS name, mmr, wins, losses FROM users WHERE wins + losses > 0 ORDER BY mmr DESC, wins DESC LIMIT 25'),
    q('SELECT id, name, mmr, wins, losses FROM teams WHERE wins + losses > 0 ORDER BY mmr DESC, wins DESC LIMIT 25'),
    q(`SELECT DISTINCT ON (s.event_id, s.kind) s.event_id, s.kind, s.pts,
              CASE WHEN s.kind = 'solo' THEN (SELECT username FROM users WHERE id = s.entrant_id)
                   ELSE (SELECT name FROM teams WHERE id = s.entrant_id) END AS name
         FROM (SELECT event_id, kind, entrant_id, sum(points) AS pts, sum(wins) AS wins
                 FROM (SELECT event_id, kind, entrant_id, points, wins FROM round_results
                       UNION ALL SELECT event_id, kind, entrant_id, points, 0 FROM event_bonuses) x
                GROUP BY 1, 2, 3) s
         JOIN events e ON e.id = s.event_id AND e.status = 'finished'
        WHERE s.pts > 0
        ORDER BY s.event_id, s.kind, s.pts DESC, s.wins DESC`),
  ]);
  const ev = (e) => ({
    id: e.id, name: e.name, venue: e.venue, startsAt: e.starts_at ? +e.starts_at : null, status: e.status, players: e.players,
    champs: Object.fromEntries(champs.rows.filter((c) => c.event_id === e.id).map((c) => [c.kind, { name: c.name, pts: c.pts }])),
  });
  res.json({
    live: events.rows.filter((e) => e.status === 'live').map(ev),
    upcoming: events.rows.filter((e) => e.status === 'scheduled').map(ev),
    past: events.rows.filter((e) => e.status === 'finished').sort((x, y) => y.finished_at - x.finished_at).slice(0, 12).map(ev),
    players: players.rows, teams: teams.rows,
  });
});

// ---------- games and QR codes ----------

api.get('/games', async (_req, res) => {
  const { rows } = await q('SELECT id, slug, name, mode, active, king_mode FROM games ORDER BY active DESC, name');
  res.json({ games: rows.map((g) => ({ id: g.id, slug: g.slug, name: g.name, mode: g.mode, active: g.active, king: g.king_mode })) });
});

/** A scanned game code lands here: which game is it, and which event is this player in? */
api.get('/games/:slug/scan', async (req, res) => {
  const g = await q('SELECT id, slug, name, mode, active FROM games WHERE slug = $1', [req.params.slug]);
  if (!g.rows[0]) throw bad('That game code is not recognised.', 404);
  const live = await q(
    `SELECT e.id, e.name, e.venue,
            EXISTS (SELECT 1 FROM event_players ep WHERE ep.event_id = e.id AND ep.user_id = $1 AND NOT ep.removed) AS joined
       FROM events e WHERE e.status = 'live' ORDER BY e.id`, [req.user?.id ?? 0]);
  res.json({ game: g.rows[0], events: live.rows });
});

const baseUrl = (req) => process.env.PUBLIC_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
const qrSvg = (url) => QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#12432F', light: '#FFFFFF' } });

api.get('/games/:slug/qr.svg', async (req, res) => {
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=300').send(await qrSvg(`${baseUrl(req)}/g/${encodeURIComponent(req.params.slug)}`));
});
api.get('/events/:id/qr.svg', async (req, res) => {
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=300').send(await qrSvg(`${baseUrl(req)}/e/${int(req.params.id)}`));
});

// ---------- live event ----------

api.get('/events/:id/state', async (req, res) => {
  const json = await currentJson(int(req.params.id));
  if (!json) throw bad('Event not found.', 404);
  res.type('application/json').set('Cache-Control', 'no-store').send(json);
});

api.get('/events/:id/stream', (req, res) => subscribe(int(req.params.id), req, res));

api.post('/events/:id/join', requireUser, async (req, res) => {
  const id = int(req.params.id);
  const { rows } = await q('SELECT status, starting_chips FROM events WHERE id = $1', [id]);
  if (!rows[0]) throw bad('Event not found.', 404);
  if (rows[0].status === 'finished') throw bad('This event has finished.');
  const prior = await q('SELECT removed FROM event_players WHERE event_id = $1 AND user_id = $2', [id, req.user.id]);
  if (prior.rows[0]?.removed) throw bad('A host removed you from this event. Ask them to let you back in.', 403);
  await q('INSERT INTO event_players (event_id, user_id, chips) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, req.user.id, rows[0].starting_chips]);
  touch(id);
  res.json({ ok: true });
});

/** Start a match. The starter is always side A. */
api.post('/events/:id/matches', requireUser, async (req, res) => {
  const eventId = int(req.params.id);
  const gameId = int(req.body.gameId, 'game');
  const kind = req.body.kind === 'team' ? 'team' : 'solo';
  const opponentId = int(req.body.opponentId, 'opponent');
  const me = req.user.id;

  const match = await tx(async (c) => {
    await lockEvent(c, eventId);
    const ev = (await c.query('SELECT status, bet_window_seconds FROM events WHERE id = $1', [eventId])).rows[0];
    if (!ev) throw bad('Event not found.', 404);
    if (ev.status !== 'live') throw bad('This event is not running right now.');
    const round = (await c.query(`SELECT id, ends_at FROM rounds WHERE event_id = $1 AND status = 'active' ORDER BY number DESC LIMIT 1`, [eventId])).rows[0];
    if (!round) throw bad('No round is running. Wait for the host to start the next one.');
    if (round.ends_at <= new Date()) throw bad('Time is up for this round. Finish the games already in play.');
    const game = (await c.query('SELECT id, mode, king_mode FROM games WHERE id = $1 AND active', [gameId])).rows[0];
    if (!game) throw bad('That game is not available.');
    if (game.mode !== 'either' && game.mode !== kind) throw bad(game.mode === 'team' ? 'That game is teams only.' : 'That game is one against one only.');

    const joined = async (uid) => (await c.query('SELECT 1 FROM event_players WHERE event_id = $1 AND user_id = $2 AND NOT removed', [eventId, uid])).rowCount > 0;
    if (!(await joined(me))) throw bad('Join the event first.');

    let aId, bId;
    if (kind === 'solo') {
      if (opponentId === me) throw bad('Pick someone else to play.');
      if (!(await joined(opponentId))) throw bad('That player has not joined this event.');
      aId = me; bId = opponentId;
    } else {
      aId = int(req.body.teamId, 'team');
      bId = opponentId;
      if (aId === bId) throw bad('Pick a different team to play.');
      const mine = await c.query('SELECT team_id FROM team_members WHERE user_id = $1 AND team_id IN ($2, $3)', [me, aId, bId]);
      if (!mine.rows.some((r) => r.team_id === aId)) throw bad('You are not on that team.');
      if (mine.rows.some((r) => r.team_id === bId)) throw bad('You are on both of those teams.');
      const there = await c.query(
        `SELECT 1 FROM team_members tm JOIN event_players ep ON ep.user_id = tm.user_id AND ep.event_id = $1 AND NOT ep.removed
          WHERE tm.team_id = $2 LIMIT 1`, [eventId, bId]);
      if (!there.rowCount) throw bad('Nobody from that team has joined this event.');
    }
    const busy = await c.query(
      `SELECT a_id, b_id FROM matches WHERE event_id = $1 AND kind = $2 AND status IN ('open','reported')
          AND (a_id IN ($3, $4) OR b_id IN ($3, $4)) LIMIT 1`, [eventId, kind, aId, bId]);
    if (busy.rowCount) {
      const mineBusy = busy.rows[0].a_id === aId || busy.rows[0].b_id === aId;
      throw bad(mineBusy ? 'Finish the game you already have going first.' : 'They are already in a game. Try again when they finish.', 409);
    }
    if (game.king_mode) {
      await checkHill(c, eventId, gameId, kind, aId, bId);
      await c.query('DELETE FROM hill_line WHERE event_id = $1 AND game_id = $2 AND kind = $3 AND entrant_id IN ($4, $5)', [eventId, gameId, kind, aId, bId]);
    }
    const { rows } = await c.query(
      `INSERT INTO matches (event_id, round_id, game_id, kind, a_id, b_id, started_by, bets_close_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8)) RETURNING id`,
      [eventId, round.id, gameId, kind, aId, bId, me, ev.bet_window_seconds]);
    return rows[0];
  });
  touch(eventId);
  res.json({ ok: true, matchId: match.id });
});

/** Say who won. If you report your own loss it counts right away; a claimed win waits for the other side. */
api.post('/matches/:id/report', requireUser, async (req, res) => {
  const winner = req.body.winner === 'a' ? 'a' : req.body.winner === 'b' ? 'b' : null;
  if (!winner) throw bad('Say who won.');
  const out = await tx(async (c) => {
    const m = await lockedMatch(c, int(req.params.id));
    if (m.status !== 'open') throw bad('A result is already in for this game.', 409);
    const side = await sideOf(c, m, req.user.id);
    if (!side) throw bad('Only the players in this game can report it.', 403);
    if (winner !== side) {
      await c.query(`UPDATE matches SET reported_by = $2, reported_side = $3, reported_at = now() WHERE id = $1`, [m.id, req.user.id, side]);
      await settle(c, m, winner, req.user.id);
      return { eventId: m.event_id, status: 'confirmed' };
    }
    await c.query(`UPDATE matches SET status = 'reported', winner = $2, reported_by = $3, reported_side = $4, reported_at = now() WHERE id = $1`, [m.id, winner, req.user.id, side]);
    return { eventId: m.event_id, status: 'reported' };
  });
  touch(out.eventId);
  res.json({ ok: true, status: out.status });
});

api.post('/matches/:id/confirm', requireUser, async (req, res) => {
  const eventId = await tx(async (c) => {
    const m = await lockedMatch(c, int(req.params.id));
    if (m.status !== 'reported') throw bad('There is nothing to confirm on this game.', 409);
    const side = await sideOf(c, m, req.user.id);
    if (!side) throw bad('Only the players in this game can confirm it.', 403);
    if (side === m.reported_side) throw bad('The other side has to confirm this one.', 403);
    await settle(c, m, m.winner, req.user.id);
    return m.event_id;
  });
  touch(eventId);
  res.json({ ok: true });
});

api.post('/matches/:id/dispute', requireUser, async (req, res) => {
  const eventId = await tx(async (c) => {
    const m = await lockedMatch(c, int(req.params.id));
    if (m.status !== 'reported') throw bad('There is nothing to dispute on this game.', 409);
    const side = await sideOf(c, m, req.user.id);
    if (!side || side === m.reported_side) throw bad('Only the other side can dispute this result.', 403);
    await c.query(`UPDATE matches SET status = 'disputed' WHERE id = $1`, [m.id]);
    return m.event_id;
  });
  touch(eventId);
  res.json({ ok: true });
});

api.post('/matches/:id/cancel', requireUser, async (req, res) => {
  const eventId = await tx(async (c) => {
    const m = await lockedMatch(c, int(req.params.id));
    if (m.status !== 'open') throw bad('This game already has a result. Ask a host to sort it out.', 409);
    if (!req.user.is_host && !(await sideOf(c, m, req.user.id))) throw bad('Only the players in this game can call it off.', 403);
    await cancelMatch(c, m);
    return m.event_id;
  });
  touch(eventId);
  res.json({ ok: true });
});

api.post('/matches/:id/bet', requireUser, async (req, res) => {
  const side = req.body.side === 'a' ? 'a' : req.body.side === 'b' ? 'b' : null;
  const amount = int(req.body.amount, 'amount');
  if (!side || amount < 1) throw bad('Pick a side and an amount.');
  const eventId = await tx(async (c) => {
    const m = await lockedMatch(c, int(req.params.id));
    if (m.status !== 'open' || m.bets_close_at <= new Date()) throw bad('Betting has closed on this game.', 409);
    if (await sideOf(c, m, req.user.id)) throw bad('You cannot bet on a game you are playing in.', 403);
    const table = m.kind === 'solo' ? 'users' : 'teams';
    const { rows } = await c.query(`SELECT id, mmr FROM ${table} WHERE id IN ($1, $2)`, [m.a_id, m.b_id]);
    const a = rows.find((r) => r.id === m.a_id).mmr, b = rows.find((r) => r.id === m.b_id).mmr;
    const mult = side === 'a' ? payoutMultiplier(a, b) : payoutMultiplier(b, a);
    const paid = await c.query(
      `UPDATE event_players SET chips = chips - $3 WHERE event_id = $1 AND user_id = $2 AND NOT removed AND chips >= $3`,
      [m.event_id, req.user.id, amount]);
    if (!paid.rowCount) throw bad('You do not have that many chips.');
    try {
      await c.query('INSERT INTO bets (match_id, event_id, user_id, side, amount, multiplier) VALUES ($1, $2, $3, $4, $5, $6)', [m.id, m.event_id, req.user.id, side, amount, mult]);
    } catch (err) {
      if (err.code === '23505') throw bad('You already have a bet on this game.', 409);
      throw err;
    }
    return m.event_id;
  });
  touch(eventId);
  res.json({ ok: true });
});

// ----- king of the hill: the line, and stepping down -----

/** Work out who is acting at a hill: the player themselves, or one of their teams. */
async function hillEntrant(c, req, eventId) {
  const kind = req.body.kind === 'team' ? 'team' : 'solo';
  const joined = await c.query('SELECT 1 FROM event_players WHERE event_id = $1 AND user_id = $2 AND NOT removed', [eventId, req.user.id]);
  if (!joined.rowCount) throw bad('Join the event first.');
  if (kind === 'solo') return { kind, id: req.user.id };
  const id = int(req.body.teamId, 'team');
  const mine = await c.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [id, req.user.id]);
  if (!mine.rowCount) throw bad('You are not on that team.');
  return { kind, id };
}

api.post('/events/:id/hills/:gameId/line', requireUser, async (req, res) => {
  const eventId = int(req.params.id), gameId = int(req.params.gameId, 'game');
  await tx(async (c) => {
    await lockEvent(c, eventId);
    const ev = (await c.query('SELECT status FROM events WHERE id = $1', [eventId])).rows[0];
    if (ev?.status !== 'live') throw bad('This event is not running right now.');
    const game = (await c.query('SELECT mode, king_mode FROM games WHERE id = $1 AND active', [gameId])).rows[0];
    if (!game?.king_mode) throw bad('That game does not have a line.');
    const me = await hillEntrant(c, req, eventId);
    if (game.mode !== 'either' && game.mode !== me.kind) throw bad(game.mode === 'team' ? 'That game is teams only.' : 'That game is one against one only.');
    const hill = (await c.query('SELECT kind, king_id FROM hills WHERE event_id = $1 AND game_id = $2', [eventId, gameId])).rows[0];
    const front = (await c.query('SELECT kind FROM hill_line WHERE event_id = $1 AND game_id = $2 ORDER BY joined_at LIMIT 1', [eventId, gameId])).rows[0];
    const lineKind = hill?.kind ?? front?.kind;
    if (lineKind && lineKind !== me.kind) throw bad(lineKind === 'team' ? 'This hill is team games right now.' : 'This hill is one against one right now.', 409);
    if (hill && hill.king_id === me.id) throw bad('You hold the hill. The line is for challengers.', 409);
    await c.query('INSERT INTO hill_line (event_id, game_id, kind, entrant_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [eventId, gameId, me.kind, me.id]);
  });
  touch(eventId);
  res.json({ ok: true });
});

api.post('/events/:id/hills/:gameId/leave', requireUser, async (req, res) => {
  const eventId = int(req.params.id), gameId = int(req.params.gameId, 'game');
  await tx(async (c) => {
    const me = await hillEntrant(c, req, eventId);
    await c.query('DELETE FROM hill_line WHERE event_id = $1 AND game_id = $2 AND kind = $3 AND entrant_id = $4', [eventId, gameId, me.kind, me.id]);
  });
  touch(eventId);
  res.json({ ok: true });
});

/** The king retires early: the hill opens up, with no crown. */
api.post('/events/:id/hills/:gameId/step-down', requireUser, async (req, res) => {
  const eventId = int(req.params.id), gameId = int(req.params.gameId, 'game');
  await tx(async (c) => {
    await lockEvent(c, eventId);
    const hill = (await c.query('SELECT kind, king_id FROM hills WHERE event_id = $1 AND game_id = $2', [eventId, gameId])).rows[0];
    if (!hill) throw bad('Nobody holds that hill.', 409);
    const mine = hill.kind === 'solo' ? hill.king_id === req.user.id
      : (await c.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [hill.king_id, req.user.id])).rowCount > 0;
    if (!mine && !req.user.is_host) throw bad('Only the king can step down.', 403);
    const playing = await c.query(`SELECT 1 FROM matches WHERE event_id = $1 AND game_id = $2 AND status IN ('open','reported') LIMIT 1`, [eventId, gameId]);
    if (playing.rowCount) throw bad('Finish the game in play first.', 409);
    await c.query('DELETE FROM hills WHERE event_id = $1 AND game_id = $2', [eventId, gameId]);
  });
  touch(eventId);
  res.json({ ok: true });
});

api.get('/events/:id/my-bets', requireUser, async (req, res) => {
  const { rows } = await q(
    `SELECT b.id, b.side, b.amount, b.multiplier, b.status, b.payout, m.kind, m.a_id, m.b_id, g.name AS game
       FROM bets b JOIN matches m ON m.id = b.match_id JOIN games g ON g.id = m.game_id
      WHERE b.event_id = $1 AND b.user_id = $2 ORDER BY b.created_at DESC LIMIT 100`, [int(req.params.id), req.user.id]);
  res.json({ bets: rows });
});

// ---------- host ----------

const host = Router();
api.use('/host', requireHost, host);

host.get('/events', async (_req, res) => {
  const { rows } = await q(
    `SELECT e.id, e.name, e.venue, e.starts_at, e.status, e.round_minutes, e.starting_chips, e.bet_window_seconds,
            (SELECT count(*) FROM event_players ep WHERE ep.event_id = e.id AND NOT ep.removed) AS players
       FROM events e ORDER BY (e.status = 'live') DESC, (e.status = 'scheduled') DESC, e.starts_at DESC NULLS LAST, e.id DESC LIMIT 60`);
  res.json({ events: rows.map((e) => ({ id: e.id, name: e.name, venue: e.venue, startsAt: e.starts_at ? +e.starts_at : null, status: e.status, roundMinutes: e.round_minutes, startingChips: e.starting_chips, betWindow: e.bet_window_seconds, players: e.players })) });
});

function eventFields(body) {
  const startsAt = body.startsAt ? new Date(body.startsAt) : null;
  if (startsAt && Number.isNaN(+startsAt)) throw bad('That start time does not look right.');
  const num = (v, name, lo, hi, dflt) => {
    if (v === undefined || v === null || v === '') return dflt;
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${name} must be between ${lo} and ${hi}.`);
    return n;
  };
  return {
    name: text(body.name, 'Event name', 2, 60),
    venue: String(body.venue ?? '').trim().slice(0, 60),
    startsAt,
    roundMinutes: num(body.roundMinutes, 'Round length', 1, 120, 15),
    startingChips: num(body.startingChips, 'Starting chips', 0, 100000, 100),
    betWindow: num(body.betWindow, 'Betting window', 0, 3600, 60),
    kingStreak: num(body.kingStreak, 'Wins in a row for a crown', 2, 10, 3),
  };
}

host.post('/events', async (req, res) => {
  const f = eventFields(req.body);
  const { rows } = await q(
    `INSERT INTO events (name, venue, starts_at, round_minutes, starting_chips, bet_window_seconds, king_streak, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [f.name, f.venue, f.startsAt, f.roundMinutes, f.startingChips, f.betWindow, f.kingStreak, req.user.id]);
  res.json({ ok: true, id: rows[0].id });
});

host.post('/events/:id/edit', async (req, res) => {
  const id = int(req.params.id);
  const f = eventFields(req.body);
  await q(`UPDATE events SET name = $2, venue = $3, starts_at = $4, round_minutes = $5, starting_chips = $6, bet_window_seconds = $7, king_streak = $8 WHERE id = $1`,
    [id, f.name, f.venue, f.startsAt, f.roundMinutes, f.startingChips, f.betWindow, f.kingStreak]);
  touch(id);
  res.json({ ok: true });
});

host.post('/events/:id/start', async (req, res) => {
  const id = int(req.params.id);
  const r = await q(`UPDATE events SET status = 'live' WHERE id = $1 AND status = 'scheduled'`, [id]);
  if (!r.rowCount) throw bad('This event has already started or finished.', 409);
  touch(id);
  res.json({ ok: true });
});

host.post('/events/:id/finish', async (req, res) => {
  const id = int(req.params.id);
  await tx(async (c) => {
    await lockEvent(c, id);
    const active = await c.query(`SELECT 1 FROM rounds WHERE event_id = $1 AND status = 'active'`, [id]);
    if (active.rowCount) throw bad('Score the round in progress before ending the event.', 409);
    const r = await c.query(`UPDATE events SET status = 'finished', finished_at = now() WHERE id = $1 AND status = 'live' RETURNING starting_chips`, [id]);
    if (!r.rowCount) throw bad('This event is not running.', 409);
    const award = async (kind, reason, entries) => {
      for (const b of rankBonus(entries)) {
        await c.query('INSERT INTO event_bonuses (event_id, kind, entrant_id, reason, place, points) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', [id, kind, b.id, reason, b.place, b.points]);
      }
    };
    // Chip bonus: the top three chip holders who finished ahead of where they started get 3, 2 and 1 ranking points.
    const ahead = await c.query('SELECT user_id AS id, chips AS score FROM event_players WHERE event_id = $1 AND NOT removed AND chips > $2', [id, r.rows[0].starting_chips]);
    await award('solo', 'chips', ahead.rows);
    // Crown Coin bonus: the same 3, 2 and 1 for the top three coin holders, for players and for teams.
    const coins = await c.query(
      `SELECT kind, CASE WHEN winner = 'a' THEN a_id ELSE b_id END AS id, sum(coins) AS score
         FROM matches WHERE event_id = $1 AND status = 'confirmed' AND coins > 0 GROUP BY 1, 2`, [id]);
    for (const kind of ['solo', 'team']) await award(kind, 'coins', coins.rows.filter((x) => x.kind === kind));
    await c.query('DELETE FROM hills WHERE event_id = $1', [id]);
    await c.query('DELETE FROM hill_line WHERE event_id = $1', [id]);
  });
  touch(id);
  res.json({ ok: true });
});

host.post('/events/:id/delete', async (req, res) => {
  const id = int(req.params.id);
  const r = await q(`DELETE FROM events WHERE id = $1 AND status = 'scheduled'`, [id]);
  if (!r.rowCount) throw bad('Only events that have not started can be deleted.', 409);
  res.json({ ok: true });
});

host.post('/events/:id/rounds', async (req, res) => {
  const id = int(req.params.id);
  await tx(async (c) => {
    await lockEvent(c, id);
    const ev = (await c.query('SELECT status, round_minutes FROM events WHERE id = $1', [id])).rows[0];
    if (!ev) throw bad('Event not found.', 404);
    if (ev.status !== 'live') throw bad('Start the event before starting a round.', 409);
    const last = (await c.query('SELECT number, status FROM rounds WHERE event_id = $1 ORDER BY number DESC LIMIT 1', [id])).rows[0];
    if (last?.status === 'active') throw bad('Score the current round before starting the next one.', 409);
    await c.query(`INSERT INTO rounds (event_id, number, ends_at) VALUES ($1, $2, now() + make_interval(mins => $3))`, [id, (last?.number || 0) + 1, ev.round_minutes]);
  });
  touch(id);
  res.json({ ok: true });
});

/** Stop the clock now: no new games, but games in play can still be reported. */
host.post('/rounds/:id/stop-clock', async (req, res) => {
  const { rows } = await q(`UPDATE rounds SET ends_at = least(ends_at, now()) WHERE id = $1 AND status = 'active' RETURNING event_id`, [int(req.params.id)]);
  if (!rows[0]) throw bad('That round is not running.', 409);
  touch(rows[0].event_id);
  res.json({ ok: true });
});

host.post('/rounds/:id/add-time', async (req, res) => {
  const mins = int(req.body.minutes ?? 1, 'minutes');
  if (mins < 1 || mins > 30) throw bad('Add between 1 and 30 minutes.');
  const { rows } = await q(`UPDATE rounds SET ends_at = greatest(ends_at, now()) + make_interval(mins => $2) WHERE id = $1 AND status = 'active' RETURNING event_id`, [int(req.params.id), mins]);
  if (!rows[0]) throw bad('That round is not running.', 409);
  touch(rows[0].event_id);
  res.json({ ok: true });
});

/**
 * Score a round. Games still waiting are settled first: a reported result the other side never
 * answered stands as reported; games with no result, or in dispute, are called off and bets returned.
 */
host.post('/rounds/:id/score', async (req, res) => {
  const roundId = int(req.params.id);
  const pre = await q('SELECT event_id FROM rounds WHERE id = $1', [roundId]);
  if (!pre.rows[0]) throw bad('Round not found.', 404);
  const eventId = pre.rows[0].event_id;
  await tx(async (c) => {
    await lockEvent(c, eventId);
    const round = (await c.query('SELECT status FROM rounds WHERE id = $1', [roundId])).rows[0];
    if (round.status !== 'active') throw bad('That round is already scored.', 409);
    const pending = (await c.query(`SELECT * FROM matches WHERE round_id = $1 AND status IN ('open','reported','disputed') ORDER BY id`, [roundId])).rows;
    if (pending.length && !req.body.force) throw bad(`${pending.length} game${pending.length === 1 ? ' is' : 's are'} still waiting on a result.`, 409);
    for (const m of pending) {
      if (m.status === 'reported') await settle(c, m, m.winner, req.user.id);
      else await cancelMatch(c, m);
    }
    const done = (await c.query(`SELECT kind, a_id, b_id, winner FROM matches WHERE round_id = $1 AND status = 'confirmed'`, [roundId])).rows;
    for (const kind of ['solo', 'team']) {
      const tally = new Map();
      const bump = (id, won) => { const t = tally.get(id) || { id, wins: 0, losses: 0 }; won ? t.wins++ : t.losses++; tally.set(id, t); };
      for (const m of done) if (m.kind === kind) { bump(m.a_id, m.winner === 'a'); bump(m.b_id, m.winner === 'b'); }
      for (const r of rankRound([...tally.values()])) {
        await c.query('INSERT INTO round_results (round_id, event_id, kind, entrant_id, wins, losses, place, points) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [roundId, eventId, kind, r.id, r.wins, r.losses, r.place, r.points]);
      }
    }
    await c.query(`UPDATE rounds SET status = 'final', finalized_at = now(), ends_at = least(ends_at, now()) WHERE id = $1`, [roundId]);
    // Every hill starts fresh next round.
    await c.query('DELETE FROM hills WHERE event_id = $1', [eventId]);
    await c.query('DELETE FROM hill_line WHERE event_id = $1', [eventId]);
  });
  touch(eventId);
  res.json({ ok: true });
});

/** Settle any unfinished game: pick the winner, or call it off. */
host.post('/matches/:id/resolve', async (req, res) => {
  const outcome = req.body.outcome;
  if (!['a', 'b', 'cancel'].includes(outcome)) throw bad('Pick a winner or call the game off.');
  const eventId = await tx(async (c) => {
    const m = await lockedMatch(c, int(req.params.id));
    if (!['open', 'reported', 'disputed'].includes(m.status)) throw bad('This game is already settled.', 409);
    if (outcome === 'cancel') await cancelMatch(c, m);
    else await settle(c, m, outcome, req.user.id);
    return m.event_id;
  });
  touch(eventId);
  res.json({ ok: true });
});

/** Clear a hill and its line (for when a king wanders off). */
host.post('/events/:id/hills/:gameId/clear', async (req, res) => {
  const id = int(req.params.id), gameId = int(req.params.gameId, 'game');
  await q('DELETE FROM hills WHERE event_id = $1 AND game_id = $2', [id, gameId]);
  await q('DELETE FROM hill_line WHERE event_id = $1 AND game_id = $2', [id, gameId]);
  touch(id);
  res.json({ ok: true });
});

host.post('/events/:id/players/:uid/remove', async (req, res) => {
  const id = int(req.params.id), uid = int(req.params.uid);
  await q('UPDATE event_players SET removed = $3 WHERE event_id = $1 AND user_id = $2', [id, uid, req.body.removed !== false]);
  touch(id);
  res.json({ ok: true });
});

host.post('/games', async (req, res) => {
  const name = text(req.body.name, 'Game name', 2, 40);
  const mode = ['solo', 'team', 'either'].includes(req.body.mode) ? req.body.mode : 'either';
  let slug = slugify(name);
  for (let i = 2; (await q('SELECT 1 FROM games WHERE slug = $1', [slug])).rowCount; i++) slug = `${slugify(name)}-${i}`;
  await q('INSERT INTO games (slug, name, mode, king_mode) VALUES ($1, $2, $3, $4)', [slug, name, mode, req.body.king === true]);
  await touchOpenEvents();
  res.json({ ok: true });
});

// The slug never changes after a game is created, so printed QR codes keep working.
host.post('/games/:id/edit', async (req, res) => {
  const name = text(req.body.name, 'Game name', 2, 40);
  const mode = ['solo', 'team', 'either'].includes(req.body.mode) ? req.body.mode : 'either';
  const id = int(req.params.id);
  await q('UPDATE games SET name = $2, mode = $3, active = $4, king_mode = $5 WHERE id = $1', [id, name, mode, req.body.active !== false, req.body.king === true]);
  if (req.body.king !== true) { // turning winner-stays-on off clears any hill and line for it
    await q('DELETE FROM hills WHERE game_id = $1', [id]);
    await q('DELETE FROM hill_line WHERE game_id = $1', [id]);
  }
  await touchOpenEvents();
  res.json({ ok: true });
});

host.get('/people', async (req, res) => {
  const term = `%${String(req.query.q ?? '').toLowerCase().trim().replace(/[%_]/g, '')}%`;
  const { rows } = await q(
    `SELECT id, username, is_host, mmr, wins, losses FROM users WHERE username_lower LIKE $1 ORDER BY is_host DESC, username_lower LIMIT 50`, [term]);
  res.json({ people: rows.map(publicUser) });
});

host.post('/people/:id/host', async (req, res) => {
  const id = int(req.params.id);
  if (id === req.user.id && req.body.isHost === false) throw bad('You cannot remove your own host access.');
  await q('UPDATE users SET is_host = $2 WHERE id = $1', [id, req.body.isHost !== false]);
  clearSessionCache();
  res.json({ ok: true });
});

/** For a player who forgot their password: gives the host a one-time password to pass on. */
host.post('/people/:id/reset-password', async (req, res) => {
  const id = int(req.params.id);
  const temp = crypto.randomBytes(4).toString('hex');
  const r = await q('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await hashPassword(temp)]);
  if (!r.rowCount) throw bad('Player not found.', 404);
  await endOtherSessions(id);
  res.json({ ok: true, tempPassword: temp });
});
