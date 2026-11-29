-- Migration 005: Direct Room Invitations & Individual Member Song Likes

CREATE TABLE IF NOT EXISTS room_invites (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  inviter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invitee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (room_id, invitee_user_id)
);

CREATE INDEX IF NOT EXISTS idx_room_invites_invitee_status
  ON room_invites (invitee_user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS track_likes (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  youtube_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (room_id, user_id, youtube_id)
);

CREATE INDEX IF NOT EXISTS idx_track_likes_room
  ON track_likes (room_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_track_likes_user
  ON track_likes (user_id, created_at DESC);
