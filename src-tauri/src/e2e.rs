//! End-to-end test mode, active only when DK_E2E=<scenario.json> is set AND the binary was built
//! with the `e2e` cargo feature. Without the feature, `from_env` is a constant `None`, so none of
//! the code paths below can be reached in the shipped app.
//!
//! The scenario runs inside the app's own WKWebView (src/e2e/runner.ts); this module keeps its
//! progress across page loads (a login navigates away and back), writes the JSON result to
//! DK_E2E_OUT, takes window screenshots, applies test-only pod settings, and — for the local
//! TEST identity provider, whose self-signed certificate the webview does not trust — relays
//! the webview's IdP requests through reqwest with the test CA and answers the IdP's login
//! interaction (CSS JSON account API) like a user would. None of this exists outside E2E mode.
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug)]
pub struct IdpConfig {
    pub issuer: String,
    pub origin: String,
    pub ca_file: PathBuf,
    pub email: String,
    pub password: String,
}

#[derive(Clone)]
pub struct E2e {
    pub scenario_path: PathBuf,
    pub scenario: Value,
    pub out_path: PathBuf,
    pub shots_dir: PathBuf,
    pub idp: Option<IdpConfig>,
    pub progress: Arc<Mutex<Value>>,
    pub log: Arc<Mutex<Vec<String>>>,
    pub external_seen: Arc<std::sync::atomic::AtomicBool>,
    /// Debug + e2e builds only: load the window from this URL instead of the bundled frontend
    /// (screenshots of an older frontend build). Never available in release builds.
    pub frontend: Option<url::Url>,
}

impl E2e {
    /// Runs before any page script (mashlib's <solid-ui-provider> starts the login redirect
    /// handling as soon as it is defined, before the app's own E2E code loads). Relays requests to
    /// the test IdP through Rust, which trusts its test CA; the webview does not, and the CA must
    /// not be added to the keychain.
    pub fn early_script(&self) -> Option<String> {
        #[cfg(not(feature = "e2e"))]
        return None;
        #[cfg(feature = "e2e")]
        {
            let freeze = self.freeze_script();
            match (freeze, self.early_script_e2e()) {
                (None, x) => x,
                (Some(f), None) => Some(f),
                (Some(f), Some(x)) => Some(format!("{f}\n{x}")),
            }
        }
    }

