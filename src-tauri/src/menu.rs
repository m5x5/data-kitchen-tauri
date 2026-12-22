//! Native menu. Custom items are forwarded to the frontend as a "menu" event with the
//! item id; the Bookmarks menu is rebuilt from the frontend whenever bookmarks change.
use serde::Deserialize;
use tauri::menu::{Menu, MenuItem, MenuItemBuilder, Submenu, SubmenuBuilder};
#[cfg(target_os = "macos")]
use tauri::menu::PredefinedMenuItem;
use tauri::{AppHandle, Emitter, Manager, Wry};

#[derive(Deserialize, Debug, Clone)]
pub struct BookmarkItem {
    pub id: String,
    pub label: String,
}

pub struct BookmarksMenu(pub Submenu<Wry>);
pub struct FeaturesMenu(pub Submenu<Wry>);

/// A menu entry contributed by a frontend feature (src/features/<name>/). Emitted back to the
/// frontend as the menu event "feature:<id>".
#[derive(Deserialize, Debug, Clone)]
pub struct FeatureItem {
    pub id: String,
    pub label: String,
    pub accelerator: Option<String>,
}

#[cfg(target_os = "macos")]
fn fullscreen(app: &AppHandle) -> tauri::Result<PredefinedMenuItem<Wry>> {
    PredefinedMenuItem::fullscreen(app, None)
}
#[cfg(not(target_os = "macos"))]
fn fullscreen(app: &AppHandle) -> tauri::Result<MenuItem<Wry>> {
    item(app, "fullscreen", "Full Screen", Some("F11"))
}

/// Ctrl+Alt+arrow switches desktops on Linux.
const NEXT_TAB: &str = if cfg!(target_os = "macos") { "CmdOrCtrl+Alt+Right" } else { "Ctrl+PageDown" };
const PREV_TAB: &str = if cfg!(target_os = "macos") { "CmdOrCtrl+Alt+Left" } else { "Ctrl+PageUp" };

fn item(app: &AppHandle, id: &str, label: &str, accel: Option<&str>) -> tauri::Result<MenuItem<Wry>> {
    let mut b = MenuItemBuilder::with_id(id, label);
    if let Some(a) = accel {
        b = b.accelerator(a);
    }
    b.build(app)
}

/// The entries only macOS has are left out elsewhere, and so are those GTK cannot do by itself: editing
/// goes to the web view as a command of its own (`edit_command`), windows have their own buttons.
#[cfg(not(target_os = "macos"))]
fn system_menus(app: &AppHandle) -> tauri::Result<(Submenu<Wry>, Submenu<Wry>)> {
    let about = SubmenuBuilder::new(app, "Data Kitchen")
        .item(&item(app, "about", "About Data Kitchen", None)?)
        .separator()
        .item(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?)
        .separator()
        .item(&item(app, "close-window", "Quit", Some("CmdOrCtrl+Q"))?)
        .build()?;
    // Without key names: the web view handles Ctrl+C and the others itself.
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item(app, "edit:Undo", "Undo", None)?)
        .item(&item(app, "edit:Redo", "Redo", None)?)
        .separator()
        .item(&item(app, "edit:Cut", "Cut", None)?)
        .item(&item(app, "edit:Copy", "Copy", None)?)
        .item(&item(app, "edit:Paste", "Paste", None)?)
        .item(&item(app, "edit:SelectAll", "Select All", None)?)
        .separator()
        .item(&item(app, "copy-uri", "Copy Page Address", Some("CmdOrCtrl+Shift+C"))?)
        .build()?;
    Ok((about, edit))
}

#[cfg(target_os = "linux")]
fn edit_command(app: &AppHandle, command: &str) {
    let command = command.to_string();
    if let Some(w) = crate::main_window(app) {
        let _ = w.with_webview(move |v| webkit2gtk::WebViewExt::execute_editing_command(&v.inner(), &command));
    }
}

