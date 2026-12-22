//! What differs between the desktops: opening things outside the app, native questions, and the words
//! for them. macOS uses /usr/bin/open and osascript as before; Linux uses xdg-open, D-Bus and GTK.
use std::path::Path;
use std::process::Command;

#[cfg(target_os = "macos")]
pub mod words {
    /// Name of the app login at the provider.
    pub const LOGIN_NAME: &str = "Data Kitchen (Mac)";
    pub const THIS: &str = "this Mac";
    pub const KEYRING: &str = "Keychain";
    pub const LOCKED: &str = "macOS did not allow access to the Keychain entry";
    pub const LOCKED_HINT: &str = "Restart the app and choose “Always Allow”.";
}
#[cfg(not(target_os = "macos"))]
pub mod words {
    pub const LOGIN_NAME: &str = "Data Kitchen (Linux)";
    pub const THIS: &str = "this computer";
    pub const KEYRING: &str = "keyring";
    pub const LOCKED: &str = "The keyring of your desktop did not allow access to the login";
    pub const LOCKED_HINT: &str = "Restart the app and unlock the keyring when it asks.";
}

/// A program of the system. An AppImage sets variables such as LD_LIBRARY_PATH for itself; other
/// programs must not get them, or they load this app's libraries.
pub fn system_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(target_os = "linux")]
    if let Some(dir) = std::env::var("APPDIR").ok().filter(|d| !d.is_empty()) {
        for (k, v) in std::env::vars_os() {
            let Some(v) = v.to_str() else { continue };
            if let Some(v) = without_app_dir(v, &dir) {
                if v.is_empty() { c.env_remove(&k) } else { c.env(&k, v) };
            }
        }
        for k in ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GDK_BACKEND", "GTK_THEME"] {
            c.env_remove(k);
        }
    }
    c
}

/// A list of paths without those inside `dir`. None: nothing to change.
#[cfg(any(target_os = "linux", test))]
fn without_app_dir(value: &str, dir: &str) -> Option<String> {
    value.contains(dir).then(|| value.split(':').filter(|p| !p.contains(dir)).collect::<Vec<_>>().join(":"))
}

/// Open an address or a folder with whatever the user has chosen for it.
#[cfg(target_os = "macos")]
pub fn open_command(what: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new("/usr/bin/open");
    c.arg(what);
    c
}
#[cfg(not(target_os = "macos"))]
pub fn open_command(what: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = system_command("xdg-open");
    c.arg(what);
    c
}

/// Start it without waiting, and collect it when it ends.
pub fn start(mut c: Command) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    c.spawn().map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    {
        let program = c.get_program().to_string_lossy().into_owned();
        let mut child = c.spawn().map_err(|e| format!("{program}: {e}"))?;
        std::thread::spawn(move || child.wait());
    }
    Ok(())
}

/// Show a file or folder in Finder or the file manager. Never launches the file.
#[cfg(target_os = "macos")]
pub fn reveal_command(path: &Path) -> Command {
    let mut c = Command::new("/usr/bin/open");
    c.arg("-R").arg(path);
    c
}
/// Linux file managers have no common "select this" command line: the folder is opened.
#[cfg(not(target_os = "macos"))]
pub fn reveal_command(path: &Path) -> Command {
    open_command(if path.is_dir() { path } else { path.parent().unwrap_or(path) })
}

