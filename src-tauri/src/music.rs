//! Local music: folders the user picked in the native dialog, their tags, and a read-only
//! `dkmusic:` URL scheme that plays files from exactly those folders.
//!
//! The page never sees or sends an absolute path to be opened. A URL names a folder by the id
//! the Rust side gave it when it was picked, plus a path relative to that folder:
//!
//!   dkmusic://localhost/<folder id>/file/<relative path>    the audio file (byte ranges)
//!   dkmusic://localhost/<folder id>/cover/<relative path>   the picture embedded in that file
//!
//! Every request resolves symlinks and `..` and is refused unless the real file is inside the
//! real folder and is an audio file. Only the main window may use the scheme.
//! (The original's library-roots.cjs + dkfile: protocol do the same with absolute paths.)
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::tag::{Accessor, ItemKey};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

pub const SCHEME: &str = "dkmusic";
/// Largest body for one request; the media engine asks for the rest with further ranges.
const MAX_CHUNK: u64 = 4 * 1024 * 1024;
const MAX_FILES: usize = 50_000;
const MAX_DEPTH: usize = 24;
const MAX_COVER: usize = 12 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalTrack {
    /// Path relative to the folder, with "/" separators.
    pub path: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub track_no: Option<u32>,
    pub disc_no: Option<u32>,
    pub genre: Option<String>,
    pub duration_sec: Option<u32>,
    pub has_picture: bool,
    /// Why the tags could not be read (the file is still listed).
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub path: String,
    pub tracks: Vec<LocalTrack>,
    /// More than MAX_FILES audio files: the rest was left out.
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Serialize, Deserialize, Default)]
struct LibraryFile {
    folders: Vec<Folder>,
}

pub struct MusicLibrary {
    file: PathBuf,
    data: Mutex<LibraryFile>,
}

fn mime_of(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        _ => return None,
    })
}

/// The real path of `rel` inside `root`, or None if it is not an audio file inside it.
pub fn resolve(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.contains('\0') {
        return None;
    }
    let rel = Path::new(rel);
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let root = root.canonicalize().ok()?;
    let real = root.join(rel).canonicalize().ok()?;
    (real.starts_with(&root) && real != root && real.is_file() && mime_of(&real).is_some()).then_some(real)
}

#[derive(Debug, PartialEq)]
pub enum RangeReq {
    /// No (usable) Range header: the whole file.
    Full,
    /// Inclusive start and end.
    Part(u64, u64),
    Unsatisfiable,
}

/// One byte range ("bytes=a-b", "bytes=a-", "bytes=-n"). Several ranges or other units are ignored.
pub fn parse_range(header: Option<&str>, len: u64) -> RangeReq {
    let Some(spec) = header.and_then(|h| h.trim().strip_prefix("bytes=")) else { return RangeReq::Full };
    if spec.contains(',') {
        return RangeReq::Full;
    }
    let Some((a, b)) = spec.split_once('-') else { return RangeReq::Full };
    let (a, b) = (a.trim(), b.trim());
    if a.is_empty() {
        let Ok(n) = b.parse::<u64>() else { return RangeReq::Full };
        if n == 0 || len == 0 {
            return RangeReq::Unsatisfiable;
        }
        return RangeReq::Part(len.saturating_sub(n), len - 1);
    }
    let Ok(start) = a.parse::<u64>() else { return RangeReq::Full };
    let end = match b {
        "" => u64::MAX,
        _ => match b.parse::<u64>() {
            Ok(e) if e >= start => e,
            _ => return RangeReq::Full,
        },
    };
    if start >= len {
        return RangeReq::Unsatisfiable;
    }
    RangeReq::Part(start, end.min(len - 1))
}

fn walk(root: &Path) -> (Vec<PathBuf>, bool) {
    let mut out = vec![];
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            if e.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let Ok(t) = e.file_type() else { continue };
            // Symlinked folders are not followed (loops, and they usually lead out of the folder).
            if t.is_dir() && depth < MAX_DEPTH {
                stack.push((e.path(), depth + 1));
            } else if (t.is_file() || t.is_symlink()) && mime_of(&e.path()).is_some() {
                if out.len() >= MAX_FILES {
                    out.sort();
                    return (out, true);
                }
                out.push(e.path());
            }
        }
    }
    out.sort();
    (out, false)
}

