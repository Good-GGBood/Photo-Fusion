-- Application folder recycle retains the entire original directory and every
-- native identity. Group undo touches only the trash field it still owns.
CREATE TABLE IF NOT EXISTS fusion_trash_revisions (
 file_id INTEGER PRIMARY KEY REFERENCES afiles(id) ON DELETE CASCADE,
 value INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO fusion_trash_revisions(file_id) SELECT id FROM afiles;

CREATE TABLE IF NOT EXISTS fusion_folder_recycle_groups (
 id TEXT PRIMARY KEY,
 root_id INTEGER REFERENCES afolders(id) ON DELETE SET NULL,
 root_identity TEXT NOT NULL,
 original_path TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 restored_at INTEGER
);
CREATE TABLE IF NOT EXISTS fusion_folder_recycle_roots (
 root_id INTEGER PRIMARY KEY REFERENCES afolders(id) ON DELETE CASCADE,
 group_id TEXT NOT NULL UNIQUE REFERENCES fusion_folder_recycle_groups(id),
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE IF NOT EXISTS fusion_folder_recycle_scopes (
 group_id TEXT NOT NULL REFERENCES fusion_folder_recycle_groups(id) ON DELETE CASCADE,
 folder_id INTEGER NOT NULL REFERENCES afolders(id) ON DELETE CASCADE,
 PRIMARY KEY(group_id,folder_id)
);
CREATE INDEX IF NOT EXISTS fusion_folder_recycle_scope_folder ON fusion_folder_recycle_scopes(folder_id,group_id);
CREATE TABLE IF NOT EXISTS fusion_folder_recycle_members (
 group_id TEXT NOT NULL REFERENCES fusion_folder_recycle_groups(id) ON DELETE CASCADE,
 file_id INTEGER NOT NULL REFERENCES afiles(id) ON DELETE CASCADE,
 incarnation TEXT NOT NULL,
 was_trashed INTEGER NOT NULL CHECK(was_trashed IN (0,1)),
 expected_revision INTEGER NOT NULL,
 PRIMARY KEY(group_id,file_id)
);
CREATE INDEX IF NOT EXISTS fusion_folder_recycle_member_file ON fusion_folder_recycle_members(file_id,group_id);

CREATE TRIGGER IF NOT EXISTS fusion_trash_revision_insert AFTER INSERT ON fusion_photo_state
BEGIN
 INSERT OR IGNORE INTO fusion_trash_revisions(file_id) VALUES(NEW.file_id);
 UPDATE fusion_trash_revisions SET value=value+1 WHERE file_id=NEW.file_id AND NEW.trashed=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_trash_revision_update AFTER UPDATE OF trashed ON fusion_photo_state
WHEN OLD.trashed != NEW.trashed
BEGIN
 INSERT OR IGNORE INTO fusion_trash_revisions(file_id) VALUES(NEW.file_id);
 UPDATE fusion_trash_revisions SET value=value+1 WHERE file_id=NEW.file_id;
END;
CREATE TRIGGER IF NOT EXISTS fusion_trash_revision_delete AFTER DELETE ON fusion_photo_state
WHEN OLD.trashed=1
BEGIN
 UPDATE fusion_trash_revisions SET value=value+1 WHERE file_id=OLD.file_id;
END;

-- A single-photo restore opens its enclosing hierarchy. Other photos remain
-- recycled; their independent changes are protected by the revision above.
CREATE TRIGGER IF NOT EXISTS fusion_folder_recycle_photo_restored AFTER UPDATE OF trashed ON fusion_photo_state
WHEN OLD.trashed=1 AND NEW.trashed=0
BEGIN
 UPDATE fusion_folder_recycle_roots SET active=0 WHERE active=1 AND group_id IN (
  SELECT s.group_id FROM fusion_folder_recycle_scopes s JOIN afiles a ON a.folder_id=s.folder_id
  WHERE a.id=NEW.file_id
 );
END;

-- New folders inherit active containment; path updates reconcile native moves.
CREATE TRIGGER IF NOT EXISTS fusion_folder_recycle_folder_insert AFTER INSERT ON afolders
BEGIN
 INSERT OR IGNORE INTO fusion_folder_recycle_scopes(group_id,folder_id)
 SELECT r.group_id,NEW.id FROM fusion_folder_recycle_roots r JOIN afolders f ON f.id=r.root_id
 WHERE r.active=1 AND f.album_id=NEW.album_id AND (f.id=NEW.id OR
  instr(lower(replace(NEW.path,char(92),'/')),rtrim(lower(replace(f.path,char(92),'/')),'/')||'/')=1);
END;
CREATE TRIGGER IF NOT EXISTS fusion_folder_recycle_folder_update AFTER UPDATE OF path,album_id ON afolders
WHEN OLD.path!=NEW.path OR OLD.album_id!=NEW.album_id
BEGIN
 DELETE FROM fusion_folder_recycle_scopes WHERE folder_id=NEW.id;
 INSERT OR IGNORE INTO fusion_folder_recycle_scopes(group_id,folder_id)
 SELECT r.group_id,NEW.id FROM fusion_folder_recycle_roots r JOIN afolders f ON f.id=r.root_id
 WHERE r.active=1 AND f.album_id=NEW.album_id AND (f.id=NEW.id OR
  instr(lower(replace(NEW.path,char(92),'/')),rtrim(lower(replace(f.path,char(92),'/')),'/')||'/')=1);
END;

-- The incarnation trigger is the common native/Python insertion boundary.
-- It runs after the identity exists; no dependence on AFTER INSERT ordering.
CREATE TRIGGER IF NOT EXISTS fusion_folder_recycle_new_photo AFTER INSERT ON fusion_file_incarnations
BEGIN
 INSERT OR IGNORE INTO fusion_trash_revisions(file_id) VALUES(NEW.file_id);
 INSERT OR IGNORE INTO fusion_photo_state(file_id,trashed,trashed_at)
 SELECT NEW.file_id,1,strftime('%s','now') WHERE EXISTS (
  SELECT 1 FROM fusion_folder_recycle_scopes s JOIN fusion_folder_recycle_roots r ON r.group_id=s.group_id
  JOIN afiles a ON a.folder_id=s.folder_id WHERE a.id=NEW.file_id AND r.active=1);
 UPDATE fusion_photo_state SET trashed=1,trashed_at=strftime('%s','now') WHERE file_id=NEW.file_id AND trashed=0 AND EXISTS (
  SELECT 1 FROM fusion_folder_recycle_scopes s JOIN fusion_folder_recycle_roots r ON r.group_id=s.group_id
  JOIN afiles a ON a.folder_id=s.folder_id WHERE a.id=NEW.file_id AND r.active=1);
 INSERT OR IGNORE INTO fusion_folder_recycle_members(group_id,file_id,incarnation,was_trashed,expected_revision)
 SELECT s.group_id,NEW.file_id,NEW.token,
  CASE WHEN s.group_id=(SELECT s2.group_id FROM fusion_folder_recycle_scopes s2
   JOIN fusion_folder_recycle_roots r2 ON r2.group_id=s2.group_id
   JOIN fusion_folder_recycle_groups g2 ON g2.id=s2.group_id
   WHERE s2.folder_id=a.folder_id AND r2.active=1 ORDER BY g2.created_at,g2.id LIMIT 1) THEN 0 ELSE 1 END,
  (SELECT value FROM fusion_trash_revisions WHERE file_id=NEW.file_id)
 FROM fusion_folder_recycle_scopes s JOIN fusion_folder_recycle_roots r ON r.group_id=s.group_id
 JOIN afiles a ON a.folder_id=s.folder_id WHERE a.id=NEW.file_id AND r.active=1;
END;

CREATE TRIGGER IF NOT EXISTS fusion_folder_recycle_root_insert AFTER INSERT ON fusion_folder_recycle_roots
BEGIN UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_folder_recycle_root_update AFTER UPDATE ON fusion_folder_recycle_roots
BEGIN UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_folder_recycle_root_delete AFTER DELETE ON fusion_folder_recycle_roots
BEGIN UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1; END;