    /// Scenario option "freezeBootMs": block the page's main thread that long, once, before any page
    /// script runs (as WebKit does while macOS asks about the Keychain). Tests the load watchdog.
    #[cfg(feature = "e2e")]
    fn freeze_script(&self) -> Option<String> {
        let ms = self.scenario.get("freezeBootMs")?.as_u64()?;
        Some(format!(
            r#"(function () {{
  if (location.protocol === 'data:' || sessionStorage.getItem('dk.e2e.frozen')) return;
  sessionStorage.setItem('dk.e2e.frozen', '1');
  var t = Date.now(); while (Date.now() - t < {ms}) {{}}
}})();"#
        ))
    }

    #[cfg(feature = "e2e")]
    fn early_script_e2e(&self) -> Option<String> {
        let idp = self.idp.as_ref()?;
        let origin = serde_json::to_string(&idp.origin).ok()?;
        Some(format!(r#"(function () {{
  var origin = {origin};
  var orig = window.fetch.bind(window);
  var b64 = function (buf) {{ var s = ''; var a = new Uint8Array(buf); for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }};
  var invoke = function (cmd, args) {{ return window.__TAURI_INTERNALS__.invoke(cmd, args); }};
  window.__dkE2eIdpOrigin = origin;
  window.fetch = async function (input, init) {{
    var req = new Request(input, init);
    if (new URL(req.url).origin !== origin) return orig(input, init);
    // "reloadDuringRestore" step: reload while the refresh-token request starts (it is never sent),
    // then delay the next one past solid-logic's 5 s restore limit.
    if (req.method === 'POST' && (await req.clone().text()).indexOf('grant_type=refresh_token') >= 0) {{
      if (sessionStorage.getItem('dk.e2e.abortRestore')) {{
        sessionStorage.removeItem('dk.e2e.abortRestore');
        invoke('e2e_log', {{ line: 'e2e: reloading during the session restore' }}).catch(function () {{}});
        location.reload();
        return new Promise(function () {{}});
      }}
      var slow = Number(sessionStorage.getItem('dk.e2e.slowRestore') || 0);
      if (slow) {{
        sessionStorage.removeItem('dk.e2e.slowRestore');
        invoke('e2e_log', {{ line: 'e2e: delaying the refresh-token request by ' + slow + ' ms' }}).catch(function () {{}});
        await new Promise(function (r) {{ setTimeout(r, slow); }});
      }}
    }}
    var headers = []; req.headers.forEach(function (v, k) {{ headers.push([k, v]); }});
    var body = req.method === 'GET' || req.method === 'HEAD' ? null : b64(await req.arrayBuffer());
    var r;
    try {{ r = await invoke('e2e_idp_fetch', {{ url: req.url, method: req.method, headers: headers, bodyBase64: body }}); }}
    catch (e) {{ invoke('e2e_log', {{ line: 'IdP fetch failed: ' + req.method + ' ' + req.url + ' ' + e }}).catch(function () {{}}); throw e; }}
    invoke('e2e_log', {{ line: 'IdP fetch: ' + req.method + ' ' + new URL(req.url).pathname + ' -> ' + r.status }}).catch(function () {{}});
    var bin = atob(r.bodyBase64); var bytes = new Uint8Array(bin.length); for (var j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
    var h = new Headers(); r.headers.forEach(function (kv) {{ try {{ h.append(kv[0], kv[1]); }} catch (e) {{}} }});
    // Same rule as responseFromPayload (src/core/fetchRouter.ts): these statuses may not have a body.
    var nullBody = [101, 103, 204, 205, 304].indexOf(r.status) >= 0;
    var status = r.status >= 200 && r.status <= 599 ? r.status : 502;
    var res = new Response(nullBody ? null : bytes, {{ status: status, statusText: r.statusText, headers: h }});
    Object.defineProperty(res, 'url', {{ value: r.url }});
    return res;
  }};
}})();"#))
    }

    pub fn from_env() -> Option<E2e> {
        #[cfg(not(feature = "e2e"))]
        {
            None
        }
        #[cfg(feature = "e2e")]
        {
            Self::from_env_enabled()
        }
    }

    #[cfg(feature = "e2e")]
    fn from_env_enabled() -> Option<E2e> {
        let path = PathBuf::from(std::env::var_os("DK_E2E")?);
        let text = std::fs::read_to_string(&path).map_err(|e| eprintln!("DK_E2E: {e}")).ok()?;
        let scenario: Value = serde_json::from_str(&text).map_err(|e| eprintln!("DK_E2E: {e}")).ok()?;
        let out_path = std::env::var_os("DK_E2E_OUT").map(PathBuf::from).unwrap_or_else(|| path.with_extension("result.json"));
        let shots_dir = std::env::var_os("DK_E2E_SHOTS").map(PathBuf::from).unwrap_or_else(|| out_path.parent().unwrap().to_path_buf());
        // Test IdP credentials come from a separate file (never inside the scenario or logs).
        let idp = std::env::var_os("DK_E2E_IDP").and_then(|p| {
            let v: Value = serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()?;
            let issuer = v["issuer"].as_str()?.to_string();
            let origin = url::Url::parse(&issuer).ok()?.origin().ascii_serialization();
            Some(IdpConfig {
                issuer,
                origin,
                ca_file: PathBuf::from(v["caFile"].as_str()?),
                email: v["email"].as_str()?.to_string(),
                password: v["password"].as_str()?.to_string(),
            })
        });
        Some(E2e { scenario_path: path, scenario, out_path, shots_dir, idp, progress: Arc::new(Mutex::new(json!({"step": 0, "results": []}))), log: Arc::new(Mutex::new(vec![])), external_seen: Arc::new(std::sync::atomic::AtomicBool::new(false)), frontend: frontend_override() })
    }

    /// Keep the test window rendering and its timers running while it is covered by other
    /// windows (WebKit otherwise stops painting occluded windows and throttles their timers, so
    /// screenshots come out blank and scenarios stall), and keep App Nap away from the process.
    #[cfg(target_os = "macos")]
    pub fn keep_rendering(&self, window: &crate::MainWindow) {
        use objc2::runtime::{AnyClass, AnyObject, Bool};
        use objc2::{msg_send, sel};
        let _ = window.with_webview(|wv| unsafe {
            let wk = wv.inner() as *mut AnyObject;
            if wk.is_null() {
                return;
            }
            let responds: Bool = msg_send![wk, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
            if responds.as_bool() {
                let _: () = msg_send![wk, _setWindowOcclusionDetectionEnabled: Bool::NO];
            }
        });
        unsafe {
            let (Some(pi_cls), Some(str_cls)) = (AnyClass::get(c"NSProcessInfo"), AnyClass::get(c"NSString")) else { return };
            let pi: *mut AnyObject = msg_send![pi_cls, processInfo];
            let reason: *mut AnyObject = msg_send![str_cls, stringWithUTF8String: c"Data Kitchen E2E run".as_ptr()];
            // NSActivityUserInitiatedAllowingIdleSystemSleep
            let opts: u64 = 0x00FF_FFFF & !(1u64 << 20);
            let token: *mut AnyObject = msg_send![pi, beginActivityWithOptions: opts, reason: reason];
            let _: *mut AnyObject = msg_send![token, retain]; // held for the life of the test process
        }
    }

    /// Test-only pod settings: owner = test WebID, trust only the test IdP, its CA, loopback.
    pub fn apply_pod_overrides(&self, s: &mut crate::pod::PodSettings) {
        if !cfg!(feature = "e2e") {
            return;
        }
        if let Ok(o) = std::env::var("DK_POD_OWNER") {
            s.owner_web_id = o;
        }
        if let Ok(i) = std::env::var("DK_POD_ISSUERS") {
            s.trusted_issuers = i.split(',').map(String::from).collect();
        }
        if let Some(ca) = std::env::var_os("DK_POD_EXTRA_CA") {
            s.extra_ca_file = Some(PathBuf::from(ca));
            s.allow_loopback = true;
        }
        if let Ok(p) = std::env::var("DK_POD_PORT") {
            if let Ok(p) = p.parse() {
                s.preferred_port = p;
            }
        }
        s.ssrf_allow_ipv4 = String::new();
    }

    /// Separate WKWebsiteDataStore per test data dir, so tests never see the real app's storage.
    pub fn data_store_id(&self) -> Option<[u8; 16]> {
        use sha2::Digest;
        let key = std::env::var("DK_DATA_DIR").ok()?;
        let h = sha2::Sha256::digest(key.as_bytes());
        let mut id = [0u8; 16];
        id.copy_from_slice(&h[..16]);
        id[6] = (id[6] & 0x0f) | 0x40; // UUID v4 shape
        id[8] = (id[8] & 0x3f) | 0x80;
        Some(id)
    }

    fn push_log(&self, s: String) {
        eprintln!("[e2e] {s}");
        self.log.lock().unwrap().push(s);
    }

    pub fn start_watchdog(&self, app: AppHandle) {
        let secs = self.scenario["timeoutSeconds"].as_u64().unwrap_or(180);
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(secs));
            let progress = me.progress.lock().unwrap().clone();
            let result = json!({"scenario": me.scenario["name"], "ok": false, "error": format!("timeout after {secs}s"), "progress": progress, "log": *me.log.lock().unwrap()});
            let _ = std::fs::write(&me.out_path, serde_json::to_string_pretty(&result).unwrap());
            app.exit(2);
        });
    }

    fn idp_client(&self, cookies: bool) -> Result<reqwest::Client, String> {
        let idp = self.idp.as_ref().ok_or("no test IdP configured")?;
        let pem = std::fs::read(&idp.ca_file).map_err(|e| format!("read test CA: {e}"))?;
        let cert = reqwest::Certificate::from_pem(&pem).map_err(|e| e.to_string())?;
        reqwest::Client::builder()
            .add_root_certificate(cert)
            .redirect(reqwest::redirect::Policy::none())
            .cookie_store(cookies)
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())
    }

    /// A top-level navigation to the test IdP (the authorize URL): answer the login
    /// interaction from Rust and send the webview to the redirect (callback) URL.
    pub fn intercept_navigation(&self, app: &AppHandle, url: &url::Url) -> bool {
        if !cfg!(feature = "e2e") {
            return false;
        }
        let Some(idp) = &self.idp else { return false };
        if url.origin().ascii_serialization() != idp.origin {
            return false;
        }
        let me = self.clone();
        let app = app.clone();
        let start = url.to_string();
        self.push_log(format!("intercepted navigation to the test IdP: {}", url.path()));
        tauri::async_runtime::spawn(async move {
            match me.drive_login(&start).await {
                Ok(cb) => {
                    me.push_log("login interaction done, returning to the app".into());
                    if let Some(w) = crate::main_window(&app) {
                        let _ = w.navigate(cb.parse().unwrap());
                    }
                }
                Err(e) => {
                    me.push_log(format!("login interaction failed: {e}"));
                    if let Some(w) = crate::main_window(&app) {
                        let _ = w.eval(&format!("window.__dkE2eLoginError = {}", serde_json::to_string(&e).unwrap()));
                    }
                }
            }
        });
        true
    }

    /// A login at a REAL identity provider (smoke test): screenshot its login page after it has
    /// loaded, record the URL host, and end the run. Nothing is typed into the page.
    pub fn external_page(&self, app: &AppHandle, url: &url::Url) {
        if !cfg!(feature = "e2e") {
            return;
        }
        if self.external_seen.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        let app = app.clone();
        let host = url.host_str().unwrap_or_default().to_string();
        self.push_log(format!("navigated to the external identity provider {host} (login page; nothing typed)"));
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(8));
            let mut shot = Value::Null;
            if let Some(w) = crate::main_window(&app) {
                if let Ok(n) = window_number(&w) {
                    let path = me.shots_dir.join("13-real-idp-login-page.png");
                    let _ = std::fs::create_dir_all(&me.shots_dir);
                    let ok = std::process::Command::new("/usr/sbin/screencapture").arg(format!("-l{n}")).arg("-o").arg("-x").arg(&path).status().map(|s| s.success()).unwrap_or(false);
                    if ok { shot = json!(path.display().to_string()); }
                }
            }
            let mut progress = me.progress.lock().unwrap().clone();
            let results = progress["results"].as_array().cloned().unwrap_or_default();
            let all_ok = results.iter().all(|r| r["ok"].as_bool().unwrap_or(false) || r["optional"].as_bool().unwrap_or(false));
            progress["externalLoginHost"] = json!(host);
            let result = json!({"scenario": me.scenario["name"], "ok": all_ok && shot != Value::Null, "results": results, "externalLoginHost": host, "screenshot": shot, "log": *me.log.lock().unwrap(), "total": me.scenario["steps"].as_array().map(|a| a.len()).unwrap_or(0), "passed": results.iter().filter(|r| r["ok"].as_bool().unwrap_or(false)).count()});
            let _ = std::fs::write(&me.out_path, serde_json::to_string_pretty(&result).unwrap());
            app.exit(0);
        });
    }

    async fn drive_login(&self, authorize_url: &str) -> Result<String, String> {
        let idp = self.idp.as_ref().unwrap();
        let c = self.idp_client(true)?;
        let base = idp.issuer.trim_end_matches('/').to_string() + "/";
        let j = |r: reqwest::Response| async move {
            let st = r.status();
            let t = r.text().await.map_err(|e| e.to_string())?;
            if st.as_u16() >= 400 {
                return Err(format!("HTTP {st}: {}", t.chars().take(300).collect::<String>()));
            }
            serde_json::from_str::<Value>(&t).map_err(|e| e.to_string())
        };
        let idx = j(c.get(format!("{base}.account/")).header("accept", "application/json").send().await.map_err(|e| e.to_string())?).await?;
        let login_url = idx["controls"]["password"]["login"].as_str().ok_or("no password login control")?.to_string();
        let res = j(c.post(&login_url).header("accept", "application/json").json(&json!({"email": idp.email, "password": idp.password})).send().await.map_err(|e| e.to_string())?).await?;
        let token = res["authorization"].as_str().ok_or("no account token")?.to_string();
        let ctl = j(c.get(format!("{base}.account/")).header("accept", "application/json").header("authorization", format!("CSS-Account-Token {token}")).send().await.map_err(|e| e.to_string())?).await?;
        let webid_url = ctl["controls"]["account"]["webId"].as_str().ok_or("no webId control")?.to_string();
        let ids = j(c.get(&webid_url).header("accept", "application/json").header("authorization", format!("CSS-Account-Token {token}")).send().await.map_err(|e| e.to_string())?).await?;
        let web_id = ids["webIdLinks"].as_object().and_then(|m| m.keys().next().cloned()).ok_or("test account has no WebID")?;

        let app_origin = std::env::var("DK_E2E_APP_ORIGIN").unwrap_or_else(|_| "http://localhost".into());
        let mut url = authorize_url.to_string();
        for _ in 0..20 {
            if url.starts_with(&app_origin) {
                return Ok(url);
            }
            let r = c.get(&url).header("accept", "text/html").send().await.map_err(|e| e.to_string())?;
            if r.status().is_redirection() {
                let loc = r.headers().get("location").and_then(|v| v.to_str().ok()).ok_or("redirect without location")?;
                url = url::Url::parse(&url).unwrap().join(loc).map_err(|e| e.to_string())?.to_string();
                continue;
            }
            let ctl = j(c.get(format!("{base}.account/")).header("accept", "application/json").send().await.map_err(|e| e.to_string())?).await?;
            let oidc = &ctl["controls"]["oidc"];
            let prompt_url = oidc["prompt"].as_str().ok_or_else(|| format!("no OIDC interaction at {url}"))?;
            let prompt = j(c.get(prompt_url).header("accept", "application/json").send().await.map_err(|e| e.to_string())?).await?;
            let p = prompt["prompt"].as_str().unwrap_or("");
            self.push_log(format!("IdP prompt: {p}"));
            let next = if p == "account" || p == "login" {
                c.post(oidc["webId"].as_str().ok_or("no webId pick control")?).header("accept", "application/json").json(&json!({"webId": web_id, "remember": false}))
            } else if p == "consent" {
                c.post(oidc["consent"].as_str().ok_or("no consent control")?).header("accept", "application/json").json(&json!({"remember": true}))
            } else {
                return Err(format!("unexpected prompt {prompt}"));
            };
            let body = j(next.send().await.map_err(|e| e.to_string())?).await?;
            let loc = body["location"].as_str().ok_or("prompt answer without location")?;
            url = url::Url::parse(&url).unwrap().join(loc).map_err(|e| e.to_string())?.to_string();
        }
        Err("no redirect back to the app after 20 steps".into())
    }
}

