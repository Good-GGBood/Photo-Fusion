-- Change tracking shared by native desktop writes and mobile API writes.
CREATE TRIGGER IF NOT EXISTS fusion_revision_afiles_insert AFTER INSERT ON afiles
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afiles_update AFTER UPDATE ON afiles
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afiles_delete AFTER DELETE ON afiles
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(OLD.id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_fusion_photo_state_insert AFTER INSERT ON fusion_photo_state
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_fusion_photo_state_update AFTER UPDATE ON fusion_photo_state
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_fusion_photo_state_delete AFTER DELETE ON fusion_photo_state
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(OLD.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afile_tags_insert AFTER INSERT ON afile_tags
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afile_tags_update AFTER UPDATE ON afile_tags
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afile_tags_delete AFTER DELETE ON afile_tags
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(OLD.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_atags_insert AFTER INSERT ON atags
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_atags_update AFTER UPDATE ON atags
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value)
 SELECT file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1) FROM afile_tags WHERE tag_id=NEW.id
 ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_atags_delete AFTER DELETE ON atags
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afolders_insert AFTER INSERT ON afolders
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afolders_update AFTER UPDATE ON afolders
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_afolders_delete AFTER DELETE ON afolders
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_albums_insert AFTER INSERT ON albums
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_albums_update AFTER UPDATE ON albums
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_albums_delete AFTER DELETE ON albums
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_acollections_insert AFTER INSERT ON acollections
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_acollections_update AFTER UPDATE ON acollections
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_acollections_delete AFTER DELETE ON acollections
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_acollections_files_insert AFTER INSERT ON acollections_files
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_acollections_files_update AFTER UPDATE ON acollections_files
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_revision_acollections_files_delete AFTER DELETE ON acollections_files
BEGIN
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
