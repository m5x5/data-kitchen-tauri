//! Proof that the program on Pod Archive's port is Pod Archive.
//!
//! Pod Archive and this app share a key in a file only the user can read. The page gets random
//! numbers from here, sends them to the archive, and hands the answer back; it learns only whether
//! the proof was right, never the key. Texts and test vectors: zeroth-pod/src/handoff.ts.
use ring::{hmac, rand::SecureRandom};
use std::{
    collections::HashMap,
    fs::File,
    io::{ErrorKind, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

const VALID: Duration = Duration::from_secs(120);
/// For the list of a share ("out"): the archive reads every file before it answers, which can take
/// minutes. Still good for one answer only.
const VALID_LIST: Duration = Duration::from_secs(600);
const MOST_OPEN: usize = 256;

#[derive(Default)]
pub struct ArchiveLink {
    open: Mutex<HashMap<String, Instant>>,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 64 lowercase hex characters, nothing else.
fn unhex(text: &[u8]) -> Option<[u8; 32]> {
    let digit = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    let mut out = [0; 32];
    if text.len() != 64 {
        return None;
    }
    for (o, pair) in out.iter_mut().zip(text.chunks(2)) {
        *o = digit(pair[0])? << 4 | digit(pair[1])?;
    }
    Some(out)
}

/// `None`: there is no key, so no Pod Archive that can prove itself. An error: there is one, but
/// somebody else may know or have made it. The messages never contain what is in the file.
fn read_key(path: &Path) -> Result<Option<hmac::Key>, String> {
    // Not through a link, and without waiting should it be a pipe.
    let opened = File::options().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC).open(path);
    let file = match opened {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) if e.raw_os_error() == Some(libc::ELOOP) => return Err("Pod Archive's key file is a link, so it is not used.".into()),
        Err(e) => return Err(format!("Pod Archive's key file cannot be opened: {}", e.kind())),
    };
    // Checked on the open file: the path could point to something else by now.
    let meta = file.metadata().map_err(|e| format!("Pod Archive's key file cannot be checked: {}", e.kind()))?;
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } {
        return Err("Pod Archive's key file does not belong to you, so it is not used.".into());
    }
    if meta.mode() & 0o077 != 0 {
        return Err("Other users of this Mac may open Pod Archive's key file, so it is not used.".into());
    }
    let mut text = Vec::with_capacity(65);
    file.take(65).read_to_end(&mut text).map_err(|e| format!("Pod Archive's key file cannot be read: {}", e.kind()))?;
    let key = unhex(&text).ok_or("Pod Archive's key file is damaged.")?;
    Ok(Some(hmac::Key::new(hmac::HMAC_SHA256, &key)))
}

impl ArchiveLink {
    fn nonce(&self, now: Instant) -> Result<String, String> {
        let mut bytes = [0; 32];
        ring::rand::SystemRandom::new().fill(&mut bytes).map_err(|_| "no random numbers")?;
        let nonce = hex(&bytes);
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        open.retain(|_, made| now.duration_since(*made) < VALID_LIST);
        if open.len() >= MOST_OPEN {
            return Err("too many open requests to Pod Archive".into());
        }
        open.insert(nonce.clone(), now);
        Ok(nonce)
    }

    /// The nonce is used up whatever the answer is.
    fn prove(&self, key: &hmac::Key, port: u16, fields: &[String], proof: &str, now: Instant) -> bool {
        let made = fields.last().and_then(|n| self.open.lock().unwrap_or_else(|e| e.into_inner()).remove(n));
        let valid = if fields.get(1).is_some_and(|kind| kind == "out") { VALID_LIST } else { VALID };
        // The page does not decide where Pod Archive is: a proof for another port is none.
        let here = fields.get(2).is_some_and(|p| *p == port.to_string());
        here && made.is_some_and(|m| now.duration_since(m) < valid) && matches(key, fields, proof)
    }
}

fn matches(key: &hmac::Key, fields: &[String], proof: &str) -> bool {
    if fields.iter().any(|f| f.contains(['\n', '\r'])) {
        return false;
    }
    // ring compares in constant time.
    unhex(proof.as_bytes()).is_some_and(|tag| hmac::verify(key, fields.join("\n").as_bytes(), &tag).is_ok())
}

/// Test builds never look at the real key: without DK_E2E_ARCHIVE_KEY there is none.
#[cfg(feature = "e2e")]
fn key_path() -> Option<PathBuf> {
    std::env::var_os("DK_E2E_ARCHIVE_KEY").map(PathBuf::from)
}
#[cfg(not(feature = "e2e"))]
fn key_path() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    std::env::var_os("HOME").map(|h| Path::new(&h).join("Library/Application Support/dev.mpeters.pod-archive/link-key"))
}