fn e2e(ctx: &crate::AppCtx) -> Result<Arc<E2e>, String> {
    ctx.e2e.clone().ok_or_else(|| "not in E2E mode".to_string())
}

#[tauri::command]
pub fn e2e_state(app: AppHandle, ctx: tauri::State<'_, crate::AppCtx>) -> Value {
    // The runner's first call: counts as a booted page for the load guard (older frontend builds
    // used for before/after screenshots do not call app_ready).
    if let Some(g) = app.try_state::<std::sync::Arc<crate::loadguard::LoadGuard>>() {
        g.mark_ready();
    }
    match &ctx.e2e {
        None => Value::Null,
        Some(e) => json!({
            "scenario": e.scenario,
            "progress": *e.progress.lock().unwrap(),
            "idp": e.idp.as_ref().map(|i| json!({"issuer": i.issuer})),
            "loadNotices": app.try_state::<std::sync::Arc<crate::loadguard::LoadGuard>>().map(|g| g.notices.load(std::sync::atomic::Ordering::SeqCst)),
        }),
    }
}

#[tauri::command]
pub fn e2e_save(ctx: tauri::State<'_, crate::AppCtx>, progress: Value) -> Result<(), String> {
    *e2e(&ctx)?.progress.lock().unwrap() = progress;
    Ok(())
}

