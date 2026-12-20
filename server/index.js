import express from 'express';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { migrate, pool } from './db.js';
import { loadUser } from './auth.js';
import { api } from './api.js';
import { liveStats } from './live.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  });
  next();
});

app.get('/healthz', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, ...liveStats() });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// Changes must be JSON sent by our own pages; that plus SameSite cookies blocks cross-site form posts.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && !req.is('application/json')) {
    return res.status(415).json({ error: 'Send JSON.' });
  }
  next();
}, express.json({ limit: '20kb' }), loadUser, api);

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

app.use(express.static(publicDir, {
  setHeaders(res, file) {
    res.set('Cache-Control', file.includes(`${path.sep}fonts${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
  },
}));

// Every other page address is handled by the app in the browser.
app.use((req, res, next) => {
  if (req.method !== 'GET' || !req.accepts('html')) return next();
  res.set('Cache-Control', 'no-cache').sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Send JSON.' });
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on our side. Try again.' : err.message });
});

const port = Number(process.env.PORT) || 3000;
await migrate();
const server = app.listen(port, () => console.log(`Centennial Olympics listening on :${port}`));
// Live update streams stay open for a long time; make sure the server never times them out.
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;
server.requestTimeout = 0;

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { server.close(() => pool.end().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); });
}
