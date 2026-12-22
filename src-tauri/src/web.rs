//! Ordinary web pages in native views inside a tab (feature src/features/web/).
//!
//! Two backends behind one interface ([`Views`]):
//! - `web/native.rs`: a plain WKWebView made here (macOS, the default). It has no script message
//!   handler, no custom URL scheme (`ipc:`, `tauri:`, `asset:`) and no injected script, so a page has
//!   nothing to call an app command with.
//! - `web/child.rs`: a Tauri child webview (`Window::add_child`) for Windows and Linux, and for tests
//!   on macOS (cargo feature `web-child`, then DK_WEB_BACKEND=child).
//!
//! In both, pages have a website data store of their own, so the app's cookies, localStorage and
//! IndexedDB (the login session) are out of reach. Pages cannot reach this computer or the local
//! network (`web/block.rs`); a local address opens only when the user opens it, and then only pages of
//! that same host may load from it. The app's own address cannot be opened at all.
use crate::AppCtx;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub mod block;
#[cfg(child_webview)]
mod child;
#[cfg(target_os = "macos")]
mod native;

#[derive(Deserialize, Clone, Copy, Debug, Default)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WebState {
    pub url: Option<String>,
    pub title: String,
    pub loading: bool,
    pub progress: f64,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub error: Option<String>,
    /// The first local address this page tried to reach, and was kept from.
    pub blocked: Option<String>,
}

/// A page asked for something only the app can do.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WebRequest {
    pub id: String,
    /// "new-tab" (window.open, target=_blank), "download" or "external" (mailto:).
    pub kind: &'static str,
    pub url: String,
}

