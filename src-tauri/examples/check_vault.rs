//! Run with cargo run --release --example check_vault. Only generated media is used.
#[path = "../src/t_vault/storage.rs"]
mod storage;
use image::RgbImage;
use std::fs;
use storage::Vault;
fn main() {
    let temp = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&temp).unwrap();
    let path = temp.join("test.pfvault");
    let password = uuid::Uuid::new_v4().to_string();
    let next = uuid::Uuid::new_v4().to_string();
    assert!(Vault::open(&path, "short", true).is_err() && !path.exists());
    let mut v = Vault::open(&path, &password, true).unwrap();
    assert!(Vault::open(&path, &next, true).is_err());
    let input = temp.join("private-tag-机密图片.png");
    let mut original = vec![];
    for n in 0..2 {
        RgbImage::from_pixel(480, 300, image::Rgb([40, 92 + n, 128]))
            .save(&input)
            .unwrap();
        original = fs::read(&input).unwrap();
        v.import(&input).unwrap();
        assert_eq!(fs::read(&input).unwrap(), original);
        assert_eq!(v.import(&input), Err("duplicate"));
    }
    assert_eq!(v.entries().len(), 2);
    assert!(Vault::open(&path, &password, false).is_err());
    let first = v.entries()[0].id.clone();
    let id = v.entries()[1].id.clone();
    assert_eq!(v.change_password("incorrect", &next), Err("password"));
    v.change_password(&password, &next).unwrap();
    let thumb = v.preview(&id, true).unwrap();
    assert_eq!(image::load_from_memory(&thumb).unwrap().width(), 420);
    assert_eq!(
        image::load_from_memory(&v.preview(&id, false).unwrap())
            .unwrap()
            .width(),
        480
    );
    drop(v);
    println!("Create, exclusive access, import, duplicates, thumbnails and password change OK");
    let bytes = fs::read(&path).unwrap();
    for secret in [
        b"private-tag".as_slice(),
        password.as_bytes(),
        next.as_bytes(),
        original.as_slice(),
        thumb.as_slice(),
        b"PNG\r\n\x1a\n",
    ] {
        assert!(!bytes.windows(secret.len()).any(|b| b == secret))
    }
    assert_eq!(fs::read_dir(&temp).unwrap().count(), 2);
    assert!(matches!(
        Vault::open(&path, &password, false),
        Err("password")
    ));
    let mut v = Vault::open(&path, &next, false).unwrap();
    let copy = temp.join("copy.png");
    assert_eq!(v.export(&id, &input), Err("exists"));
    v.export(&id, &copy).unwrap();
    assert_eq!(fs::read(&copy).unwrap(), original);
    assert!(v.remove("missing").is_err());
    v.remove(&first).unwrap();
    assert!(v.preview(&first, true).is_err());
    assert!(v.import(&path).is_err());
    assert_eq!(
        v.export(&id, &temp.join("wrong.jpg")),
        Err("export_extension")
    );
    let bad = temp.join("invalid.jpg");
    fs::write(&bad, b"not a photo").unwrap();
    assert_eq!(v.import(&bad), Err("image"));
    fs::remove_file(bad).unwrap();
    for ext in ["jpg", "webp"] {
        let sample = temp.join(format!("sample.{ext}"));
        let dest = temp.join(format!("copy.{ext}"));
        RgbImage::from_pixel(31, 19, image::Rgb([85, 13, 77]))
            .save(&sample)
            .unwrap();
        v.import(&sample).unwrap();
        let media = v.entries().last().unwrap().id.clone();
        assert_eq!(
            image::load_from_memory(&v.preview(&media, true).unwrap())
                .unwrap()
                .height(),
            19
        );
        v.export(&media, &dest).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), fs::read(&sample).unwrap());
        v.remove(&media).unwrap();
        fs::remove_file(sample).unwrap();
        fs::remove_file(dest).unwrap();
    }
    println!("JPEG, WebP, small preview, invalid file and extension checks OK");
    drop(v);
    println!("Reopen, no plaintext fixtures, byte-exact export, removal OK");
    let v = Vault::open(&path, &next, false).unwrap();
    assert_eq!(v.entries().len(), 1);
    drop(v);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("UPDATE media SET thumb=photo,photo=thumb", [])
        .unwrap();
    drop(db);
    let v = Vault::open(&path, &next, false).unwrap();
    assert!(v.preview(&id, true).is_err() && v.export(&id, &temp.join("bad.png")).is_err());
    drop(v);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("UPDATE vault SET catalog=zeroblob(length(catalog))", [])
        .unwrap();
    drop(db);
    assert!(Vault::open(&path, &next, false).is_err());
    for p in [input, path, copy] {
        fs::remove_file(p).unwrap();
    }
    fs::remove_dir(temp).unwrap();
    println!("Tampered media and catalog rejected");
}
