-- Discovery bookkeeping over the SAME catalog, not another photo index/queue.
-- Per-photo versions already contain global catalog revisions. Indexing that
-- existing relation makes bounded delta reads possible, including tombstones.
CREATE INDEX IF NOT EXISTS fusion_discovery_photo_revision
 ON fusion_photo_versions(value,file_id);
CREATE INDEX IF NOT EXISTS fusion_discovery_folder_path
 ON afolders(path COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS fusion_discovery_photo_path
 ON afiles(folder_id,name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS fusion_discovery_file_inode
 ON afiles(inode) WHERE inode IS NOT NULL AND inode<>0;
-- Full filesystem identity is retained outside the legacy 64-bit inode column.
-- It enables safe path reconciliation after an old path disappears while
-- leaving existing catalogs and all afiles rows unchanged.
CREATE TABLE IF NOT EXISTS fusion_file_identity (
 file_id INTEGER PRIMARY KEY REFERENCES afiles(id) ON DELETE CASCADE,
 volume_id TEXT NOT NULL,
 object_id TEXT NOT NULL,
 sha256 TEXT
);
CREATE INDEX IF NOT EXISTS fusion_file_identity_lookup
 ON fusion_file_identity(volume_id,object_id,file_id);
CREATE TABLE IF NOT EXISTS fusion_discovery_policy (
 id INTEGER PRIMARY KEY CHECK(id=1),
 generation TEXT NOT NULL,
 value INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO fusion_discovery_policy(id,generation,value)
 VALUES(1,lower(hex(randomblob(16))),0);
CREATE TRIGGER IF NOT EXISTS fusion_discovery_album_insert AFTER INSERT ON albums
BEGIN UPDATE fusion_discovery_policy SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_discovery_album_delete AFTER DELETE ON albums
BEGIN UPDATE fusion_discovery_policy SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_discovery_album_policy
 AFTER UPDATE OF path,file_types,small_image_filter,excluded_folders ON albums
 WHEN OLD.path IS NOT NEW.path OR OLD.file_types IS NOT NEW.file_types
 OR OLD.small_image_filter IS NOT NEW.small_image_filter
 OR OLD.excluded_folders IS NOT NEW.excluded_folders
BEGIN UPDATE fusion_discovery_policy SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_discovery_folder_insert AFTER INSERT ON afolders
BEGIN UPDATE fusion_discovery_policy SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_discovery_folder_delete AFTER DELETE ON afolders
BEGIN UPDATE fusion_discovery_policy SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_discovery_folder_policy
 AFTER UPDATE OF path,album_id,is_excluded_from_search ON afolders
 WHEN OLD.path IS NOT NEW.path OR OLD.album_id IS NOT NEW.album_id
 OR OLD.is_excluded_from_search IS NOT NEW.is_excluded_from_search
BEGIN UPDATE fusion_discovery_policy SET value=value+1 WHERE id=1; END;
