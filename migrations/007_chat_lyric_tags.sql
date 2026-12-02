-- Persist optional tagged lyric verse cards on room chat messages (idempotent on Neon Postgres and PGlite)
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS lyric_tag_json JSONB NULL;
