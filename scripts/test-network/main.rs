#[path="../../src-tauri/src/t_network.rs"] mod t_network;
fn main() {
    let addresses=t_network::inventory().expect("actual OS network inventory");
    let auto=t_network::resolve("10.0.0.42","auto",&addresses).unwrap();
    let listener=std::net::TcpListener::bind((auto.as_str(),0)).expect("resolved address belongs to this PC");
    assert!(t_network::resolve("10.0.0.42","manual",&addresses).is_err());
    let report=serde_json::json!({"passed":true,"scope":"Real Windows IP Helper API plus ephemeral actual socket bind; no OS network changes or personal service/config writes","addresses":addresses,"resolved":auto,"bound":listener.local_addr().unwrap().to_string()});
    std::fs::write(std::env::args().nth(1).expect("report path"),serde_json::to_vec_pretty(&report).unwrap()).unwrap();
    println!("PASS actual Windows inventory and socket bind");
}
