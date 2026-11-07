//! Test-only native scan/calendar seam for the bounded generated media fixture.
use crate::{t_config,t_sqlite,t_storage,t_utils};
use serde_json::{Value,json};
use std::path::Path;

fn query(data:&Value)->Result<t_sqlite::QueryParams,String> {
    let mut value=json!({"searchFileName":"","searchFileType":0,"sortType":0,"sortOrder":0,
        "searchAllSubfolders":"","searchFolder":"","startDate":0,"endDate":0,"calendarSort":0,
        "make":"","model":"","lensMake":"","lensModel":"","locationAdmin1":"","locationName":"",
        "isFavorite":false,"rating":-1,"tagId":0,"personId":0});
    if let Some(parameters)=data.get("query").and_then(Value::as_object) {
        for (key,item) in parameters {value[key]=item.clone();}
    }
    serde_json::from_value(value).map_err(|e|e.to_string())
}

pub(super) fn execute(manifest:&Value,action:&str,data:&Value)->Result<Value,String> {
    let config=t_config::load_app_config()?;
    if config.current_library_id!="one"||data["library"].as_str()!=Some("one") {
        return Err("Generated time fixture only serves its explicit one catalog".into());
    }
    let library=manifest["libraries"].as_array().and_then(|rows|rows.iter().find(|r|r["id"]=="one")).ok_or("fixture catalog")?;
    let database=t_storage::get_library_db_path_from_config(&config,"one")?;
    if std::fs::canonicalize(&database).map_err(|e|e.to_string())?!=std::fs::canonicalize(library["database"].as_str().ok_or("fixture database")?).map_err(|e|e.to_string())? {return Err("fixture identity".into());}
    if action=="capture_time_scan" {
        let name=data["name"].as_str().ok_or("fixture filename")?;
        if Path::new(name).components().count()!=1 || !matches!(Path::new(name).components().next(),Some(std::path::Component::Normal(_))) {return Err("fixture filename".into());}
        let declared_root=library["uploadPath"].as_str().ok_or("fixture root")?;
        let root=std::fs::canonicalize(declared_root).map_err(|e|e.to_string())?;
        let original=Path::new(declared_root).join(name);
        let canonical=std::fs::canonicalize(&original).map_err(|e|e.to_string())?;
        if !canonical.starts_with(&root) {return Err("fixture outside root".into());}
        let path=original.to_str().ok_or("fixture path")?;
        let folder=t_sqlite::AFolder::fetch(declared_root)?.ok_or("fixture missing folder")?;
        let kind=t_utils::get_file_type(path).ok_or("fixture format")?;
        let (file,status)=t_sqlite::AFile::add_to_db(folder.id.ok_or("fixture folder id")?,path,kind,chrono::Utc::now().timestamp_millis())?;
        return Ok(json!({"file":file,"scan_status":status}));
    }
    if action=="capture_time_snapshot" {
        let params=query(data)?;
        let smart:t_sqlite::SmartQueryParams=serde_json::from_value(data.get("smart").cloned().unwrap_or_else(||json!({"rules":[],"sortType":0,"sortOrder":0}))).map_err(|e|e.to_string())?;
        let file=match data["file_id"].as_i64() {Some(id)=>t_sqlite::AFile::get_file_info(id)?,None=>None};
        return Ok(json!({"file":file,
            "days":t_sqlite::AFile::get_taken_dates(params.calendar_sort)?,
            "ids":t_sqlite::AFile::get_query_file_ids(&params)?,
            "timeline":t_sqlite::AFile::get_query_time_line(&params)?,
            "smart_ids":t_sqlite::AFile::get_smart_query_file_ids(&smart)?,
            "smart_timeline":t_sqlite::AFile::get_smart_query_time_line(&smart)?}));
    }
    Err("Unknown generated time fixture operation".into())
}
