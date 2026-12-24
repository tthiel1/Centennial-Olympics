# Moving the event site into the main Centennial Games app

This is the plan for rebuilding this site (the "event site") inside the main
`CentennialGames` repository. It is written for whoever does the port, including a
Claude Code session that has not seen the earlier conversation.

Decided on 2026-12-23:

- **One app.** The event site becomes part of the main Next.js site. One codebase, one
  Render web service.
- **Stack:** Next.js, React, TypeScript, CSS Modules. The backend is TypeScript inside
  Next.js, with the existing Postgres database on Render.
- **No C#.** A C# backend was considered and dropped until the Render plan is upgraded.
- **Nothing players use may break.** `play.centennialgames.com`, the printed QR codes,
  accounts, rankings and results all carry over.
- The current site (this repository, Render service `centennial-olympics`) stays live
  until the new one passes every check at the bottom of this file.

## Start here

1. Read `README.md` in this repository. It explains the rules of an event night.
2. Read the main app before writing anything. Find out: App Router or Pages Router,
   whether there is a `src/` folder, how styles and fonts are set up, which `/api`
   addresses already exist, the lint and TypeScript settings, and the Render build and
   start commands. Follow what is there instead of this plan wherever they differ.
3. The main app is on Next.js 16 with Turbopack, and its startup log shows "Cache
   Components enabled". Check the Next.js docs **for the installed version** before
   relying on memory for caching, route handlers, or request-interception file names.
   Several of these changed in recent releases.

## What exists today

| File | Lines | What it does |
| --- | --- | --- |
| `server/logic.js` | 56 | Pure rules: MMR change, bet payout, round ranking, bonus ranking, Crown Coin amounts |
| `server/schema.sql` | | All tables. Safe to run on every boot |
| `server/db.js` | 39 | Postgres pool, transaction helper, per-event lock, migrate-on-boot |
| `server/auth.js` | 103 | Password hashing (scrypt), sessions, sign-in limits |
| `server/api.js` | ~690 | Every action: accounts, teams, events, games in play, betting, hills, host tools |
| `server/live.js` | 190 | Builds the live snapshot and pushes it to every device |
| `server/index.js` | 73 | Express wiring, security headers, static files |
| `public/core.js` | 188 | Front-end plumbing: requests, live connection with fallback, clock, sheets, toasts |
| `public/event.js` | 349 | The player's live event screen (Board, Games, Play, Me) |
| `public/host.js` | 169 | Host tools and the big-screen board |
| `public/app.js` | 367 | Pages, navigation, every button and form |
| `public/app.css` | 313 | The whole look |
| `scripts/simulate.js` | 318 | Plays a full night over the network and checks the results |

## What must stay exactly the same

### 1. The rules

Port `server/logic.js` function for function and give it unit tests. The numbers matter:
K-factor 32, payout clamped to 1.2x to 4x, 3/2/1 placement points with shared places,
1 Crown Coin per hill win plus 2 for a crown.

### 2. The database

Keep `server/schema.sql` as is and keep running it on boot. The new app should connect
to the **same** Render database, so nothing has to be copied.

- Password hashes are stored as `scrypt$<salt hex>$<key hex>` (64-byte key, Node's
  default scrypt cost). Keep that format or nobody can sign in.
- Sessions are a random token in an HTTP-only cookie named `cg_session`; the database
  stores only its SHA-256 hash.

### 3. The backend addresses

`scripts/simulate.js` is the acceptance test. It only talks to the site over HTTP, so it
checks the new backend without caring what language it is written in. Keep the addresses,
request bodies, response shapes and status codes below and it will pass unchanged.

If the main app already uses some of these addresses, put all of them under a prefix
such as `/api/play` and run the test with `SIM_API=/api/play`.

Everyone:

```
POST /api/register              POST /api/login                POST /api/logout
GET  /api/me                    GET  /api/hub                  GET  /api/games
GET  /api/games/:slug/scan      GET  /api/games/:slug/qr.svg   GET  /api/events/:id/qr.svg
GET  /api/events/:id/state      GET  /api/events/:id/stream    (live updates)
```

Signed-in players:

