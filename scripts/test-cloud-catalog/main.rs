//! Test-only IPC bridge: exercises the actual Rust route builder, no credentials.
use std::io::Read;
fn main(){
    let mut source=String::new();std::io::stdin().read_to_string(&mut source).unwrap();
    let input:serde_json::Value=serde_json::from_str(&source).unwrap();
    if input["action"]=="sharing-media"{
        match photo_fusion_catalog_contract_tests::media_path(input["payload"]["media"].as_str().unwrap_or("")){
            Ok((path,video))=>println!("{}",serde_json::json!(["MEDIA",path,{"video":video}])),
            Err(error)=>{eprintln!("{error}");std::process::exit(1);}
        }
        return;
    }
    if input["action"]=="sharing-link"{
        match photo_fusion_catalog_contract_tests::link_path(&input["payload"]){
            Ok(path)=>println!("{}",serde_json::json!(["LINK",path,null])),
            Err(error)=>{eprintln!("{error}");std::process::exit(1);}
        }
        return;
    }
    let result=photo_fusion_catalog_contract_tests::request(input["action"].as_str().unwrap(),&input["payload"],input["user"].as_i64().unwrap());
    match result {Ok(value)=>println!("{}",serde_json::to_string(&value).unwrap()),Err(error)=>{eprintln!("{error}");std::process::exit(1);}}
}
