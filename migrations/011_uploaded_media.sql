CREATE TABLE IF NOT EXISTS uploaded_media (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  title TEXT NOT NULL,
  extension TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  media_kind TEXT NOT NULL DEFAULT 'video',
  size_bytes BIGINT NOT NULL,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  uploaded_by_username TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_uploaded_media_room_created
  ON uploaded_media (room_code, created_at DESC);