/// Tell the user why the app ends, before it has a window.
pub fn alert(msg: &str) {
    #[cfg(target_os = "macos")]
    {
        let script = format!("display alert \"Data Kitchen cannot start\" message {:?} as critical", msg);
        let _ = Command::new("/usr/bin/osascript").arg("-e").arg(script).status();
    }
    #[cfg(target_os = "linux")]
    if gtk::is_initialized() || gtk::init().is_ok() {
        use gtk::prelude::*;
        let d = gtk::MessageDialog::new(None::<&gtk::Window>, gtk::DialogFlags::empty(), gtk::MessageType::Error, gtk::ButtonsType::Close, "Data Kitchen cannot start");
        d.set_secondary_text(Some(msg));
        d.run();
        unsafe { d.destroy() };
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = msg;
}

/// A question in a dialog of the system, which the page can neither answer nor cover. "Cancel" is the
/// default. Never call this on the main thread.
#[cfg(target_os = "macos")]
pub fn ask_allow(_app: &tauri::AppHandle, text: &str) -> Result<bool, String> {
    let script = "on run argv\n\
        display dialog (item 1 of argv) with title \"Data Kitchen\" buttons {\"Cancel\", \"Allow\"} default button \"Cancel\" cancel button \"Cancel\" with icon caution\n\
        end run";
    Command::new("/usr/bin/osascript").arg("-e").arg(script).arg(text).output().map(|o| o.status.success()).map_err(|e| e.to_string())
}
#[cfg(target_os = "linux")]
pub fn ask_allow(app: &tauri::AppHandle, text: &str) -> Result<bool, String> {
    use gtk::prelude::*;
    let (tx, rx) = std::sync::mpsc::channel();
    let (handle, text) = (app.clone(), text.to_string());
    app.run_on_main_thread(move || {
        let parent = crate::main_window(&handle).and_then(|w| w.gtk_window().ok());
        let d = gtk::MessageDialog::new(parent.as_ref(), gtk::DialogFlags::MODAL, gtk::MessageType::Warning, gtk::ButtonsType::None, &text);
        d.set_title("Data Kitchen");
        d.add_button("Cancel", gtk::ResponseType::Cancel);
        d.add_button("Allow", gtk::ResponseType::Accept);
        d.set_default_response(gtk::ResponseType::Cancel);
        d.connect_response(move |d, r| {
            let _ = tx.send(r == gtk::ResponseType::Accept);
            unsafe { d.destroy() };
        });
        d.show_all();
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|_| "the dialog was closed unexpectedly".into())
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn ask_allow(_app: &tauri::AppHandle, _text: &str) -> Result<bool, String> {
    Err("not available on this system".into())
}

/// Before anything else starts. Web pages in tabs are placed in the window through X11, the only way
/// tested here; on a Wayland desktop that is XWayland. Without it GTK takes what there is.
#[cfg(target_os = "linux")]
pub fn prepare() {
    if std::env::var_os("GDK_BACKEND").is_none() {
        std::env::set_var("GDK_BACKEND", "x11,*");
    }
}
#[cfg(not(target_os = "linux"))]
pub fn prepare() {}

/// Runs in the app's own window on Linux, before any page script. SolidOS keeps the login of a
/// provider's page (refresh token and DPoP key) in the browser database "soidc". On a Mac WebKit
/// encrypts the key with the Keychain; WebKitGTK writes both to disk as they are. So on Linux this one
/// database lives in memory: such a login lasts until the app ends or its page is loaded again.
/// Remembered logins (accounts/) are kept in the keyring and are not affected.
#[cfg(any(target_os = "linux", test))]
pub fn session_in_memory(app_origin: &str) -> String {
    let origin = serde_json::to_string(app_origin).unwrap_or_default();
    format!("(function () {{\n  if (location.origin !== {origin}) return;\n{}\n}})();", include_str!("session-memory.js"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn other_programs_do_not_get_paths_of_the_app_image() {
        let d = "/tmp/.mount_DataKiAbc";
        assert_eq!(without_app_dir("/tmp/.mount_DataKiAbc/usr/lib:/usr/lib", d).as_deref(), Some("/usr/lib"));
        assert_eq!(without_app_dir("/tmp/.mount_DataKiAbc/usr/lib", d).as_deref(), Some(""));
        assert_eq!(without_app_dir("/usr/bin:/bin", d), None);
    }

    #[test]
    fn the_session_script_is_only_for_the_app() {
        let s = session_in_memory("http://localhost:47391");
        assert!(s.contains("location.origin !== \"http://localhost:47391\"") && s.contains("'soidc'"));
    }
}
