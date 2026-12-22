//! "Edit with …": a resource is written to a private file, opened in a Mac app the user picked, and
//! reported back to the page whenever it is saved. The page uploads it with the login session, and
//! only if the resource is unchanged on the server (src/features/editors/).
//!
//! Which programs can start: only apps in editors.json, and only the system's file panel can add one
//! (`editor_add` takes no path). Nothing from a pod, a page or an imported settings file gets on that
//! list. They are started with /usr/bin/open and separate arguments, never through a shell. On Linux an
//! app is its .desktop file, started with `gio launch`.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::{Emitter, Manager};

pub const MAX_FILE: usize = 64 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Editor {
    pub name: String,
    pub path: String,
}

/// One resource being edited outside. Kept as edit.json next to the file, so changes that were not
/// uploaded yet are still there after a restart.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub id: String,
    pub uri: String,
    pub file_name: String,
    pub editor: Editor,
    pub content_type: String,
    /// Version of the resource the file is based on.
    pub etag: Option<String>,
    /// Hash of the content last known to be on the server.
    pub synced_hash: String,
    pub started: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EditView {
    #[serde(flatten)]
    pub edit: Edit,
    /// The file differs from what was last uploaded or downloaded.
    pub changed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditContent {
    pub data_base64: String,
    pub hash: String,
}

#[derive(Clone, PartialEq)]
struct Seen {
    modified: Option<SystemTime>,
    len: u64,
    reported: String,
}

pub struct Editors {
    list_file: PathBuf,
    root: PathBuf,
    edits: Mutex<HashMap<String, Edit>>,
}

pub fn hash(data: &[u8]) -> String {
    sha2::Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect()
}

/// A Linux app: a .desktop file that exists, by absolute path.
#[cfg(not(target_os = "macos"))]
pub fn check_app(path: &Path) -> Result<Editor, String> {
    let shown = path.display();
    if !path.is_absolute() || path.extension().and_then(|e| e.to_str()) != Some("desktop") {
        return Err(format!("{shown} is not an app (a .desktop file)"));
    }
    let text = fs::read_to_string(path).map_err(|e| format!("{shown} cannot be read: {e}"))?;
    // Only the first group describes the app; the others are its extra actions.
    let group = text.lines().map(str::trim).skip_while(|l| *l != "[Desktop Entry]").skip(1).take_while(|l| !l.starts_with('['));
    let (mut name, mut app, mut exec) = (None, false, false);
    for (k, v) in group.filter_map(|l| l.split_once('=')) {
        match (k.trim(), v.trim()) {
            ("Name", v) if !v.is_empty() => name = Some(v.to_string()),
            ("Type", v) => app = v == "Application",
            ("Exec", v) => exec = !v.is_empty(),
            _ => {}
        }
    }
    if !(app && exec) {
        return Err(format!("{shown} does not start an app"));
    }
    let name = name.or_else(|| path.file_stem().map(|s| s.to_string_lossy().to_string())).unwrap_or_default();
    Ok(Editor { name, path: path.to_str().ok_or("unsupported characters in the path")?.to_string() })
}

/// A Mac app bundle that exists, by absolute path.
#[cfg(target_os = "macos")]
pub fn check_app(path: &Path) -> Result<Editor, String> {
    let shown = path.display();
    if !path.is_absolute() || path.extension().and_then(|e| e.to_str()) != Some("app") {
        return Err(format!("{shown} is not a Mac app"));
    }
    if !path.join("Contents/Info.plist").is_file() {
        return Err(format!("{shown} is missing or not a Mac app"));
    }
    let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    Ok(Editor { name, path: path.to_str().ok_or("unsupported characters in the path")?.to_string() })
}

/// A harmless local file name for a resource name; adds an extension editors understand.
pub fn safe_name(name: &str, content_type: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().map(|c| if c.is_control() || matches!(c, ':' | '/' | '\\') { '-' } else { c }).collect();
    let clean = clean.trim_matches(|c: char| c == '.' || c == '-' || c.is_whitespace());
    let mut out: String = clean.chars().take(100).collect();
    if out.is_empty() {
        out = "resource".into();
    }
    let known = Path::new(&out).extension().is_some_and(|e| (1..=8).contains(&e.len()));
    if !known {
        let mime = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        out.push_str(match mime.as_str() {
            "text/turtle" => ".ttl",
            "application/ld+json" => ".jsonld",
            "application/json" => ".json",
            "text/html" => ".html",
            "text/markdown" => ".md",
            "text/css" => ".css",
            "text/csv" => ".csv",
            "application/rdf+xml" => ".rdf",
            "image/svg+xml" => ".svg",
            "image/png" => ".png",
            "image/jpeg" => ".jpg",
            "application/pdf" => ".pdf",
            m if m.starts_with("text/") => ".txt",
            _ => ".bin",
        });
    }
    out
}

#[cfg(not(target_os = "macos"))]
pub fn open_command(app: &str, file: &Path) -> std::process::Command {
    let mut c = crate::platform::system_command("gio");
    c.arg("launch").arg(app).arg(file);
    c
}
#[cfg(target_os = "macos")]
pub fn open_command(app: &str, file: &Path) -> std::process::Command {
    let mut c = std::process::Command::new("/usr/bin/open");
    c.arg("-a").arg(app).arg(file);
    c
}

fn write_private(path: &Path, data: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let tmp = path.with_file_name(format!(".{}.new", path.file_name().unwrap_or_default().to_string_lossy()));
    let _ = fs::remove_file(&tmp);
    let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    f.write_all(data).map_err(|e| e.to_string())?;
    drop(f);
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn private_dir(path: &Path) -> Result<(), String> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(path).map_err(|e| format!("create {}: {e}", path.display()))
}

impl Editors {
    pub fn new(config_dir: &Path, data_root: &Path) -> Self {
        let me = Editors { list_file: config_dir.join("editors.json"), root: data_root.join("edits"), edits: Mutex::default() };
        let mut found = HashMap::new();
        for d in fs::read_dir(&me.root).into_iter().flatten().flatten() {
            let edit = fs::read(d.path().join("edit.json")).ok().and_then(|t| serde_json::from_slice::<Edit>(&t).ok());
            match edit {
                Some(e) if d.file_name().to_string_lossy() == e.id && me.changed(&e) => {
                    found.insert(e.id.clone(), e);
                }
                // Nothing in it that is not on the server.
                _ => drop(fs::remove_dir_all(d.path())),
            }
        }
        *me.edits.lock().unwrap() = found;
        me
    }

    pub fn list(&self) -> Vec<Editor> {
        fs::read(&self.list_file).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
    }

    fn save_list(&self, l: &[Editor]) -> Result<(), String> {
        if let Some(d) = self.list_file.parent() {
            fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        write_private(&self.list_file, &serde_json::to_vec_pretty(l).map_err(|e| e.to_string())?)
    }

    pub fn add(&self, app: &Path) -> Result<Vec<Editor>, String> {
        let e = check_app(app)?;
        let mut l = self.list();
        if !l.iter().any(|x| x.path == e.path) {
            l.push(e);
            self.save_list(&l)?;
        }
        Ok(l)
    }

    pub fn remove(&self, path: &str) -> Result<Vec<Editor>, String> {
        let mut l = self.list();
        l.retain(|e| e.path != path);
        self.save_list(&l)?;
        Ok(l)
    }

    pub fn rename(&self, path: &str, name: &str) -> Result<Vec<Editor>, String> {
        let name: String = name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
        if name.is_empty() {
            return Err("An editor needs a name".into());
        }
        let mut l = self.list();
        l.iter_mut().filter(|e| e.path == path).for_each(|e| e.name = name.clone());
        self.save_list(&l)?;
        Ok(l)
    }

    /// The editor must be on the list and still be an app.
    fn allowed(&self, path: &str) -> Result<Editor, String> {
        let e = self.list().into_iter().find(|e| e.path == path).ok_or("This editor is not set up in Settings")?;
        check_app(Path::new(&e.path))?;
        Ok(e)
    }

    fn dir(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }
    pub fn file(&self, e: &Edit) -> PathBuf {
        self.dir(&e.id).join(&e.file_name)
    }
    fn get(&self, id: &str) -> Result<Edit, String> {
        self.edits.lock().unwrap().get(id).cloned().ok_or_else(|| "This edit is no longer open".into())
    }
    fn changed(&self, e: &Edit) -> bool {
        fs::read(self.file(e)).map(|d| hash(&d) != e.synced_hash).unwrap_or(false)
    }
    fn put(&self, e: Edit) -> Result<(), String> {
        write_private(&self.dir(&e.id).join("edit.json"), &serde_json::to_vec_pretty(&e).map_err(|x| x.to_string())?)?;
        self.edits.lock().unwrap().insert(e.id.clone(), e);
        Ok(())
    }

    pub fn create(&self, uri: &str, name: &str, editor: &str, content_type: &str, etag: Option<String>, data: &[u8]) -> Result<Edit, String> {
        let editor = self.allowed(editor)?;
        let u = url::Url::parse(uri).map_err(|e| e.to_string())?;
        if !matches!(u.scheme(), "http" | "https") {
            return Err("Only web and pod resources can be edited".into());
        }
        if data.len() > MAX_FILE {
            return Err(format!("The file is larger than {} MB", MAX_FILE / 1024 / 1024));
        }
        if self.edits.lock().unwrap().values().any(|e| e.uri == uri) {
            return Err("This resource is already open in an editor".into());
        }
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
        let id = format!("{}-{}", now.as_millis(), &hash(format!("{uri}{:?}{}", now, std::process::id()).as_bytes())[..12]);
        private_dir(&self.root)?;
        private_dir(&self.dir(&id))?;
        let e = Edit { id, uri: uri.into(), file_name: safe_name(name, content_type), editor, content_type: content_type.into(), etag, synced_hash: hash(data), started: now.as_millis() as u64 };
        write_private(&self.file(&e), data)?;
        self.put(e.clone())?;
        Ok(e)
    }

    pub fn read(&self, id: &str) -> Result<(Vec<u8>, String), String> {
        let f = self.file(&self.get(id)?);
        let len = fs::metadata(&f).map_err(|e| format!("The edited file cannot be read: {e}"))?.len();
        if len > MAX_FILE as u64 {
            return Err(format!("The file is larger than {} MB", MAX_FILE / 1024 / 1024));
        }
        let d = fs::read(f).map_err(|e| format!("The edited file cannot be read: {e}"))?;
        let h = hash(&d);
        Ok((d, h))
    }

    /// The content with this hash is on the server now, as version `etag`.
    pub fn synced(&self, id: &str, hash: String, etag: Option<String>) -> Result<EditView, String> {
        let mut e = self.get(id)?;
        e.synced_hash = hash;
        e.etag = etag;
        self.put(e.clone())?;
        Ok(EditView { changed: self.changed(&e), edit: e })
    }

    /// Load the server's version into the file (the local changes are given up).
    pub fn replace(&self, id: &str, data: &[u8], etag: Option<String>) -> Result<EditView, String> {
        let e = self.get(id)?;
        write_private(&self.file(&e), data)?;
        self.synced(id, hash(data), etag)
    }

    pub fn views(&self) -> Vec<EditView> {
        let mut v: Vec<EditView> = self.edits.lock().unwrap().values().map(|e| EditView { changed: self.changed(e), edit: e.clone() }).collect();
        v.sort_by_key(|e| e.edit.started);
        v
    }

    /// Stop watching and delete the file. Refuses to drop changes unless told to.
    pub fn close(&self, id: &str, discard: bool) -> Result<(), String> {
        let e = self.get(id)?;
        if !discard && self.changed(&e) {
            return Err("The file has changes that were not uploaded".into());
        }
        self.edits.lock().unwrap().remove(id);
        let _ = fs::remove_dir_all(self.dir(id));
        Ok(())
    }

    /// At exit: delete every file whose content is on the server.
    pub fn cleanup(&self) {
        let ids: Vec<String> = self.edits.lock().unwrap().keys().cloned().collect();
        for id in ids {
            let _ = self.close(&id, false);
        }
    }

    /// One look at the open files. Returns the edits whose content changed since the last report; a
    /// file still being written (different from the previous look) waits for the next round.
    fn poll(&self, seen: &mut HashMap<String, Seen>) -> Vec<String> {
        let edits: Vec<Edit> = self.edits.lock().unwrap().values().cloned().collect();
        seen.retain(|id, _| edits.iter().any(|e| &e.id == id));
        let mut out = vec![];
        for e in edits {
            let Ok(m) = fs::metadata(self.file(&e)) else { continue }; // e.g. mid-replace
            let (modified, len) = (m.modified().ok(), m.len());
            let s = seen.entry(e.id.clone()).or_insert_with(|| Seen { modified: None, len: 0, reported: e.synced_hash.clone() });
            if s.modified != modified || s.len != len {
                s.modified = modified;
                s.len = len;
                continue;
            }
            // Stable. Reading small files again costs nothing; big ones only after a change.
            let Ok((_, h)) = self.read(&e.id) else { continue };
            if h == e.synced_hash {
                s.reported = h;
            } else if h != s.reported {
                s.reported = h;
                out.push(e.id);
            }
        }
        out
    }

    pub fn watch(app: tauri::AppHandle) {
        std::thread::spawn(move || {
            let mut seen = HashMap::new();
            loop {
                std::thread::sleep(Duration::from_millis(700));
                let Some(me) = app.try_state::<Editors>() else { return };
                for id in me.poll(&mut seen) {
                    let _ = app.emit_to("main", "edit-changed", id);
                }
            }
        });
    }
}

type St<'a> = tauri::State<'a, Editors>;

#[tauri::command]
pub fn editors_list(st: St<'_>) -> Vec<Editor> {
    st.list()
}

/// Add an editor: the user picks an app in the system's panel. Takes no path on purpose.
#[tauri::command]
pub async fn editor_add(st: St<'_>) -> Result<Vec<Editor>, String> {
    #[cfg(feature = "e2e")]
    if let Some(p) = std::env::var_os("DK_E2E_PICK_APP") {
        return st.add(Path::new(&p));
    }
    let (dir, kind) = if cfg!(target_os = "macos") { ("/Applications", "app") } else { ("/usr/share/applications", "desktop") };
    let picked = rfd::AsyncFileDialog::new().set_title("Choose an editor").set_directory(dir).add_filter("Applications", &[kind]).pick_file().await;
    match picked {
        Some(f) => st.add(f.path()),
        None => Ok(st.list()),
    }
}

#[tauri::command]
pub fn editor_remove(st: St<'_>, path: String) -> Result<Vec<Editor>, String> {
    st.remove(&path)
}

#[tauri::command]
pub fn editor_rename(st: St<'_>, path: String, name: String) -> Result<Vec<Editor>, String> {
    st.rename(&path, &name)
}

fn launch(st: &Editors, id: &str) -> Result<(), String> {
    let e = st.get(id)?;
    let editor = st.allowed(&e.editor.path)?;
    let out = open_command(&editor.path, &st.file(&e)).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("{} could not be started: {}", editor.name, String::from_utf8_lossy(&out.stderr).trim()))
    }
}

