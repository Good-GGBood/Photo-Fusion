-- Tag identities survive rename, but an inserted/recycled row is a new tag.
CREATE TABLE IF NOT EXISTS fusion_tag_incarnations (
 tag_id INTEGER PRIMARY KEY REFERENCES atags(id) ON DELETE CASCADE,
 token TEXT NOT NULL
);
INSERT OR IGNORE INTO fusion_tag_incarnations(tag_id,token)
 SELECT id,lower(hex(randomblob(16))) FROM atags;
CREATE TRIGGER IF NOT EXISTS fusion_tag_incarnation_insert AFTER INSERT ON atags
BEGIN
 INSERT OR REPLACE INTO fusion_tag_incarnations(tag_id,token)
 VALUES(NEW.id,lower(hex(randomblob(16))));
END;
CREATE TRIGGER IF NOT EXISTS fusion_tag_incarnation_delete AFTER DELETE ON atags
BEGIN DELETE FROM fusion_tag_incarnations WHERE tag_id=OLD.id; END;
-- Receipt and membership change commit together. Retrying a lost reply cannot
-- reapply an old selection over a later desktop edit or resurrect deleted tags.
CREATE TABLE IF NOT EXISTS fusion_photo_tag_receipts (
 user_id INTEGER NOT NULL,
 operation_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 result TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,operation_id)
);
