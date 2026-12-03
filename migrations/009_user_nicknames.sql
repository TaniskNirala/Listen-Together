-- Per-pair customizable display nicknames:
-- viewer_id sees target_id displayed as `nickname`.
-- Editable by either viewer_id or target_id.
CREATE TABLE IF NOT EXISTS user_nicknames (
  viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL,
  updated_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (viewer_id, target_id),
  CONSTRAINT user_nicknames_distinct_users CHECK (viewer_id <> target_id)
);

CREATE INDEX IF NOT EXISTS idx_user_nicknames_viewer ON user_nicknames(viewer_id);
CREATE INDEX IF NOT EXISTS idx_user_nicknames_target ON user_nicknames(target_id);