fn send_request(app: &AppHandle, id: &str, kind: &'static str, url: String) {
    let _ = app.emit_to("main", "web-request", WebRequest { id: id.into(), kind, url });
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Decision {
    Allow,
    Cancel,
    External,
    /// An address on this computer or in the local network that this page may not open.
    Local(String),
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The app's own address under any loopback spelling.
pub fn is_app_address(u: &url::Url, app_origin: &str) -> bool {
    let Ok(app) = url::Url::parse(app_origin) else { return true };
    let loopback = match u.host() {
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            d == "localhost" || d.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback() || ip.is_unspecified() || ip.to_ipv4_mapped().is_some_and(|v| v.is_loopback()),
        None => false,
    };
    loopback && u.port_or_known_default() == app.port_or_known_default()
}

#[derive(Clone, Debug)]
pub struct Policy {
    pub app_origin: String,
    /// E2E builds only: a local test server that is treated like a site on the internet.
    pub test_public: Option<String>,
}

impl Policy {
    fn of(app: &AppHandle) -> Policy {
        #[cfg(feature = "e2e")]
        let test_public = app.state::<AppCtx>().e2e.as_ref().and(std::env::var("DK_E2E_WEB_PUBLIC").ok());
        #[cfg(not(feature = "e2e"))]
        let test_public = None;
        Policy { app_origin: app.state::<AppCtx>().app_origin.clone(), test_public }
    }
    fn local_host(&self, u: &url::Url) -> Option<String> {
        if self.test_public.as_deref() == Some(u.origin().ascii_serialization().as_str()) {
            return None;
        }
        block::local_host(u)
    }
    fn rules(&self, granted: Option<&str>) -> String {
        block::rules(granted, &self.app_origin, self.test_public.as_deref())
    }
}

/// What a web view may navigate to. Subframes may also use about:, data: and blob: documents.
/// `local_ok`: the one local host this page may open now (see [`Gate::local_ok`]).
pub fn decide(url: &str, main_frame: bool, policy: &Policy, local_ok: Option<&str>) -> Decision {
    let Ok(u) = url::Url::parse(url) else { return Decision::Cancel };
    match u.scheme() {
        "http" | "https" if is_app_address(&u, &policy.app_origin) => Decision::Cancel,
        "http" | "https" => match policy.local_host(&u) {
            Some(h) if local_ok != Some(h.as_str()) => Decision::Local(h),
            _ => Decision::Allow,
        },
        "mailto" if main_frame => Decision::External,
        "about" => Decision::Allow,
        "data" | "blob" if !main_frame => Decision::Allow,
        _ => Decision::Cancel,
    }
}

/// An address the user may open in a web view. Local addresses are fine here.
pub fn check_open(url: &str, app_origin: &str) -> Result<url::Url, String> {
    let u = url::Url::parse(url).map_err(|e| format!("bad address: {e}"))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err(format!("{}: addresses cannot be opened as web pages", u.scheme()));
    }
    if is_app_address(&u, app_origin) {
        return Err("Data Kitchen's own address cannot be opened as a web page".into());
    }
    Ok(u)
}

/// How long an address the user opened may redirect within its own host before a page has arrived.
const USER_LOAD: Duration = Duration::from_secs(60);

/// Remembers which local host the user opened in a view, and whether the page there now belongs to it.
#[derive(Debug, Default, Clone)]
pub struct Gate {
    granted: Option<String>,
    on_granted: bool,
    user_load: Option<Instant>,
}

impl Gate {
    /// The user opens this address (typed, a bookmark, a link in the app).
    fn user_opens(&mut self, u: &url::Url, policy: &Policy) {
        self.granted = policy.local_host(u);
        self.user_load = Some(Instant::now());
    }
    /// The user goes back, forward or reloads.
    fn user_returns(&mut self) {
        self.user_load = Some(Instant::now());
    }
    /// A page has arrived in the main frame.
    fn arrived(&mut self, url: &str, policy: &Policy) {
        let host = url::Url::parse(url).ok().and_then(|u| policy.local_host(&u));
        self.on_granted = host.is_some() && host == self.granted;
        self.user_load = None;
    }
    fn load_failed(&mut self) {
        self.user_load = None;
    }
    fn user_is_loading(&self) -> bool {
        self.user_load.is_some_and(|t| t.elapsed() < USER_LOAD)
    }
    /// The local host that may be opened right now: the one the user opened, by the user or by a
    /// page of that host. A public page in the same tab may not.
    fn local_ok(&self) -> Option<&str> {
        self.granted.as_deref().filter(|_| self.on_granted || self.user_is_loading())
    }
}

pub fn redirect_refused(host: &str) -> String {
    format!("The address led to {host}, which is on this computer or in your local network, so Data Kitchen did not open it; type that address yourself if you want to go there.")
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) const BLOCK_FAILED: &str = "Web pages cannot be opened, because the block for your local network could not be switched on";

/// 16 stable bytes for a website data store, per data folder (tests have their own).
#[cfg(target_os = "macos")]
fn store_id(app: &AppHandle, kind: &str) -> [u8; 16] {
    use sha2::Digest;
    let root = app.state::<AppCtx>().data_root.display().to_string();
    let h = sha2::Sha256::digest(format!("{kind}:{root}").as_bytes());
    let mut id = [0u8; 16];
    id.copy_from_slice(&h[..16]);
    id[6] = (id[6] & 0x0f) | 0x40;
    id[8] = (id[8] & 0x3f) | 0x80;
    id
}

/// The views of all web tabs. Every method is called on a worker thread and may wait for the main
/// thread. `url` has passed [`check_open`].
trait Views: Send + Sync {
    fn open(&self, app: &AppHandle, id: &str, url: url::Url, rect: Rect) -> Result<(), String>;
    fn layout(&self, app: &AppHandle, id: &str, rect: Rect, visible: bool) -> Result<(), String>;
    fn nav(&self, app: &AppHandle, id: &str, action: Nav) -> Result<(), String>;
    fn state(&self, app: &AppHandle, id: &str) -> Result<Option<WebState>, String>;
    /// One view, or all without an id.
    fn close(&self, app: &AppHandle, id: Option<&str>) -> Result<(), String>;
    /// Cookies, logins, storage and caches of web pages.
    fn clear_data(&self, app: &AppHandle) -> Result<(), String>;
}

enum Nav {
    Back,
    Forward,
    Stop,
    /// With the address to open when there is no page yet.
    Reload(Option<url::Url>),
    Go(url::Url),
}

fn views() -> &'static dyn Views {
    #[cfg(all(target_os = "macos", child_webview))]
    if std::env::var("DK_WEB_BACKEND").as_deref() == Ok("child") {
        return &child::Child;
    }
    #[cfg(target_os = "macos")]
    return &native::Native;
    #[cfg(not(target_os = "macos"))]
    return &child::Child;
}

