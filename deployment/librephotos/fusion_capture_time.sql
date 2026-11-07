-- A manual capture time wins over metadata rereads, without writing originals.
-- Source time is refreshed atomically by scans so reset uses the latest source.
CREATE TABLE IF NOT EXISTS fusion_capture_time (
 file_id INTEGER PRIMARY KEY REFERENCES afiles(id) ON DELETE CASCADE,
 manual_seconds INTEGER NOT NULL,
 source_seconds INTEGER,
 updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS fusion_capture_time_receipts (
 user_id INTEGER NOT NULL,
 operation_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 file_id INTEGER NOT NULL,
 incarnation TEXT NOT NULL,
 result TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,operation_id)
);
CREATE TRIGGER IF NOT EXISTS fusion_capture_time_scan
AFTER UPDATE OF taken_date,e_date_time,modified_at,size ON afiles
WHEN EXISTS (
 SELECT 1 FROM fusion_capture_time t WHERE t.file_id=NEW.id AND (
  NEW.taken_date IS NOT t.manual_seconds OR
  NEW.e_date_time IS NOT OLD.e_date_time OR
  NEW.modified_at IS NOT OLD.modified_at OR NEW.size IS NOT OLD.size
 )
)
BEGIN
 UPDATE fusion_capture_time SET source_seconds=NEW.taken_date
 WHERE file_id=NEW.id;
 UPDATE afiles SET taken_date=(
  SELECT manual_seconds FROM fusion_capture_time WHERE file_id=NEW.id
 ) WHERE id=NEW.id AND taken_date IS NOT (
  SELECT manual_seconds FROM fusion_capture_time WHERE file_id=NEW.id
 );
END;
-- Even a manual override equal to the source changes the editable snapshot.
-- Delta sync must publish it without relying on a changed effective second.
CREATE TRIGGER IF NOT EXISTS fusion_capture_time_revision_insert AFTER INSERT ON fusion_capture_time
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_capture_time_revision_update AFTER UPDATE ON fusion_capture_time
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_capture_time_revision_delete AFTER DELETE ON fusion_capture_time
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(OLD.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
