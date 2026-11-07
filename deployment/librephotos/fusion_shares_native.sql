-- Stable native album incarnations. Sharing keeps references, not a photo copy.
CREATE TABLE IF NOT EXISTS fusion_album_incarnations (
 kind TEXT NOT NULL CHECK(kind IN ('root','album')),
 local_id INTEGER NOT NULL,
 token TEXT NOT NULL,
 PRIMARY KEY(kind,local_id)
);
INSERT OR IGNORE INTO fusion_album_incarnations SELECT 'root',id,lower(hex(randomblob(16))) FROM albums;
INSERT OR IGNORE INTO fusion_album_incarnations SELECT 'album',id,lower(hex(randomblob(16))) FROM acollections;
CREATE TRIGGER IF NOT EXISTS fusion_share_root_insert AFTER INSERT ON albums
BEGIN INSERT OR REPLACE INTO fusion_album_incarnations VALUES('root',NEW.id,lower(hex(randomblob(16)))); END;
CREATE TRIGGER IF NOT EXISTS fusion_share_root_delete AFTER DELETE ON albums
BEGIN DELETE FROM fusion_album_incarnations WHERE kind='root' AND local_id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS fusion_share_album_insert AFTER INSERT ON acollections
BEGIN INSERT OR REPLACE INTO fusion_album_incarnations VALUES('album',NEW.id,lower(hex(randomblob(16)))); END;
CREATE TRIGGER IF NOT EXISTS fusion_share_album_delete AFTER DELETE ON acollections
BEGIN DELETE FROM fusion_album_incarnations WHERE kind='album' AND local_id=OLD.id; END;