#[tauri::command]
pub async fn edit_open(st: St<'_>, uri: String, name: String, editor: String, content_type: String, etag: Option<String>, data_base64: String) -> Result<EditView, String> {
    let data = B64.decode(data_base64).map_err(|e| e.to_string())?;
    let edit = st.create(&uri, &name, &editor, &content_type, etag, &data)?;
    if let Err(e) = launch(&st, &edit.id) {
        let _ = st.close(&edit.id, true);
        return Err(e);
    }
    Ok(EditView { edit, changed: false })
}

#[tauri::command]
pub async fn edit_launch(st: St<'_>, id: String) -> Result<(), String> {
    launch(&st, &id)
}

#[tauri::command]
pub async fn edit_list(st: St<'_>) -> Result<Vec<EditView>, String> {
    Ok(st.views())
}

#[tauri::command]
pub async fn edit_read(st: St<'_>, id: String) -> Result<EditContent, String> {
    let (d, hash) = st.read(&id)?;
    Ok(EditContent { data_base64: B64.encode(d), hash })
}

#[tauri::command]
pub async fn edit_synced(st: St<'_>, id: String, hash: String, etag: Option<String>) -> Result<EditView, String> {
    st.synced(&id, hash, etag)
}

#[tauri::command]
pub async fn edit_replace(st: St<'_>, id: String, data_base64: String, etag: Option<String>) -> Result<EditView, String> {
    st.replace(&id, &B64.decode(data_base64).map_err(|e| e.to_string())?, etag)
}