/// Run `f` on the main thread and wait. Never call this on the main thread.
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
}

async fn with_views<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&'static dyn Views, &AppHandle) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(views(), &app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn web_open(app: AppHandle, id: String, url: String, rect: Rect) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("bad view id".into());
    }
    let u = check_open(&url, &app.state::<AppCtx>().app_origin)?;
    with_views(app, move |v, app| v.open(app, &id, u, rect)).await
}

#[tauri::command]
pub async fn web_layout(app: AppHandle, id: String, rect: Rect, visible: bool) -> Result<(), String> {
    with_views(app, move |v, app| v.layout(app, &id, rect, visible)).await
}

#[tauri::command]
pub async fn web_nav(app: AppHandle, id: String, action: String, url: Option<String>) -> Result<(), String> {
    let origin = app.state::<AppCtx>().app_origin.clone();
    let action = match action.as_str() {
        "back" => Nav::Back,
        "forward" => Nav::Forward,
        "stop" => Nav::Stop,
        "reload" => Nav::Reload(url.map(|u| check_open(&u, &origin)).transpose()?),
        "go" => Nav::Go(check_open(&url.unwrap_or_default(), &origin)?),
        other => return Err(format!("unknown action {other:?}")),
    };
    with_views(app, move |v, app| v.nav(app, &id, action)).await
}

#[tauri::command]
pub async fn web_state(app: AppHandle, id: String) -> Result<Option<WebState>, String> {
    with_views(app, move |v, app| v.state(app, &id)).await
}

/// Close one web page, or all of them without an id.
#[tauri::command]
pub async fn web_close(app: AppHandle, id: Option<String>) -> Result<(), String> {
    with_views(app, move |v, app| v.close(app, id.as_deref())).await
}

/// Forget cookies, logins and caches of web pages. The app's own session is in another store.
#[tauri::command]
pub async fn web_clear_data(app: AppHandle) -> Result<(), String> {
    with_views(app, move |v, app| v.clear_data(app)).await
}

/// Close every web page: the app's page is being replaced (login) or reloaded.
pub fn close_all(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || views().close(&app, None));
}

/// E2E: show `html` in an open web tab as if it had come from `url` (an https page without a server).
#[cfg(all(feature = "e2e", target_os = "linux"))]
pub fn simulate(app: &AppHandle, id: &str, url: &str, html: &str) -> Result<(), String> {
    child::simulate(app, id, url.into(), html.into())
}
#[cfg(all(feature = "e2e", target_os = "macos"))]
pub fn simulate(app: &AppHandle, id: &str, url: &str, html: &str) -> Result<(), String> {
    let (id, url, html) = (id.to_string(), url.to_string(), html.to_string());
    #[cfg(child_webview)]
    if std::env::var("DK_WEB_BACKEND").as_deref() == Ok("child") {
        return child::simulate(app, &id, url, html);
    }
    on_main(app, move || native::simulate(&id, &url, &html))?
}

#[cfg(test)]
mod tests {
    use super::*;
    const APP: &str = "http://localhost:47391";

    fn policy() -> Policy {
        Policy { app_origin: APP.into(), test_public: None }
    }
    fn go(url: &str, main: bool) -> Decision {
        decide(url, main, &policy(), None)
    }

