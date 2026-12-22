//! Save to and load from this Mac for the file manager. The page never names a path: the user
//! picks a file or folder in the native dialog, and the page gets a random token that stands for
//! exactly that choice until the app quits. Loading grants reading only. Nothing is ever deleted.
use serde::Serialize;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

pub const MAX_FILE: u64 = 256 * 1024 * 1024;

#[derive(Clone)]
struct Grant {
    /// The picked folder, or the folder of the picked file.
    root: PathBuf,
    /// Set for a single file: the only name that may be used.
    only: Option<String>,
    write: bool,
}

#[derive(Default)]
pub struct Grants(Mutex<HashMap<String, Grant>>);

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    pub token: String,
    pub name: String,
    pub folder: bool,
    /// For display only.
    pub path: String,
}

#[derive(Serialize, Debug)]
pub struct LocalEntry {
    pub name: String,
    pub folder: bool,
    pub size: u64,
    /// Milliseconds since 1970.
    pub modified: Option<u64>,
}

fn random_token() -> Result<String, String> {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 16];
    ring::rand::SystemRandom::new().fill(&mut b).map_err(|_| "no random numbers".to_string())?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

impl Grants {
    pub fn add(&self, path: &Path, folder: bool, write: bool) -> Result<Picked, String> {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let dir = if folder { path } else { path.parent().ok_or("this file has no folder")? };
        let root = dir.canonicalize().map_err(|e| format!("{}: {e}", dir.display()))?;
        if !folder && name.is_empty() {
            return Err("no file name".into());
        }
        let token = random_token()?;
        let grant = Grant { root, only: (!folder).then(|| name.clone()), write };
        self.0.lock().unwrap().insert(token.clone(), grant);
        Ok(Picked { token, name, folder, path: path.display().to_string() })
    }

    fn get(&self, token: &str, write: bool) -> Result<Grant, String> {
        let g = self.0.lock().unwrap().get(token).cloned().ok_or("Choose the file or folder again: this access has ended")?;
        if write && !g.write {
            return Err("this was opened for reading only".into());
        }
        Ok(g)
    }
}

impl Grant {
    /// The real path of `rel` ("a/b.txt", "" = the folder itself). Refuses anything that could lead
    /// out of the picked place, also through a symbolic link.
    fn resolve(&self, rel: &str) -> Result<PathBuf, String> {
        if let Some(only) = &self.only {
            if rel != only {
                return Err("only the chosen file can be used".into());
            }
        }
        if rel.contains('\0') || rel.contains('\\') || rel.starts_with('/') {
            return Err(format!("\"{rel}\" is not a possible file name on {}", crate::platform::words::THIS));
        }
        let mut path = self.root.clone();
        let parts: Vec<&str> = rel.split('/').filter(|p| !p.is_empty()).collect();
        for (i, part) in parts.iter().enumerate() {
            if !matches!(Path::new(part).components().collect::<Vec<_>>()[..], [Component::Normal(_)]) {
                return Err(format!("\"{part}\" is not a possible file name"));
            }
            path.push(on_disk(&path, part));
            match std::fs::symlink_metadata(&path) {
                Ok(m) if m.file_type().is_symlink() => return Err(format!("{part} is a link; links are not followed")),
                Ok(m) if i + 1 < parts.len() && !m.is_dir() => return Err(format!("{part} is not a folder")),
                _ => {}
            }
        }
        Ok(path)
    }
}

/// macOS finds a name however its letters are composed ("ü" as one character or as "u" and two dots). Other
/// systems compare bytes, and the interface always sends composed names: look for the same name in the folder.
fn on_disk(dir: &Path, name: &str) -> std::ffi::OsString {
    #[cfg(target_os = "linux")]
    if !name.is_ascii() && std::fs::symlink_metadata(dir.join(name)).is_err() {
        use unicode_normalization::UnicodeNormalization;
        let same = |n: &std::ffi::OsStr| n.to_str().is_some_and(|n| n.nfc().eq(name.nfc()));
        if let Some(e) = std::fs::read_dir(dir).ok().and_then(|d| d.flatten().find(|e| same(&e.file_name()))) {
            return e.file_name();
        }
    }
    let _ = dir;
    name.into()
}

fn io(e: std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::AlreadyExists => "a file with this name exists already".into(),
        std::io::ErrorKind::PermissionDenied => if cfg!(target_os = "macos") { "macOS does not allow this" } else { "the system does not allow this" }.into(),
        _ => e.to_string(),
    }
}

fn entry(name: String, m: &std::fs::Metadata) -> LocalEntry {
    let modified = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64);
    LocalEntry { name, folder: m.is_dir(), size: if m.is_dir() { 0 } else { m.len() }, modified }
}