const PORT: u16 = 47800;

/// Pod Archive's port. Test builds never use the real one, where the user's own Pod Archive may be
/// running: without DK_E2E_ARCHIVE_PORT there is no archive for them.
#[cfg(feature = "e2e")]
fn port() -> Option<u16> {
    std::env::var("DK_E2E_ARCHIVE_PORT").ok()?.parse().ok().filter(|p| *p != 0 && *p != PORT)
}
/// Pod Archive is a Mac app: on other systems nobody may answer for it.
#[cfg(not(feature = "e2e"))]
fn port() -> Option<u16> {
    cfg!(target_os = "macos").then_some(PORT)
}

fn key() -> Result<Option<hmac::Key>, String> {
    key_path().map_or(Ok(None), |p| read_key(&p))
}

fn main_only(w: &crate::MainWindow) -> Result<(), String> {
    if w.label() == "main" { Ok(()) } else { Err("only the main window may talk to Pod Archive".into()) }
}

/// Where the page looks for Pod Archive, or null when there is none for this build.
#[tauri::command]
pub fn archive_port(window: crate::MainWindow) -> Result<Option<u16>, String> {
    main_only(&window)?;
    Ok(port())
}

/// A random number to be answered once within two minutes, or null when there is no key.
#[tauri::command]
pub fn archive_nonce(window: crate::MainWindow, link: tauri::State<'_, ArchiveLink>) -> Result<Option<String>, String> {
    main_only(&window)?;
    match key()? {
        Some(_) => link.nonce(Instant::now()).map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
pub fn archive_prove(window: crate::MainWindow, link: tauri::State<'_, ArchiveLink>, fields: Vec<String>, proof: String) -> Result<bool, String> {
    main_only(&window)?;
    Ok(matches!((port(), key()), (Some(p), Ok(Some(k))) if link.prove(&k, p, &fields, &proof, Instant::now())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    const HEX: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

    fn made(text: &str, mode: u32) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("link-key");
        std::fs::write(&path, text).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
        (dir, path)
    }
    fn hello(nonce: &str) -> Vec<String> {
        ["pod-archive/1", "hello", "47800", nonce].map(String::from).to_vec()
    }
    fn signed(key: &hmac::Key, fields: &[String]) -> String {
        hex(hmac::sign(key, fields.join("\n").as_bytes()).as_ref())
    }

    #[test]
    fn shared_vectors() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../zeroth-pod/test/fixtures/pod-archive-proof.json");
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let key = hmac::Key::new(hmac::HMAC_SHA256, &unhex(v["key"].as_str().unwrap().as_bytes()).unwrap());
        let fields = |c: &serde_json::Value| -> Vec<String> { serde_json::from_value(c["fields"].clone()).unwrap() };
        let valid = v["valid"].as_array().unwrap();
        assert!(valid.len() >= 6);
        for c in valid {
            let proof = c["proof"].as_str().unwrap();
            assert!(matches(&key, &fields(c), proof), "{}", c["name"]);
            assert!(!matches(&key, &fields(c), &proof.to_uppercase()), "{}", c["name"]);
            assert!(!matches(&key, &fields(c), &proof[..62]), "{}", c["name"]);
        }
        let refused = v["refused"].as_array().unwrap();
        assert!(!refused.is_empty());
        for c in refused {
            // Even the right HMAC of such a text is no proof.
            assert!(!matches(&key, &fields(c), &signed(&key, &fields(c))), "{}", c["name"]);
        }
    }

    #[test]
    fn nonce_counts_once_and_for_two_minutes() {
        let (_d, path) = made(HEX, 0o600);
        let key = read_key(&path).unwrap().unwrap();
        let link = ArchiveLink::default();
        let t = Instant::now();
        let n = link.nonce(t).unwrap();
        assert_eq!(n.len(), 64);
        let (f, late) = (hello(&n), t + VALID);
        assert!(link.prove(&key, PORT, &f, &signed(&key, &f), t));
        assert!(!link.prove(&key, PORT, &f, &signed(&key, &f), t), "repeated");
        let f = hello(&link.nonce(t).unwrap());
        assert!(!link.prove(&key, PORT, &f, &signed(&key, &f), late), "expired");
        // The list of a share may take longer, but not for ever.
        let out = |n: String| ["pod-archive/1", "out", "47800", "s", "h", &n].map(String::from).to_vec();
        let f = out(link.nonce(t).unwrap());
        assert!(link.prove(&key, PORT, &f, &signed(&key, &f), late));
        let f = out(link.nonce(t).unwrap());
        assert!(!link.prove(&key, PORT, &f, &signed(&key, &f), t + VALID_LIST));
        let f = hello(&"ab".repeat(32));
        assert!(!link.prove(&key, PORT, &f, &signed(&key, &f), t), "not from here");
        assert!(!link.prove(&key, PORT, &[], "", t));
        // Another port, although the proof for it is right.
        let f = hello(&link.nonce(t).unwrap());
        assert!(!link.prove(&key, PORT + 1, &f, &signed(&key, &f), t), "another port");
        // A wrong proof uses the nonce up.
        let other = hmac::Key::new(hmac::HMAC_SHA256, &[7; 32]);
        let f = hello(&link.nonce(t).unwrap());
        assert!(!link.prove(&key, PORT, &f, &signed(&other, &f), t), "wrong key");
        assert!(!link.prove(&key, PORT, &f, &signed(&key, &f), t), "second try");
        // The nonce must be the last field.
        let mut f = hello(&link.nonce(t).unwrap());
        f.push("x".into());
        assert!(!link.prove(&key, PORT, &f, &signed(&key, &f), t));
    }

    #[test]
    fn open_nonces_are_limited() {
        let link = ArchiveLink::default();
        let t = Instant::now();
        for _ in 0..MOST_OPEN {
            link.nonce(t).unwrap();
        }
        assert!(link.nonce(t).is_err());
        assert!(link.nonce(t + VALID_LIST).is_ok());
    }

    #[test]
    fn only_a_private_regular_file_is_a_key() {
        let (dir, path) = made(HEX, 0o600);
        assert!(read_key(&path).unwrap().is_some());
        assert!(read_key(&dir.path().join("none")).unwrap().is_none());
        let link = dir.path().join("link");
        symlink(&path, &link).unwrap();
        assert!(read_key(&link).unwrap_err().contains("link"));
        assert!(read_key(dir.path()).is_err(), "a folder");
        for mode in [0o640, 0o604, 0o620, 0o644, 0o601] {
            let (_d, p) = made(HEX, mode);
            assert!(read_key(&p).is_err(), "{mode:o}");
        }
        for text in [&HEX[..63], &format!("{HEX}0"), &format!("{HEX}\n"), &HEX.to_uppercase(), &"g".repeat(64), ""] {
            let (_d, p) = made(text, 0o600);
            let e = read_key(&p).unwrap_err();
            assert!(!e.contains("0001"), "the message shows the key");
        }
    }

    /// A normal build must use the one real place, whatever the environment says.
    #[cfg(all(not(feature = "e2e"), not(target_os = "macos")))]
    #[test]
    fn there_is_no_pod_archive_here() {
        assert_eq!((key_path(), port()), (None, None));
    }
    #[cfg(all(not(feature = "e2e"), target_os = "macos"))]
    #[test]
    fn a_normal_build_ignores_the_test_setting() {
        let (_d, path) = made(HEX, 0o600);
        std::env::set_var("DK_E2E_ARCHIVE_KEY", &path);
        let used = key_path().unwrap();
        std::env::set_var("DK_E2E_ARCHIVE_PORT", "5000");
        assert_eq!(port(), Some(47800));
        assert_ne!(used, path);
        assert!(used.ends_with("Library/Application Support/dev.mpeters.pod-archive/link-key"));
    }

    #[cfg(feature = "e2e")]
    #[test]
    fn a_test_build_never_uses_the_real_key() {
        let (_d, path) = made(HEX, 0o600);
        std::env::remove_var("DK_E2E_ARCHIVE_KEY");
        assert_eq!(key_path(), None);
        std::env::set_var("DK_E2E_ARCHIVE_KEY", &path);
        assert_eq!(key_path(), Some(path));
    }

    #[cfg(feature = "e2e")]
    #[test]
    fn a_test_build_never_uses_the_real_port() {
        std::env::remove_var("DK_E2E_ARCHIVE_PORT");
        assert_eq!(port(), None);
        for (set, used) in [("47800", None), ("0", None), ("x", None), ("70000", None), ("5000", Some(5000))] {
            std::env::set_var("DK_E2E_ARCHIVE_PORT", set);
            assert_eq!(port(), used, "{set}");
        }
    }

    #[test]
    fn a_pipe_does_not_block() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pipe");
        let c = std::ffi::CString::new(path.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        assert!(read_key(&path).is_err());
    }
}