    #[test]
    fn the_apps_own_address_is_refused_in_every_spelling() {
        for u in ["http://localhost:47391/", "http://127.0.0.1:47391/x", "http://127.9.9.9:47391/", "http://[::1]:47391/", "http://[::ffff:127.0.0.1]:47391/", "http://a.localhost:47391/", "http://LOCALHOST.:47391/", "http://0.0.0.0:47391/", "https://localhost:47391/", "http://2130706433:47391/"] {
            assert_eq!(go(u, true), Decision::Cancel, "{u}");
            assert_eq!(go(u, false), Decision::Cancel, "frame {u}");
            assert_eq!(decide(u, true, &policy(), Some("localhost")), Decision::Cancel, "opened localhost, {u}");
            assert!(check_open(u, APP).is_err(), "{u}");
        }
        assert_eq!(go("https://example.org:47391/", true), Decision::Allow);
    }

    #[test]
    fn local_addresses_open_only_for_the_user() {
        let pod = "http://127.0.0.1:47392/me/public/";
        for main in [true, false] {
            assert_eq!(go(pod, main), Decision::Local("127.0.0.1".into()));
            assert_eq!(go("https://box.tail1.ts.net:3100/", main), Decision::Local("box.tail1.ts.net".into()));
            assert_eq!(decide(pod, main, &policy(), Some("127.0.0.1")), Decision::Allow);
            assert_eq!(decide(pod, main, &policy(), Some("localhost")), Decision::Local("127.0.0.1".into()));
        }
        assert!(check_open(pod, APP).is_ok(), "the user may");
        let test = Policy { test_public: Some("http://localhost:5000".into()), ..policy() };
        assert_eq!(decide("http://localhost:5000/x", true, &test, None), Decision::Allow);
        assert_eq!(decide("http://localhost:5001/x", true, &test, None), Decision::Local("localhost".into()));
    }

    #[test]
    fn the_gate_follows_the_page_in_the_tab() {
        let p = policy();
        let u = |s: &str| url::Url::parse(s).unwrap();
        let mut g = Gate::default();
        assert_eq!(g.local_ok(), None);
        g.user_opens(&u("http://my.localhost:3000/"), &p);
        assert_eq!(g.local_ok(), Some("my.localhost"), "while it loads, also through its own redirects");
        g.arrived("http://my.localhost:3000/start", &p);
        assert_eq!(g.local_ok(), Some("my.localhost"));
        g.arrived("https://example.org/", &p);
        assert_eq!(g.local_ok(), None, "a public page in that tab");
        g.user_returns();
        assert_eq!(g.local_ok(), Some("my.localhost"));
        g.load_failed();
        assert_eq!(g.local_ok(), None);
        g.user_opens(&u("https://example.org/"), &p);
        assert_eq!(g.local_ok(), None);
        g.arrived("http://my.localhost:3000/", &p);
        assert_eq!(g.local_ok(), None, "the permission ended with the next address");
        // A load that never ends does not keep the door open.
        g.user_opens(&u("http://my.localhost:3000/"), &p);
        g.user_load = Instant::now().checked_sub(USER_LOAD * 2);
        assert!(g.user_load.is_none() || g.local_ok().is_none());
    }

    #[test]
    fn only_web_addresses_navigate() {
        for u in ["tauri://localhost/index.html", "ipc://localhost/store_read", "asset://localhost/etc/passwd", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "kitchen:settings", "zoommtg://x", "nonsense"] {
            assert_eq!(go(u, true), Decision::Cancel, "{u}");
            assert!(check_open(u, APP).is_err(), "{u}");
        }
        for u in ["tauri://localhost/", "ipc://localhost/store_read", "file:///etc/passwd"] {
            assert_eq!(go(u, false), Decision::Cancel, "frame {u}");
        }
        assert_eq!(go("https://example.org/", true), Decision::Allow);
        assert_eq!(go("mailto:a@example.org", true), Decision::External);
        assert_eq!(go("mailto:a@example.org", false), Decision::Cancel, "a frame cannot open other apps");
        assert_eq!(go("data:text/html,x", false), Decision::Allow);
        assert_eq!(go("about:blank", true), Decision::Allow);
    }

    #[test]
    fn view_ids() {
        assert!(valid_id("tab-m1x-12ab34cd"));
        assert!(!valid_id(""));
        assert!(!valid_id("a b"));
        assert!(!valid_id(&"x".repeat(81)));
    }
}