fn read_track(root: &Path, file: &Path) -> Option<LocalTrack> {
    let rel = file.strip_prefix(root).ok()?.components().map(|c| c.as_os_str().to_str()).collect::<Option<Vec<_>>>()?.join("/");
    let real = resolve(root, &rel)?;
    let mut t = LocalTrack { path: rel, ..Default::default() };
    match lofty::read_from_path(&real) {
        Err(e) => t.error = Some(e.to_string()),
        Ok(f) => {
            let secs = f.properties().duration().as_secs_f64().round() as u32;
            t.duration_sec = (secs > 0).then_some(secs);
            t.has_picture = f.tags().iter().any(|x| !x.pictures().is_empty());
            if let Some(tag) = f.primary_tag().or_else(|| f.first_tag()) {
                let s = |v: Option<std::borrow::Cow<'_, str>>| v.map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
                t.title = s(tag.title());
                t.artist = s(tag.artist());
                t.album = s(tag.album());
                t.genre = s(tag.genre());
                t.track_no = tag.track();
                t.disc_no = tag.disk();
                t.album_artist = s(tag.get_string(&ItemKey::AlbumArtist).map(Into::into));
            }
        }
    }
    Some(t)
}

pub fn scan(root: &Path, mut progress: impl FnMut(usize, usize)) -> (Vec<LocalTrack>, bool) {
    let (files, truncated) = walk(root);
    let total = files.len();
    let mut out = Vec::with_capacity(total);
    for (i, f) in files.iter().enumerate() {
        if let Some(t) = read_track(root, f) {
            out.push(t);
        }
        if i % 25 == 24 || i + 1 == total {
            progress(i + 1, total);
        }
    }
    (out, truncated)
}

/// The first embedded picture as (mime, bytes). Only formats an <img> shows without scripts (no SVG).
fn cover(file: &Path) -> Option<(String, Vec<u8>)> {
    let f = lofty::read_from_path(file).ok()?;
    let pic = f.tags().iter().flat_map(|t| t.pictures()).next()?;
    let d = pic.data();
    let mime = match d {
        [0xFF, 0xD8, 0xFF, ..] => "image/jpeg",
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [b'G', b'I', b'F', b'8', ..] => "image/gif",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        _ => return None,
    };
    (d.len() <= MAX_COVER).then(|| (mime.to_string(), d.to_vec()))
}

impl MusicLibrary {
    pub fn new(dir: &Path) -> Self {
        let file = dir.join("music-folders.json");
        let data = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        MusicLibrary { file, data: Mutex::new(data) }
    }

