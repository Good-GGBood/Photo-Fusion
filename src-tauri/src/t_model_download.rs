//! Resumable, content-identified artifacts for the existing local AI engine.
//! Uses the incomplete-file / hash-before-publish design documented by
//! Hugging Face huggingface_hub; implemented with the project's existing deps.
use reqwest::header::{ACCEPT_ENCODING, CONTENT_ENCODING, CONTENT_RANGE, RANGE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{future::Future, io::Read, path::{Path, PathBuf}, time::Duration};
use tokio::{io::AsyncWriteExt, sync::watch};

const MAX_ARTIFACT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
// Short, complete HTTP responses avoid depending on a single connection for
// the whole 540 MB text model. Every segment still belongs to the pinned hash.
const TRANSFER_SEGMENT_BYTES: u64 = 1024 * 1024;
pub const PAUSED: &str = "Download canceled";

#[derive(Debug)]
pub struct TransferFailure { pub message:String, pub retryable:bool, retry_after:Option<Duration> }
impl From<String> for TransferFailure {
    fn from(message:String) -> Self { Self {message,retryable:false,retry_after:None} }
}
impl From<&str> for TransferFailure {
    fn from(message:&str) -> Self { message.to_owned().into() }
}
impl From<TransferFailure> for String {
    fn from(error:TransferFailure) -> Self { error.message }
}
impl std::fmt::Display for TransferFailure {
    fn fmt(&self,fmt:&mut std::fmt::Formatter<'_>) -> std::fmt::Result { self.message.fmt(fmt) }
}
impl TransferFailure {
    fn network(message:impl Into<String>) -> Self {
        let message=message.into();let retryable=message != PAUSED;Self {message,retryable,retry_after:None}
    }
}

pub enum TransferEvent {
    Progress { bytes:u64, total:u64 },
    Retrying { attempt:u8, error:String },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Artifact {
    pub name: String,
    pub url: String,
    pub sha256: String,
    pub size: Option<u64>,
}

impl Artifact {
    pub fn validate(&self) -> Result<(), String> {
        if !matches!(self.name.as_str(), "text_model.onnx" | "tokenizer.json")
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || self.size.is_some_and(|size| size == 0 || size > MAX_ARTIFACT_BYTES)
        { return Err("Invalid model artifact manifest".into()); }
        let url = reqwest::Url::parse(&self.url).map_err(|_| "Invalid model source")?;
        if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
            return Err("Invalid model source".into());
        }
        Ok(())
    }

    pub fn paths(&self, cache: &Path) -> Result<(PathBuf, PathBuf), String> {
        self.validate()?;
        let prefix = format!("{}-{}", self.sha256.to_ascii_lowercase(), self.name);
        Ok((cache.join(format!("{prefix}.incomplete")), cache.join(prefix)))
    }
}

#[derive(Clone)]
pub struct Cancellation(watch::Receiver<bool>);

impl Cancellation {
    pub fn new() -> (watch::Sender<bool>, Self) {
        let (sender, receiver) = watch::channel(false);
        (sender, Self(receiver))
    }
    pub fn check(&self) -> Result<(), String> {
        if *self.0.borrow() { Err(PAUSED.into()) } else { Ok(()) }
    }
    pub async fn wait<F: Future>(&self, timeout: Duration, future: F) -> Result<F::Output, String> {
        let mut receiver = self.0.clone();
        self.check()?;
        tokio::select! {
            biased;
            // The sender stays alive with the download run. Dropping it is also
            // a cancellation, never permission to continue writing unattended.
            _ = receiver.changed() => Err(PAUSED.into()),
            result = tokio::time::timeout(timeout, future) => result.map_err(|_| "模型下载等待网络超时，已保留进度，可继续下载".into()),
        }
    }
}

pub fn verify(path: &Path, artifact: &Artifact, cancel: &Cancellation) -> Result<(), String> {
    artifact.validate()?;
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size == 0 || size > MAX_ARTIFACT_BYTES || artifact.size.is_some_and(|expected| expected != size) {
        return Err("模型文件大小校验未通过".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 128 * 1024];
    loop {
        cancel.check()?;
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 { break; }
        hash.update(&buffer[..count]);
    }
    if format!("{:x}", hash.finalize()) != artifact.sha256.to_ascii_lowercase() {
        return Err("模型文件 SHA-256 校验未通过，请重新下载该文件".into());
    }
    Ok(())
}

async fn verify_async(path: &Path, artifact: &Artifact, cancel: &Cancellation) -> Result<(), String> {
    let (path, artifact, cancel) = (path.to_owned(), artifact.clone(), cancel.clone());
    tokio::task::spawn_blocking(move || verify(&path, &artifact, &cancel)).await.map_err(|e| e.to_string())?
}

fn range(value: &str) -> Option<(u64, u64, u64)> {
    let value = value.strip_prefix("bytes ")?;
    let (bounds, total) = value.split_once('/')?;
    let (start, end) = bounds.split_once('-')?;
    let (start, end, total) = (start.parse().ok()?, end.parse().ok()?, total.parse().ok()?);
    if start > end || end >= total { None } else { Some((start, end, total)) }
}

pub async fn download(
    client: &reqwest::Client,
    artifact: &Artifact,
    cache: &Path,
    cancel: &Cancellation,
    timeout: Duration,
    mut progress: impl FnMut(u64, u64),
) -> Result<PathBuf, TransferFailure> {
    let (partial, complete) = artifact.paths(cache)?;
    tokio::fs::create_dir_all(cache).await.map_err(|e| e.to_string())?;
    cancel.check()?;
    if complete.exists() {
        if verify_async(&complete, artifact, cancel).await.is_ok() {
            let len = tokio::fs::metadata(&complete).await.map_err(|e| e.to_string())?.len();
            progress(len, len);
            return Ok(complete);
        }
        cancel.check()?;
        tokio::fs::remove_file(&complete).await.map_err(|e| e.to_string())?;
    }
    let mut offset = match tokio::fs::metadata(&partial).await {
        Ok(meta) => meta.len(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
        Err(e) => return Err(e.to_string().into()),
    };
    if offset > 0 && artifact.size == Some(offset) {
        if verify_async(&partial, artifact, cancel).await.is_ok() {
            cancel.check()?;
            tokio::fs::rename(&partial, &complete).await.map_err(|e| e.to_string())?;
            progress(offset, offset);
            return Ok(complete);
        }
        cancel.check()?;
        offset = 0;
    }
    if offset > MAX_ARTIFACT_BYTES || artifact.size.is_some_and(|size| offset > size) { offset = 0; }
    let mut expected;
    // Reuse the publisher's resolved CDN URL within this run. Repeating the
    // release-page redirect for every segment can dominate a slow connection.
    // Signed URLs stay in memory and are refreshed from the pinned source once
    // if the CDN rejects them; a rejected original source is still an error.
    let mut download_url = artifact.url.clone();
    loop {
        cancel.check()?;
        let request_end = artifact.size.map(|size| (offset + TRANSFER_SEGMENT_BYTES - 1).min(size - 1));
        let mut request = client.get(&download_url).header(ACCEPT_ENCODING, "identity");
        if let Some(end) = request_end {
            request = request.header(RANGE, format!("bytes={offset}-{end}"));
        } else if offset > 0 { request = request.header(RANGE, format!("bytes={offset}-")); }
        let mut response = cancel.wait(timeout, request.send()).await.map_err(TransferFailure::network)?
            .map_err(|_| TransferFailure::network("无法连接模型下载源，已保留进度，可继续下载"))?;
        if matches!(response.status().as_u16(), 401 | 403) && download_url != artifact.url {
            download_url = artifact.url.clone();
            continue;
        }
        if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && offset > 0 {
            // A complete unknown-length partial may legitimately receive 416.
            if let Err(error) = verify_async(&partial, artifact, cancel).await {
                if error != PAUSED { tokio::fs::remove_file(&partial).await.map_err(|e| e.to_string())?; }
                return Err(error.into());
            }
            cancel.check()?;
            tokio::fs::rename(&partial, &complete).await.map_err(|e| e.to_string())?;
            progress(offset, offset);
            return Ok(complete);
        }
        if !matches!(response.status().as_u16(), 200 | 206) {
            let status=response.status().as_u16();
            let retry_header=response.headers().get(reqwest::header::RETRY_AFTER);
            let retry_seconds=retry_header.and_then(|v|v.to_str().ok()).and_then(|v|v.parse::<u64>().ok());
            // Respect short server delays. A date or a longer requested wait is
            // left for an explicit later resume instead of retrying too early.
            let retryable=(status == 408 || status == 429 || status >= 500)
                && (retry_header.is_none() || retry_seconds.is_some_and(|seconds|seconds<=30));
            return Err(TransferFailure {message:format!("模型下载源返回 HTTP {status}，已保留进度，可重试"),retryable,retry_after:retry_seconds.filter(|s|*s<=30).map(Duration::from_secs)});
        }
        if response.headers().get(CONTENT_ENCODING).is_some_and(|v| v != "identity") {
            return Err("模型下载源返回了不支持的压缩内容".into());
        }
        let mut response_end = None;
        expected = if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            let (start, end, total) = response.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()).and_then(range)
                .ok_or("模型下载源返回了无效的 Content-Range，未写入内容")?;
            if start != offset || total > MAX_ARTIFACT_BYTES || artifact.size.is_some_and(|size| size != total)
                || response.content_length().is_some_and(|len| len != end - start + 1)
                || request_end.is_some_and(|bound| end != bound)
            { return Err("模型续传范围不一致，未写入内容".into()); }
            response_end = Some(end);
            total
        } else {
            // A server may ignore Range. Its full response replaces, never appends
            // to, the existing partial. The expected SHA remains the identity.
            offset = 0;
            let len = response.content_length().or(artifact.size).unwrap_or(0);
            if len > MAX_ARTIFACT_BYTES || artifact.size.zip(response.content_length()).is_some_and(|(a,b)| a != b) {
                return Err("模型下载长度与清单不一致，未写入内容".into());
            }
            len
        };
        download_url = response.url().to_string();
        cancel.check()?;
        let mut file = tokio::fs::OpenOptions::new().create(true).write(true).truncate(offset == 0).append(offset > 0)
            .open(&partial).await.map_err(|e| e.to_string())?;
        progress(offset, expected);
        let body_result = async {
          loop {
            let chunk = cancel.wait(timeout, response.chunk()).await.map_err(TransferFailure::network)?
                .map_err(|_| TransferFailure::network("模型下载连接中断，已保留进度，可继续下载"))?;
            let Some(chunk) = chunk else { break; };
            if chunk.is_empty() { continue; }
            cancel.check()?;
            let next = offset.checked_add(chunk.len() as u64).ok_or("模型下载长度溢出")?;
            if next > MAX_ARTIFACT_BYTES || (expected > 0 && next > expected)
                || response_end.is_some_and(|end| next > end + 1) {
                return Err("模型下载内容超过约定长度，已停止".into());
            }
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
            offset = next;
            progress(offset, expected);
          }
          Ok::<(), TransferFailure>(())
        }.await;
        // Drain Tokio's outstanding file write even on pause/network failure, so
        // the next run never opens a prefix still being written by the old run.
        let flush_result = file.flush().await.map_err(|e| e.to_string());
        let sync_result = file.sync_all().await.map_err(|e| e.to_string());
        drop(file);
        flush_result?;
        sync_result?;
        body_result?;
        cancel.check()?;
        if response_end.is_some_and(|end| offset != end + 1) {
            return Err(TransferFailure::network("模型下载连接提前结束，已保留进度，可继续下载"));
        }
        if expected > 0 && offset < expected {
            continue;
        }
        break;
    }
    if let Err(error) = verify_async(&partial, artifact, cancel).await {
        // A network interruption leaves the prefix. A completed corrupt body
        // cannot be resumed, so discard only this content-identified artifact.
        if error != PAUSED && (expected == 0 || offset == expected) {
            tokio::fs::remove_file(&partial).await.map_err(|e| e.to_string())?;
        }
        return Err(error.into());
    }
    cancel.check()?;
    tokio::fs::rename(&partial, &complete).await.map_err(|e| e.to_string())?;
    progress(offset, offset);
    Ok(complete)
}

pub async fn download_with_retry(
    client:&reqwest::Client, artifact:&Artifact, cache:&Path, cancel:&Cancellation,
    timeout:Duration, attempts:u8, backoff:Duration, mut event:impl FnMut(TransferEvent),
) -> Result<PathBuf,TransferFailure> {
    let attempts=attempts.clamp(1,3);
    let backoff=backoff.min(Duration::from_secs(5));
    for attempt in 0..attempts {
        let result=download(client,artifact,cache,cancel,timeout,|bytes,total|event(TransferEvent::Progress {bytes,total})).await;
        match result {
            Ok(path)=>return Ok(path),
            Err(error) if error.retryable && attempt+1<attempts => {
                let delay=error.retry_after.unwrap_or(backoff*(u32::from(attempt)+1));
                event(TransferEvent::Retrying {attempt:attempt+1,error:error.message});
                cancel.wait(delay+Duration::from_secs(1),tokio::time::sleep(delay)).await?;
            }
            Err(error)=>return Err(error),
        }
    }
    unreachable!("attempts are clamped to at least one")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpListener, sync::{Arc, Mutex}, thread, time::{Instant, SystemTime, UNIX_EPOCH}};

    fn cache(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("photo-fusion-model-{label}-{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir(&path).unwrap(); path
    }

    // Real HTTP framing, interrupted response and Range semantics; no mocked
    // transport. The server closes each response to exercise reconnects too.
    fn server(body: Vec<u8>, mode: &'static str) -> (Artifact, Arc<Mutex<Vec<(usize, usize)>>>, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let artifact = Artifact {name:"text_model.onnx".into(),url:format!("http://{}/model",listener.local_addr().unwrap()),sha256:format!("{:x}",Sha256::digest(&body)),size:Some(body.len() as u64)};
        let requests = Arc::new(Mutex::new(Vec::new())); let captured = requests.clone();
        let worker = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(15); let mut attempt = 0; let mut redirects = 0;
            while Instant::now() < deadline {
                let (mut stream, _) = match listener.accept() { Ok(value)=>value, Err(error) if error.kind()==std::io::ErrorKind::WouldBlock=>{thread::sleep(Duration::from_millis(5));continue}, Err(error)=>panic!("{error}") };
                // Winsock can inherit the listener's nonblocking mode.
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut request = Vec::new(); let mut byte = [0];
                while !request.ends_with(b"\r\n\r\n") { stream.read_exact(&mut byte).unwrap(); request.push(byte[0]); assert!(request.len()<8192); }
                let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
                let range = request.lines().find_map(|line|line.strip_prefix("range: bytes=")).expect("bounded range");
                let (start,end)=range.split_once('-').unwrap();let (start,end)=(start.parse::<usize>().unwrap(),end.parse::<usize>().unwrap());
                assert!(end>=start && end<body.len());captured.lock().unwrap().push((start,end));
                if matches!(mode,"redirect"|"expire-redirect") && request.starts_with("get /model ") {
                    redirects+=1;
                    let target=if redirects==1 {"signed-old"} else {"signed-new"};
                    write!(stream,"HTTP/1.1 302 Found\r\nLocation: /{target}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();continue;
                }
                if mode=="expire-redirect" && request.starts_with("get /signed-old ") && start>0 {
                    write!(stream,"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();continue;
                }
                if mode=="ignore" {
                    write!(stream,"HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();stream.write_all(&body).unwrap();break;
                }
                if mode=="oversized-body" {
                    write!(stream,"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{end}/{}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",body.len(),end-start+2).unwrap();
                    let _=stream.write_all(&body[start..=end+1]);let _=stream.write_all(b"\r\n0\r\n\r\n");break;
                }
                let reply_end = if mode=="wrong-end" { end+1 } else { end };
                write!(stream,"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{reply_end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len(),reply_end-start+1).unwrap();
                if mode=="wrong-end" { break; }
                if mode=="interrupt" && attempt==0 {stream.write_all(&body[start..start+200]).unwrap();}
                else {stream.write_all(&body[start..=end]).unwrap();if end+1==body.len(){break;}}
                attempt+=1;
            }
        });
        (artifact,requests,worker)
    }

    #[test]
    fn segmented_transfer_reconnects_from_actual_written_prefix() {
        let bytes:Vec<u8>=(0..TRANSFER_SEGMENT_BYTES as usize*2+317).map(|n|(n%251) as u8).collect();
        let (artifact,requests,worker)=server(bytes.clone(),"interrupt");let cache=cache("resume");
        let (_sender,cancel)=Cancellation::new();
        let result=tokio::runtime::Runtime::new().unwrap().block_on(download_with_retry(&reqwest::Client::new(),&artifact,&cache,&cancel,Duration::from_secs(3),3,Duration::ZERO,|_|{})).unwrap();
        worker.join().unwrap();assert_eq!(std::fs::read(result).unwrap(),bytes);
        let requests=requests.lock().unwrap();assert_eq!(requests[0],(0,TRANSFER_SEGMENT_BYTES as usize-1));assert_eq!(requests[1].0,200);
        assert!(requests.iter().all(|(start,end)|end-start<TRANSFER_SEGMENT_BYTES as usize));assert_eq!(requests.last().unwrap().1+1,bytes.len());
        std::fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn ignored_bounded_range_replaces_existing_prefix() {
        let bytes=vec![91;4096];let (artifact,requests,worker)=server(bytes.clone(),"ignore");let cache=cache("ignore");
        let (partial,_)=artifact.paths(&cache).unwrap();std::fs::write(partial,[7;200]).unwrap();let (_sender,cancel)=Cancellation::new();
        let result=tokio::runtime::Runtime::new().unwrap().block_on(download(&reqwest::Client::new(),&artifact,&cache,&cancel,Duration::from_secs(3),|_,_|{})).unwrap();
        worker.join().unwrap();assert_eq!(requests.lock().unwrap()[0].0,200);assert_eq!(std::fs::read(result).unwrap(),bytes);std::fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn successful_redirect_is_reused_for_later_segments() {
        let bytes=vec![73;TRANSFER_SEGMENT_BYTES as usize*2+317];let (artifact,requests,worker)=server(bytes.clone(),"redirect");let cache=cache("redirect");let (_sender,cancel)=Cancellation::new();
        let result=tokio::runtime::Runtime::new().unwrap().block_on(download(&reqwest::Client::new(),&artifact,&cache,&cancel,Duration::from_secs(3),|_,_|{})).unwrap();
        worker.join().unwrap();assert_eq!(requests.lock().unwrap().len(),4);assert_eq!(std::fs::read(result).unwrap(),bytes);std::fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn rejected_signed_url_refreshes_original_source_without_losing_prefix() {
        let bytes=vec![87;TRANSFER_SEGMENT_BYTES as usize*2+317];let (artifact,requests,worker)=server(bytes.clone(),"expire-redirect");let cache=cache("expired");let (_sender,cancel)=Cancellation::new();
        let result=tokio::runtime::Runtime::new().unwrap().block_on(download(&reqwest::Client::new(),&artifact,&cache,&cancel,Duration::from_secs(3),|_,_|{})).unwrap();
        worker.join().unwrap();let requests=requests.lock().unwrap();assert_eq!(requests.len(),6);assert_eq!(requests[2].0,TRANSFER_SEGMENT_BYTES as usize);assert_eq!(requests[3].0,requests[2].0);assert_eq!(requests[4].0,requests[2].0);assert_eq!(std::fs::read(result).unwrap(),bytes);std::fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn oversized_range_response_cannot_modify_existing_prefix() {
        let (artifact,_,worker)=server(vec![42;TRANSFER_SEGMENT_BYTES as usize*2],"wrong-end");let cache=cache("wrong-end");
        let (partial,complete)=artifact.paths(&cache).unwrap();std::fs::write(&partial,[42;200]).unwrap();let (_sender,cancel)=Cancellation::new();
        let result=tokio::runtime::Runtime::new().unwrap().block_on(download(&reqwest::Client::new(),&artifact,&cache,&cancel,Duration::from_secs(3),|_,_|{}));
        worker.join().unwrap();assert!(result.is_err());assert_eq!(std::fs::read(partial).unwrap(),vec![42;200]);assert!(!complete.exists());std::fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn oversized_chunked_body_never_writes_beyond_declared_segment() {
        let (artifact,_,worker)=server(vec![42;TRANSFER_SEGMENT_BYTES as usize*2],"oversized-body");let cache=cache("oversized-body");let (_sender,cancel)=Cancellation::new();
        let result=tokio::runtime::Runtime::new().unwrap().block_on(download(&reqwest::Client::new(),&artifact,&cache,&cancel,Duration::from_secs(3),|_,_|{}));
        worker.join().unwrap();assert!(result.is_err());let (partial,complete)=artifact.paths(&cache).unwrap();let prefix=std::fs::read(partial).unwrap();assert!(prefix.len()<=TRANSFER_SEGMENT_BYTES as usize);assert!(prefix.iter().all(|byte|*byte==42));assert!(!complete.exists());std::fs::remove_dir_all(cache).unwrap();
    }
    #[test]
    fn strict_range_and_manifest() {
        assert_eq!(range("bytes 4-9/10"), Some((4,9,10)));
        for invalid in ["bytes 5-3/10", "bytes 0-10/10", "bytes */10", "items 0-9/10", "bytes 0-9/*"] {
            assert!(range(invalid).is_none());
        }
        let artifact = Artifact { name:"../private".into(), url:"http://127.0.0.1/a".into(), sha256:"a".repeat(64), size:Some(1) };
        assert!(artifact.validate().is_err());
    }
}