impl Grants {
    pub fn stat(&self, token: &str, rel: &str) -> Result<Option<LocalEntry>, String> {
        let p = self.get(token, false)?.resolve(rel)?;
        match std::fs::symlink_metadata(&p) {
            Ok(m) => Ok(Some(entry(p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), &m))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(io(e)),
        }
    }

    /// Links and special files are left out; the second value says how many.
    pub fn list(&self, token: &str, rel: &str) -> Result<(Vec<LocalEntry>, usize), String> {
        let g = self.get(token, false)?;
        if g.only.is_some() {
            return Err("only the chosen file can be used".into());
        }
        let (mut out, mut left) = (vec![], 0);
        for e in std::fs::read_dir(g.resolve(rel)?).map_err(io)? {
            let e = e.map_err(io)?;
            let m = e.metadata().map_err(io)?;
            match e.file_name().into_string() {
                Ok(n) if n == ".DS_Store" => {}
                Ok(n) if m.is_file() || m.is_dir() => out.push(entry(n, &m)),
                _ => left += 1,
            }
        }
        out.sort_by(|a, b| b.folder.cmp(&a.folder).then_with(|| a.name.cmp(&b.name)));
        Ok((out, left))
    }

    pub fn read(&self, token: &str, rel: &str) -> Result<Vec<u8>, String> {
        let p = self.get(token, false)?.resolve(rel)?;
        let m = std::fs::metadata(&p).map_err(io)?;
        if !m.is_file() {
            return Err("this is not a file".into());
        }
        if m.len() > MAX_FILE {
            return Err(format!("larger than {} MB", MAX_FILE / 1024 / 1024));
        }
        std::fs::read(p).map_err(io)
    }

    /// Writes next to the target first, so a failure never leaves half a file under its name.
    pub fn write(&self, token: &str, rel: &str, bytes: &[u8], replace: bool) -> Result<(), String> {
        let g = self.get(token, true)?;
        let p = g.resolve(rel)?;
        if p == g.root || p.is_dir() {
            return Err("there is a folder with this name".into());
        }
        let dir = p.parent().ok_or("no folder")?;
        let tmp = dir.join(format!(".dk-{}.part", random_token()?));
        let res = (|| {
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
            // A hard link fails if the name is taken, also on disks that ignore upper and lower case.
            if replace {
                return std::fs::rename(&tmp, &p);
            }
            match std::fs::hard_link(&tmp, &p) {
                Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => {
                    // USB sticks and network drives often have no hard links.
                    std::fs::OpenOptions::new().write(true).create_new(true).open(&p)?;
                    std::fs::rename(&tmp, &p)
                }
                r => r,
            }
        })();
        let _ = std::fs::remove_file(&tmp);
        res.map_err(io)
    }

    pub fn mkdir(&self, token: &str, rel: &str) -> Result<(), String> {
        let p = self.get(token, true)?.resolve(rel)?;
        std::fs::create_dir(p).map_err(io)
    }
}

/// kind: "open-files", "open-folder", "save-file" or "save-folder". Empty = the user cancelled.
#[tauri::command]
pub async fn files_pick(window: crate::MainWindow, ctx: tauri::State<'_, crate::AppCtx>, grants: tauri::State<'_, Grants>, kind: String, name: Option<String>) -> Result<Vec<Picked>, String> {
    let (folder, write) = match kind.as_str() {
        "open-files" => (false, false),
        "open-folder" => (true, false),
        "save-file" => (false, true),
        "save-folder" => (true, true),
        _ => return Err("unknown kind".into()),
    };
    // E2E builds only: nobody can operate the native dialog there.
    let paths: Vec<PathBuf> = if cfg!(feature = "e2e") && ctx.e2e.is_some() {
        let base = PathBuf::from(std::env::var_os("DK_E2E_FILES").ok_or("DK_E2E_FILES is not set")?);
        match kind.as_str() {
            "save-file" => vec![base.join("save").join(name.as_deref().and_then(|n| Path::new(n).file_name()).ok_or("no name")?)],
            "save-folder" => vec![base.join("save")],
            "open-files" => std::fs::read_dir(base.join("load")).map_err(io)?.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.is_file()).collect(),
            _ => vec![base.join("load")],
        }
    } else {
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .clone()
            .run_on_main_thread(move || {
                let d = rfd::AsyncFileDialog::new().set_parent(crate::dialog_parent(&window));
                type Dialog = std::pin::Pin<Box<dyn std::future::Future<Output = Vec<PathBuf>> + Send>>;
                let one = |f: Option<rfd::FileHandle>| f.map(|f| f.path().to_path_buf()).into_iter().collect::<Vec<_>>();
                let fut: Dialog = match kind.as_str() {
                    "open-files" => {
                        let f = d.set_title("Choose files to load").pick_files();
                        Box::pin(async move { f.await.unwrap_or_default().iter().map(|f| f.path().to_path_buf()).collect() })
                    }
                    "save-file" => {
                        let f = d.set_title("Save").set_file_name(name.unwrap_or_default()).save_file();
                        Box::pin(async move { one(f.await) })
                    }
                    k => {
                        let f = d.set_title(if k == "open-folder" { "Choose a folder to load" } else { "Save into this folder" }).set_can_create_directories(true).pick_folder();
                        Box::pin(async move { one(f.await) })
                    }
                };
                std::thread::spawn(move || {
                    let _ = tx.send(tauri::async_runtime::block_on(fut));
                });
            })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "the dialog was closed unexpectedly".to_string())?
    };
    paths.iter().map(|p| grants.add(p, folder, write)).collect()
}

