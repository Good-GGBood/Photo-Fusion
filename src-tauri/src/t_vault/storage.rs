//! One exclusive SQLite file. Only format information, random identifiers, sizes
//! and authenticated ciphertext reach SQLite. No decrypted scratch files.
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use ring::{
    aead, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{File, OpenOptions},
    io::{Cursor, Read, Write},
    num::NonZeroU32,
    path::Path,
    time::Duration,
};
use zeroize::{Zeroize, Zeroizing};

pub type Result<T> = std::result::Result<T, &'static str>;
const BAD: &str = "invalid";
const IO: &str = "storage";
const IMAGE: &str = "image";
const MAX_FILE: usize = 64 * 1024 * 1024;
const MAX_PHOTOS: usize = 50_000;
const ITERATIONS: u32 = 600_000;
const ID: i32 = 0x50465631; // PFV1
const FORMAT: &[u8] = b"PhotoFusion vault v1\0";
const INDEX_SCHEMA: &str = "CREATE TABLE vault(id INTEGER PRIMARY KEY CHECK(id=1),salt BLOB NOT NULL,wrapped BLOB NOT NULL,catalog BLOB NOT NULL)";
const MEDIA_SCHEMA: &str =
    "CREATE TABLE media(id TEXT PRIMARY KEY,photo BLOB NOT NULL,thumb BLOB NOT NULL) WITHOUT ROWID";
type Key = Zeroizing<[u8; 32]>;
type Bytes = Zeroizing<Vec<u8>>;
fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "random")?;
    Ok(bytes)
}
fn derive(password: &str, salt: &[u8]) -> Result<Key> {
    if salt.len() != 16 || password.is_empty() || password.len() > 1024 {
        return Err(BAD);
    }
    let mut key = Zeroizing::new([0; 32]);
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(ITERATIONS).unwrap(),
        salt,
        password.as_bytes(),
        &mut *key,
    );
    Ok(key)
}
fn encryption_key(key: &Key) -> Result<aead::LessSafeKey> {
    Ok(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &**key).map_err(|_| BAD)?,
    ))
}
fn seal(key: &Key, role: &str, mut plain: Bytes) -> Result<Bytes> {
    let nonce = random::<12>()?;
    let context = [FORMAT, role.as_bytes()].concat();
    encryption_key(key)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(&context),
            &mut *plain,
        )
        .map_err(|_| BAD)?;
    plain.extend_from_slice(&nonce);
    Ok(plain)
}
fn unseal(key: &Key, role: &str, encrypted: Vec<u8>) -> Result<Bytes> {
    let mut buf = Zeroizing::new(encrypted);
    let n = buf.len().checked_sub(12).ok_or(BAD)?;
    let nonce = aead::Nonce::try_assume_unique_for_key(&buf[n..]).map_err(|_| BAD)?;
    let context = [FORMAT, role.as_bytes()].concat();
    let len = encryption_key(key)?
        .open_in_place(nonce, aead::Aad::from(&context), &mut buf[..n])
        .map_err(|_| BAD)?
        .len();
    buf.truncate(len);
    Ok(buf)
}
fn wrap(key: &Key, password: &str) -> Result<([u8; 16], Bytes)> {
    if password.trim().chars().count() < 12 || password.len() > 1024 {
        return Err("weak");
    }
    let salt = random()?;
    let wrapped = seal(
        &derive(password, &salt)?,
        "key",
        Zeroizing::new(key.to_vec()),
    )?;
    Ok((salt, wrapped))
}
fn unwrap(db: &Connection, password: &str) -> Result<Key> {
    let (salt, wrapped): (Vec<u8>, Vec<u8>) = db
        .query_row(
            "SELECT salt,wrapped FROM vault WHERE id=1 AND length(salt)=16 AND length(wrapped)=60",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| BAD)?;
    let bytes = unseal(&derive(password, &salt)?, "key", wrapped).map_err(|_| "password")?;
    Ok(Zeroizing::new(
        bytes.as_slice().try_into().map_err(|_| BAD)?,
    ))
}

