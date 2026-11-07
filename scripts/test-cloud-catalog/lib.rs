//! Use the same module hierarchy as the desktop; expose only its pure contracts.
#[path="../../src-tauri/src/t_cloud/sharing_contract.rs"]
mod sharing_contract;
#[path="../../src-tauri/src/t_cloud/catalog_contract.rs"]
mod catalog_contract;
pub use catalog_contract::request;
pub use sharing_contract::link_path;
pub use sharing_contract::media_path;
