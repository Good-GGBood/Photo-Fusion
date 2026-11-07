-- Sharing authorization references only. The native PF tables remain authority.
CREATE TABLE IF NOT EXISTS shares (
 id TEXT PRIMARY KEY,
 owner_id INTEGER NOT NULL,
 desktop_owner INTEGER NOT NULL CHECK(desktop_owner IN (0,1)),
 library TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('link','account')),
 recipient_id INTEGER,
 source TEXT NOT NULL CHECK(source IN ('photos','album')),
 album_kind TEXT,
 album_id INTEGER,
 album_incarnation TEXT,
 title TEXT NOT NULL,
 slug TEXT UNIQUE,
 nonce TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1,
 expires_at INTEGER,
 password_hash TEXT NOT NULL DEFAULT '',
 can_download INTEGER NOT NULL DEFAULT 0,
 share_location INTEGER NOT NULL DEFAULT 0,
 share_camera_info INTEGER NOT NULL DEFAULT 0,
 share_timestamps INTEGER NOT NULL DEFAULT 0,
 share_captions INTEGER NOT NULL DEFAULT 0,
 share_faces INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shares_owner ON shares(owner_id,created_at,id);
CREATE INDEX IF NOT EXISTS shares_recipient ON shares(recipient_id,enabled);
CREATE TABLE IF NOT EXISTS share_members (
 share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
 file_id INTEGER NOT NULL,
 incarnation TEXT NOT NULL,
 PRIMARY KEY(share_id,file_id)
);
CREATE TABLE IF NOT EXISTS share_operations (
 user_id INTEGER NOT NULL,
 operation_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 share_id TEXT NOT NULL,
 PRIMARY KEY(user_id,operation_id)
);