#[cfg(target_os = "macos")]
fn system_menus(app: &AppHandle) -> tauri::Result<(Submenu<Wry>, Submenu<Wry>)> {
    let about = SubmenuBuilder::new(app, "Data Kitchen")
        .item(&item(app, "about", "About Data Kitchen", None)?)
        .separator()
        .item(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?)
        .separator()
        .item(&PredefinedMenuItem::services(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, None)?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .separator()
        .item(&item(app, "copy-uri", "Copy Page Address", Some("CmdOrCtrl+Shift+C"))?)
        .build()?;
    Ok((about, edit))
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let (about, edit) = system_menus(app)?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new-tab", "New Tab", Some("CmdOrCtrl+T"))?)
        .item(&item(app, "open-location", "Open Location…", Some("CmdOrCtrl+L"))?)
        .separator()
        .item(&item(app, "close-tab", "Close Tab", Some("CmdOrCtrl+W"))?)
        .item(&item(app, "reopen-tab", "Reopen Closed Tab", Some("CmdOrCtrl+Shift+T"))?)
        .item(&item(app, "close-window", "Close Window", Some("CmdOrCtrl+Shift+W"))?)
        .separator()
        .item(&item(app, "login", "Log In…", None)?)
        .item(&item(app, "logout", "Log Out", None)?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item(app, "reload", "Reload", Some("CmdOrCtrl+R"))?)
        .item(&item(app, "source", "Show Source", Some("CmdOrCtrl+U"))?)
        .separator()
        .item(&item(app, "zoom-in", "Zoom In", Some("CmdOrCtrl+="))?)
        .item(&item(app, "zoom-out", "Zoom Out", Some("CmdOrCtrl+-"))?)
        .item(&item(app, "zoom-reset", "Actual Size", Some("CmdOrCtrl+0"))?)
        .separator()
        .item(&item(app, "pod-panel", "Local Pod…", Some("CmdOrCtrl+Shift+P"))?)
        .item(&item(app, "devtools", "Web Inspector", Some("CmdOrCtrl+Alt+I"))?)
        .separator()
        .item(&fullscreen(app)?)
        .build()?;
    let go = SubmenuBuilder::new(app, "Go")
        .item(&item(app, "back", "Back", Some("CmdOrCtrl+["))?)
        .item(&item(app, "forward", "Forward", Some("CmdOrCtrl+]"))?)
        .item(&item(app, "up", "Enclosing Folder", Some("CmdOrCtrl+Up"))?)
        .item(&item(app, "home", "Home", Some("CmdOrCtrl+Shift+H"))?)
        .separator()
        .item(&item(app, "go-local", "Local Pod", Some("CmdOrCtrl+Shift+L"))?)
        .item(&item(app, "go-profile", "My Profile", None)?)
        .separator()
        .item(&item(app, "next-tab", "Next Tab", Some(NEXT_TAB))?)
        .item(&item(app, "prev-tab", "Previous Tab", Some(PREV_TAB))?)
        .build()?;
    let bookmarks = SubmenuBuilder::new(app, "Bookmarks")
        .item(&item(app, "bookmark-add", "Bookmark This Page", Some("CmdOrCtrl+D"))?)
        .item(&item(app, "bookmarks-manage", "Edit Bookmarks…", Some("CmdOrCtrl+Alt+B"))?)
        .separator()
        .build()?;
    let tools = SubmenuBuilder::new(app, "Tools").build()?;
    #[cfg(target_os = "macos")]
    let window = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .build()?;
    let help = SubmenuBuilder::new(app, "Help")
        .item(&item(app, "help", "Data Kitchen Help", Some("CmdOrCtrl+?"))?)
        .item(&item(app, "open-logs", "Show Log Folder", None)?)
        .separator()
        .item(&item(app, "ext:https://solidproject.org/", "solidproject.org", None)?)
        .item(&item(app, "ext:https://github.com/solidos/userguide", "SolidOS User Guide", None)?)
        .item(&item(app, "ext:https://forum.solidproject.org/", "Solid Forum", None)?)
        .item(&item(app, "ext:https://github.com/jeff-zucker/data-kitchen", "The original Data Kitchen", None)?)
        .build()?;
    #[cfg(target_os = "macos")]
    let menu = Menu::with_items(app, &[&about, &file, &edit, &view, &go, &bookmarks, &tools, &window, &help])?;
    #[cfg(not(target_os = "macos"))]
    let menu = Menu::with_items(app, &[&about, &file, &edit, &view, &go, &bookmarks, &tools, &help])?;
    app.set_menu(menu)?;
    app.manage(BookmarksMenu(bookmarks));
    app.manage(FeaturesMenu(tools));
    app.on_menu_event(|app, event| {
        let id = event.id().0.as_str();
        if let Some(url) = id.strip_prefix("ext:") {
            let _ = crate::open_external_url(url);
            return;
        }
        if id == "close-window" {
            app.exit(0);
            return;
        }
        #[cfg(target_os = "linux")]
        if let Some(c) = id.strip_prefix("edit:") {
            return edit_command(app, c);
        }
        if id == "fullscreen" {
            if let Some(w) = crate::main_window(app) {
                let _ = w.set_fullscreen(!w.is_fullscreen().unwrap_or(false));
            }
            return;
        }
        if id == "devtools" {
            if let Some(w) = crate::main_window(&app) {
                if w.is_devtools_open() { w.close_devtools() } else { w.open_devtools() }
            }
            return;
        }
        if id == "open-logs" {
            if let Some(ctx) = app.try_state::<crate::AppCtx>() {
                let _ = crate::platform::start(crate::platform::open_command(&ctx.log_dir));
            }
            return;
        }
        let _ = app.emit("menu", id);
    });
    Ok(())
}

pub fn set_bookmarks(app: &AppHandle, items: &[BookmarkItem]) -> tauri::Result<()> {
    let Some(bm) = app.try_state::<BookmarksMenu>() else { return Ok(()) };
    let menu = &bm.0;
    // Keep the first three entries (add, edit, separator); replace the rest.
    let existing = menu.items()?;
    for it in existing.iter().skip(3) {
        menu.remove(it)?;
    }
    for (i, b) in items.iter().take(60).enumerate() {
        let label: String = b.label.chars().take(80).collect();
        let accel = if i < 9 { Some(format!("CmdOrCtrl+Alt+{}", i + 1)) } else { None };
        menu.append(&item(app, &format!("bookmark:{}", b.id), &label, accel.as_deref())?)?;
    }
    Ok(())
}

/// Replace the Tools menu with the entries registered by features. Ids are restricted to
/// [a-z0-9-]; an accelerator that does not parse is dropped rather than failing the menu.
pub fn set_features(app: &AppHandle, items: &[FeatureItem]) -> tauri::Result<()> {
    let Some(fm) = app.try_state::<FeaturesMenu>() else { return Ok(()) };
    let menu = &fm.0;
    for it in menu.items()? {
        menu.remove(&it)?;
    }
    for f in items.iter().take(40) {
        if !valid_feature_id(&f.id) {
            continue;
        }
        let id = format!("feature:{}", f.id);
        let built = match f.accelerator.as_deref() {
            Some(a) => MenuItemBuilder::with_id(id.as_str(), &f.label).accelerator(a).build(app).or_else(|_| MenuItemBuilder::with_id(id.as_str(), &f.label).build(app)),
            None => MenuItemBuilder::with_id(id.as_str(), &f.label).build(app),
        }?;
        menu.append(&built)?;
    }
    Ok(())
}

pub fn valid_feature_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[cfg(test)]
mod tests {
    #[test]
    fn feature_ids() {
        assert!(super::valid_feature_id("ujg-pane"));
        assert!(!super::valid_feature_id("ext:https://x"));
        assert!(!super::valid_feature_id(""));
        assert!(!super::valid_feature_id("A"));
    }
}
