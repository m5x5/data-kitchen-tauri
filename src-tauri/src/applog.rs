//! The app's log: `dk.log` in the log folder. Everything the Rust side prints with `eprintln!`
//! (the macro below replaces the standard one in this crate), panics, and the errors and warnings of
//! the main window. A packaged app has no terminal, so this file is what a bug report needs.
//!
//! The previous run is kept as `dk.log.old`; a file that reaches its limit takes that place, too, so
//! both together stay below 2 × MAX_BYTES. Every text goes through `redact` before it is written.
//! Logging never breaks the app: all errors here are ignored.
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const FILE: &str = "dk.log";
const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ENTRY: usize = 4000;
const REMOVED: &str = "[removed]";

/// Like the standard macro, and mirrored into dk.log.
macro_rules! eprintln {
    () => { std::eprintln!() };
    ($($a:tt)*) => {{ std::eprintln!($($a)*); $crate::applog::write("info", &format!($($a)*)); }};
}

struct Log {
    path: PathBuf,
    file: File,
    size: u64,
    max: u64,
}

static LOG: Mutex<Option<Log>> = Mutex::new(None);

fn old(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".old");
    s.into()
}

/// Move the file to `<file>.old`, replacing the older one.
fn rotate(path: &Path) {
    if path.exists() {
        let _ = std::fs::rename(path, old(path));
    }
}

/// For logs that others append to (pod.log): rotate when it has grown past the limit.
pub fn rotate_if_large(path: &Path) {
    if std::fs::metadata(path).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        rotate(path);
    }
}

impl Log {
    fn open(path: &Path, max: u64) -> std::io::Result<Log> {
        rotate(path);
        let file = OpenOptions::new().create(true).append(true).mode(0o600).open(path)?;
        Ok(Log { path: path.into(), file, size: 0, max })
    }

    fn write(&mut self, level: &str, text: &str) {
        let entry = entry(&now(), level, text);
        if self.size > 0 && self.size + entry.len() as u64 > self.max {
            match Log::open(&self.path, self.max) {
                Ok(l) => *self = l,
                Err(_) => return,
            }
        }
        if self.file.write_all(entry.as_bytes()).is_ok() {
            self.size += entry.len() as u64;
        }
    }
}

/// Start the log. Called once at start-up, after the instance lock (two apps must not share a file).
pub fn init(dir: &Path) {
    let Ok(l) = Log::open(&dir.join(FILE), MAX_BYTES) else { return };
    *LOG.lock().unwrap_or_else(|e| e.into_inner()) = Some(l);
    write("info", &format!("Data Kitchen {} started, {} app, pid {}", env!("CARGO_PKG_VERSION"), if cfg!(target_os = "macos") { "macOS" } else { std::env::consts::OS }, std::process::id()));
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |p| {
        write("error", &format!("panic: {p}"));
        before(p);
    }));
}

pub fn write(level: &str, text: &str) {
    // try_lock: a panic while this thread holds the lock must not hang in the panic hook.
    let mut g = match LOG.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
        Err(_) => match std::thread::panicking() {
            true => return,
            false => LOG.lock().unwrap_or_else(|e| e.into_inner()),
        },
    };
    if let Some(l) = g.as_mut() {
        l.write(level, text);
    }
}

/// One entry: secrets removed, control characters dropped, further lines marked so that no text can
/// pass itself off as another entry.
fn entry(time: &str, level: &str, text: &str) -> String {
    let clean: String = redact(text).chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
    let mut short: String = clean.trim_end().chars().take(MAX_ENTRY).collect();
    if short.len() < clean.trim_end().len() {
        short.push_str(" … (cut)");
    }
    format!("{time} {level:<5} {}\n", short.replace('\n', "\n    | "))
}

/// UTC, e.g. 2026-12-22T00:15:03Z (no date library needed for this).
fn now() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::gmtime_r(&t, &mut tm) };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec)
}

// ---- secrets ---------------------------------------------------------------

/// A name ending in one of these is followed by a secret ("newPassword: …", "refresh_token=…").
const SECRETS: &[&str] = &[
    "password", "passwd", "passphrase", "secret", "token", "authorization", "cookie", "dpop", "code_verifier", "codeverifier", "credentials", "privatekey", "private_key", "apikey", "api_key",
];
/// Only as a URL or form parameter ("?code=…"): the words themselves are too common.
const PARAMS: &[&str] = &["code", "state", "nonce", "d"];
const SCHEMES: &[&str] = &["bearer ", "dpop ", "basic "];

