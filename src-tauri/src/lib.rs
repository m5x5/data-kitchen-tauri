//! Data Kitchen: Tauri shell around the SolidOS databrowser.
#[macro_use] // first: its eprintln! replaces the standard one below
pub mod applog;
pub mod platform;
pub mod pod;
pub mod proxy;
pub mod seed;
pub mod store;
pub mod e2e;
pub mod loadguard;
pub mod commands;
pub mod plugins;
pub mod web;
mod mainwin;
pub use mainwin::*;
pub mod accounts;
pub mod editors;
pub mod tools;
mod menu;
pub mod music;
pub mod files;
pub mod archive_link;

use serde::Serialize;

/// The features the embedded frontend was built without (see build.rs); read by scripts/package-release.sh.
#[used]
pub static BUILD_OFF_FEATURES: &str = concat!("dk-bundle-off-features=[", env!("DK_FRONTEND_OFF"), "]");
use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

pub const DEFAULT_APP_PORT: u16 = 47391;
pub const DEV_URL: &str = "http://localhost:47390";

/// Allows top-level navigation away from the app origin while a login is in progress
/// (the IdP's pages), and only then. Everything else is opened in the system browser.
#[derive(Default)]
pub struct AuthNav {
    until: Mutex<Option<Instant>>,
}

impl AuthNav {
    pub fn begin(&self) {
        *self.until.lock().unwrap() = Some(Instant::now() + Duration::from_secs(600));
    }
    pub fn end(&self) {
        *self.until.lock().unwrap() = None;
    }
    pub fn active(&self) -> bool {
        self.until.lock().unwrap().map(|t| Instant::now() < t).unwrap_or(false)
    }
}

pub struct AppCtx {
    pub store: store::Store,
    pub pod: pod::PodManager,
    pub http: reqwest::Client,
    pub app_origin: String,
    pub data_root: PathBuf,
    pub log_dir: PathBuf,
    pub auth_nav: Arc<AuthNav>,
    pub e2e: Option<Arc<e2e::E2e>>,
    _lock: Option<std::fs::File>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: &'static str,
    tauri_version: &'static str,
    app_origin: String,
    data_dir: String,
    log_dir: String,
    config_dir: String,
    dev: bool,
    e2e: bool,
    os: String,
}

#[tauri::command]
fn app_info(ctx: tauri::State<'_, AppCtx>) -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        tauri_version: tauri::VERSION,
        app_origin: ctx.app_origin.clone(),
        data_dir: ctx.data_root.display().to_string(),
        log_dir: ctx.log_dir.display().to_string(),
        config_dir: ctx.store.dir().display().to_string(),
        dev: cfg!(dev),
        e2e: ctx.e2e.is_some(),
        os: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
    }
}

#[tauri::command]
fn store_read(ctx: tauri::State<'_, AppCtx>, name: String) -> Result<Value, String> {
    ctx.store.read(&name)
}

#[tauri::command]
fn store_write(ctx: tauri::State<'_, AppCtx>, name: String, value: Value) -> Result<(), String> {
    ctx.store.write(&name, &value)?;
    if name == "config" {
        // Pod settings take effect at the next (re)start of the pod.
        let pc = store::PodConfig::from_config(&value);
        let mut s = ctx.pod.settings();
        s.trusted_issuers = pc.trusted_issuers;
        s.preferred_port = pc.preferred_port;
        s.ssrf_allow_ipv4 = pc.ssrf_allow_ipv4;
        if ctx.e2e.is_none() {
            ctx.pod.update_settings(s);
        }
    }
    Ok(())
}

#[tauri::command]
fn pod_status(ctx: tauri::State<'_, AppCtx>) -> pod::PodStatus {
    ctx.pod.status()
}

