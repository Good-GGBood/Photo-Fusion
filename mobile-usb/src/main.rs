use fusion_usb::{Request, emit, engine, providers};
use std::io::Read;

fn main() {
    let result = run();
    if let Err(error) = result {
        emit("error", serde_json::json!({"message":error}));
        std::process::exit(1);
    }
}
fn run() -> Result<(), String> {
    let mut input = String::new();
    std::io::stdin()
        .take(4 * 1024 * 1024)
        .read_to_string(&mut input)
        .map_err(|e| e.to_string())?;
    let request: Request = serde_json::from_str(&input).map_err(|e| e.to_string())?;
    match request.op.as_str() {
        "local-import" => {
            let mut source=fusion_usb::local::LocalSource::new(std::path::Path::new(&request.device.transport_id))?;
            emit("result",engine::import(&mut source,&request,|value|emit("progress",value))?);
        }
        "devices" => emit("result", providers::devices()),
        "pair" => emit("result", providers::pair(&request.device)?),
        "browse" => {
            engine::validate_remote(&request.path)?;
            let mut source = providers::connect(&request.device)?;
            emit(
                "result",
                serde_json::json!({"entries":source.list(&request.path)?}),
            );
        }
        "scan" | "import" => {
            let mut source = providers::connect(&request.device)?;
            if request.op == "scan" {
                let mut catalog = engine::scan(&mut *source, &request)?;
                catalog.entries = engine::selected_entries(&catalog, &request);
                emit("result", catalog);
            } else {
                emit(
                    "result",
                    engine::import(&mut *source, &request, |value| emit("progress", value))?,
                );
            }
        }
        _ => return Err("不支持的 USB 操作".into()),
    }
    Ok(())
}