#[derive(Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub name: String,
    pub size: usize,
    pub width: u32,
    pub height: u32,
    pub ext: String,
    hash: String,
}
impl Drop for Entry {
    fn drop(&mut self) {
        self.name.zeroize();
        self.hash.zeroize();
    }
}
pub struct Vault {
    db: Connection,
    key: Key,
    items: Vec<Entry>,
}
fn catalog(key: &Key, items: &[Entry]) -> Result<Bytes> {
    seal(
        key,
        "catalog",
        Zeroizing::new(serde_json::to_vec(items).map_err(|_| BAD)?),
    )
}
fn save(db: &Connection, key: &Key, items: &[Entry]) -> Result<()> {
    let data = catalog(key, items)?;
    if db
        .execute("UPDATE vault SET catalog=?1 WHERE id=1", [&*data])
        .map_err(|_| IO)?
        != 1
    {
        return Err(BAD);
    }
    Ok(())
}
fn jpeg(image: &DynamicImage, limit: u32) -> Result<Vec<u8>> {
    let small = if image.width().max(image.height()) <= limit {
        image.to_rgb8()
    } else {
        image.thumbnail(limit, limit).into_rgb8()
    };
    let mut data = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut data, 88)
        .encode_image(&small)
        .map_err(|_| IMAGE)?;
    Ok(data)
}
fn decode(data: &[u8]) -> Result<(DynamicImage, &'static str)> {
    let mut reader = ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|_| IMAGE)?;
    let ext = match reader.format() {
        Some(ImageFormat::Jpeg) => "jpg",
        Some(ImageFormat::Png) => "png",
        Some(ImageFormat::WebP) => "webp",
        _ => return Err(IMAGE),
    };
    let mut limits = Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| IMAGE)?;
    let (w, h) = decoder.dimensions();
    if w == 0
        || h == 0
        || u64::from(w) * u64::from(h) > 50_000_000
        || decoder.total_bytes() > 220 * 1024 * 1024
    {
        return Err(IMAGE);
    }
    let orientation = decoder.orientation().map_err(|_| IMAGE)?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| IMAGE)?;
    img.apply_orientation(orientation);
    Ok((img, ext))
}
fn ordinary(path: &Path) -> Result<()> {
    let meta = path.symlink_metadata().map_err(|_| IO)?;
    if !meta.is_file() || meta.is_symlink() {
        return Err(IO);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(IO);
        }
    }
    Ok(())
}
fn connect(path: &Path) -> Result<Connection> {
    ordinary(path)?;
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| IO)?;
    db.busy_timeout(Duration::from_millis(150))
        .map_err(|_| IO)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;").map_err(|_|"busy")?;
    Ok(db)
}

