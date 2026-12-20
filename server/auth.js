import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { q } from './db.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'cg_session';
const SESSION_DAYS = 30;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = (msg, status = 400) => new HttpError(status, msg);

// scrypt runs off the main thread, so a rush of sign-ups never stalls live scoring.
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
export async function verifyPassword(password, stored) {
  const [scheme, saltHex, keyHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(keyHex, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const cache = new Map(); // token hash -> { user, until }
export const clearSessionCache = () => cache.clear();

export async function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await q(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha(token), userId]);
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_DAYS * 864e5, path: '/',
  });
}
export async function endSession(req, res) {
  const token = readCookie(req);
  if (token) { await q('DELETE FROM sessions WHERE token_hash = $1', [sha(token)]); cache.delete(sha(token)); }
  res.clearCookie(COOKIE, { path: '/' });
}
export async function endOtherSessions(userId) {
  await q('DELETE FROM sessions WHERE user_id = $1', [userId]);
  clearSessionCache();
}

function readCookie(req) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** Attach req.user (or null). Cached for 20 seconds so most requests skip the database. */
export async function loadUser(req, _res, next) {
  req.user = null;
  const token = readCookie(req);
  if (!token) return next();
  const key = sha(token);
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) { req.user = hit.user; return next(); }
  const { rows } = await q(
    `SELECT u.id, u.username, u.is_host, u.mmr, u.wins, u.losses
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`, [key]);
  if (rows[0]) {
    req.user = rows[0];
    if (cache.size > 5000) cache.clear();
    cache.set(key, { user: rows[0], until: Date.now() + 20_000 });
  }
  next();
}
export function requireUser(req, _res, next) {
  if (!req.user) throw bad('Sign in first.', 401);
  next();
}
export function requireHost(req, _res, next) {
  if (!req.user) throw bad('Sign in first.', 401);
  if (!req.user.is_host) throw bad('Only hosts can do that.', 403);
  next();
}

// Small in-memory limiter for sign-in and sign-up attempts.
const hits = new Map();
// A whole bar shares one Wi-Fi address, so callers pass a key that is narrower than the IP when they can.
export function rateLimit(max, windowMs, keyOf = () => '') {
  return (req, _res, next) => {
    const key = `${req.ip}:${req.path}:${keyOf(req)}`;
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) throw bad('Too many tries. Wait a minute and try again.', 429);
    list.push(now);
    hits.set(key, list);
    if (hits.size > 10_000) hits.clear();
    next();
  };
}