async fn blocking<T: Send + 'static>(app: tauri::AppHandle, f: impl FnOnce(&Grants) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<Grants>())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn files_stat(app: tauri::AppHandle, token: String, path: String) -> Result<Option<LocalEntry>, String> {
    blocking(app, move |g| g.stat(&token, &path)).await
}

#[tauri::command]
pub async fn files_list(app: tauri::AppHandle, token: String, path: String) -> Result<(Vec<LocalEntry>, usize), String> {
    blocking(app, move |g| g.list(&token, &path)).await
}

#[tauri::command]
pub async fn files_read(app: tauri::AppHandle, token: String, path: String) -> Result<tauri::ipc::Response, String> {
    blocking(app, move |g| g.read(&token, &path)).await.map(tauri::ipc::Response::new)
}

/// The body is the file; token, path and replace come as headers (the path percent-encoded).
#[tauri::command]
pub async fn files_write(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let head = |n: &str| request.headers().get(n).and_then(|v| v.to_str().ok()).map(String::from).ok_or(format!("missing {n}"));
    let (token, replace) = (head("x-token")?, head("x-replace")? == "1");
    let q = format!("p={}", head("x-path")?);
    let path = url::form_urlencoded::parse(q.as_bytes()).next().map(|(_, v)| v.into_owned()).ok_or("missing path")?;
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        tauri::ipc::InvokeBody::Json(v) => serde_json::from_value(v.clone()).map_err(|_| "the file content did not arrive".to_string())?,
    };
    blocking(app, move |g| g.write(&token, &path, &bytes, replace)).await
}

#[tauri::command]
pub async fn files_mkdir(app: tauri::AppHandle, token: String, path: String) -> Result<(), String> {
    blocking(app, move |g| g.mkdir(&token, &path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_inside_the_picked_folder() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("picked");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(t.path().join("secret"), "s").unwrap();
        std::os::unix::fs::symlink(t.path(), root.join("out")).unwrap();
        let g = Grants::default();
        let p = g.add(&root, true, true).unwrap();
        for bad in ["../secret", "sub/../../secret", "/etc/passwd", "out/secret", "a\0b", "..", "."] {
            assert!(g.read(&p.token, bad).is_err(), "{bad}");
            assert!(g.write(&p.token, bad, b"x", true).is_err(), "{bad}");
        }
        assert!(g.read("nope", "sub").is_err());
        assert_eq!(std::fs::read_to_string(t.path().join("secret")).unwrap(), "s");
        let (l, left) = g.list(&p.token, "").unwrap();
        assert_eq!((l.len(), l[0].name.as_str(), left), (1, "sub", 1));
    }

    #[test]
    fn writes_whole_files_and_does_not_replace_unasked() {
        let t = tempfile::tempdir().unwrap();
        let g = Grants::default();
        let p = g.add(t.path(), true, true).unwrap();
        g.mkdir(&p.token, "d").unwrap();
        let bytes: Vec<u8> = (0..=255).collect();
        g.write(&p.token, "d/ü #1?.bin", &bytes, false).unwrap();
        assert_eq!(g.read(&p.token, "d/ü #1?.bin").unwrap(), bytes);
        assert!(g.write(&p.token, "d/ü #1?.bin", b"new", false).unwrap_err().contains("exists already"));
        g.write(&p.token, "d/ü #1?.bin", b"new", true).unwrap();
        assert_eq!(g.read(&p.token, "d/ü #1?.bin").unwrap(), b"new");
        assert_eq!(std::fs::read_dir(t.path().join("d")).unwrap().count(), 1);
        assert!(g.write(&p.token, "d", b"x", true).is_err());
    }

    #[test]
    fn a_single_file_grant_covers_only_that_file() {
        let t = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join("a.txt"), "a").unwrap();
        std::fs::write(t.path().join("b.txt"), "b").unwrap();
        let g = Grants::default();
        let p = g.add(&t.path().join("a.txt"), false, false).unwrap();
        assert_eq!(g.read(&p.token, "a.txt").unwrap(), b"a");
        assert!(g.read(&p.token, "b.txt").is_err());
        assert!(g.list(&p.token, "").is_err());
        assert!(g.write(&p.token, "a.txt", b"x", true).unwrap_err().contains("reading only"));
    }
}
