//! Files of the plugin system (src/features/plugins/): the menus, the catalog and plugin settings
//! as Turtle, in the folder "ui" next to config.json, laid out like Data Kitchen's own
//! (ui-data/…, plugins/…). Also restarting the app, the one command of the menus that needs Rust.
use crate::AppCtx;
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_BYTES: usize = 4 * 1024 * 1024;

/// "ui-data/data-kitchen-main-menu.ttl": up to three folders, plain names, .ttl or .json.
pub fn valid_path(p: &str) -> bool {
    let parts: Vec<&str> = p.split('/').collect();
    let name = |s: &str| !s.is_empty() && s.len() <= 100 && !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    parts.len() <= 4 && parts.iter().all(|s| name(s)) && (p.ends_with(".ttl") || p.ends_with(".json"))
}

fn path(config_dir: &Path, p: &str) -> Result<PathBuf, String> {
    if !valid_path(p) {
        return Err(format!("bad document name {p:?}"));
    }
    Ok(config_dir.join("ui").join(p))
}

pub fn read(config_dir: &Path, p: &str) -> Result<Option<String>, String> {
    let f = path(config_dir, p)?;
    match fs::read_to_string(&f) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read {}: {e}", f.display())),
    }
}

/// Atomic (temp file and rename). The version before the last save stays as <name>.bak.
pub fn write(config_dir: &Path, p: &str, text: &str) -> Result<(), String> {
    let f = path(config_dir, p)?;
    if text.len() > MAX_BYTES {
        return Err(format!("{p} is too large"));
    }
    let err = |e: std::io::Error| format!("write {}: {e}", f.display());
    fs::create_dir_all(f.parent().unwrap()).map_err(err)?;
    let with = |ext: &str| f.with_file_name(format!("{}.{ext}", f.file_name().unwrap().to_string_lossy()));
    let tmp = with("tmp");
    fs::write(&tmp, text).map_err(err)?;
    if f.exists() {
        fs::copy(&f, with("bak")).map_err(err)?;
    }
    fs::rename(&tmp, &f).map_err(err)
}

#[tauri::command]
pub fn ui_doc_read(ctx: tauri::State<'_, AppCtx>, path: String) -> Result<Option<String>, String> {
    read(ctx.store.dir(), &path)
}

#[tauri::command]
pub fn ui_doc_write(ctx: tauri::State<'_, AppCtx>, path: String, text: String) -> Result<(), String> {
    write(ctx.store.dir(), &path, &text)
}

/// Quit (which stops the pod) and start again.
#[tauri::command]
pub fn app_restart(app: tauri::AppHandle) {
    app.request_restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_in_the_folder() {
        for ok in ["prefs.json", "ui-data/data-kitchen-main-menu.ttl", "plugins/weather/weather-settings.ttl"] {
            assert!(valid_path(ok), "{ok}");
        }
        for bad in ["", "../config.json", "/etc/x.ttl", "a/../b.ttl", "a//b.ttl", ".x.ttl", "a.js", "a/b/c/d/e.ttl", "a\\b.ttl", "ü.ttl"] {
            assert!(!valid_path(bad), "{bad}");
        }
    }

    #[test]
    fn roundtrip_with_backup() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(read(d.path(), "ui-data/m.ttl").unwrap(), None);
        write(d.path(), "ui-data/m.ttl", "one").unwrap();
        write(d.path(), "ui-data/m.ttl", "two").unwrap();
        assert_eq!(read(d.path(), "ui-data/m.ttl").unwrap().as_deref(), Some("two"));
        assert_eq!(fs::read_to_string(d.path().join("ui/ui-data/m.ttl.bak")).unwrap(), "one");
        assert!(write(d.path(), "../m.ttl", "x").is_err());
    }
}
