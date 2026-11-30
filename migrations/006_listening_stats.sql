-- Migration 006: Server-authoritative listening stats (daily, weekly, monthly, all-time, together)

CREATE TABLE IF NOT EXISTS listening_daily_stats (
  day_date DATE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  listened_sec INTEGER NOT NULL DEFAULT 0,
  together_sec INTEGER NOT NULL DEFAULT 0,
  tracks_played INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day_date, user_id, room_id)
);

CREATE INDEX IF NOT EXISTS idx_listening_daily_user_day
  ON listening_daily_stats (user_id, day_date DESC);

CREATE INDEX IF NOT EXISTS idx_listening_daily_room_day
  ON listening_daily_stats (room_id, day_date DESC);

CREATE TABLE IF NOT EXISTS listening_together_daily (
  day_date DATE NOT NULL,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_a_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  together_sec INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day_date, room_id, user_a_id, user_b_id),
  CHECK (user_a_id < user_b_id)
);

CREATE INDEX IF NOT EXISTS idx_listening_together_user_a
  ON listening_together_daily (user_a_id, day_date DESC);

CREATE INDEX IF NOT EXISTS idx_listening_together_user_b
  ON listening_together_daily (user_b_id, day_date DESC);

CREATE TABLE IF NOT EXISTS listening_track_events (
  id SERIAL PRIMARY KEY,
  day_date DATE NOT NULL,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_instance_id TEXT NOT NULL,
  youtube_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  listened_sec INTEGER NOT NULL DEFAULT 0,
  was_together BOOLEAN NOT NULL DEFAULT FALSE,
  played_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, track_instance_id)
);

CREATE INDEX IF NOT EXISTS idx_listening_tracks_user_day
  ON listening_track_events (user_id, day_date DESC);

CREATE INDEX IF NOT EXISTS idx_listening_tracks_room_day
  ON listening_track_events (room_id, day_date DESC);
