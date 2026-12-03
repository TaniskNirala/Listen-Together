-- Migration 010: Admin-controlled per-room all-time history archive + User & Room song milestones (1st, 10th, 100th, etc.)

ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS store_all_time_history BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS total_songs_played INTEGER NOT NULL DEFAULT 0;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS total_songs_played INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS room_all_time_history (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  play_number INTEGER NOT NULL,
  track_instance_id TEXT NOT NULL,
  youtube_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  thumbnail_url TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'youtube',
  source_url TEXT NOT NULL DEFAULT '',
  added_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  added_by_username TEXT NOT NULL DEFAULT '',
  played_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (room_id, track_instance_id)
);

CREATE INDEX IF NOT EXISTS idx_room_all_time_history_room_num
  ON room_all_time_history (room_id, play_number DESC);

CREATE INDEX IF NOT EXISTS idx_room_all_time_history_room_played
  ON room_all_time_history (room_id, played_at DESC);

CREATE TABLE IF NOT EXISTS song_milestones (
  id SERIAL PRIMARY KEY,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('user', 'room')),
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  room_id INTEGER REFERENCES rooms(id) ON DELETE CASCADE,
  milestone_number INTEGER NOT NULL CHECK (milestone_number >= 1),
  track_instance_id TEXT NOT NULL,
  youtube_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  thumbnail_url TEXT NOT NULL DEFAULT '',
  added_by_username TEXT NOT NULL DEFAULT '',
  reached_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_song_milestones_user_unique
  ON song_milestones (user_id, milestone_number)
  WHERE scope_type = 'user';

CREATE UNIQUE INDEX IF NOT EXISTS idx_song_milestones_room_unique
  ON song_milestones (room_id, milestone_number)
  WHERE scope_type = 'room';

CREATE INDEX IF NOT EXISTS idx_song_milestones_user_lookup
  ON song_milestones (user_id, milestone_number ASC)
  WHERE scope_type = 'user';

CREATE INDEX IF NOT EXISTS idx_song_milestones_room_lookup
  ON song_milestones (room_id, milestone_number ASC)
  WHERE scope_type = 'room';

-- Backfill total_songs_played counters from any existing listening_track_events & play_history rows
UPDATE users u
SET total_songs_played = GREATEST(
  u.total_songs_played,
  COALESCE((SELECT COUNT(*)::int FROM listening_track_events lte WHERE lte.user_id = u.id), 0)
);

UPDATE rooms r
SET total_songs_played = GREATEST(
  r.total_songs_played,
  COALESCE((SELECT COUNT(*)::int FROM play_history ph WHERE ph.room_id = r.id), 0)
);

-- Backfill existing user milestones (1, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000) from listening_track_events
WITH numbered_user_plays AS (
  SELECT
    user_id,
    room_id,
    track_instance_id,
    youtube_id,
    title,
    artist,
    played_at,
    ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY played_at ASC, id ASC) AS rn
  FROM listening_track_events
)
INSERT INTO song_milestones (
  scope_type, user_id, room_id, milestone_number,
  track_instance_id, youtube_id, title, artist, duration_sec, thumbnail_url, added_by_username, reached_at
)
SELECT
  'user',
  user_id,
  room_id,
  rn::int,
  track_instance_id,
  youtube_id,
  title,
  artist,
  0,
  'https://i.ytimg.com/vi/' || youtube_id || '/hqdefault.jpg',
  '',
  played_at
FROM numbered_user_plays
WHERE rn IN (1, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000)
ON CONFLICT DO NOTHING;

-- Backfill existing room milestones from play_history
WITH numbered_room_plays AS (
  SELECT
    room_id,
    id,
    track_json,
    added_by_username,
    played_at,
    ROW_NUMBER() OVER (PARTITION BY room_id ORDER BY played_at ASC, id ASC) AS rn
  FROM play_history
)
INSERT INTO song_milestones (
  scope_type, user_id, room_id, milestone_number,
  track_instance_id, youtube_id, title, artist, duration_sec, thumbnail_url, added_by_username, reached_at
)
SELECT
  'room',
  NULL,
  room_id,
  rn::int,
  COALESCE(track_json->>'id', 'hist-' || id::text),
  COALESCE(track_json->>'youtubeId', ''),
  COALESCE(track_json->>'title', 'Untitled Track'),
  COALESCE(track_json->>'artist', 'Unknown Artist'),
  COALESCE((track_json->>'durationSec')::int, 0),
  COALESCE(track_json->>'thumbnailUrl', ''),
  COALESCE(added_by_username, ''),
  played_at
FROM numbered_room_plays
WHERE rn IN (1, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000)
  AND COALESCE(track_json->>'youtubeId', '') <> ''
ON CONFLICT DO NOTHING;
