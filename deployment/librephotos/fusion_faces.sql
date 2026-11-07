-- Review state augments the original native faces/persons, never a second index.
CREATE TABLE IF NOT EXISTS fusion_face_state (
 face_id INTEGER PRIMARY KEY REFERENCES faces(id) ON DELETE CASCADE,
 manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1)),
 ignored INTEGER NOT NULL DEFAULT 0 CHECK(ignored IN (0,1)),
 deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
 incarnation TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
 revision INTEGER NOT NULL DEFAULT 1,
 updated_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER))
);
CREATE TABLE IF NOT EXISTS fusion_person_state (
 person_id INTEGER PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
 incarnation TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
 revision INTEGER NOT NULL DEFAULT 1,
 updated_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER))
);
CREATE TABLE IF NOT EXISTS fusion_people_receipts (
 user_id INTEGER NOT NULL,
 operation_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 result TEXT NOT NULL,
 photos TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,operation_id)
);
CREATE TABLE IF NOT EXISTS fusion_face_scans (
 file_id INTEGER PRIMARY KEY REFERENCES afiles(id) ON DELETE CASCADE,
 size INTEGER NOT NULL,
 modified_at INTEGER NOT NULL,
 width INTEGER NOT NULL,
 height INTEGER NOT NULL,
 orientation INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS fusion_catalog_revision(id INTEGER PRIMARY KEY CHECK(id=1),value INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO fusion_catalog_revision(id,value) VALUES(1,0);
CREATE TABLE IF NOT EXISTS fusion_photo_versions(file_id INTEGER PRIMARY KEY,value INTEGER NOT NULL);
INSERT OR IGNORE INTO fusion_face_state(face_id) SELECT id FROM faces;
INSERT OR IGNORE INTO fusion_person_state(person_id) SELECT id FROM persons;
CREATE TRIGGER IF NOT EXISTS fusion_faces_insert AFTER INSERT ON faces BEGIN
 INSERT OR IGNORE INTO fusion_face_state(face_id) VALUES(NEW.id);
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1)) ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_faces_update AFTER UPDATE OF bbox,person_id,file_id ON faces BEGIN
 INSERT OR IGNORE INTO fusion_face_state(face_id) VALUES(NEW.id);
 UPDATE fusion_face_state SET revision=revision+1,updated_at=CAST(strftime('%s','now') AS INTEGER) WHERE face_id=NEW.id;
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(NEW.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1)) ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(OLD.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1)) ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
 UPDATE persons SET thumbnail=NULL WHERE id IN(OLD.person_id,NEW.person_id);
END;
CREATE TRIGGER IF NOT EXISTS fusion_faces_delete AFTER DELETE ON faces BEGIN
 DELETE FROM fusion_face_state WHERE face_id=OLD.id;
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) VALUES(OLD.file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1)) ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
 UPDATE persons SET thumbnail=NULL WHERE id=OLD.person_id;
END;
CREATE TRIGGER IF NOT EXISTS fusion_faces_review AFTER UPDATE OF manual,ignored,deleted ON fusion_face_state BEGIN
 UPDATE fusion_face_state SET revision=revision+1,updated_at=CAST(strftime('%s','now') AS INTEGER) WHERE face_id=NEW.face_id;
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) SELECT file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1) FROM faces WHERE id=NEW.face_id ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
 UPDATE persons SET thumbnail=NULL WHERE id IN(SELECT person_id FROM faces WHERE id=NEW.face_id);
END;
CREATE TRIGGER IF NOT EXISTS fusion_person_insert AFTER INSERT ON persons BEGIN
 INSERT OR IGNORE INTO fusion_person_state(person_id) VALUES(NEW.id);
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS fusion_person_update AFTER UPDATE OF name,cover_face_id ON persons BEGIN
 INSERT OR IGNORE INTO fusion_person_state(person_id) VALUES(NEW.id);
 UPDATE fusion_person_state SET revision=revision+1,updated_at=CAST(strftime('%s','now') AS INTEGER) WHERE person_id=NEW.id;
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
 INSERT INTO fusion_photo_versions(file_id,value) SELECT DISTINCT file_id,(SELECT value FROM fusion_catalog_revision WHERE id=1) FROM faces WHERE person_id=NEW.id ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS fusion_person_delete AFTER DELETE ON persons BEGIN
 DELETE FROM fusion_person_state WHERE person_id=OLD.id;
 UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
END;