/// Take out everything that could be a credential. Rather too much than too little.
pub fn redact(text: &str) -> String {
    let c: Vec<char> = text.chars().collect();
    // ASCII only, so that positions stay the same as in `c`.
    let low: Vec<char> = c.iter().map(|x| x.to_ascii_lowercase()).collect();
    let at = |i: usize, w: &str| w.chars().enumerate().all(|(k, x)| low.get(i + k) == Some(&x));
    let word = |x: &char| x.is_ascii_alphanumeric() || *x == '_' || *x == '-';
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    'next: while i < c.len() {
        let starts_word = i == 0 || !c[i - 1].is_ascii_alphanumeric();
        // -----BEGIN … KEY----- up to its end
        if at(i, "-----begin") {
            out.push_str(REMOVED);
            i += 10;
            while i < c.len() && !at(i, "-----end") {
                i += 1;
            }
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
            continue;
        }
        // https://user:password@host
        if at(i, "://") {
            let end = (i + 3..c.len()).find(|&k| c[k].is_whitespace() || matches!(c[k], '/' | '?' | '#' | '"' | '\'' | '<' | '>')).unwrap_or(c.len());
            if let Some(a) = (i + 3..end).rev().find(|&k| c[k] == '@') {
                out.push_str("://");
                out.push_str(REMOVED);
                i = a;
                continue;
            }
        }
        // Bearer <token>
        if starts_word {
            for s in SCHEMES.iter().filter(|s| at(i, s)) {
                let from = i + s.len();
                let end = (from..c.len()).find(|&k| c[k].is_whitespace() || matches!(c[k], '"' | '\'' | ',' | '\\' | ')' | ']' | '}')).unwrap_or(c.len());
                if end - from >= 8 {
                    out.extend(&c[i..from]);
                    out.push_str(REMOVED);
                    i = end;
                    continue 'next;
                }
            }
        }
        // <name>: <value>, <name>=<value>, "name": "value", ["name", "value"]
        for w in SECRETS.iter().filter(|w| at(i, w)) {
            if let Some((from, end)) = value_after(&c, i + w.len()) {
                out.extend(&c[i..from]);
                out.push_str(REMOVED);
                i = end;
                continue 'next;
            }
        }
        if i > 0 && matches!(c[i - 1], '?' | '&' | '#') {
            for w in PARAMS.iter().filter(|w| at(i, w) && c.get(i + w.len()) == Some(&'=')) {
                let from = i + w.len() + 1;
                let end = (from..c.len()).find(|&k| c[k].is_whitespace() || matches!(c[k], '&' | '#' | '"' | '\'' | '>' | ')')).unwrap_or(c.len());
                out.extend(&c[i..from]);
                out.push_str(REMOVED);
                i = end;
                continue 'next;
            }
        }
        // JSON Web Tokens and long random strings, wherever they stand
        if word(&c[i]) && (i == 0 || !word(&c[i - 1])) {
            let end = (i..c.len()).find(|&k| !word(&c[k]) && !matches!(c[k], '+' | '=')).unwrap_or(c.len());
            let run = &c[i..end];
            let random = run.len() >= 40 && run.iter().any(|x| x.is_ascii_uppercase()) && run.iter().any(|x| x.is_ascii_lowercase()) && run.iter().any(|x| x.is_ascii_digit());
            if random || (at(i, "eyj") && run.len() >= 12) {
                out.push_str(REMOVED);
                i = (end..c.len()).find(|&k| !word(&c[k]) && c[k] != '.').unwrap_or(c.len());
                continue;
            }
        }
        out.push(c[i]);
        i += 1;
    }
    out
}

/// Where the secret after a name starts and ends, if one follows.
fn value_after(c: &[char], mut k: usize) -> Option<(usize, usize)> {
    let quote = |x: char| matches!(x, '"' | '\'' | '`' | '\\');
    let named = k;
    while k < c.len() && quote(c[k]) {
        k += 1;
    }
    let quoted_name = k > named;
    while k < c.len() && c[k] == ' ' {
        k += 1;
    }
    match c.get(k) {
        Some(':' | '=') => {}
        Some(',') if quoted_name => {}
        _ => return None,
    }
    k += 1;
    while k < c.len() && (c[k] == ' ' || c[k] == '[') {
        k += 1;
    }
    let before = k;
    while k < c.len() && quote(c[k]) {
        k += 1;
    }
    let end = if k > before {
        let q = c[k - 1];
        (k..c.len()).find(|&n| c[n] == q || c[n] == '\n').unwrap_or(c.len())
    } else {
        // Unquoted: a password may contain anything, so up to the end of the line.
        (k..c.len()).find(|&n| c[n] == '\n').unwrap_or(c.len())
    };
    (end > k).then_some((k, end))
}

// ---- commands of the main window ---------------------------------------------

#[derive(serde::Deserialize)]
pub struct Line {
    level: String,
    text: String,
}

/// Errors and warnings of the main window. The page sends them in small batches.
#[tauri::command]
pub fn log_write(lines: Vec<Line>) {
    for l in lines.iter().take(50) {
        write(if l.level == "error" { "error" } else { "warn" }, &format!("[window] {}", l.text));
    }
}

#[derive(serde::Serialize)]
pub struct Tail {
    path: String,
    size: u64,
    text: String,
}