/// Hides the window for `ms`, shows it again and returns how often the load guard's keychain
/// notice has been shown (a hidden window must not cause a false alarm).
#[tauri::command]
pub async fn e2e_hide_window(app: AppHandle, ctx: tauri::State<'_, crate::AppCtx>, ms: u64) -> Result<u32, String> {
    e2e(&ctx)?;
    let w = crate::main_window(&app).ok_or("no main window")?;
    w.hide().map_err(|e| e.to_string())?;
    tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
    w.show().map_err(|e| e.to_string())?;
    tokio::time::sleep(std::time::Duration::from_millis(2000)).await;
    let g = app.try_state::<std::sync::Arc<crate::loadguard::LoadGuard>>().ok_or("no load guard")?;
    Ok(g.notices.load(std::sync::atomic::Ordering::SeqCst))
}

#[tauri::command]
pub fn e2e_log(ctx: tauri::State<'_, crate::AppCtx>, line: String) -> Result<(), String> {
    e2e(&ctx)?.push_log(line);
    Ok(())
}

#[tauri::command]
pub fn e2e_finish(app: AppHandle, ctx: tauri::State<'_, crate::AppCtx>, result: Value) -> Result<(), String> {
    let e = e2e(&ctx)?;
    let mut result = result;
    result["log"] = json!(*e.log.lock().unwrap());
    result["pod"] = serde_json::to_value(ctx.pod.status()).unwrap_or(Value::Null);
    std::fs::write(&e.out_path, serde_json::to_string_pretty(&result).unwrap()).map_err(|e| e.to_string())?;
    let ok = result["ok"].as_bool().unwrap_or(false);
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        app2.exit(if ok { 0 } else { 1 });
    });
    Ok(())
}

