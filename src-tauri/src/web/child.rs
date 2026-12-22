//! Web tabs as Tauri child webviews (`Window::add_child`, Tauri's `unstable` feature). See ../web.rs.
//!
//! For Linux (tested in CI) and Windows (never run). On macOS it can be tried with the cargo
//! feature `web-child` and DK_WEB_BACKEND=child.
//!
//! Tauri puts its IPC script and handler into every webview it makes. Three things keep pages from
//! using them: the capabilities of this app name the webview "main" and not the window (a window's
//! capability would hold for its child views too), pages have remote origins no capability lists, and
//! on macOS and Linux script and handler are taken out again before the first page loads.
use super::*;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{LogicalPosition, LogicalSize, Webview, WebviewUrl};

#[derive(Default)]
struct Page {
    gate: Gate,
    url: Option<String>,
    title: String,
    loading: Option<Instant>,
    error: Option<String>,
    blocked: Option<String>,
    arrived: u32,
    last_request: Option<Instant>,
}

impl Page {
    /// Pages may ask for a new tab or a download, but not in a loop: Tauri does not tell whether the
    /// user clicked.
    fn may_ask(&mut self) -> bool {
        let ok = self.last_request.is_none_or(|t| t.elapsed() > Duration::from_millis(500));
        if ok {
            self.last_request = Some(Instant::now());
        }
        ok
    }
}

#[derive(Clone)]
struct Tab {
    view: Webview,
    page: Arc<Mutex<Page>>,
    granted: Option<String>,
    visible: bool,
}

static TABS: LazyLock<Mutex<HashMap<String, Tab>>> = LazyLock::new(Default::default);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn tab(id: &str) -> Result<Tab, String> {
    lock(&TABS).get(id).cloned().ok_or_else(|| "no such web page".into())
}

fn text(e: tauri::Error) -> String {
    e.to_string()
}

fn data_dir(app: &AppHandle) -> PathBuf {
    app.state::<AppCtx>().data_root.join("web-pages")
}

/// The folder for cookies and storage (Windows, Linux). Chromium takes its network rules per folder,
/// so on Windows every local host the user opens gets one of its own.
fn profile_dir(app: &AppHandle, granted: Option<&str>) -> PathBuf {
    match granted {
        Some(h) if cfg!(windows) => data_dir(app).join(format!("local-{}", h.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect::<String>())),
        _ => data_dir(app).join("sites"),
    }
}

/// Run `f` with the platform's own web view, on the main thread, and wait.
fn platform<T: Send + 'static>(view: &Webview, f: impl FnOnce(tauri::webview::PlatformWebview) -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |w| {
        let _ = tx.send(f(w));
    })
    .map_err(text)?;
    rx.recv().map_err(|_| "the web view is gone".into())
}

