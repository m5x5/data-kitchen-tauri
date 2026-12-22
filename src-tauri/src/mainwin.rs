//! The app's own window.
//!
//! As soon as a window has a child webview, Tauri no longer hands it out as a `WebviewWindow`: commands
//! that take one fail and `get_webview_window("main")` is empty. Builds with child webviews (see
//! web/child.rs) therefore use the small type below with the same methods; the others, the released
//! Mac app among them, use Tauri's type unchanged.
use tauri::{AppHandle, Manager};

#[cfg(not(child_webview))]
mod imp {
    use super::*;
    pub type MainWindow = tauri::WebviewWindow;
    pub fn main_window(app: &AppHandle) -> Option<MainWindow> {
        app.get_webview_window("main")
    }
    /// What a native dialog belongs to.
    pub fn dialog_parent(w: &MainWindow) -> &tauri::WebviewWindow {
        w
    }
}

#[cfg(child_webview)]
mod imp {
    use super::*;
    use tauri::ipc::{CommandArg, CommandItem, InvokeError};

    #[derive(Clone)]
    pub struct MainWindow {
        window: tauri::Window,
        webview: tauri::Webview,
    }

    pub fn main_window(app: &AppHandle) -> Option<MainWindow> {
        let webview = app.get_webview("main")?;
        Some(MainWindow { window: webview.window(), webview })
    }
    pub fn dialog_parent(w: &MainWindow) -> &tauri::Window {
        &w.window
    }

    /// Everything about the window itself.
    impl std::ops::Deref for MainWindow {
        type Target = tauri::Window;
        fn deref(&self) -> &tauri::Window {
            &self.window
        }
    }

    impl MainWindow {
        /// The label of the webview, not of the window: a child view of the main window is not "main".
        pub fn label(&self) -> &str {
            self.webview.label()
        }
        pub fn eval(&self, js: &str) -> tauri::Result<()> {
            self.webview.eval(js)
        }
        pub fn navigate(&self, url: tauri::Url) -> tauri::Result<()> {
            self.webview.navigate(url)
        }
        pub fn set_zoom(&self, factor: f64) -> tauri::Result<()> {
            self.webview.set_zoom(factor)
        }
        pub fn with_webview<F: FnOnce(tauri::webview::PlatformWebview) + Send + 'static>(&self, f: F) -> tauri::Result<()> {
            self.webview.with_webview(f)
        }
        pub fn open_devtools(&self) {
            self.webview.open_devtools()
        }
        pub fn close_devtools(&self) {
            self.webview.close_devtools()
        }
        pub fn is_devtools_open(&self) -> bool {
            self.webview.is_devtools_open()
        }
    }

    impl<'de> CommandArg<'de, tauri::Wry> for MainWindow {
        fn from_command(command: CommandItem<'de, tauri::Wry>) -> Result<Self, InvokeError> {
            let webview = command.message.webview();
            if webview.label() != "main" {
                return Err(InvokeError::from("only the main window may do this"));
            }
            Ok(MainWindow { window: webview.window(), webview })
        }
    }
}

pub use imp::*;
