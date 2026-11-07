//! Test-only CLI: real production transfer code, isolated paths supplied by QA.
#[path = "../../src-tauri/src/t_model_download.rs"]
mod t_model_download;
#[path = "../../src-tauri/src/t_model_pack.rs"]
mod t_model_pack;
use t_model_download as transfer;
use serde_json::json;
use std::{path::PathBuf, time::Duration};

#[tokio::main]
async fn main() {
    let args: Vec<_> = std::env::args().collect();
    let spec: serde_json::Value = serde_json::from_slice(&std::fs::read(&args[1]).unwrap()).unwrap();
    if let Some(operation) = spec["operation"].as_str() {
        let pack = t_model_pack::Pack::new(PathBuf::from(spec["parent"].as_str().unwrap()));
        let (_sender, cancellation) = transfer::Cancellation::new();
        if operation == "busy" {
            println!("{}", match pack.busy() {Ok(busy)=>json!({"ok":true,"busy":busy}),Err(error)=>json!({"ok":false,"error":error})});
            return;
        }
        let result = pack.lock().and_then(|lock| {
            match operation {
                "lock" => {
                    std::fs::write(spec["ready"].as_str().unwrap(), b"locked").unwrap();
                    std::thread::sleep(Duration::from_millis(spec["holdMs"].as_u64().unwrap_or(1000)));
                    Ok(())
                }
                "recover" => pack.recover(&lock, &cancellation),
                "install" => {
                    let artifacts: Vec<transfer::Artifact> = serde_json::from_value(spec["artifacts"].clone()).unwrap();
                    let paths = artifacts.iter().map(|a| a.paths(&pack.cache()).unwrap().1).collect::<Vec<_>>();
                    pack.install(&lock, &artifacts, &paths, &cancellation,
                        |_| if spec["invalidEngine"] == true { Err("invalid test engine".into()) } else { Ok(()) },
                        || if spec["pauseBeforeCommit"] == true { Err(transfer::PAUSED.into()) } else { Ok(()) })
                }
                _ => Err("unknown test operation".into()),
            }
        });
        println!("{}", match result { Ok(())=>json!({"ok":true}), Err(error)=>json!({"ok":false,"error":error}) });
        return;
    }
    let artifact: transfer::Artifact = serde_json::from_value(spec["artifact"].clone()).unwrap();
    let cache = PathBuf::from(spec["cache"].as_str().unwrap());
    let timeout = Duration::from_millis(spec["timeoutMs"].as_u64().unwrap_or(2000));
    let pause = spec["pauseAfterBytes"].as_u64().unwrap_or(u64::MAX);
    let (sender, cancellation) = transfer::Cancellation::new();
    if let Some(milliseconds)=spec["pauseAfterMs"].as_u64() {
        let timed_sender=sender.clone();tokio::spawn(async move {tokio::time::sleep(Duration::from_millis(milliseconds)).await;let _=timed_sender.send(true);});
    }
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut last = (0,0);
    let mut first_bytes = None;
    let mut retries=Vec::new();
    let result = transfer::download_with_retry(&client, &artifact, &cache, &cancellation, timeout,
        spec["attempts"].as_u64().unwrap_or(1).min(3) as u8,Duration::from_millis(spec["backoffMs"].as_u64().unwrap_or(20)), |event| {
        match event {
            transfer::TransferEvent::Progress {bytes:done,total}=>{
                first_bytes.get_or_insert(done);last=(done,total);
                if done>=pause {let _=sender.send(true);}
            }
            transfer::TransferEvent::Retrying {attempt,error}=>retries.push(json!({"attempt":attempt,"error":error,"bytes":last.0})),
        }
    }).await;
    println!("{}", match result {
        Ok(path) => json!({"ok":true,"path":path,"bytes":last.0,"total":last.1,"firstBytes":first_bytes,"retries":retries}),
        Err(error) => json!({"ok":false,"error":error.message,"retryable":error.retryable,"bytes":last.0,"total":last.1,"firstBytes":first_bytes,"retries":retries}),
    });
}
