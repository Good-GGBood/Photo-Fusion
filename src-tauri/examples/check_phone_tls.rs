//! End-to-end fixture for scripts/test-phone-tls.py. No desktop profile or real photos.
#[path = "../src/t_mobile/tls.rs"]
mod tls;

fn main() {
    let args:Vec<_>=std::env::args_os().collect();
    let py=std::path::Path::new(&args[1]);
    let dir=std::path::Path::new(&args[2]);
    let first=tls::start(py,dir,std::net::Ipv4Addr::LOCALHOST,8000,18000).unwrap();
    let second=tls::start(py,dir,std::net::Ipv4Addr::LOCALHOST,8765,18765).unwrap();
    assert_eq!(first.code,second.code);
    println!("{}",first.code);
    let mut line=String::new();
    std::io::stdin().read_line(&mut line).unwrap();
}