fn build(app: &AppHandle, id: &str, rect: Rect, granted: Option<String>) -> Result<Tab, String> {
    let page: Arc<Mutex<Page>> = Default::default();
    let policy = Policy::of(app);
    let (nav_page, nav_policy) = (page.clone(), policy.clone());
    let (new_page, new_policy, new_app, new_id) = (page.clone(), policy.clone(), app.clone(), id.to_string());
    let (dl_page, dl_app, dl_id) = (page.clone(), app.clone(), id.to_string());
    let (load_page, load_policy) = (page.clone(), policy);
    let title_page = page.clone();
    // Empty first: the network block goes in before the first real page.
    let blank = "about:blank".parse().map_err(|_| "bad address")?;
    let mut b = WebviewBuilder::new(format!("web-page-{id}"), WebviewUrl::External(blank))
        .on_navigation(move |u| {
            let mut p = lock(&nav_page);
            // Tauri does not tell whether this is a frame: the rule for frames also allows data: and
            // blob: (they get no rights from it), and never opens mailto:.
            match decide(u.as_str(), false, &nav_policy, p.gate.local_ok()) {
                Decision::Allow => true,
                Decision::Local(h) => {
                    if p.gate.user_is_loading() {
                        p.gate.load_failed();
                        p.loading = None;
                        p.error = Some(redirect_refused(&h));
                    } else {
                        p.blocked.get_or_insert(h);
                    }
                    false
                }
                _ => false,
            }
        })
        .on_new_window(move |u, _| {
            let mut p = lock(&new_page);
            match decide(u.as_str(), true, &new_policy, p.gate.local_ok()) {
                Decision::Allow if check_open(u.as_str(), &new_policy.app_origin).is_ok() && p.may_ask() => send_request(&new_app, &new_id, "new-tab", u.into()),
                Decision::Local(h) => {
                    p.blocked.get_or_insert(h);
                }
                _ => {}
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, e| {
            if let DownloadEvent::Requested { url, .. } = e {
                if lock(&dl_page).may_ask() {
                    send_request(&dl_app, &dl_id, "download", url.into());
                }
            }
            false
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_page_load(move |_, e| {
            if e.url().as_str() == "about:blank" {
                return;
            }
            let mut p = lock(&load_page);
            match e.event() {
                PageLoadEvent::Started => {
                    p.gate.arrived(e.url().as_str(), &load_policy);
                    p.url = Some(e.url().to_string());
                    p.title.clear();
                    p.blocked = None;
                    p.error = None;
                    p.arrived += 1;
                    p.loading = Some(Instant::now());
                }
                PageLoadEvent::Finished => p.loading = None,
            }
        })
        .on_document_title_changed(move |_, t| lock(&title_page).title = t)
        .disable_drag_drop_handler()
        .devtools(cfg!(debug_assertions))
        .data_directory(profile_dir(app, granted.as_deref()));
    #[cfg(target_os = "macos")]
    {
        b = b.user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15");
        b = if native::has_named_stores() { b.profile_identifier(store_id(app, STORE)) } else { b.incognito(true) };
    }
    if cfg!(windows) {
        // The first switch is what wry passes by default; giving arguments replaces it.
        b = b.additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --force-webrtc-ip-handling-policy=disable_non_proxied_udp --host-resolver-rules=\"{}\"",
            block::chromium_resolver_rules(granted.as_deref())
        ));
    }
    let window = app.get_window("main").ok_or("no main window")?;
    let view = window.add_child(b, LogicalPosition::new(rect.x, rect.y), LogicalSize::new(rect.width.max(1.0), rect.height.max(1.0))).map_err(text)?;
    Ok(Tab { view, page, granted, visible: true })
}

fn place(t: &Tab, rect: Rect) -> Result<(), String> {
    if !t.visible || rect.width < 1.0 || rect.height < 1.0 {
        return t.view.hide().map_err(text);
    }
    t.view
        .set_bounds(tauri::Rect { position: LogicalPosition::new(rect.x, rect.y).into(), size: LogicalSize::new(rect.width, rect.height).into() })
        .map_err(text)?;
    t.view.show().map_err(text)
}

fn go(app: &AppHandle, id: &str, url: url::Url, rect: Option<Rect>) -> Result<(), String> {
    let policy = Policy::of(app);
    let granted = policy.local_host(&url);
    let rules = policy.rules(granted.as_deref());
    guard::prepare(app, &rules)?;
    let mut t = tab(id).ok();
    if cfg!(windows) && t.as_ref().is_some_and(|t| t.granted != granted) {
        // Other network rules need another view; its history is lost.
        lock(&TABS).remove(id);
        if let Some(old) = t.take() {
            let _ = old.view.close();
        }
    }
    let mut t = match t {
        Some(t) => t,
        None => build(app, id, rect.unwrap_or_default(), granted.clone())?,
    };
    t.granted = granted;
    if let Some(r) = rect {
        t.visible = true;
        place(&t, r)?;
    }
    lock(&TABS).insert(id.into(), t.clone());
    guard::arm(app, &t.view, rules)?;
    {
        let mut p = lock(&t.page);
        p.gate.user_opens(&url, &policy);
        p.error = None;
        p.loading = Some(Instant::now());
        p.url.get_or_insert_with(|| url.to_string());
    }
    t.view.navigate(url).map_err(text)
}

#[cfg(target_os = "macos")]
const STORE: &str = "web-pages-child";

/// What only the platform's own web view can do: the network block, and taking out Tauri's IPC.
#[cfg(target_os = "macos")]
mod guard {
    use super::*;
    use objc2_foundation::NSString;
    use objc2_web_kit::WKWebView;

    pub fn prepare(app: &AppHandle, rules: &str) -> Result<(), String> {
        native::prepare_rules(app, rules)
    }
    pub fn arm(app: &AppHandle, view: &Webview, rules: String) -> Result<(), String> {
        #[cfg(feature = "e2e")]
        let a = app.clone();
        let _ = app;
        let ok = platform(view, move |w| {
            // SAFETY: Tauri hands out the live WKWebView; this runs on the main thread.
            let view = unsafe { &*(w.inner() as *const WKWebView) };
            #[cfg(feature = "e2e")]
            native::keep_painting(&a, view);
            unsafe {
                let cfg = view.configuration();
                native::harden(&cfg.preferences());
                view.setAllowsBackForwardNavigationGestures(true);
                let c = cfg.userContentController();
                c.removeAllUserScripts();
                c.removeScriptMessageHandlerForName(&NSString::from_str("ipc"));
                native::use_rules(&c, &rules)
            }
        })?;
        if ok { Ok(()) } else { Err(BLOCK_FAILED.into()) }
    }
    pub fn step(view: &Webview, forward: bool) -> Result<(), String> {
        platform(view, move |w| unsafe {
            let view = &*(w.inner() as *const WKWebView);
            if forward { drop(view.goForward()) } else { drop(view.goBack()) }
        })
    }
    pub fn can_step(view: &Webview, _arrived: u32) -> (bool, bool) {
        platform(view, |w| unsafe {
            let view = &*(w.inner() as *const WKWebView);
            (view.canGoBack(), view.canGoForward())
        })
        .unwrap_or_default()
    }
}

/// WebKitGTK knows the same content rules.
#[cfg(all(unix, not(target_os = "macos")))]
mod guard {
    use super::*;
    use std::cell::RefCell;
    use std::ffi::CString;
    use std::os::raw::{c_char, c_void};
    use webkit2gtk::glib::translate::ToGlibPtr;
    use webkit2gtk::{ffi, gio, glib, SettingsExt, UserContentManagerExt, WebViewExt};

    thread_local! {
        /// Compiled rules by their text, kept until the app ends. Main thread only.
        static FILTERS: RefCell<HashMap<String, *mut ffi::WebKitUserContentFilter>> = RefCell::new(HashMap::new());
    }

    struct Waiting {
        rules: String,
        tx: std::sync::mpsc::Sender<bool>,
    }

    unsafe extern "C" fn saved(store: *mut glib::gobject_ffi::GObject, result: *mut gio::ffi::GAsyncResult, data: *mut c_void) {
        let Waiting { rules, tx } = *Box::from_raw(data as *mut Waiting);
        let filter = ffi::webkit_user_content_filter_store_save_finish(store as *mut ffi::WebKitUserContentFilterStore, result, std::ptr::null_mut());
        if !filter.is_null() {
            FILTERS.with_borrow_mut(|f| f.insert(rules, filter));
        }
        let _ = tx.send(!filter.is_null());
    }

    pub fn prepare(app: &AppHandle, rules: &str) -> Result<(), String> {
        let dir = data_dir(app).join("rules");
        std::fs::create_dir_all(&dir).map_err(|e| format!("{BLOCK_FAILED}: {e}"))?;
        let dir = CString::new(dir.display().to_string()).map_err(|_| BLOCK_FAILED)?;
        let rules = rules.to_string();
        let (tx, rx) = std::sync::mpsc::channel();
        on_main(app, move || {
            if FILTERS.with_borrow(|f| f.contains_key(&rules)) {
                let _ = tx.send(true);
                return;
            }
            use sha2::Digest;
            let name = CString::new(format!("{:x}", sha2::Sha256::digest(rules.as_bytes()))).unwrap_or_default();
            let source = glib::Bytes::from(rules.as_bytes());
            unsafe {
                let store = ffi::webkit_user_content_filter_store_new(dir.as_ptr() as *const c_char);
                let data = Box::into_raw(Box::new(Waiting { rules, tx })) as *mut c_void;
                // GTK keeps `store` alive until the callback has run.
                ffi::webkit_user_content_filter_store_save(store, name.as_ptr(), source.to_glib_none().0, std::ptr::null_mut(), Some(saved), data);
                glib::gobject_ffi::g_object_unref(store as *mut _);
            }
        })?;
        match rx.recv_timeout(Duration::from_secs(20)) {
            Ok(true) => Ok(()),
            _ => Err(BLOCK_FAILED.into()),
        }
    }

    pub fn arm(_app: &AppHandle, view: &Webview, rules: String) -> Result<(), String> {
        let ok = platform(view, move |w| {
            let view = w.inner();
            if let Some(s) = WebViewExt::settings(&view) {
                s.set_enable_webrtc(false);
            }
            let Some(m) = view.user_content_manager() else { return false };
            m.remove_all_scripts();
            m.unregister_script_message_handler("ipc");
            FILTERS.with_borrow(|f| match f.get(&rules) {
                Some(filter) => {
                    unsafe {
                        let m: *mut ffi::WebKitUserContentManager = m.to_glib_none().0;
                        ffi::webkit_user_content_manager_remove_all_filters(m);
                        ffi::webkit_user_content_manager_add_filter(m, *filter);
                    }
                    true
                }
                None => false,
            })
        })?;
        if ok { Ok(()) } else { Err(BLOCK_FAILED.into()) }
    }
    pub fn step(view: &Webview, forward: bool) -> Result<(), String> {
        platform(view, move |w| if forward { w.inner().go_forward() } else { w.inner().go_back() })
    }
    pub fn can_step(view: &Webview, _arrived: u32) -> (bool, bool) {
        platform(view, |w| (w.inner().can_go_back(), w.inner().can_go_forward())).unwrap_or_default()
    }
}

/// On Windows the block is a start argument of the browser process (see `build`). Never run.
#[cfg(windows)]
mod guard {
    use super::*;
    pub fn prepare(_app: &AppHandle, _rules: &str) -> Result<(), String> {
        Ok(())
    }
    pub fn arm(_app: &AppHandle, _view: &Webview, _rules: String) -> Result<(), String> {
        Ok(())
    }
    pub fn step(view: &Webview, forward: bool) -> Result<(), String> {
        view.eval(if forward { "history.forward()" } else { "history.back()" }).map_err(text)
    }
    /// Tauri does not know; the buttons do nothing at the ends.
    pub fn can_step(_view: &Webview, arrived: u32) -> (bool, bool) {
        (arrived > 1, arrived > 1)
    }
}

/// The page runs as `url`, with the same content rules as a loaded one.
#[cfg(all(feature = "e2e", target_os = "linux"))]
pub fn simulate(_app: &AppHandle, id: &str, url: String, html: String) -> Result<(), String> {
    platform(&tab(id)?.view, move |w| webkit2gtk::WebViewExt::load_alternate_html(&w.inner(), &html, &url, Some(&url)))
}

#[cfg(all(feature = "e2e", target_os = "macos"))]
pub fn simulate(_app: &AppHandle, id: &str, url: String, html: String) -> Result<(), String> {
    platform(&tab(id)?.view, move |w| native::simulate_in(unsafe { &*(w.inner() as *const objc2_web_kit::WKWebView) }, &url, &html))?
}

pub struct Child;

impl Views for Child {
    fn open(&self, app: &AppHandle, id: &str, url: url::Url, rect: Rect) -> Result<(), String> {
        go(app, id, url, Some(rect))?;
        let _ = tab(id)?.view.set_focus();
        Ok(())
    }

    fn layout(&self, app: &AppHandle, id: &str, rect: Rect, visible: bool) -> Result<(), String> {
        let (t, hiding) = {
            let mut tabs = lock(&TABS);
            let Some(t) = tabs.get_mut(id) else { return Ok(()) };
            let hiding = t.visible && !visible;
            t.visible = visible;
            (t.clone(), hiding)
        };
        place(&t, rect)?;
        if hiding {
            // Typing must not go to a page that is no longer on screen.
            if let Some(main) = app.get_webview("main") {
                let _ = main.set_focus();
            }
        }
        Ok(())
    }

    fn nav(&self, app: &AppHandle, id: &str, action: Nav) -> Result<(), String> {
        let t = tab(id)?;
        let returns = || lock(&t.page).gate.user_returns();
        match action {
            Nav::Go(u) => go(app, id, u, None),
            Nav::Reload(Some(u)) if lock(&t.page).arrived == 0 => go(app, id, u, None),
            Nav::Reload(_) => {
                returns();
                t.view.reload().map_err(text)
            }
            Nav::Back => {
                returns();
                guard::step(&t.view, false)
            }
            Nav::Forward => {
                returns();
                guard::step(&t.view, true)
            }
            Nav::Stop => {
                lock(&t.page).loading = None;
                t.view.eval("window.stop()").map_err(text)
            }
        }
    }

    fn state(&self, _app: &AppHandle, id: &str) -> Result<Option<WebState>, String> {
        let Ok(t) = tab(id) else { return Ok(None) };
        // Not in one line: the lock must be free while this waits for the main thread, whose page
        // callbacks take it too.
        let arrived = lock(&t.page).arrived;
        let (back, forward) = guard::can_step(&t.view, arrived);
        let mut p = lock(&t.page);
        // Tauri does not report that a page failed to load.
        if p.arrived == 0 && p.loading.is_some_and(|s| s.elapsed() > USER_LOAD) {
            p.loading = None;
            p.error = Some("The page did not load.".into());
        }
        Ok(Some(WebState {
            url: p.url.clone(),
            title: p.title.clone(),
            loading: p.loading.is_some(),
            progress: if p.loading.is_some() { 0.5 } else { 1.0 },
            can_go_back: back,
            can_go_forward: forward,
            error: p.error.clone(),
            blocked: p.blocked.clone(),
        }))
    }

    fn close(&self, _app: &AppHandle, id: Option<&str>) -> Result<(), String> {
        let gone: Vec<Tab> = {
            let mut tabs = lock(&TABS);
            match id {
                Some(id) => tabs.remove(id).into_iter().collect(),
                None => tabs.drain().map(|(_, t)| t).collect(),
            }
        };
        gone.into_iter().try_for_each(|t| t.view.close().map_err(text))
    }

    fn clear_data(&self, app: &AppHandle) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        return native::clear_store(app, STORE);
        #[cfg(not(target_os = "macos"))]
        {
            // The profile folder is in use while a page is open: then its web view deletes the data.
            let open: Vec<Tab> = lock(&TABS).values().cloned().collect();
            if !open.is_empty() {
                return open.iter().try_for_each(|t| t.view.clear_all_browsing_data().map_err(text));
            }
            let dir = data_dir(app);
            if dir.exists() { std::fs::remove_dir_all(dir).map_err(|e| e.to_string()) } else { Ok(()) }
        }
    }
}