/// Type a test account's credentials into the form on screen, as a user would. The page only gets
/// them in its password field; they are not in the scenario, the results or the log.
/// `who`: "test" or "other" (the two accounts of backend/start-test-idp.sh). `email` may be "".
#[tauri::command]
pub fn e2e_fill_account(window: crate::MainWindow, ctx: tauri::State<'_, crate::AppCtx>, who: String, email: String, password: String) -> Result<(), String> {
    let _ = e2e(&ctx)?;
    if !cfg!(feature = "e2e") {
        return Err("not in E2E mode".into());
    }
    let dir = PathBuf::from(std::env::var_os("DK_E2E_IDP").ok_or("no test IdP")?);
    let file = dir.with_file_name("idp").join("test-account.json");
    let all: Value = serde_json::from_str(&std::fs::read_to_string(file).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let a = if who == "other" { &all["other"] } else { &all };
    let fields = json!([[email, a["email"]], [password, a["password"]]]);
    window
        .eval(&format!("for (const [sel, v] of {fields}) {{ const el = sel && document.querySelector(sel); if (el) {{ el.value = v; el.dispatchEvent(new Event('input', {{ bubbles: true }})) }} }}"))
        .map_err(|e| e.to_string())
}

/// Show `html` in a web tab as if it had come from `url`: an https page without a certificate.
#[tauri::command]
pub async fn e2e_web_simulate(app: AppHandle, ctx: tauri::State<'_, crate::AppCtx>, id: String, url: String, html: String) -> Result<(), String> {
    let _ = e2e(&ctx)?;
    #[cfg(all(feature = "e2e", any(target_os = "macos", target_os = "linux")))]
    return tauri::async_runtime::spawn_blocking(move || crate::web::simulate(&app, &id, &url, &html)).await.map_err(|e| e.to_string())?;
    #[cfg(not(all(feature = "e2e", any(target_os = "macos", target_os = "linux"))))]
    {
        let _ = (app, id, url, html);
        Err("only in E2E builds".into())
    }
}

#[derive(Serialize)]
pub struct Shot {
    path: String,
}

#[tauri::command]
pub fn e2e_screenshot(window: crate::MainWindow, ctx: tauri::State<'_, crate::AppCtx>, name: String) -> Result<Shot, String> {
    let e = e2e(&ctx)?;
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("bad screenshot name".into());
    }
    std::fs::create_dir_all(&e.shots_dir).map_err(|e| e.to_string())?;
    let path = e.shots_dir.join(format!("{name}.png"));
    #[cfg(target_os = "linux")]
    {
        // The whole (virtual) screen, as it is shown: ImageMagick.
        let _ = &window;
        let st = std::process::Command::new("import").args(["-window", "root"]).arg(&path).status().map_err(|e| e.to_string())?;
        return if st.success() { Ok(Shot { path: path.display().to_string() }) } else { Err(format!("import failed ({st})")) };
    }
    #[cfg(not(target_os = "linux"))]
    {
    let num = window_number(&window)?;
    let st = std::process::Command::new("/usr/sbin/screencapture")
        .arg(format!("-l{num}"))
        .arg("-o")
        .arg("-x")
        .arg(&path)
        .status()
        .map_err(|e| e.to_string())?;
    if !st.success() || !path.exists() {
        return Err(format!("screencapture failed ({st})"));
    }
    Ok(Shot { path: path.display().to_string() })
    }
}

