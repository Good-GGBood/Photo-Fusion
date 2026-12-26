//! A TLS-only phone listener in front of each loopback-only companion.
//! Dropping a listener also cancels active connections before network rebinding.
use std::{
    net::{Ipv4Addr, TcpListener},
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpStream, task::JoinSet, time::timeout};
use tokio_rustls::{
    TlsAcceptor,
    rustls::{
        self, ServerConfig,
        pki_types::{CertificateDer, PrivatePkcs8KeyDer},
    },
};
use zeroize::Zeroizing;

const ID_ERROR: &str =
    "无法加载此 Windows 用户的加密身份。请检查安装和用户配置，连接未降级到明文。";
pub struct Listener {
    pub code: String,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Listener {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn identity(
    python: &Path,
    directory: &Path,
    host: Ipv4Addr,
) -> Result<(String, TlsAcceptor), String> {
    let mut cmd = Command::new(python);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .args(["-I", "-B", "-c", include_str!("identity.py")])
        .arg(directory.join("phone-tls-v1.dpapi"))
        .arg(host.to_string())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| ID_ERROR)?;
    let mut bytes = Zeroizing::new(output.stdout);
    if !output.status.success() || !(16..=16384).contains(&bytes.len()) {
        return Err(ID_ERROR.into());
    }
    let n = u32::from_be_bytes(bytes[..4].try_into().map_err(|_| ID_ERROR)?) as usize;
    if n == 0 || n >= bytes.len() - 4 {
        return Err(ID_ERROR.into());
    }
    let key = PrivatePkcs8KeyDer::from(bytes.split_off(4 + n));
    let provider = rustls::crypto::ring::default_provider();
    let signing = provider
        .key_provider
        .load_private_key(key.clone_key().into())
        .map_err(|_| ID_ERROR)?;
    let public = signing.public_key().ok_or(ID_ERROR)?;
    let digest = ring::digest::digest(&ring::digest::SHA256, public.as_ref());
    let code = digest.as_ref()[..10]
        .chunks_exact(2)
        .map(|p| format!("{:02X}{:02X}", p[0], p[1]))
        .collect::<Vec<_>>()
        .join(" ");
    let mut cfg = ServerConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()
        .map_err(|_| ID_ERROR)?
        .with_no_client_auth()
        .with_single_cert(vec![CertificateDer::from(bytes[4..].to_vec())], key.into())
        .map_err(|_| ID_ERROR)?;
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok((code, TlsAcceptor::from(Arc::new(cfg))))
}

pub fn start(
    python: &Path,
    directory: &Path,
    host: Ipv4Addr,
    port: u16,
    backend: u16,
) -> Result<Listener, String> {
    let socket =
        TcpListener::bind((host, port)).map_err(|_| format!("加密端口 {host}:{port} 不可用"))?;
    socket.set_nonblocking(true).map_err(|_| ID_ERROR)?;
    let (code, tls) = identity(python, directory, host)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| ID_ERROR)?;
    let listener = {
        let _enter = runtime.enter();
        tokio::net::TcpListener::from_std(socket).map_err(|_| ID_ERROR)?
    };
    let (stop, mut done) = tokio::sync::oneshot::channel();
    let worker=std::thread::Builder::new().name(format!("phone-tls-{port}")).spawn(move||{
        runtime.block_on(async move{
            let mut jobs=JoinSet::new();
            loop {
                tokio::select!{
                    biased;
                    _=&mut done=>break,
                    Some(_)=jobs.join_next(), if !jobs.is_empty()=>{},
                    result=listener.accept()=>{
                        let Ok((stream,_))=result else { tokio::time::sleep(Duration::from_millis(150)).await;continue };
                        if jobs.len()>=96{continue}
                        let acceptor=tls.clone();
                        jobs.spawn(async move{
                            let _=stream.set_nodelay(true);
                            let Ok(Ok(mut secure))=timeout(Duration::from_secs(8),acceptor.accept(stream)).await else{return};
                            // No unverified or plaintext traffic ever reaches the companion.
                            let Ok(Ok(mut local))=timeout(Duration::from_secs(4),TcpStream::connect((Ipv4Addr::LOCALHOST,backend))).await else{return};
                            let _=local.set_nodelay(true);
                            let _=timeout(Duration::from_secs(7200),tokio::io::copy_bidirectional(&mut secure,&mut local)).await;
                        });
                    }
                }
            }
        })
    }).map_err(|_|ID_ERROR)?;
    Ok(Listener {
        code,
        stop: Some(stop),
        worker: Some(worker),
    })
}