#[tauri::command]
async fn pod_start(ctx: tauri::State<'_, AppCtx>) -> Result<pod::PodStatus, String> {
    let p = ctx.pod.clone();
    tauri::async_runtime::spawn_blocking(move || p.start()).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pod_stop(ctx: tauri::State<'_, AppCtx>) -> Result<pod::PodStatus, String> {
    let p = ctx.pod.clone();
    tauri::async_runtime::spawn_blocking(move || p.stop()).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pod_restart(ctx: tauri::State<'_, AppCtx>) -> Result<pod::PodStatus, String> {
    let p = ctx.pod.clone();
    tauri::async_runtime::spawn_blocking(move || p.restart()).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pod_set_owner(ctx: tauri::State<'_, AppCtx>, web_id: String) -> Result<pod::PodStatus, String> {
    let p = ctx.pod.clone();
    let st = tauri::async_runtime::spawn_blocking(move || p.set_owner(&web_id)).await.map_err(|e| e.to_string())??;
    // Persist in config.json
    let mut cfg = ctx.store.read("config")?;
    if !cfg.is_object() {
        cfg = serde_json::json!({});
    }
    if !cfg["pod"].is_object() {
        cfg["pod"] = serde_json::json!({});
    }
    cfg["pod"]["ownerWebId"] = Value::String(st.owner_web_id.clone());
    ctx.store.write("config", &cfg)?;
    Ok(st)
}

#[tauri::command]
fn pod_log_tail(ctx: tauri::State<'_, AppCtx>, lines: Option<usize>) -> String {
    let text = std::fs::read_to_string(ctx.pod.status().log_file).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    let n = lines.unwrap_or(200).min(2000);
    all[all.len().saturating_sub(n)..].join("\n")
}

/// Is an issuer reachable right now (token validation by the local pod needs it, e.g. Tailscale)?
#[tauri::command]
async fn issuer_reachable(ctx: tauri::State<'_, AppCtx>, issuer: String) -> Result<bool, String> {
    let u = url::Url::parse(&issuer).map_err(|e| e.to_string())?;
    if u.scheme() != "https" {
        return Ok(false);
    }
    let url = format!("{}/.well-known/openid-configuration", issuer.trim_end_matches('/'));
    let r = ctx.http.get(url).timeout(Duration::from_secs(4)).send().await;
    Ok(matches!(r, Ok(res) if res.status().is_success()))
}

#[tauri::command]
async fn proxy_fetch(ctx: tauri::State<'_, AppCtx>, url: String, method: Option<String>, accept: Option<String>) -> Result<proxy::ProxyResponse, String> {
    let client = proxy::client();
    let _ = &ctx;
    proxy::fetch(&client, &url, method.as_deref().unwrap_or("GET"), accept).await
}

#[tauri::command]
fn auth_navigation(app: tauri::AppHandle, ctx: tauri::State<'_, AppCtx>, active: bool) {
    if active {
        web::close_all(&app); // the login page takes over the whole window
        ctx.auth_nav.begin()
    } else {
        ctx.auth_nav.end()
    }
}

/// A page of the app itself. Compares the origin, not the start of the text:
/// `http://localhost:47391@example.org/` is a page of example.org.
fn is_app_page(u: &url::Url, app_origin: &str) -> bool {
    matches!(u.scheme(), "http" | "https") && u.origin().ascii_serialization() == app_origin
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let u = url::Url::parse(url).map_err(|e| e.to_string())?;
    if !matches!(u.scheme(), "http" | "https" | "mailto") {
        return Err(format!("not opening {} links", u.scheme()));
    }
    platform::start(platform::open_command(u.as_str()))
}

/// Shows the embedded pod's data folder in Finder. Takes no path argument on purpose: general
/// file: URLs stay blocked in open_external.
#[tauri::command]
fn pod_reveal_folder(ctx: tauri::State<'_, AppCtx>) -> Result<(), String> {
    ctx.pod.reveal_data_dir()
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    open_external_url(&url)
}

#[tauri::command]
fn set_appearance(window: crate::MainWindow, appearance: String) -> Result<(), String> {
    let theme = match appearance.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    window.set_theme(theme).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_bookmarks_menu(app: tauri::AppHandle, items: Vec<menu::BookmarkItem>) -> Result<(), String> {
    menu::set_bookmarks(&app, &items).map_err(|e| e.to_string())
}

/// Called by the frontend first thing at boot (see loadguard.rs).
#[tauri::command]
fn app_ready(guard: tauri::State<'_, Arc<loadguard::LoadGuard>>) {
    guard.mark_ready();
}

#[tauri::command]
fn set_feature_menu(app: tauri::AppHandle, items: Vec<menu::FeatureItem>) -> Result<(), String> {
    menu::set_features(&app, &items).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_devtools(window: crate::MainWindow) {
    if window.is_devtools_open() {
        window.close_devtools()
    } else {
        window.open_devtools()
    }
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn sidecar_path() -> PathBuf {
    if let Some(p) = env_path("DK_SPARQ_BIN") {
        return p;
    }
    let exe = std::env::current_exe().unwrap_or_default();
    exe.parent().map(|d| d.join("sparq-lws-core")).unwrap_or_default()
}

fn fatal(msg: &str) -> ! {
    eprintln!("Data Kitchen: {msg}");
    platform::alert(msg);
    std::process::exit(1)
}

pub fn run() {
    let e2e_cfg = e2e::E2e::from_env();
    let app_port: u16 = std::env::var("DK_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_APP_PORT);
    let dev = cfg!(dev);
    let frontend = e2e_cfg.as_ref().and_then(|e| e.frontend.clone());
    let app_origin = match &frontend {
        Some(f) => f.origin().ascii_serialization(),
        None if dev => DEV_URL.to_string(),
        None => format!("http://localhost:{app_port}"),
    };
    let serves = !dev && frontend.is_none();
    let check_port = move || {
        if serves && !pod::port_is_free(app_port) {
            fatal(&format!("Port {app_port} on localhost is in use. Data Kitchen serves its window from http://localhost:{app_port} (logins are bound to that address). Quit the program using it, or start Data Kitchen with DK_PORT=<other port>."));
        }
    };
    // macOS itself starts an app only once. Elsewhere a second start gets as far as the single-instance
    // plugin, which shows the window that is open; only after that is a used port an error.
    if cfg!(target_os = "macos") {
        check_port();
    }

    let mut builder = tauri::Builder::default();
    if e2e_cfg.is_none() && std::env::var_os("DK_DATA_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = crate::main_window(&app) {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
    }
    if !cfg!(target_os = "macos") {
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("port-check")
                .setup(move |_, _| {
                    check_port();
                    Ok(())
                })
                .build(),
        );
    }
    if serves {
        builder = builder.plugin(tauri_plugin_localhost::Builder::new(app_port).build());
    }
    builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            .with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::VISIBLE)
            // The plugin always writes to the app's config folder; a run with its own data dir (tests)
            // must not overwrite the real window position. An absolute name wins in Path::join.
            .with_filename(match env_path("DK_DATA_DIR") {
                Some(d) => std::path::absolute(&d).unwrap_or(d).join("window-state.json").display().to_string(),
                None => tauri_plugin_window_state::DEFAULT_FILENAME.to_string(),
            })
            .build(),
    );

    // Plays local audio, only from folders picked in the native dialog, only for the main window.
    builder = builder.register_asynchronous_uri_scheme_protocol(music::SCHEME, music::handle);

    let app = builder
        .invoke_handler(tauri::generate_handler![
            app_info,
            store_read,
            store_write,
            pod_status,
            pod_start,
            pod_stop,
            pod_restart,
            pod_set_owner,
            pod_log_tail,
            issuer_reachable,
            proxy_fetch,
            auth_navigation,
            open_external,
            set_appearance,
            set_bookmarks_menu,
            set_feature_menu,
            app_ready,
            toggle_devtools,
            pod_reveal_folder,
            applog::log_write, applog::log_read, applog::log_reveal,
            files::files_pick,
            files::files_stat,
            files::files_list,
            files::files_read,
            files::files_write,
            files::files_mkdir,
            music::music_folders,
            music::music_pick_folder,
            music::music_rescan_folder,
            music::music_remove_folder,
            web::web_open,
            web::web_layout,
            web::web_nav,
            web::web_state,
            web::web_close,
            web::web_clear_data,
            editors::editors_list,
            editors::editor_add,
            editors::editor_remove,
            editors::editor_rename,
            editors::edit_open,
            editors::edit_launch,
            editors::edit_list,
            editors::edit_read,
            editors::edit_synced,
            editors::edit_replace,
            editors::edit_close,
            tools::save_text,
            tools::settings_ttl_write,
            tools::set_zoom,
            tools::window_geometry,
            tools::window_geometry_set,
            accounts::accounts_list,
            accounts::accounts_start,
            accounts::accounts_probe,
            accounts::accounts_remember,
            accounts::accounts_remember_pick,
            accounts::accounts_forget,
            accounts::accounts_sign_in,
            accounts::accounts_sign_out,
            accounts::accounts_add_pod,
            accounts::accounts_remove_pod,
            accounts::accounts_fetch,
            archive_link::archive_port,
            archive_link::archive_nonce,
            archive_link::archive_prove,
            plugins::ui_doc_read,
            plugins::ui_doc_write,
            plugins::app_restart,
            e2e::e2e_state,
            e2e::e2e_save,
            e2e::e2e_finish,
            e2e::e2e_screenshot,
            e2e::e2e_idp_fetch,
            e2e::e2e_log,
            e2e::e2e_hide_window,
            e2e::e2e_fill_account,
            e2e::e2e_web_simulate,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            // Directories: everything under DK_DATA_DIR when given (tests), else the macOS defaults.
            let (config_dir, data_root, log_dir) = match env_path("DK_DATA_DIR") {
                Some(d) => (d.join("config"), d.clone(), d.join("logs")),
                None => (app.path().app_config_dir()?, app.path().app_data_dir()?, app.path().app_log_dir()?),
            };
            std::fs::create_dir_all(&config_dir)?;
            std::fs::create_dir_all(&log_dir)?;
            let pod_dir = data_root.join("pod");
            std::fs::create_dir_all(&pod_dir)?;
            // One app instance per data dir: two sparq processes on one directory would clobber files.
            let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(data_root.join("app.lock"))?;
            if fs2::FileExt::try_lock_exclusive(&lock).is_err() {
                fatal(&format!("Another Data Kitchen is already using {}", data_root.display()));
            }

            applog::init(&log_dir);
            applog::rotate_if_large(&log_dir.join("pod.log"));
            let store = store::Store::new(&config_dir);
            app.manage(music::MusicLibrary::new(&config_dir));
            app.manage(files::Grants::default());
            app.manage(archive_link::ArchiveLink::default());
            let cfg = store.read("config").unwrap_or(Value::Null);
            let pc = store::PodConfig::from_config(&cfg);
            let mut settings = pod::PodSettings {
                owner_web_id: pc.owner_web_id.clone(),
                trusted_issuers: pc.trusted_issuers.clone(),
                preferred_port: pc.preferred_port,
                cors_origins: vec![app_origin.clone()],
                ssrf_allow_ipv4: pc.ssrf_allow_ipv4.clone(),
                extra_ca_file: None,
                allow_loopback: false,
            };
            if let Some(e) = &e2e_cfg {
                e.apply_pod_overrides(&mut settings);
            }
            let watchdog = std::env::current_exe().ok();
            let pod = pod::PodManager::new(
                pod::PodPaths { bin: sidecar_path(), data_dir: pod_dir, log_file: log_dir.join("pod.log"), watchdog_exe: watchdog },
                settings,
            );
            let h2 = handle.clone();
            pod.set_listener(Arc::new(move |st: &pod::PodStatus| {
                let _ = h2.emit("pod-status", st);
            }));
            let auth_nav = Arc::new(AuthNav::default());
            let e2e_arc = e2e_cfg.clone().map(Arc::new);

            app.manage(editors::Editors::new(&config_dir, &data_root));
            editors::Editors::watch(handle.clone());

            accounts::install(app, e2e_cfg.as_ref())?;
            app.manage(AppCtx {
                store,
                pod: pod.clone(),
                http: proxy::client(),
                app_origin: app_origin.clone(),
                data_root: data_root.clone(),
                log_dir: log_dir.clone(),
                auth_nav: auth_nav.clone(),
                e2e: e2e_arc.clone(),
                _lock: Some(lock),
            });

            // Release: the window is served by tauri-plugin-localhost from a fixed http://localhost
            // origin (standard OIDC redirect URIs). Give that origin the same IPC permissions as the
            // dev server origin.
            // One capability for the main window: core window/event permissions plus every app
            // command (commands.rs). Served from http://localhost:<port> in release (and from an
            // E2E frontend override), which Tauri treats as a remote origin that must be listed.
            let mut perms: Vec<String> = ["core:event:default", "core:window:allow-start-dragging", "core:window:allow-toggle-maximize", "core:window:allow-set-title"]
                .iter()
                .map(|s| s.to_string())
                .collect();
            perms.extend(commands::APP_COMMANDS.iter().map(|c| format!("allow-{}", c.replace('_', "-"))));
            // "webviews", not "windows": a web tab may be a child view of the main window (web/child.rs), and a
            // capability of the window would hold for it too.
            let mut cap = serde_json::json!({ "identifier": "main-app", "webviews": ["main"], "permissions": perms });
            if !dev || frontend.is_some() {
                cap["remote"] = serde_json::json!({ "urls": [format!("{app_origin}/*"), app_origin.clone()] });
            }
            app.add_capability(cap.to_string())?;

            menu::install(&handle)?;

            let url = match &frontend {
                Some(f) => WebviewUrl::External(f.clone()),
                None if dev => WebviewUrl::App("index.html".into()),
                None => WebviewUrl::External(app_origin.parse().unwrap()),
            };
            let origin = app_origin.clone();
            let nav = auth_nav.clone();
            let e2e_nav = e2e_arc.clone();
            let nav_handle = handle.clone();
            let guard = Arc::new(loadguard::LoadGuard::default());
            app.manage(guard.clone());
            let nav_guard = guard.clone();
            let load_guard = guard.clone();
            let load_origin = app_origin.clone();
            let mut wb = WebviewWindowBuilder::new(app, "main", url)
                .title("Data Kitchen")
                .inner_size(1280.0, 840.0)
                .min_inner_size(720.0, 480.0)
                .visible(false)
                // Tauri's own handler takes every drop before the page sees it. Nothing here listens to
                // its events; tab reordering, mashlib and src/features/archive use HTML drag and drop.
                .disable_drag_drop_handler()
                .on_page_load(move |_w, p| {
                    if matches!(p.event(), tauri::webview::PageLoadEvent::Started) {
                        load_guard.page_started(p.url().as_str(), &load_origin);
                    }
                })
                .on_navigation(move |u| {
                    let s = u.as_str();
                    if is_app_page(u, &origin) || s.starts_with("about:") {
                        nav.end();
                        return true;
                    }
                    if nav_guard.allow_error_navigation(s) {
                        return true;
                    }
                    if let Some(e) = &e2e_nav {
                        if e.intercept_navigation(&nav_handle, u) {
                            return false;
                        }
                    }
                    if nav.active() {
                        if let Some(e) = &e2e_nav {
                            e.external_page(&nav_handle, u);
                        }
                        return true;
                    }
                    let _ = open_external_url(s);
                    false
                });
            #[cfg(target_os = "macos")]
            {
                wb = wb.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            }
            #[cfg(target_os = "linux")]
            {
                wb = wb.initialization_script(platform::session_in_memory(&app_origin));
                // A run with a data folder of its own (tests, a second profile) has its own web storage too.
                if env_path("DK_DATA_DIR").is_some() {
                    wb = wb.data_directory(data_root.join("webview"));
                }
            }
            if let Some(e) = &e2e_cfg {
                #[cfg(target_os = "macos")]
                if let Some(id) = e.data_store_id() {
                    wb = wb.data_store_identifier(id);
                }
                if let Some(js) = e.early_script() {
                    wb = wb.initialization_script(&js);
                }
            }
            let window = wb.build()?;
            let theme = cfg["appearance"].as_str().unwrap_or("system");
            let _ = window.set_theme(match theme {
                "light" => Some(tauri::Theme::Light),
                "dark" => Some(tauri::Theme::Dark),
                _ => None,
            });
            // Saved text size, before the first paint (features/appearance applies changes).
            if let Some(z) = cfg["textZoom"].as_f64() {
                let _ = window.set_zoom(tools::clamp_zoom(z));
            }
            window.show()?;
            guard.clone().watch(handle.clone(), app_origin.clone(), dev);
            #[cfg(target_os = "macos")]
            if let Some(e) = &e2e_arc {
                if let Some(w) = main_window(&handle) {
                    e.keep_rendering(&w);
                }
            }

            if let Some(e) = &e2e_arc {
                e.start_watchdog(handle.clone());
            }
            if pc.autostart || e2e_cfg.is_some() {
                let p = pod.clone();
                std::thread::spawn(move || {
                    p.start();
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| fatal(&format!("{e}")));

    app.run(|handle, event| match event {
        RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { .. }, .. } if label == "main" => {
            // Closing the window quits the app (and stops the pod).
            handle.exit(0);
        }
        RunEvent::Exit => {
            if let Some(ctx) = handle.try_state::<AppCtx>() {
                ctx.pod.stop();
            }
            if let Some(ed) = handle.try_state::<editors::Editors>() {
                ed.cleanup();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_apps_own_pages_stay_in_the_main_window() {
        let app = "http://localhost:47391";
        let is = |s: &str| super::is_app_page(&s.parse().unwrap(), app);
        assert!(is("http://localhost:47391/") && is("http://localhost:47391/?code=1&state=2"));
        for u in ["http://localhost:47391@example.org/", "http://localhost:47391.example.org/", "http://localhost:4739/", "https://localhost:47391/", "http://127.0.0.1:47391/", "blob:http://localhost:47391/x"] {
            if let Ok(u) = u.parse::<url::Url>() {
                assert!(!super::is_app_page(&u, app), "{u}");
            }
        }
    }
}