```
POST /api/me/password           POST /api/me/host-code
POST /api/teams                 POST /api/teams/join           POST /api/teams/:id/leave
POST /api/events/:id/join       POST /api/events/:id/matches   GET  /api/events/:id/my-bets
POST /api/matches/:id/report    POST /api/matches/:id/confirm  POST /api/matches/:id/dispute
POST /api/matches/:id/cancel    POST /api/matches/:id/bet
POST /api/events/:id/hills/:gameId/line
POST /api/events/:id/hills/:gameId/leave
POST /api/events/:id/hills/:gameId/step-down
```

Hosts only (all under `/api/host`):

```
GET  /events                    POST /events                   POST /events/:id/edit
POST /events/:id/start          POST /events/:id/finish        POST /events/:id/delete
POST /events/:id/rounds         POST /rounds/:id/stop-clock    POST /rounds/:id/add-time
POST /rounds/:id/score          POST /matches/:id/resolve
POST /events/:id/hills/:gameId/clear
POST /events/:id/players/:uid/remove
POST /games                     POST /games/:id/edit
GET  /people                    POST /people/:id/host          POST /people/:id/reset-password
```

Errors are always `{ "error": "plain sentence" }` with a 4xx status. The front end shows
that sentence to the player as is, so keep the wording from `server/api.js`.

### 4. The page addresses on play.centennialgames.com

Printed QR codes contain `https://play.centennialgames.com/g/<game slug>`, and event
codes contain `/e/<event id>`. Those must keep opening the right screen.

In one app, `/` belongs to the main site, so:

- Put the event pages under their own section of the main app, for example `/play`,
  `/play/e/[id]`, `/play/g/[slug]`, `/play/tv/[id]`, `/play/login`, `/play/teams`,
  `/play/me`, `/play/host/...`.
- For requests whose host is `play.centennialgames.com`, rewrite `/anything` to
  `/play/anything` (Next.js request interception; check the docs for the current file
  name and API in the installed version).
- Generate QR codes from a fixed `PUBLIC_URL` setting (`https://play.centennialgames.com`)
  instead of the address the host happens to be visiting from.

### 5. The safeguards

- **One lock per event.** Every action that changes a score runs in a transaction that
  first takes `pg_advisory_xact_lock(7, eventId)`. This is what stops two phones tapping
  at once from double-counting. Do not drop it.
- **Password hashing is asynchronous** (scrypt), so a rush of sign-ups cannot stall live
  scoring.
- **Changes must be JSON** and the cookie is `SameSite=Lax`. Together these block
  cross-site form posts. Keep both, or add another CSRF defence.
- **Sign-in limits are keyed by IP plus username**, because a whole bar shares one Wi-Fi
  address.
- **Host routes check `is_host` on the server.** Hiding the link is not protection.
- **The host code is compared in constant time** and limited to 5 tries a minute.
- Only parameterised SQL. The single place a table name is built from code picks between
  two fixed strings.

## How live updates work, and what that means in Next.js

Every change to an event calls `touch(eventId)`. After 40 ms (so a burst of taps becomes
one rebuild) the server builds one snapshot of the event and writes it to every open
`/api/events/:id/stream` connection as a Server-Sent Event. Phones never ask what
changed; they replace their state with the snapshot. A `ping` event goes out every 20
seconds. If a phone hears nothing for 45 seconds, or the stream errors, it falls back to
fetching `/state` every 2.5 seconds until the stream returns.

For the port:

- The list of connected phones lives **in the server's memory**. The app therefore has
  to run as one long-lived Node process: a Render **web service** running `next start`,
  with exactly one instance. It cannot be a static export, and it cannot be split across
  serverless functions.
- Keep that list on `globalThis`, not in a plain module variable. Next.js can load the
  same module more than once (per route bundle, and on every hot reload in development),
  and each copy would otherwise have its own empty list.
- The stream route must run on the Node.js runtime, must never be cached or prerendered,
  and must stop its work when the request is aborted. Send `Cache-Control: no-cache,
  no-transform` and `X-Accel-Buffering: no`.
- Do the same `globalThis` trick for the Postgres pool so hot reloads do not leak
  connections.
- Running `schema.sql` on boot belongs in the app's startup hook, not in a route.

## Suggested shape in the main app

Adapt names to the main app's conventions.