fn tail(path: &Path, bytes: u64) -> Tail {
    let mut text = Vec::new();
    let mut size = 0;
    if let Ok(mut f) = File::open(path) {
        size = f.metadata().map(|m| m.len()).unwrap_or(0);
        let from = size.saturating_sub(bytes);
        let _ = f.seek(SeekFrom::Start(from));
        let _ = f.take(bytes).read_to_end(&mut text);
        if from > 0 {
            let cut = text.iter().position(|b| *b == b'\n').map(|p| p + 1).unwrap_or(0);
            text.drain(..cut);
        }
    }
    Tail { path: path.display().to_string(), size, text: String::from_utf8_lossy(&text).into_owned() }
}

/// The end of one log: "app", "app-old" (previous run) or "pod".
#[tauri::command]
pub fn log_read(ctx: tauri::State<'_, crate::AppCtx>, which: String) -> Result<Tail, String> {
    let app = ctx.log_dir.join(FILE);
    let path = match which.as_str() {
        "app" => app,
        "app-old" => old(&app),
        "pod" => ctx.log_dir.join("pod.log"),
        _ => return Err("unknown log".into()),
    };
    Ok(tail(&path, 256 * 1024))
}

/// Show dk.log in Finder.
#[tauri::command]
pub fn log_reveal(ctx: tauri::State<'_, crate::AppCtx>) -> Result<(), String> {
    let s = crate::platform::reveal_command(&ctx.log_dir.join(FILE)).status().map_err(|e| e.to_string())?;
    if s.success() { Ok(()) } else { Err(if cfg!(target_os = "macos") { "Finder could not show the file" } else { "The file manager could not show the folder" }.into()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const JWT: &str = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJtZSJ9.c2lnbmF0dXJl";

    #[test]
    fn no_credential_survives() {
        let hidden = "Zx9-hidden-Value";
        for t in [
            format!("Authorization: DPoP {JWT}"),
            format!("authorization=Basic {hidden}"),
            format!("headers: {{\"Authorization\":\"Bearer {hidden}\",\"accept\":\"*/*\"}}"),
            format!("[[\"authorization\",\"DPoP {hidden}\"],[\"dpop\",\"{JWT}\"]]"),
            format!("Cookie: a=1; session={hidden}"),
            format!("set-cookie: session={hidden}; Path=/"),
            format!("DPoP: {JWT}"),
            format!("{{\"access_token\": \"{hidden}\", \"refresh_token\":\"{hidden}\"}}"),
            format!("{{\\\"id_token\\\":\\\"{hidden}\\\"}}"),
            format!("password: my {hidden} with spaces"),
            format!("newPassword='{hidden}'"),
            format!("clientSecret = {hidden}"),
            format!("grant_type=refresh_token&refresh_token={hidden}&client_id=x"),
            format!("GET http://localhost:1/?code={hidden}&state={hidden}"),
            format!("https://me:{hidden}@pod.example/x"),
            format!("fetch with bearer {hidden} failed"),
            format!("got {JWT} from somewhere"),
            "value aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6kL9n".to_string(),
            format!("-----BEGIN PRIVATE KEY-----\n{hidden}\n-----END PRIVATE KEY-----"),
        ] {
            let r = redact(&t);
            assert!(!r.contains(hidden) && !r.contains("eyJ") && !r.contains("aB3dE6"), "{t}\n→ {r}");
            assert!(r.contains(REMOVED), "{r}");
            assert_eq!(redact(&r).matches(hidden).count(), 0);
        }
    }

    #[test]
    fn ordinary_messages_stay_readable() {
        for t in [
            "[loadguard] the window did not load http://localhost:47391 within 12s; showing the retry page",
            "fetch failed GET https://pod.example/notes/größe%20x.ttl TypeError: Load failed (code 401)",
            "at render (http://localhost:47391/assets/index-Cx81hsQa.js:12:345)",
            "Tokens are refreshed; the password dialog was closed",
            "https://me.example/profile/card#me",
        ] {
            assert_eq!(redact(t), t);
        }
        assert_eq!(redact("GET /x?code=abc&page=2 ok"), "GET /x?code=[removed]&page=2 ok");
    }

    #[test]
    fn stays_below_its_limit_and_keeps_the_previous_run() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join(FILE);
        std::fs::write(&p, "previous run\n").unwrap();
        let mut l = Log::open(&p, 2000).unwrap();
        assert_eq!(std::fs::read_to_string(old(&p)).unwrap(), "previous run\n");
        for i in 0..200 {
            l.write("info", &format!("line {i} password=hunter2"));
        }
        let (a, b) = (std::fs::read_to_string(&p).unwrap(), std::fs::read_to_string(old(&p)).unwrap());
        assert!(a.len() <= 2000 && b.len() <= 2000);
        assert!(a.contains("line 199") && !a.contains("hunter2") && !b.contains("hunter2"));
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(tail(&p, 100).text.starts_with("20"));
    }

    #[test]
    fn a_message_cannot_fake_an_entry() {
        let e = entry("T", "warn", "a\n2026-01-01T00:00:00Z error fake\u{1b}[31m");
        assert_eq!(e, "T warn  a\n    | 2026-01-01T00:00:00Z error fake[31m\n");
        assert!(entry("T", "warn", &"x".repeat(9000)).len() < 4100);
    }
}