#[cfg(target_os = "macos")]
fn window_number(window: &crate::MainWindow) -> Result<isize, String> {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let ptr = window.ns_window().map_err(|e| e.to_string())? as *mut AnyObject;
    if ptr.is_null() {
        return Err("no NSWindow".into());
    }
    let n: isize = unsafe { msg_send![&*ptr, windowNumber] };
    Ok(n)
}

#[cfg(not(target_os = "macos"))]
fn window_number(_w: &crate::MainWindow) -> Result<isize, String> {
    Err("screenshots are macOS only".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdpResponse {
    url: String,
    status: u16,
    status_text: String,
    headers: Vec<(String, String)>,
    body_base64: String,
}

/// Relay a webview request to the TEST IdP (only its origin) with the test CA trusted.
#[tauri::command]
pub async fn e2e_idp_fetch(
    ctx: tauri::State<'_, crate::AppCtx>,
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body_base64: Option<String>,
) -> Result<IdpResponse, String> {
    let e = e2e(&ctx)?;
    let idp = e.idp.as_ref().ok_or("no test IdP")?;
    let u = url::Url::parse(&url).map_err(|e| e.to_string())?;
    if u.origin().ascii_serialization() != idp.origin {
        return Err("only the test IdP can be reached this way".into());
    }
    let c = e.idp_client(false)?;
    let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let mut rb = c.request(m, u);
    for (k, v) in headers {
        rb = rb.header(k, v);
    }
    if let Some(b) = body_base64 {
        rb = rb.body(base64::engine::general_purpose::STANDARD.decode(b).map_err(|e| e.to_string())?);
    }
    let r = rb.send().await.map_err(|e| e.to_string())?;
    let status = r.status();
    let final_url = r.url().to_string();
    let headers = r.headers().iter().filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_string()))).collect();
    let body = r.bytes().await.map_err(|e| e.to_string())?;
    Ok(IdpResponse { url: final_url, status: status.as_u16(), status_text: status.canonical_reason().unwrap_or("").into(), headers, body_base64: base64::engine::general_purpose::STANDARD.encode(body) })
}

