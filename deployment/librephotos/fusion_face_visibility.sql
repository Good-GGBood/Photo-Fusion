-- Native avatar caches cannot retain a newly hidden/trashed person's cover.
-- Run after the common photo state and original face tables are initialized.
CREATE TRIGGER IF NOT EXISTS fusion_face_photo_visibility_insert AFTER INSERT ON fusion_photo_state BEGIN
 UPDATE persons SET thumbnail=NULL WHERE id IN(SELECT person_id FROM faces WHERE file_id=NEW.file_id);
END;
CREATE TRIGGER IF NOT EXISTS fusion_face_photo_visibility_update AFTER UPDATE OF hidden,trashed ON fusion_photo_state BEGIN
 UPDATE persons SET thumbnail=NULL WHERE id IN(SELECT person_id FROM faces WHERE file_id=NEW.file_id);
END;
CREATE TRIGGER IF NOT EXISTS fusion_face_photo_visibility_delete AFTER DELETE ON fusion_photo_state BEGIN
 UPDATE persons SET thumbnail=NULL WHERE id IN(SELECT person_id FROM faces WHERE file_id=OLD.file_id);
END;
CREATE TRIGGER IF NOT EXISTS fusion_face_folder_visibility AFTER UPDATE OF is_excluded_from_search ON afolders BEGIN
 UPDATE persons SET thumbnail=NULL WHERE id IN(SELECT f.person_id FROM faces f JOIN afiles a ON a.id=f.file_id WHERE a.folder_id=NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS fusion_face_album_visibility AFTER UPDATE OF file_types,small_image_filter,excluded_folders ON albums BEGIN
 UPDATE persons SET thumbnail=NULL WHERE id IN(SELECT f.person_id FROM faces f JOIN afiles a ON a.id=f.file_id JOIN afolders b ON b.id=a.folder_id WHERE b.album_id=NEW.id);
END;
