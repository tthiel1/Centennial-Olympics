-- Safe to run on every boot: everything is IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS users (
  id             SERIAL PRIMARY KEY,
  username       TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  is_host        BOOLEAN NOT NULL DEFAULT false,
  mmr            INTEGER NOT NULL DEFAULT 1000,
  wins           INTEGER NOT NULL DEFAULT 0,
  losses         INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS teams (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  name_lower TEXT NOT NULL UNIQUE,
  join_code  TEXT NOT NULL UNIQUE,
  mmr        INTEGER NOT NULL DEFAULT 1000,
  wins       INTEGER NOT NULL DEFAULT 0,
  losses     INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_members_user ON team_members(user_id);

CREATE TABLE IF NOT EXISTS games (
  id     SERIAL PRIMARY KEY,
  slug   TEXT NOT NULL UNIQUE,
  name   TEXT NOT NULL,
  mode   TEXT NOT NULL DEFAULT 'either' CHECK (mode IN ('solo','team','either')),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id                 SERIAL PRIMARY KEY,
  name               TEXT NOT NULL,
  venue              TEXT NOT NULL DEFAULT '',
  starts_at          TIMESTAMPTZ,
  status             TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','finished')),
  round_minutes      INTEGER NOT NULL DEFAULT 15,
  starting_chips     INTEGER NOT NULL DEFAULT 100,
  bet_window_seconds INTEGER NOT NULL DEFAULT 60,
  created_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at        TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS event_players (
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chips     INTEGER NOT NULL,
  removed   BOOLEAN NOT NULL DEFAULT false,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS rounds (
  id           SERIAL PRIMARY KEY,
  event_id     INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  number       INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','final')),
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at      TIMESTAMPTZ NOT NULL,
  finalized_at TIMESTAMPTZ,
  UNIQUE (event_id, number)
);

-- a_id / b_id are user ids when kind = 'solo' and team ids when kind = 'team'.
CREATE TABLE IF NOT EXISTS matches (
  id            SERIAL PRIMARY KEY,
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  round_id      INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  game_id       INTEGER NOT NULL REFERENCES games(id),
  kind          TEXT NOT NULL CHECK (kind IN ('solo','team')),
  a_id          INTEGER NOT NULL,
  b_id          INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reported','confirmed','disputed','cancelled')),
  winner        CHAR(1) CHECK (winner IN ('a','b')),
  reported_side CHAR(1) CHECK (reported_side IN ('a','b')),
  started_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reported_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  confirmed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  a_mmr_before  INTEGER,
  b_mmr_before  INTEGER,
  a_delta       INTEGER,
  b_delta       INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  bets_close_at TIMESTAMPTZ NOT NULL,
  reported_at   TIMESTAMPTZ,
  resolved_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS matches_event_status ON matches(event_id, status);
CREATE INDEX IF NOT EXISTS matches_round ON matches(round_id);

CREATE TABLE IF NOT EXISTS bets (
  id         SERIAL PRIMARY KEY,
  match_id   INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  side       CHAR(1) NOT NULL CHECK (side IN ('a','b')),
  amount     INTEGER NOT NULL CHECK (amount > 0),
  multiplier NUMERIC(5,2) NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost','refunded')),
  payout     INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, user_id)
);
CREATE INDEX IF NOT EXISTS bets_event_status ON bets(event_id, status);
CREATE INDEX IF NOT EXISTS bets_user ON bets(user_id, event_id);

CREATE TABLE IF NOT EXISTS round_results (
  round_id   INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('solo','team')),
  entrant_id INTEGER NOT NULL,
  wins       INTEGER NOT NULL,
  losses     INTEGER NOT NULL,
  place      INTEGER NOT NULL,
  points     INTEGER NOT NULL,
  PRIMARY KEY (round_id, kind, entrant_id)
);
CREATE INDEX IF NOT EXISTS round_results_event ON round_results(event_id);