    fn save(&self, d: &LibraryFile) -> Result<(), String> {
        if let Some(p) = self.file.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let tmp = self.file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec(d).map_err(|e| e.to_string())?).map_err(|e| format!("save music folders: {e}"))?;
        fs::rename(&tmp, &self.file).map_err(|e| format!("save music folders: {e}"))
    }

    pub fn folders(&self) -> Vec<Folder> {
        self.data.lock().unwrap().folders.clone()
    }

    fn root_of(&self, id: &str) -> Option<PathBuf> {
        self.data.lock().unwrap().folders.iter().find(|f| f.id == id).map(|f| PathBuf::from(&f.path))
    }

    /// Add (or re-read) a folder. Called only with a path from the native dialog.
    pub fn add(&self, picked: &Path, progress: impl FnMut(usize, usize)) -> Result<Folder, String> {
        let root = picked.canonicalize().map_err(|e| format!("cannot open the folder: {e}"))?;
        if !root.is_dir() {
            return Err("not a folder".into());
        }
        if root.parent().is_none() {
            return Err("Choose a music folder, not the whole disk.".into());
        }
        let path = root.to_str().ok_or("the folder name is not valid text")?.to_string();
        let (tracks, truncated) = scan(&root, progress);
        let mut d = self.data.lock().unwrap();
        let id = d.folders.iter().find(|f| f.path == path).map(|f| f.id.clone()).unwrap_or_else(|| {
            use sha2::Digest;
            sha2::Sha256::digest(path.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
        });
        let folder = Folder { id: id.clone(), path, tracks, truncated };
        d.folders.retain(|f| f.id != id);
        d.folders.push(folder.clone());
        self.save(&d)?;
        Ok(folder)
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let mut d = self.data.lock().unwrap();
        d.folders.retain(|f| f.id != id);
        self.save(&d)
    }

    /// Answer one dkmusic: request.
    pub fn serve(&self, url_path: &str, range: Option<&str>, head: bool) -> http::Response<Vec<u8>> {
        let mut parts = url_path.trim_start_matches('/').splitn(3, '/');
        let (id, kind, rel) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let Some(rel) = percent_decode(rel) else { return plain(400) };
        let Some(file) = self.root_of(id).and_then(|root| resolve(&root, &rel)) else { return plain(404) };
        match kind {
            "cover" => match cover(&file) {
                Some((mime, body)) => reply(200, &mime).header("Cache-Control", "private, max-age=3600").body(body).unwrap(),
                None => plain(404),
            },
            "file" => serve_file(&file, range, head).unwrap_or_else(|_| plain(500)),
            _ => plain(404),
        }
    }
}

fn reply(status: u16, mime: &str) -> http::response::Builder {
    http::Response::builder().status(status).header("Content-Type", mime).header("X-Content-Type-Options", "nosniff")
}

fn plain(status: u16) -> http::Response<Vec<u8>> {
    reply(status, "text/plain").body(vec![]).unwrap()
}

