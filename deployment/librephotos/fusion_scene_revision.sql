-- One derived source generation/counter, shared by native and adapter writes.
-- Scene classification depends on visual inputs and native scan eligibility,
-- not progress timestamps, captions, favorites, tags or other bookkeeping.
CREATE TABLE IF NOT EXISTS fusion_scene_revision (
 id INTEGER PRIMARY KEY CHECK(id=1),generation TEXT NOT NULL,
 value INTEGER NOT NULL DEFAULT 0 CHECK(value>=0)
);
INSERT OR IGNORE INTO fusion_scene_revision(id,generation,value)
 VALUES(1,lower(hex(randomblob(16))),0);
CREATE TRIGGER IF NOT EXISTS fusion_scene_file_insert AFTER INSERT ON afiles
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_file_delete AFTER DELETE ON afiles
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_file_update
 AFTER UPDATE OF embeds,size,modified_at,file_type,folder_id,width,height,e_orientation,rotate,live_photo_video_id ON afiles
 WHEN OLD.embeds IS NOT NEW.embeds OR OLD.size IS NOT NEW.size
 OR OLD.modified_at IS NOT NEW.modified_at OR OLD.file_type IS NOT NEW.file_type
 OR OLD.folder_id IS NOT NEW.folder_id OR OLD.width IS NOT NEW.width
 OR OLD.height IS NOT NEW.height OR OLD.e_orientation IS NOT NEW.e_orientation
 OR OLD.rotate IS NOT NEW.rotate OR OLD.live_photo_video_id IS NOT NEW.live_photo_video_id
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_folder_insert AFTER INSERT ON afolders
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_folder_delete AFTER DELETE ON afolders
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_folder_update
 AFTER UPDATE OF path,album_id,is_excluded_from_search ON afolders
 WHEN OLD.path IS NOT NEW.path OR OLD.album_id IS NOT NEW.album_id
 OR OLD.is_excluded_from_search IS NOT NEW.is_excluded_from_search
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_album_insert AFTER INSERT ON albums
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_album_delete AFTER DELETE ON albums
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_album_update
 AFTER UPDATE OF path,file_types,small_image_filter,excluded_folders ON albums
 WHEN OLD.path IS NOT NEW.path OR OLD.file_types IS NOT NEW.file_types
 OR OLD.small_image_filter IS NOT NEW.small_image_filter
 OR OLD.excluded_folders IS NOT NEW.excluded_folders
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_incarnation_insert AFTER INSERT ON fusion_file_incarnations
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_incarnation_delete AFTER DELETE ON fusion_file_incarnations
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
CREATE TRIGGER IF NOT EXISTS fusion_scene_incarnation_update AFTER UPDATE OF token ON fusion_file_incarnations
 WHEN OLD.token IS NOT NEW.token
BEGIN UPDATE fusion_scene_revision SET value=value+1 WHERE id=1; END;
