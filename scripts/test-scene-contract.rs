//! Small test CLI includes the shipped route builder rather than a parallel map.
#[path="../src-tauri/src/t_cloud/sharing_contract.rs"] mod sharing_contract;
#[path="../src-tauri/src/t_cloud/catalog_contract.rs"] mod catalog_contract;
use std::io::Read;
fn main(){
 let mut input=String::new();std::io::stdin().read_to_string(&mut input).unwrap();let v:serde_json::Value=serde_json::from_str(&input).unwrap();
 let result=catalog_contract::request(v["action"].as_str().unwrap(),&v["payload"],v["user"].as_i64().unwrap()).unwrap();
 println!("{}",serde_json::to_string(&result).unwrap());
}
#[cfg(test)]mod tests{
 use super::*;use serde_json::json;
 #[test]fn scene_paths_do_not_accept_client_urls_or_zero_identity(){
  assert_eq!(catalog_contract::request("scenes",&json!({}),1).unwrap().1,"albums/thing/list/?page=1&page_size=100");
  assert_eq!(catalog_contract::request("scene",&json!({"id":3,"url":"https://example.com"}),1).unwrap().1,"albums/thing/3/");
  assert!(catalog_contract::request("scene",&json!({"id":0}),1).is_err());
  assert!(catalog_contract::request("scene-refresh",&json!({}),0).is_err());
  let (m,p,b)=catalog_contract::request("scene-refresh",&json!({"libraries":["unauthorized"]}),1).unwrap();assert_eq!((m.as_str(),p.as_str()),("POST","scenes/refresh/"));assert_eq!(b,Some(json!({})));
 }
}