fn serve_file(path: &Path, range: Option<&str>, head: bool) -> std::io::Result<http::Response<Vec<u8>>> {
    let mut f = fs::File::open(path)?;
    let len = f.metadata()?.len();
    let mime = mime_of(path).unwrap_or("application/octet-stream");
    let (start, end, status) = match parse_range(range, len) {
        RangeReq::Unsatisfiable => {
            return Ok(reply(416, mime).header("Content-Range", format!("bytes */{len}")).body(vec![]).unwrap());
        }
        RangeReq::Full => (0, len.saturating_sub(1), 200),
        RangeReq::Part(a, b) => (a, b.min(a + MAX_CHUNK - 1), 206),
    };
    let n = if len == 0 { 0 } else { end - start + 1 };
    let mut body = Vec::new();
    if !head {
        f.seek(SeekFrom::Start(start))?;
        f.take(n).read_to_end(&mut body)?;
    }
    let mut r = reply(status, mime).header("Accept-Ranges", "bytes").header("Content-Length", n);
    if status == 206 {
        r = r.header("Content-Range", format!("bytes {start}-{end}/{len}"));
    }
    Ok(r.body(body).unwrap())
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            out.push(u8::from_str_radix(std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Scheme handler, registered in lib.rs. File reads happen off the main thread.
pub fn handle(ctx: tauri::UriSchemeContext<'_, tauri::Wry>, req: http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    if ctx.webview_label() != "main" || !matches!(*req.method(), http::Method::GET | http::Method::HEAD) {
        return responder.respond(plain(403));
    }
    let app = ctx.app_handle().clone();
    std::thread::spawn(move || {
        let range = req.headers().get("range").and_then(|v| v.to_str().ok());
        let res = match app.try_state::<MusicLibrary>() {
            Some(lib) => lib.serve(req.uri().path(), range, req.method() == http::Method::HEAD),
            None => plain(503),
        };
        responder.respond(res);
    });
}

#[tauri::command]
pub fn music_folders(lib: tauri::State<'_, MusicLibrary>) -> Vec<Folder> {
    lib.folders()
}

async fn scan_into(app: &tauri::AppHandle, path: PathBuf) -> Result<Folder, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lib = app.state::<MusicLibrary>();
        lib.add(&path, |done, total| {
            let _ = app.emit("music-scan", serde_json::json!({ "done": done, "total": total }));
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Ask for a folder in the native dialog and import it. None if the user cancels. The page
/// cannot name the folder itself.
#[tauri::command]
pub async fn music_pick_folder(window: crate::MainWindow, ctx: tauri::State<'_, crate::AppCtx>) -> Result<Option<Folder>, String> {
    let app = window.app_handle().clone();
    // E2E builds only: nobody can operate the native dialog there.
    if cfg!(feature = "e2e") && ctx.e2e.is_some() {
        let p = std::env::var_os("DK_E2E_MUSIC_FOLDER").ok_or("DK_E2E_MUSIC_FOLDER is not set")?;
        return scan_into(&app, p.into()).await.map(Some);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .clone()
        .run_on_main_thread(move || {
            let dialog = rfd::AsyncFileDialog::new().set_title("Import music").set_parent(crate::dialog_parent(&window)).pick_folder();
            std::thread::spawn(move || {
                let _ = tx.send(tauri::async_runtime::block_on(dialog).map(|f| f.path().to_path_buf()));
            });
        })
        .map_err(|e| e.to_string())?;
    match rx.await.map_err(|_| "the folder dialog was closed unexpectedly".to_string())? {
        Some(p) => scan_into(&app, p).await.map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn music_rescan_folder(app: tauri::AppHandle, id: String) -> Result<Folder, String> {
    let path = app.state::<MusicLibrary>().root_of(&id).ok_or("unknown folder")?;
    scan_into(&app, path).await
}

/// Forget a folder. The files are not touched.
#[tauri::command]
pub fn music_remove_folder(lib: tauri::State<'_, MusicLibrary>, id: String) -> Result<(), String> {
    lib.remove(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn wav(secs: u32) -> Vec<u8> {
        let data = vec![0u8; (8000 * secs) as usize];
        let mut v = b"RIFF".to_vec();
        v.extend((36 + data.len() as u32).to_le_bytes());
        v.extend(b"WAVEfmt ");
        v.extend(16u32.to_le_bytes());
        v.extend([1, 0, 1, 0]);
        v.extend(8000u32.to_le_bytes());
        v.extend(8000u32.to_le_bytes());
        v.extend([1, 0, 8, 0]);
        v.extend(b"data");
        v.extend((data.len() as u32).to_le_bytes());
        v.extend(data);
        v
    }

    struct Fx {
        _t: tempfile::TempDir,
        lib: MusicLibrary,
        id: String,
        root: PathBuf,
        outside: PathBuf,
        conf: PathBuf,
    }

    fn fx() -> Fx {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("Music");
        fs::create_dir_all(root.join("Album ä")).unwrap();
        fs::write(root.join("Album ä/01 one.wav"), wav(3)).unwrap();
        fs::write(root.join("notes.txt"), "no audio").unwrap();
        // A sibling whose name starts with the folder's name, and a secret outside.
        fs::create_dir_all(t.path().join("Music-private")).unwrap();
        fs::write(t.path().join("Music-private/x.wav"), wav(1)).unwrap();
        let outside = t.path().join("secret.wav");
        fs::write(&outside, wav(1)).unwrap();
        symlink(&outside, root.join("link.wav")).unwrap();
        symlink(t.path().join("Music-private"), root.join("linkdir")).unwrap();
        symlink(root.join("Album ä/01 one.wav"), root.join("inside.wav")).unwrap();
        let conf = t.path().join("conf");
        let lib = MusicLibrary::new(&conf);
        let id = lib.add(&root, |_, _| {}).unwrap().id;
        Fx { root, outside, lib, id, conf, _t: t }
    }

    #[test]
    fn refuses_paths_outside_the_folder() {
        let f = fx();
        assert!(resolve(&f.root, "Album ä/01 one.wav").is_some());
        assert!(resolve(&f.root, "inside.wav").is_some(), "a link that stays inside is fine");
        let abs = f.outside.to_str().unwrap();
        for bad in ["../secret.wav", "Album ä/../../secret.wav", "../Music-private/x.wav", "link.wav", "linkdir/x.wav", abs, "", ".", "Album ä", "notes.txt", "missing.wav", "Album ä/01 one.wav\0.txt", "./link.wav"] {
            assert!(resolve(&f.root, bad).is_none(), "{bad:?} must be refused");
        }
    }

    #[test]
    fn urls_cannot_escape_either() {
        let f = fx();
        let get = |p: &str| f.lib.serve(p, None, false).status().as_u16();
        assert_eq!(get(&format!("/{}/file/Album%20%C3%A4/01%20one.wav", f.id)), 200);
        for p in ["%2e%2e/secret.wav", "..%2fsecret.wav", "%2Fetc%2Fpasswd", "link.wav", "linkdir/x.wav", "notes.txt", "Album%20%C3%A4/%2e%2e/%2e%2e/secret.wav"] {
            assert_eq!(get(&format!("/{}/file/{p}", f.id)), 404, "{p}");
            assert_eq!(get(&format!("/{}/cover/{p}", f.id)), 404, "{p}");
        }
        assert_eq!(get(&format!("/{}/file/%zz", f.id)), 400);
        assert_eq!(get("/0000/file/Album%20%C3%A4/01%20one.wav"), 404, "unknown folder");
        assert_eq!(get(&format!("/{}/other/inside.wav", f.id)), 404);
    }

    #[test]
    fn a_removed_folder_is_no_longer_served_and_the_list_survives_a_restart() {
        let f = fx();
        let url = format!("/{}/file/inside.wav", f.id);
        let again = MusicLibrary::new(&f.conf);
        assert_eq!(again.serve(&url, None, false).status(), 200);
        again.remove(&f.id).unwrap();
        assert_eq!(again.serve(&url, None, false).status(), 404);
        assert!(MusicLibrary::new(&f.conf).folders().is_empty());
        assert!(f.root.join("Album ä/01 one.wav").exists(), "files stay");
    }

    #[test]
    fn scans_audio_only_and_never_through_links_that_leave() {
        let f = fx();
        let mut paths: Vec<_> = f.lib.folders()[0].tracks.iter().map(|t| t.path.clone()).collect();
        paths.sort();
        assert_eq!(paths, ["Album ä/01 one.wav", "inside.wav"]);
        assert_eq!(f.lib.folders()[0].tracks[0].duration_sec, Some(3));
        assert!(f.lib.add(Path::new("/"), |_, _| {}).is_err());
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range(None, 100), RangeReq::Full);
        assert_eq!(parse_range(Some("bytes=0-1"), 100), RangeReq::Part(0, 1));
        assert_eq!(parse_range(Some("bytes=10-"), 100), RangeReq::Part(10, 99));
        assert_eq!(parse_range(Some("bytes=90-500"), 100), RangeReq::Part(90, 99));
        assert_eq!(parse_range(Some("bytes=-10"), 100), RangeReq::Part(90, 99));
        assert_eq!(parse_range(Some("bytes=-500"), 100), RangeReq::Part(0, 99));
        assert_eq!(parse_range(Some("bytes=100-"), 100), RangeReq::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=0-"), 0), RangeReq::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=5-2"), 100), RangeReq::Full);
        assert_eq!(parse_range(Some("bytes=0-1,5-6"), 100), RangeReq::Full);
        assert_eq!(parse_range(Some("items=0-1"), 100), RangeReq::Full);
    }

    #[test]
    fn serves_exact_bytes_for_a_range() {
        let f = fx();
        let whole = fs::read(f.root.join("inside.wav")).unwrap();
        let r = f.lib.serve(&format!("/{}/file/inside.wav", f.id), Some("bytes=4-11"), false);
        assert_eq!(r.status(), 206);
        assert_eq!(r.headers()["content-range"], format!("bytes 4-11/{}", whole.len()));
        assert_eq!(r.body(), &whole[4..12]);
        assert_eq!(f.lib.serve(&format!("/{}/file/inside.wav", f.id), Some("bytes=999999-"), false).status(), 416);
    }
}
