CREATE TABLE IF NOT EXISTS fusion_local_ai_v1(
    file_id INTEGER PRIMARY KEY REFERENCES afiles(id) ON DELETE CASCADE,
    vector BLOB CHECK(vector IS NULL OR length(vector)=2048),
    printed TEXT
);
CREATE TABLE IF NOT EXISTS fusion_local_ai_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
INSERT OR IGNORE INTO fusion_local_ai_revision VALUES(1,0);
CREATE TRIGGER IF NOT EXISTS local_ai_insert AFTER INSERT ON fusion_local_ai_v1
BEGIN UPDATE fusion_local_ai_revision SET revision=revision+1; END;
CREATE TRIGGER IF NOT EXISTS local_ai_update AFTER UPDATE ON fusion_local_ai_v1
BEGIN UPDATE fusion_local_ai_revision SET revision=revision+1; END;
CREATE TRIGGER IF NOT EXISTS local_ai_delete AFTER DELETE ON fusion_local_ai_v1
BEGIN UPDATE fusion_local_ai_revision SET revision=revision+1; END;
CREATE TRIGGER IF NOT EXISTS local_ai_invalidate AFTER UPDATE OF size,modified_at,e_orientation,name,folder_id,file_type ON afiles
WHEN old.size IS NOT new.size OR old.modified_at IS NOT new.modified_at OR old.e_orientation IS NOT new.e_orientation
 OR old.name IS NOT new.name OR old.folder_id IS NOT new.folder_id OR old.file_type IS NOT new.file_type
BEGIN DELETE FROM fusion_local_ai_v1 WHERE file_id=old.id; END;
CREATE TRIGGER IF NOT EXISTS local_ai_forget AFTER DELETE ON afiles
BEGIN DELETE FROM fusion_local_ai_v1 WHERE file_id=old.id; END;
CREATE TRIGGER IF NOT EXISTS local_ai_reuse AFTER INSERT ON afiles
BEGIN DELETE FROM fusion_local_ai_v1 WHERE file_id=new.id; END;