#[tauri::command]
pub async fn edit_close(st: St<'_>, id: String, discard: bool) -> Result<(), String> {
    st.close(&id, discard)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[cfg(not(target_os = "macos"))]
    fn app(dir: &Path, name: &str) -> PathBuf {
        let name = Path::new(name).file_stem().unwrap().to_str().unwrap();
        let p = dir.join(format!("{name}.desktop"));
        fs::write(&p, format!("# comment\n[Desktop Entry]\nType=Application\nName={name}\nExec=true %f\n[Desktop Action x]\nName=Other\n")).unwrap();
        p
    }
    #[cfg(target_os = "macos")]
    fn app(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(name);
        fs::create_dir_all(p.join("Contents")).unwrap();
        fs::write(p.join("Contents/Info.plist"), "x").unwrap();
        p
    }
    fn setup() -> (tempfile::TempDir, Editors, String) {
        let t = tempfile::tempdir().unwrap();
        let e = Editors::new(&t.path().join("config"), t.path());
        let a = app(t.path(), "My Editor.app");
        e.add(&a).unwrap();
        (t, e, a.to_str().unwrap().to_string())
    }

    #[test]
    fn only_listed_apps_start() {
        let (t, e, a) = setup();
        assert_eq!(e.list()[0].name, "My Editor");
        assert!(e.add(Path::new("/bin/sh")).is_err());
        assert!(e.add(Path::new("Relative.app")).is_err());
        assert!(e.add(&t.path().join("Missing.app")).is_err());
        let other = app(t.path(), "Other.app");
        let err = e.create("https://pod.example/a.ttl", "a.ttl", other.to_str().unwrap(), "text/turtle", None, b"x").unwrap_err();
        assert!(err.contains("not set up"), "{err}");
        assert!(e.create("file:///etc/passwd", "a", &a, "", None, b"x").is_err());
        // Arguments stay separate whatever the names contain: there is no shell.
        let c = open_command("/A/$(x).app", Path::new("/t/a; rm -rf b.ttl"));
        let (program, how) = if cfg!(target_os = "macos") { ("/usr/bin/open", "-a") } else { ("gio", "launch") };
        assert_eq!(c.get_program(), program);
        assert_eq!(c.get_args().collect::<Vec<_>>(), [how, "/A/$(x).app", "/t/a; rm -rf b.ttl"]);
    }

    #[test]
    fn names_are_safe() {
        assert_eq!(safe_name("card", "text/turtle; charset=utf-8"), "card.ttl");
        assert_eq!(safe_name("../../.zshrc", "text/plain"), "zshrc.txt");
        assert_eq!(safe_name("a.b.md", "text/markdown"), "a.b.md");
        assert_eq!(safe_name("", "application/x-foo"), "resource.bin");
        assert_eq!(safe_name("-rf:x\n.ttl", "text/turtle"), "rf-x-.ttl");
    }

    #[test]
    fn files_are_private_and_saves_are_reported_once() {
        let (_t, e, a) = setup();
        let ed = e.create("https://pod.example/n.md", "n.md", &a, "text/markdown", Some("\"1\"".into()), b"one").unwrap();
        let f = e.file(&ed);
        assert_eq!(fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(f.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
        assert!(e.create("https://pod.example/n.md", "n.md", &a, "", None, b"x").is_err(), "one edit per resource");
        let mut seen = HashMap::new();
        for _ in 0..3 {
            assert!(e.poll(&mut seen).is_empty());
        }
        fs::write(&f, "two!").unwrap();
        assert!(e.poll(&mut seen).is_empty(), "not while it may still be written");
        assert_eq!(e.poll(&mut seen), [ed.id.clone()]);
        assert!(e.poll(&mut seen).is_empty(), "once per save");
        assert!(e.close(&ed.id, false).is_err(), "unsent changes are kept");
        let (_, h) = e.read(&ed.id).unwrap();
        assert!(!e.synced(&ed.id, h, Some("\"2\"".into())).unwrap().changed);
        // Saved by replacing the file, as many editors do.
        let tmp = f.with_extension("tmp");
        fs::write(&tmp, "three").unwrap();
        fs::rename(&tmp, &f).unwrap();
        e.poll(&mut seen);
        assert_eq!(e.poll(&mut seen).len(), 1);
    }

    #[test]
    fn unsent_changes_survive_a_restart_and_the_rest_is_deleted() {
        let (t, e, a) = setup();
        let sent = e.create("https://pod.example/1", "1", &a, "text/turtle", None, b"1").unwrap();
        let unsent = e.create("https://pod.example/2", "2", &a, "text/turtle", None, b"2").unwrap();
        fs::write(e.file(&unsent), "changed").unwrap();
        e.cleanup();
        assert!(!e.file(&sent).exists());
        let again = Editors::new(&t.path().join("config"), t.path());
        let v = again.views();
        assert_eq!(v.len(), 1);
        assert!(v[0].changed && v[0].edit.uri == "https://pod.example/2");
        again.close(&unsent.id, true).unwrap();
        assert!(!again.file(&unsent).exists());
    }
}
