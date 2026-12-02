-- Track when a chat message was edited so "(edited)" indicators persist across reloads
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ NULL;