#[cfg(all(feature = "e2e", debug_assertions))]
fn frontend_override() -> Option<url::Url> {
    let u = url::Url::parse(&std::env::var("DK_E2E_FRONTEND").ok()?).ok()?;
    // Loopback http only: this is for serving an older local frontend build to the test window.
    (u.scheme() == "http" && matches!(u.host_str(), Some("localhost") | Some("127.0.0.1"))).then_some(u)
}

#[cfg(all(feature = "e2e", not(debug_assertions)))]
fn frontend_override() -> Option<url::Url> {
    None
}

#[cfg(test)]
mod tests {
    #[cfg(feature = "e2e")]
    #[test]
    fn early_relay_builds_bodyless_responses_like_the_app() {
        use super::{E2e, IdpConfig};
        use serde_json::Value;
        let e = E2e { scenario_path: Default::default(), scenario: Value::Null, out_path: Default::default(), shots_dir: Default::default(),
            idp: Some(IdpConfig { issuer: "https://localhost:1/".into(), origin: "https://localhost:1".into(), ca_file: Default::default(), email: String::new(), password: String::new() }),
            progress: Default::default(), log: Default::default(), external_seen: Default::default(), frontend: None };
        let js = e.early_script().unwrap();
        // Same list as responseFromPayload in src/core/fetchRouter.ts (205 = successful PATCH).
        assert!(js.contains("[101, 103, 204, 205, 304]"));
        assert!(js.contains("\"https://localhost:1\""));
    }

    #[test]
    fn e2e_mode_needs_the_feature() {
        // Even with DK_E2E pointing at a valid scenario, a build without the `e2e` feature never
        // enters test mode (and so never honours DK_E2E_FRONTEND or the IdP relay).
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("s.json");
        std::fs::write(&f, r#"{"name":"x","steps":[]}"#).unwrap();
        std::env::set_var("DK_E2E", &f);
        std::env::set_var("DK_E2E_FRONTEND", "http://localhost:1/");
        let e = super::E2e::from_env();
        if cfg!(feature = "e2e") {
            let e = e.expect("e2e build reads DK_E2E");
            assert_eq!(e.frontend.is_some(), cfg!(debug_assertions), "frontend override only in debug e2e builds");
        } else {
            assert!(e.is_none(), "release/no-feature build must ignore DK_E2E");
        }
        std::env::remove_var("DK_E2E");
        std::env::remove_var("DK_E2E_FRONTEND");
    }
}
