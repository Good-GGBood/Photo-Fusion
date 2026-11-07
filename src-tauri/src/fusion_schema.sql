CREATE TABLE IF NOT EXISTS fusion_metadata (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL DEFAULT 'null'
);
INSERT OR IGNORE INTO fusion_metadata(id) VALUES (1);
CREATE TABLE IF NOT EXISTS fusion_events (
  event_key TEXT PRIMARY KEY,
  collection_id INTEGER NOT NULL REFERENCES acollections(id) ON DELETE CASCADE
);