```
lib/play/logic.ts        the rules (pure, unit tested)
lib/play/db.ts           pool, tx(), lockEvent(), migrate()
lib/play/schema.sql
lib/play/auth.ts         scrypt, sessions, current user, rate limits
lib/play/live.ts         buildSnapshot(), touch(), subscribe()
lib/play/service/*.ts    what api.js does today, as plain functions (no HTTP in here)
lib/play/types.ts        Snapshot, Player, Team, Match, Hill ... shared by server and client

app/api/.../route.ts     thin handlers: read the request, call a service function, return JSON
app/play/...             pages
components/play/...      React components, each with its own CSS Module
hooks/useEventStream.ts  the live connection (port of the second half of core.js)
```

Front-end notes:

- The live screens (event, host event, TV) are client components driven by one
  `useEventStream(eventId)` hook that returns the snapshot, the server clock offset and
  an online flag.
- `public/event.js` and `public/host.js` are already split into small view functions
  (`boardTab`, `matchesTab`, `playTab`, `hillPanel`, `coinsBoard` ...). Each becomes a
  component with the same name and the same logic.
- Move the colours and fonts from the top of `public/app.css` into global CSS variables,
  then split the rest into CSS Modules per component. Load Bowlby One and Barlow from
  the `.woff2` files in `public/fonts` with the framework's local font loader.
- Keep the on-screen wording. It was written deliberately.
- Typing the snapshot once in `types.ts` and using it on both sides is the main thing
  TypeScript buys here.

## Order of work

Each step ends with something you can check.

1. **Survey the main app** (see "Start here"). Write down anything that conflicts with
   this plan.
2. **Rules and database.** Port `logic.ts` with unit tests, then `db.ts` and the boot
   migration. Check: unit tests pass, the app boots against an empty local Postgres and
   creates the tables.
3. **Accounts and teams.** Check: `scripts/simulate.js` gets past registration and team
   setup.
4. **Events, rounds, games in play, betting, hills, host tools.** Port `api.js` one group
   at a time, moving the logic into service functions. Check: the simulation gets further
   after each group.
5. **Live stream.** Check: the full simulation passes, 66 checks without `HOST_CODE` and
   68 with it, and the timings it prints are in the tens of milliseconds locally.
6. **Screens**, in this order: sign-in, home hub, event screen (Board, Games, Play, Me),
   teams and account, host tools, big-screen board. Check each against the live site
   side by side on a phone-sized window.
7. **Host rewrite and QR base address.** Check: with the host header set to
   `play.centennialgames.com`, `/g/<slug>` and `/e/<id>` open the right screens.
8. **Trial deploy** to a temporary Render service with a scratch database. Run the
   simulation against it, then repeat the three-phone test (two players, one bettor,
   one winner-stays-on game).
9. **Cutover** (below).

## Cutover

1. Copy `DATABASE_URL`, `HOST_CODE` and `ADMIN_USERNAMES` from the old Render service to
   the main site's service, and add `PUBLIC_URL`.
2. Deploy the main site with the event pages in it.
3. Move the custom domain `play.centennialgames.com` from the old service to the main
   site's service. GoDaddy's CNAME for `play` then needs to point at the main service's
   `.onrender.com` address.
4. Check a printed QR code, a sign-in with an existing account, and the all-time
   rankings.
5. Suspend the old `centennial-olympics` service. Archive this repository once a real
   event has run on the new app.

The old service was created from a Render Blueprint (`render.yaml` here). Remove that
Blueprint in Render when the old service is retired so it does not recreate anything.

## Known limits and open questions

- **The free database is deleted 30 days after it was created** (created 2026-12-20).
  Upgrade it, or expect to start with empty accounts and rankings after that.
- **Free web services sleep** after 15 idle minutes. With one app this now affects the
  main site and the event pages together.
- **A busy event night shares a server with the main site.** That was accepted in
  exchange for one codebase.
- **Hosts cannot overturn a result** once both sides have confirmed it. Not built.
- **One hill per game**, even if several physical sets are out.
- **No email**, so forgotten passwords are reset by a host.

## Done means

- [ ] Unit tests for the rules pass.
- [ ] `node scripts/simulate.js <new site>` passes against an empty database, with and
      without `HOST_CODE`.
- [ ] Every screen matches the current site on a phone.
- [ ] `play.centennialgames.com/g/<slug>` and `/e/<id>` work from a printed code.
- [ ] Existing accounts can sign in and the rankings are intact.
- [ ] Three-phone test repeated on the deployed app.
