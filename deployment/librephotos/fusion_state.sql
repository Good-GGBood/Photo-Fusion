-- Photo Fusion-owned state. Soft deletion keeps original media and metadata.
CREATE TABLE IF NOT EXISTS fusion_photo_state (
 file_id INTEGER PRIMARY KEY REFERENCES afiles(id) ON DELETE CASCADE,
 hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)),
 trashed INTEGER NOT NULL DEFAULT 0 CHECK(trashed IN (0,1)),
 trashed_at INTEGER
);
CREATE TABLE IF NOT EXISTS fusion_catalog_revision (id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL);
INSERT OR IGNORE INTO fusion_catalog_revision VALUES(1,0);
CREATE TABLE IF NOT EXISTS fusion_photo_versions (file_id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
-- A receipt is committed with its native collection and deliberately survives
-- collection deletion. Retrying a lost create response must never resurrect it.
CREATE TABLE IF NOT EXISTS fusion_operation_receipts (
 user_id INTEGER NOT NULL,
 operation_id TEXT NOT NULL,
 kind TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 local_id INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,operation_id)
);
-- A file row can be deleted and SQLite can reuse its numeric id. An offline
-- filesystem action must never apply to that later, unrelated incarnation.
CREATE TABLE IF NOT EXISTS fusion_file_incarnations (
 file_id INTEGER PRIMARY KEY REFERENCES afiles(id) ON DELETE CASCADE,
 token TEXT NOT NULL
);
INSERT OR IGNORE INTO fusion_file_incarnations(file_id,token)
 SELECT id,lower(hex(randomblob(16))) FROM afiles;
CREATE TRIGGER IF NOT EXISTS fusion_file_incarnation_insert AFTER INSERT ON afiles
BEGIN
 INSERT OR REPLACE INTO fusion_file_incarnations(file_id,token)
 VALUES(NEW.id,lower(hex(randomblob(16))));
END;
CREATE TABLE IF NOT EXISTS fusion_file_operations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 operation_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 kind TEXT NOT NULL,
 phase TEXT NOT NULL,
 desktop INTEGER NOT NULL DEFAULT 0,
 grant_revision INTEGER,
 cancel_requested INTEGER NOT NULL DEFAULT 0,
 request TEXT NOT NULL,
 plan TEXT,
 result TEXT,
 error TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(user_id,operation_id)
);

CREATE INDEX IF NOT EXISTS fusion_file_recovery_lookup ON fusion_file_operations(desktop,user_id,phase);

-- Whole directories can contain many thousands of files. Persist copy owners
-- in bounded per-entry rows, not by rewriting the complete manifest per block.
CREATE TABLE IF NOT EXISTS fusion_folder_owners (
 job_id INTEGER NOT NULL REFERENCES fusion_file_operations(id) ON DELETE CASCADE,
 relative_path TEXT NOT NULL,
 identity TEXT NOT NULL,
 kind TEXT NOT NULL,
 PRIMARY KEY(job_id,relative_path)
);