impl Vault {
    pub fn open(path: &Path, password: &str, new: bool) -> Result<Self> {
        if !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("pfvault"))
        {
            return Err("extension");
        }
        if new {
            let key = Zeroizing::new(random()?);
            let (salt, wrapped) = wrap(&key, password)?;
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            drop(opts.open(path).map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    "exists"
                } else {
                    IO
                }
            })?);
            let mut db = connect(path)?;
            let tx = db.transaction().map_err(|_| IO)?;
            tx.pragma_update(None, "application_id", ID)
                .map_err(|_| IO)?;
            tx.execute(INDEX_SCHEMA, []).map_err(|_| IO)?;
            tx.execute(MEDIA_SCHEMA, []).map_err(|_| IO)?;
            tx.execute(
                "INSERT INTO vault VALUES(1,?1,?2,?3)",
                params![salt.as_slice(), &*wrapped, &*catalog(&key, &[])?],
            )
            .map_err(|_| IO)?;
            tx.commit().map_err(|_| IO)?;
            return Ok(Self {
                db,
                key,
                items: vec![],
            });
        }
        ordinary(path)?;
        let mut prefix = [0; 72];
        File::open(path)
            .map_err(|_| IO)?
            .read_exact(&mut prefix)
            .map_err(|_| BAD)?;
        if &prefix[..16] != b"SQLite format 3\0" || prefix[68..] != ID.to_be_bytes() {
            return Err(BAD);
        }
        let db = connect(path)?;
        let count: i32 = db
            .query_row("SELECT count(*) FROM sqlite_schema", [], |r| r.get(0))
            .map_err(|_| BAD)?;
        if count != 2 {
            return Err(BAD);
        }
        for statement in [INDEX_SCHEMA, MEDIA_SCHEMA] {
            db.query_row(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND sql=?1",
                [statement],
                |_| Ok(()),
            )
            .map_err(|_| BAD)?;
        }
        let key = unwrap(&db, password)?;
        let buf = db
            .query_row(
                "SELECT catalog FROM vault WHERE id=1 AND length(catalog)<=67108864",
                [],
                |r| r.get(0),
            )
            .map_err(|_| BAD)?;
        let items: Vec<Entry> =
            serde_json::from_slice(&unseal(&key, "catalog", buf)?).map_err(|_| BAD)?;
        if items.len() > MAX_PHOTOS {
            return Err(BAD);
        }
        let mut seen = HashSet::new();
        {
            let mut q = db
                .prepare("SELECT id FROM media WHERE length(id)=32 LIMIT 50001")
                .map_err(|_| BAD)?;
            let rows = q
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|_| BAD)?;
            for id in rows {
                seen.insert(id.map_err(|_| BAD)?);
            }
        }
        if items.len() != seen.len() || !items.iter().all(|e| seen.remove(&e.id)) {
            return Err(BAD);
        }
        Ok(Self { db, key, items })
    }
    pub fn change_password(&self, old: &str, new: &str) -> Result<()> {
        let verified = unwrap(&self.db, old)?;
        let (salt, wrapped) = wrap(&verified, new)?;
        if self
            .db
            .execute(
                "UPDATE vault SET salt=?1,wrapped=?2 WHERE id=1",
                params![salt.as_slice(), &*wrapped],
            )
            .map_err(|_| IO)?
            != 1
        {
            return Err(BAD);
        }
        Ok(())
    }
    pub fn entries(&self) -> &[Entry] {
        &self.items
    }
    pub fn entry(&self, id: &str) -> Result<&Entry> {
        self.items.iter().find(|e| e.id == id).ok_or(BAD)
    }
    pub fn import(&mut self, path: &Path) -> Result<()> {
        if self.items.len() >= MAX_PHOTOS {
            return Err("limit");
        }
        ordinary(path)?;
        let f = File::open(path).map_err(|_| IO)?;
        let size = f.metadata().map_err(|_| IO)?.len();
        if !(1..=MAX_FILE as u64).contains(&size) {
            return Err(IMAGE);
        }
        let mut bytes = Zeroizing::new(Vec::with_capacity(size as usize + 28));
        f.take(size + 1).read_to_end(&mut bytes).map_err(|_| IO)?;
        if bytes.len() as u64 != size {
            return Err(IO);
        }
        let hash = blake3::hash(&bytes).to_hex().to_string();
        if self.items.iter().any(|e| e.hash == hash) {
            return Err("duplicate");
        }
        let (img, ext) = decode(&bytes)?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| s.len() <= 768)
            .ok_or(IMAGE)?
            .to_owned();
        let item = Entry {
            id: id.clone(),
            name,
            size: bytes.len(),
            width: img.width(),
            height: img.height(),
            ext: ext.to_owned(),
            hash,
        };
        let thumb = seal(
            &self.key,
            &format!("thumb:{id}"),
            Zeroizing::new(jpeg(&img, 420)?),
        )?;
        drop(img);
        let encrypted = seal(&self.key, &format!("photo:{id}"), bytes)?;
        let tx = self.db.transaction().map_err(|_| IO)?;
        tx.execute(
            "INSERT INTO media VALUES(?1,?2,?3)",
            params![id, &*encrypted, &*thumb],
        )
        .map_err(|_| IO)?;
        self.items.push(item);
        if let Err(e) = save(&tx, &self.key, &self.items).and_then(|_| tx.commit().map_err(|_| IO))
        {
            self.items.pop();
            return Err(e);
        }
        Ok(())
    }
    fn read(&self, id: &str, thumb: bool) -> Result<Bytes> {
        let item = self.entry(id)?;
        let sql = if thumb {
            "SELECT thumb FROM media WHERE id=?1 AND length(thumb)<2097152"
        } else {
            "SELECT photo FROM media WHERE id=?1 AND length(photo)<=67108892"
        };
        let buf = self
            .db
            .query_row(sql, [id], |r| r.get(0))
            .map_err(|_| BAD)?;
        let role = if thumb { "thumb" } else { "photo" };
        let data = unseal(&self.key, &format!("{role}:{id}"), buf)?;
        if !thumb && (data.len() != item.size || blake3::hash(&data).to_hex().as_str() != item.hash)
        {
            return Err(BAD);
        }
        Ok(data)
    }
    pub fn preview(&self, id: &str, thumb: bool) -> Result<Vec<u8>> {
        let mut data = self.read(id, thumb)?;
        if thumb {
            return Ok(std::mem::take(&mut data));
        }
        jpeg(&decode(&data)?.0, 2800)
    }
    pub fn export(&self, id: &str, path: &Path) -> Result<()> {
        let ext = &self.entry(id)?.ext;
        if !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case(ext))
        {
            return Err("export_extension");
        }
        let original = self.read(id, false)?;
        let mut out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    "exists"
                } else {
                    IO
                }
            })?;
        if out
            .write_all(&original)
            .and_then(|_| out.sync_all())
            .is_err()
        {
            return Err("partial");
        }
        Ok(())
    }
    pub fn remove(&mut self, id: &str) -> Result<()> {
        let pos = self.items.iter().position(|e| e.id == id).ok_or(BAD)?;
        let tx = self.db.transaction().map_err(|_| IO)?;
        if tx
            .execute("DELETE FROM media WHERE id=?1", [id])
            .map_err(|_| IO)?
            != 1
        {
            return Err(BAD);
        }
        let old = self.items.remove(pos);
        if let Err(e) = save(&tx, &self.key, &self.items).and_then(|_| tx.commit().map_err(|_| IO))
        {
            self.items.insert(pos, old);
            return Err(e);
        }
        Ok(())
    }
}
