//! Integrated desktop client, identity and native catalog bindings for LibrePhotos.
pub mod api;
pub mod catalog;
pub mod host;
mod native;
mod smart;
mod scenes;
mod search;
mod faces;
mod media;
#[cfg(test)]
mod discovery_candidate;
#[cfg(test)]
mod smart_fixture;
#[cfg(test)]
mod people_fixture;
#[cfg(test)]
mod media_fixture;
#[cfg(test)]
mod capture_time_fixture;
#[cfg(test)]
mod scenes_fixture;
#[cfg(test)]
mod semantic_fixture;
mod catalog_contract;
mod sharing_contract;
mod identity;
pub mod library;
pub mod view;
use std::sync::Mutex;

#[derive(Clone)]
pub(crate) struct Session {
    origin:String,
    access:String,
    refresh:String,
    user_id:i64,
}
#[derive(Default)]
pub struct CloudState {
    pub(crate) native_bridge:Mutex<Option<native::Bridge>>,
    pub(crate) desktop_lock:tokio::sync::Mutex<()>,
    pub(crate) desktop_ready:Mutex<Option<String>>,
    session:Mutex<Option<Session>>,
    auth_lock:tokio::sync::Mutex<()>,
    theme:Mutex<serde_json::Value>,
    view_lock:Mutex<()>,
    catalog_stamp:Mutex<std::collections::HashMap<String,String>>,
}
