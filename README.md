# Centennial Olympics

Live scoring for Centennial Games event nights. Players scan the QR code on a game,
report who won, and every phone and the bar's TV update within a fraction of a second.

## How a night runs

1. A host creates the event and taps **Start the event**. Players sign in and join
   (by scanning the event code or the code on any game). Everyone gets 100 chips.
2. The host starts a round. For 15 minutes, players challenge anyone to any game.
3. To play, scan the game's QR code, pick your opponent, and tap **Start the game**.
   Other players get 60 seconds to bet chips on it.
4. When the game ends, either side reports the result. A claimed win waits for the
   other side to confirm. Reporting your own loss counts straight away. A disputed
   result freezes until a host settles it.
5. When the clock runs out, the host taps **Score round**. The top three by wins get
   3, 2 and 1 points (ties share a place). Players and teams are scored separately.
6. Repeat rounds, then **End the event**. The top three chip holders and the top three
   Crown Coin holders each get 3, 2 and 1 bonus points. Results stay on the home page.

Three scores run all night:

| Score | How you earn it | What it is worth |
| --- | --- | --- |
| **Points** | Round placings: 3, 2, 1 for the top three by wins | Decide who wins the night |
| **Chips** | Start with 100, win or lose them betting on other people's games | Top three at the end get 3, 2, 1 bonus points (you must finish above your starting chips) |
| **Crown Coins** | 1 for every win on a winner-stays-on game, plus 2 for completing a full run | Top three at the end get 3, 2, 1 bonus points, for players and for teams |

Other rules built in:

- **MMR** starts at 1000 and carries over between events. Beating a higher-rated
  opponent gains more; beating a lower-rated one gains less. Players and teams each
  have their own.
- **Chips** are play points with no cash value. You cannot bet on a game you are in.
  A win pays more when you back the underdog. Chips have their own leaderboard.
- One game at a time per player (and per team).
- **Winner stays on** (king of the hill) is a switch on each game. On those games the
  winner holds the hill and the next challenger comes from the line. Three wins in a
  row earns a crown (2 extra Crown Coins), then the king steps off and the hill opens
  up. A king can also step down early with no crown. Hills and lines reset every round.

Round length, starting chips, betting window and wins for a crown are set per event.
The scoring rules themselves live in `server/logic.js`.

## Pages

| Address | Who | What |
| --- | --- | --- |
| `/` | everyone | Tonight's event, upcoming events, all-time rankings, past results |
| `/e/:id` | players | Live board, games in play and betting, start a game, your night |
| `/g/:slug` | players | Where a game's QR code points |
| `/tv/:id` | the bar's TV | Big-screen board, no sign-in needed |
| `/teams`, `/me` | players | Teams and account |
| `/host` | hosts | Events, round controls, disputes, games and printable QR codes, people |

## Put it online (Render)

1. In Render: **New > Blueprint**, choose this repository. `render.yaml` creates the
   web service and its Postgres database. When asked, set `HOST_CODE` to a private
   passphrase of your choosing (see "Who is a host" below).
2. When the deploy finishes, open the site, create your account, and enter the host
   code on your account page to unlock host tools.
3. For the address: in the web service's **Settings > Custom Domains**, add
   `play.centennialgames.com`. Render shows a target ending in `.onrender.com`. At
   GoDaddy, add a **CNAME** record with name `play` pointing to that target.
4. In **Host tools > Games and QR codes**, add your games and print the codes. Print
   them after the custom domain works, because each code contains the site address.

Run one instance only. Live updates are pushed from the server's memory, so a second
instance would not see the first one's changes.

The blueprint starts both on Render's free plan for setup and testing. On free, the
site sleeps after 15 idle minutes (about a minute to wake) and the database is deleted
30 days after it is created. Upgrade both before running real events.

## Who is a host

Set the `HOST_CODE` environment variable (Render: the service's **Environment** tab) to a
private passphrase. Anyone who signs in and enters that code on their account page becomes
a host. Give the code only to people who should run events, and change it in Render if it
gets out; existing hosts keep their access.

- Hosts can also grant or remove host access for other accounts in **Host tools > People**.
- `ADMIN_USERNAMES` (optional) is a comma-separated list of usernames that are always hosts.
- If neither setting is present, the first account ever created becomes the host. That is
  meant for trying the site out, not for a public launch.

## Run it on your computer

Needs Node 20 or newer and Postgres.

```
createdb centennial
npm install
DATABASE_URL=postgres://localhost/centennial npm start
```

Open http://localhost:3000. Tables are created on first start. `.env.example` lists every setting.

## Test it

`npm run simulate` plays a full night against a running server with an **empty**
database: 24 players, two rounds, bets, a dispute, a called-off game. It checks the
points, MMR and chip totals and prints how fast updates reach another device. Never
point it at the real site.

## How it is built

- `server/` is a small Express app on Postgres. `api.js` has every action, `live.js`
  pushes updates, `logic.js` holds the scoring maths, `schema.sql` the tables.
- Every change to an event rebuilds one small snapshot and pushes it to all connected
  phones over Server-Sent Events. If a venue's network blocks the stream, phones fall
  back to asking every 2.5 seconds.
- Anything that changes a score runs inside a database transaction under a per-event
  lock, so two phones tapping at once cannot double-count.
- `public/` is the front end: plain JavaScript modules, no build step.

## Not built yet

- Hosts cannot overturn a result once both sides have confirmed it.
- No email, so a forgotten password is reset by a host (**Host tools > People**).
- Team size is capped at 8 and is not checked against a game's needs.
