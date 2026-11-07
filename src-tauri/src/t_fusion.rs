// SPDX-License-Identifier: GPL-3.0-or-later
//! Photo Fusion additive catalog extension. Originals are never modified here.
use crate::{t_cmds, t_sqlite};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

fn initialize(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(include_str!("fusion_schema.sql")).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Snapshot { revision: i64, data: Option<Value> }

#[tauri::command]
pub fn fusion_load(library_id: String) -> Result<Snapshot, String> {
    t_cmds::with_current_library(&library_id, || {
        let conn = t_sqlite::open_conn()?;
        initialize(&conn)?;
        let (revision, data): (i64, String) = conn.query_row(
            "SELECT revision, data FROM fusion_metadata WHERE id = 1", [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).map_err(|e| e.to_string())?;
        Ok(Snapshot { revision, data: serde_json::from_str(&data).map_err(|e| e.to_string())? })
    })
}

#[tauri::command]
pub fn fusion_save(library_id: String, revision: i64, data: Value) -> Result<i64, String> {
    if !data.is_object() || data.get("version").and_then(Value::as_i64) != Some(1) {
        return Err("Unsupported Fusion metadata version".into());
    }
    let json = serde_json::to_string(&data).map_err(|e| e.to_string())?;
    if json.len() > 16 * 1024 * 1024 { return Err("Fusion metadata exceeds 16 MiB".into()); }
    t_cmds::with_current_library(&library_id, || {
        let conn = t_sqlite::open_conn()?;
        initialize(&conn)?;
        let changed = conn.execute(
            "UPDATE fusion_metadata SET data = ?1, revision = revision + 1 WHERE id = 1 AND revision = ?2",
            params![json, revision],
        ).map_err(|e| e.to_string())?;
        if changed != 1 { return Err("整理信息已被其他窗口更新，请重新加载后再保存。".into()); }
        Ok(revision + 1)
    })
}

#[tauri::command]
pub fn fusion_query_files(library_id: String, params: t_sqlite::SmartQueryParams, offset: i64, limit: i64) -> Result<Vec<t_sqlite::AFile>, String> {
    if offset < 0 || !(1..=1000).contains(&limit) { return Err("Invalid catalog page".into()); }
    t_cmds::with_current_library(&library_id, || t_sqlite::AFile::get_smart_query_files(&params, offset, limit))
}

#[tauri::command]
pub fn fusion_create_tag(library_id: String, name: String) -> Result<t_sqlite::ATag, String> {
    t_cmds::with_current_library(&library_id, || t_sqlite::ATag::add(&name, None))
}

#[tauri::command]
pub fn fusion_apply_tags(library_id: String, file_ids: Vec<i64>, tag_ids: Vec<i64>) -> Result<usize, String> {
    t_cmds::with_current_library(&library_id, || {
        t_sqlite::ATag::apply_to_files(&file_ids, &tag_ids, &[]).map(|items| items.len())
    })
}

#[tauri::command]
pub fn fusion_save_event(library_id: String, event_key: String, name: String, file_ids: Vec<i64>) -> Result<i64, String> {
    if name.trim().is_empty() || name.chars().count() > 255 || event_key.len() > 200 || file_ids.len() < 2 || file_ids.len() > 100_000 {
        return Err("Invalid event album".into());
    }
    t_cmds::with_current_library(&library_id, || {
        let mut conn = t_sqlite::open_conn()?;
        initialize(&conn)?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let selected: HashSet<i64> = file_ids.into_iter().collect();
        // Reuse the oldest overlapping generated album whose members all still
        // belong to this event. This also handles an earlier photo being removed.
        let candidates: Vec<i64> = {
            let mut stmt = tx.prepare("SELECT DISTINCT c.id FROM fusion_events e JOIN acollections c ON c.id=e.collection_id ORDER BY c.id").map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
            rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        let exact: Option<i64> = tx.query_row(
            "SELECT c.id FROM fusion_events e JOIN acollections c ON c.id=e.collection_id WHERE e.event_key=?1", [&event_key], |r| r.get(0),
        ).optional().map_err(|e| e.to_string())?;
        let mut target = None;
        for id in candidates {
            let mut stmt = tx.prepare("SELECT file_id FROM acollections_files WHERE collection_id=?1").map_err(|e| e.to_string())?;
            let members = stmt.query_map([id], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())?
                .collect::<Result<HashSet<_>, _>>().map_err(|e| e.to_string())?;
            if (!members.is_empty() && members.is_subset(&selected)) || (members.is_empty() && exact == Some(id)) {
                target = Some(id); break;
            }
        }
        let now = chrono::Utc::now().timestamp();
        let id = match target {
            Some(id) => id,
            None => {
                tx.execute("INSERT INTO acollections(name,sort_order,created_at,updated_at) VALUES(?1,COALESCE((SELECT MAX(sort_order)+1 FROM acollections),0),?2,?2)", params![name.trim(),now]).map_err(|e| e.to_string())?;
                tx.last_insert_rowid()
            }
        };
        for file_id in selected {
            tx.execute("INSERT OR IGNORE INTO acollections_files(collection_id,file_id,added_at) SELECT ?1,id,?3 FROM afiles WHERE id=?2", params![id,file_id,now]).map_err(|e| e.to_string())?;
        }
        tx.execute("UPDATE acollections SET updated_at=?1 WHERE id=?2", params![now,id]).map_err(|e| e.to_string())?;
        tx.execute("INSERT INTO fusion_events(event_key,collection_id) VALUES(?1,?2) ON CONFLICT(event_key) DO UPDATE SET collection_id=excluded.collection_id", params![event_key,id]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{t_config, t_image, t_utils};

    // Run this test alone: the real catalog uses a process-wide library context.
    // A fresh app identifier keeps the fixture separate from all user libraries.
    #[test]
    fn native_catalog_round_trip() {
        let runtime=tokio::runtime::Runtime::new().unwrap();
        let _entered=runtime.enter();
        crate::t_video::init_test_ffmpeg_path();
        let identifier = format!("local.photofusion.qa.{}", uuid::Uuid::new_v4());
        t_config::set_app_identifier(&identifier);
        t_sqlite::create_db().unwrap();
        let root = t_config::get_app_data_dir().unwrap().join("generated-photos");
        std::fs::create_dir_all(&root).unwrap();
        for name in ["旅行照片.jpg", "家庭照片.png"] {
            image::RgbImage::from_pixel(800, 600, image::Rgb([63, 132, 112]))
                .save(root.join(name)).unwrap();
        }
        let root_str = root.to_str().unwrap();
        let album = t_sqlite::Album::add_album_to_db(root_str).unwrap();
        let folder = t_sqlite::AFolder::add_to_db(album.id.unwrap(), root_str).unwrap();
        let (files, added, _) = t_utils::get_folder_files(0, 0, 0, folder.id.unwrap(), root_str, false);
        assert_eq!((files.len(), added), (2, 2), "real scanner must index Chinese filenames");
        let ids: Vec<i64> = files.iter().map(|file| file.id.unwrap()).collect();
        for file in &files {
            let path = root.join(&file.name);
            assert_eq!(t_image::get_image_dimensions(path.to_str().unwrap()).unwrap(), (800, 600));
            let thumbnail = t_image::get_image_thumbnail(path.to_str().unwrap(), 1, 160).unwrap().unwrap();
            let decoded = image::load_from_memory(&thumbnail).unwrap();
            assert_eq!(decoded.width(), 160);
        }

        let library = "default".to_string();
        let snapshot = fusion_load(library.clone()).unwrap();
        assert_eq!(snapshot.revision, 0);
        assert!(snapshot.data.is_none());
        let tag = fusion_create_tag(library.clone(), "旅行".into()).unwrap();
        assert_eq!(fusion_apply_tags(library.clone(), ids.clone(), vec![tag.id]).unwrap(), 2);
        let data = serde_json::json!({"version":1,"fields":[{"id":"note","name":"备注","type":"text"}],
            "assetFields":{ids[0].to_string():{"note":"中文字段已保存"}},"tagParents":{},"tagAliases":{},"remote":{"baseUrl":""}});
        assert_eq!(fusion_save(library.clone(), 0, data.clone()).unwrap(), 1);
        assert!(fusion_save(library.clone(), 0, data.clone()).is_err(), "stale writes must fail");
        assert!(fusion_save(library.clone(), 1, serde_json::json!({"version":99})).is_err());
        assert!(fusion_load("wrong-library".into()).is_err());

        // Exercise the exact query contract imported by the desktop adapter.
        let query: t_sqlite::SmartQueryParams = serde_json::from_str(include_str!(
            "../../src-vite/src/fusion/catalog-query.json"
        )).unwrap();
        assert_eq!(fusion_query_files(library.clone(), query, 0, 500).unwrap().len(), 2);
        let collection = fusion_save_event(library.clone(), "gap:36:first:1".into(), "旅行事件".into(), ids.clone()).unwrap();
        assert_eq!(fusion_save_event(library.clone(), "gap:36:first:1".into(), "旅行事件".into(), ids).unwrap(), collection);
        // Drop pooled connections and reopen the on-disk database, as on restart.
        t_sqlite::clear_conn_pool();
        let restored = fusion_load(library).unwrap();
        assert_eq!(restored.revision, 1);
        assert_eq!(restored.data.unwrap(), data);
        let conn = t_sqlite::open_conn().unwrap();
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM afile_tags", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM acollections", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM acollections_files WHERE collection_id=?1", [collection], |r| r.get::<_, i64>(0)).unwrap(), 2);
        assert_eq!(conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok");
        let discovered_root = t_config::get_app_data_dir().unwrap().join("discovered-album");
        crate::t_discovery::tests::verify_import("default", &discovered_root);
        if let Ok(path) = std::env::var("FUSION_NETWORK_FIXTURE") {
            let fixture: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            let received = std::path::PathBuf::from(fixture["target"].as_str().unwrap());
            let imported = crate::t_discovery::import_paths("default", vec![received], |_| Ok(())).unwrap();
            let imported = serde_json::to_value(imported).unwrap();
            let album_id = imported["albums"][0]["id"].as_i64().unwrap();
            let photo = fixture["files"].as_array().unwrap().iter().map(|p| std::path::PathBuf::from(p.as_str().unwrap())).find(|p| p.extension().and_then(|e|e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("jpg"))).unwrap();
            let parent = photo.parent().unwrap().to_str().unwrap();
            let folder = t_sqlite::AFolder::add_to_db(album_id, parent).unwrap();
            let (received_files, added, _) = t_utils::get_folder_files(0, 0, 0, folder.id.unwrap(), parent, false);
            assert!(added >= 2, "received JPEG and MOV must enter the actual native catalog");
            assert!(received_files.iter().any(|f| f.name == "IMG_0090.JPG"));
            assert!(received_files.iter().any(|f| f.name == "IMG_0090.MOV"));
            assert_eq!(t_image::get_image_dimensions(photo.to_str().unwrap()).unwrap(), (160,120));
            let thumb=t_image::get_image_thumbnail(photo.to_str().unwrap(),1,80).unwrap().unwrap();
            assert_eq!(image::load_from_memory(&thumb).unwrap().width(),80);
            println!("Network receiver originals entered real SQLite catalog and generated a thumbnail.");
        }
        println!("Native catalog verified: {}", root.display());
    }
}
