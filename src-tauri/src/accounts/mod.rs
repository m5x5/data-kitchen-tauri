//! Remembered logins ("stay logged in"): several WebIDs at once, without a browser redirect.
//!
//! - `css.rs`   creates and revokes a client credential at a Community Solid Server, using the
//!              account password once. The password is not kept, logged or handed back.
//! - `vault.rs` keeps the credential in the macOS Keychain.
//! - `dpop.rs`  signs DPoP proofs. Access tokens and keys exist only in this process's memory.
//! - here       the manager: silent login, token renewal, and `fetch`, which sends a login only
//!              to the account's own pods and never across a redirect that leaves them.
//!
//! The page never sees a token, key, secret or password-derived value.
pub mod css;
pub mod dpop;
pub mod vault;
#[cfg(test)]
mod tests;

use crate::proxy::ProxyResponse;
use base64::Engine;
use css::{AccountSession, Issuer};
use dpop::DpopKey;
use reqwest::{Client, Method, StatusCode};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager as _};
use url::Url;
use vault::{Entry, Record, Vault};

const MAX_BODY: usize = 64 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const FLOW_TTL: Duration = Duration::from_secs(300);
/// A 401 only triggers a new token if the current one is older than this, so a resource the
/// account simply may not read does not cause a token request each time.
const MIN_TOKEN_AGE: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Ready,
    Connecting,
    SignedOut,
    Rejected,
    Unreachable,
    Locked,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub web_id: String,
    pub issuer: String,
    pub email: String,
    pub pods: Vec<String>,
    pub created_at: u64,
    pub status: Status,
    pub message: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Remembered {
    Remembered { account: View },
    ChooseWebId { flow: String, web_ids: Vec<String> },
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Forgotten {
    pub status: &'static str,
    pub revoked: bool,
    pub message: Option<String>,
}

#[derive(Serialize)]
pub struct Probe {
    pub supported: bool,
    pub reason: Option<String>,
}

/// Why no token was issued.
#[derive(Debug, PartialEq)]
pub enum TokenError {
    /// The provider no longer accepts the credential.
    Rejected(String),
    Unavailable(String),
}

impl TokenError {
    fn text(self) -> String {
        match self {
            TokenError::Rejected(m) | TokenError::Unavailable(m) => m,
        }
    }
}

struct Token {
    value: String,
    issued: Instant,
    expires: Instant,
}

struct State {
    status: Status,
    message: Option<String>,
}

pub struct Login {
    record: Mutex<Record>,
    locked: bool,
    key: DpopKey,
    token: tokio::sync::Mutex<Option<Token>>,
    /// Last DPoP nonce per origin (token endpoint and pods hand out their own).
    nonces: Mutex<HashMap<String, String>>,
    state: Mutex<State>,
}

pub struct Request {
    pub url: String,
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
}

struct Flow {
    session: AccountSession,
    email: String,
    web_ids: Vec<String>,
    started: Instant,
}

pub struct Manager {
    vault: Box<dyn Vault>,
    http: Client,
    logins: Mutex<Vec<Arc<Login>>>,
    flows: Mutex<HashMap<String, Flow>>,
    loaded: tokio::sync::Mutex<bool>,
    /// Tests only: providers on http://127.0.0.1.
    loopback_http: bool,
}

fn guard<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn account_id(web_id: &str, issuer: &str) -> String {
    use sha2::Digest;
    let h = sha2::Sha256::digest(format!("{web_id} {issuer}").as_bytes());
    h[..8].iter().map(|b| format!("{b:02x}")).collect()
}

/// A pod prefix a login may be sent to: https (or this Mac), no credentials, ends in "/".
pub fn pod_prefix(raw: &str) -> Result<Url, String> {
    let mut u = Url::parse(raw.trim()).map_err(|_| format!("{raw:?} is not a pod address"))?;
    if u.scheme() != "https" && !(u.scheme() == "http" && css::is_loopback(&u)) {
        return Err("A login is only sent over https.".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("A pod address must not contain credentials.".into());
    }
    u.set_query(None);
    u.set_fragment(None);
    if !u.path().ends_with('/') {
        let p = format!("{}/", u.path());
        u.set_path(&p);
    }
    Ok(u)
}

/// Is `u` one of the pods or inside one? Compares parsed origins and normalised paths.
pub fn in_pods(u: &Url, pods: &[String]) -> bool {
    if !u.username().is_empty() || u.password().is_some() {
        return false;
    }
    pods.iter().filter_map(|p| pod_prefix(p).ok()).any(|p| {
        p.origin() == u.origin() && (u.path().starts_with(p.path()) || format!("{}/", u.path()) == p.path())
    })
}

/// Headers the page may not set on a request that carries a login.
fn header_allowed(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    !(n.starts_with("proxy-")
        || n.starts_with("sec-")
        || matches!(n.as_str(), "authorization" | "dpop" | "cookie" | "host" | "origin" | "referer" | "connection" | "content-length" | "transfer-encoding" | "te" | "upgrade" | "trailer" | "expect" | "accept-encoding"))
}

/// The WebID claim of a JWT access token (unverified: only compared with what we expect).
fn token_web_id(token: &str) -> Option<String> {
    let payload = token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice::<serde_json::Value>(&bytes).ok()?["webid"].as_str().map(String::from)
}

impl Login {
    fn new(record: Record, status: Status, message: Option<String>, locked: bool) -> Result<Arc<Self>, String> {
        Ok(Arc::new(Login {
            record: Mutex::new(record),
            locked,
            key: DpopKey::generate()?,
            token: tokio::sync::Mutex::new(None),
            nonces: Mutex::new(HashMap::new()),
            state: Mutex::new(State { status, message }),
        }))
    }

    fn record(&self) -> Record {
        guard(&self.record).clone()
    }

    pub fn id(&self) -> String {
        let r = guard(&self.record);
        account_id(&r.web_id, &r.issuer)
    }

    pub fn status(&self) -> Status {
        guard(&self.state).status
    }

    fn set(&self, status: Status, message: Option<String>) {
        *guard(&self.state) = State { status, message };
    }

    pub fn view(&self) -> View {
        let r = self.record();
        let s = guard(&self.state);
        View {
            id: account_id(&r.web_id, &r.issuer),
            pods: r.pods.iter().chain(&r.added_pods).cloned().collect(),
            web_id: r.web_id,
            issuer: r.issuer,
            email: r.email,
            created_at: r.created_at,
            status: s.status,
            message: s.message.clone(),
        }
    }

    fn nonce(&self, u: &Url) -> Option<String> {
        guard(&self.nonces).get(&u.origin().ascii_serialization()).cloned()
    }

    /// Remember a nonce the server handed out. True if it differs from the one just used.
    fn learn_nonce(&self, u: &Url, res: &reqwest::Response, used: Option<&str>) -> bool {
        match res.headers().get("dpop-nonce").and_then(|v| v.to_str().ok()) {
            Some(n) => {
                guard(&self.nonces).insert(u.origin().ascii_serialization(), n.to_string());
                used != Some(n)
            }
            None => false,
        }
    }

    async fn request_token(&self, http: &Client) -> Result<Token, TokenError> {
        let r = self.record();
        let un = TokenError::Unavailable;
        let endpoint = Url::parse(&r.token_endpoint).map_err(|_| un("bad token address".into()))?;
        let host = endpoint.host_str().unwrap_or("?").to_string();
        let enc = |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
        let basic = base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", enc(&r.client_id), enc(&r.secret)));
        for attempt in 0..2 {
            let nonce = self.nonce(&endpoint);
            let proof = self.key.proof("POST", &endpoint, None, nonce.as_deref()).map_err(un)?;
            let res = http
                .post(endpoint.clone())
                .header("authorization", format!("Basic {basic}"))
                .header("dpop", proof)
                .header("accept", "application/json")
                .form(&[("grant_type", "client_credentials"), ("scope", "webid")])
                .timeout(Duration::from_secs(20))
                .send()
                .await
                .map_err(|e| un(format!("{host} cannot be reached: {}", e.without_url())))?;
            let st = res.status();
            let new_nonce = self.learn_nonce(&endpoint, &res, nonce.as_deref());
            let v: serde_json::Value = res.json().await.unwrap_or_default();
            if st.is_success() {
                let value = v["access_token"].as_str().ok_or_else(|| un(format!("{host} issued no token")))?.to_string();
                if token_web_id(&value).is_some_and(|w| w != r.web_id) {
                    return Err(TokenError::Rejected(format!("{host} issued a token for another WebID; not used.")));
                }
                let secs = v["expires_in"].as_u64().unwrap_or(300);
                let issued = Instant::now();
                return Ok(Token { value, issued, expires: issued + Duration::from_secs(secs.saturating_sub(30)) });
            }
            let code = v["error"].as_str().unwrap_or("");
            if attempt == 0 && new_nonce && matches!(st.as_u16(), 400 | 401) && !matches!(code, "invalid_client" | "invalid_grant") {
                continue;
            }
            return Err(if matches!(code, "invalid_client" | "invalid_grant" | "unauthorized_client") {
                TokenError::Rejected(format!("{host} no longer accepts this login. It was probably revoked there."))
            } else {
                un(format!("{host} issued no token (HTTP {st})"))
            });
        }
        Err(un(format!("{host} keeps asking for a new nonce")))
    }

    /// A valid access token. Concurrent callers wait for one renewal instead of each starting one.
    /// `stale`: the token a server just refused; it is replaced unless somebody already did.
    async fn access_token(&self, http: &Client, stale: Option<&str>) -> Result<String, TokenError> {
        let mut slot = self.token.lock().await;
        if let Some(t) = slot.as_ref() {
            let refused = stale == Some(t.value.as_str()) && t.issued.elapsed() >= MIN_TOKEN_AGE;
            if Instant::now() < t.expires && !refused {
                return Ok(t.value.clone());
            }
        }
        *slot = None;
        let t = self.request_token(http).await?;
        let value = t.value.clone();
        *slot = Some(t);
        Ok(value)
    }

    /// Silent login. Returns the resulting status.
    pub async fn connect(&self, http: &Client) -> Status {
        if self.locked {
            return Status::Locked;
        }
        self.set(Status::Connecting, None);
        *self.token.lock().await = None;
        match self.access_token(http, None).await {
            Ok(_) => self.set(Status::Ready, None),
            Err(TokenError::Rejected(m)) => self.set(Status::Rejected, Some(m)),
            Err(TokenError::Unavailable(m)) => self.set(Status::Unreachable, Some(m)),
        }
        self.status()
    }
}

impl Manager {
    pub fn new(vault: Box<dyn Vault>, http: Client, loopback_http: bool) -> Self {
        Manager { vault, http, logins: Mutex::default(), flows: Mutex::default(), loaded: Default::default(), loopback_http }
    }

    pub fn list(&self) -> Vec<View> {
        guard(&self.logins).iter().map(|l| l.view()).collect()
    }

    fn login(&self, id: &str) -> Result<Arc<Login>, String> {
        guard(&self.logins).iter().find(|l| l.id() == id).cloned().ok_or_else(|| "This login is not remembered any more.".into())
    }

    /// Read the Keychain (once per process) and log every remembered account in.
    pub async fn start(&self) -> Result<(), String> {
        let mut loaded = self.loaded.lock().await;
        if !*loaded {
            // May block on a Keychain prompt: keep the async workers free.
            let entries = tokio::task::block_in_place(|| self.vault.load())?;
            let mut list = vec![];
            for e in entries {
                list.push(match e {
                    Entry::Open(r) => Login::new(r, Status::Connecting, None, false)?,
                    Entry::Locked { web_id, issuer } => {
                        let r = Record { client_id: String::new(), secret: String::new(), web_id, issuer, token_endpoint: String::new(), resource: String::new(), email: String::new(), pods: vec![], added_pods: vec![], created_at: 0 };
                        Login::new(r, Status::Locked, Some("macOS did not allow access to the Keychain entry. Restart the app and choose “Always Allow”.".into()), true)?
                    }
                });
            }
            list.sort_by_key(|l| guard(&l.record).created_at);
            *guard(&self.logins) = list;
            *loaded = true;
        }
        drop(loaded);
        // A page reload calls this again: accounts that are logged in or logged out stay so.
        let todo: Vec<_> = guard(&self.logins).iter().filter(|l| matches!(l.status(), Status::Connecting | Status::Unreachable)).cloned().collect();
        let mut jobs = tokio::task::JoinSet::new();
        for l in todo {
            let http = self.http.clone();
            jobs.spawn(async move { l.connect(&http).await });
        }
        while jobs.join_next().await.is_some() {}
        Ok(())
    }

    pub async fn probe(&self, issuer: &str) -> Probe {
        let r = match Issuer::parse(issuer, self.loopback_http) {
            Ok(i) => i.probe(&self.http).await,
            Err(e) => Err(e),
        };
        Probe { supported: r.is_ok(), reason: r.err() }
    }

    pub async fn remember(&self, issuer: &str, email: &str, password: &str, web_id: Option<&str>) -> Result<Remembered, String> {
        let issuer = Issuer::parse(issuer, self.loopback_http)?;
        let session = issuer.sign_in(&self.http, email, password).await?;
        let mut web_ids = match session.web_ids(&self.http).await {
            Ok(w) => w,
            Err(e) => {
                session.end(&self.http).await;
                return Err(e);
            }
        };
        web_ids.sort();
        let chosen = match (web_id, web_ids.as_slice()) {
            (_, []) => Err("No WebID is linked to this account.".to_string()),
            (Some(w), l) if l.iter().any(|x| x == w) => Ok(Some(w.to_string())),
            (Some(w), _) => Err(format!("This account is not the one of {w}.")),
            (None, [one]) => Ok(Some(one.clone())),
            (None, _) => Ok(None),
        };
        match chosen {
            Err(e) => {
                session.end(&self.http).await;
                Err(e)
            }
            Ok(Some(w)) => self.create(session, email.to_string(), w).await,
            Ok(None) => {
                let flow = dpop::random_id(&ring::rand::SystemRandom::new())?;
                let mut flows = guard(&self.flows);
                flows.retain(|_, f| f.started.elapsed() < FLOW_TTL);
                flows.insert(flow.clone(), Flow { session, email: email.into(), web_ids: web_ids.clone(), started: Instant::now() });
                Ok(Remembered::ChooseWebId { flow, web_ids })
            }
        }
    }

    /// Second step for accounts with several WebIDs; the password is not needed again.
    pub async fn remember_pick(&self, flow: &str, web_id: &str) -> Result<Remembered, String> {
        let f = guard(&self.flows).remove(flow).filter(|f| f.started.elapsed() < FLOW_TTL).ok_or("This took too long. Enter the password again.")?;
        if !f.web_ids.iter().any(|w| w == web_id) {
            f.session.end(&self.http).await;
            return Err("This WebID is not linked to the account.".into());
        }
        self.create(f.session, f.email, web_id.to_string()).await
    }

    async fn create(&self, session: AccountSession, email: String, web_id: String) -> Result<Remembered, String> {
        let r = self.create_in(&session, email, web_id).await;
        session.end(&self.http).await;
        r.map(|account| Remembered::Remembered { account })
    }

    async fn create_in(&self, session: &AccountSession, email: String, web_id: String) -> Result<View, String> {
        let issuer = session.issuer.url.to_string();
        let token_endpoint = session.issuer.token_endpoint(&self.http).await?;
        let mut pods = session.pods(&self.http).await.unwrap_or_default();
        if let Some(p) = self.storage_of(&web_id).await {
            pods.push(p);
        }
        let mut pods: Vec<String> = pods.iter().filter_map(|p| pod_prefix(p).ok()).map(String::from).collect();
        pods.sort();
        pods.dedup();
        let made = session.create_credential(&self.http, "Data Kitchen (Mac)", &web_id).await?;
        let record = Record {
            client_id: made.client_id,
            secret: made.secret,
            web_id: web_id.clone(),
            issuer: issuer.clone(),
            token_endpoint: token_endpoint.into(),
            resource: made.resource.to_string(),
            email,
            pods,
            added_pods: vec![],
            created_at: now(),
        };
        // From here on a failure must not leave a working credential behind at the provider.
        let stored = async {
            let login = Login::new(record.clone(), Status::Connecting, None, false)?;
            login.access_token(&self.http, None).await.map_err(TokenError::text)?;
            tokio::task::block_in_place(|| self.vault.put(&record))?;
            login.set(Status::Ready, None);
            Ok::<_, String>(login)
        }
        .await;
        let login = match stored {
            Ok(l) => l,
            Err(e) => {
                return Err(match session.revoke(&self.http, made.resource.as_str()).await {
                    Ok(()) => e,
                    Err(r) => format!("{e} The app login “Data Kitchen (Mac)” could not be removed from the provider either ({r}); delete it on the provider's account page."),
                });
            }
        };
        let id = login.id();
        let old = {
            let mut logins = guard(&self.logins);
            let old = logins.iter().position(|l| l.id() == id).map(|i| logins.remove(i));
            logins.push(login.clone());
            old
        };
        // Remembered twice: the new credential replaced the Keychain entry, so revoke the old one.
        if let Some(old) = old.map(|o| o.record()).filter(|o| !o.resource.is_empty() && o.resource != record.resource) {
            if let Err(e) = session.revoke(&self.http, &old.resource).await {
                login.set(Status::Ready, Some(format!("The previous app login could not be revoked: {e}")));
            }
        }
        Ok(login.view())
    }

    /// The pod a WebID lives in: walk up from the profile to the container the server marks as a
    /// storage (Solid Protocol: `Link: <pim:Storage>; rel="type"`). Read without a login.
    async fn storage_of(&self, web_id: &str) -> Option<String> {
        let mut u = Url::parse(web_id).ok()?;
        u.set_fragment(None);
        u.set_query(None);
        for _ in 0..12 {
            let up = if u.path().ends_with('/') { ".." } else { "." };
            let parent = u.join(up).ok()?;
            if parent == u {
                return None;
            }
            u = parent;
            if pod_prefix(u.as_str()).is_err() {
                return None;
            }
            let res = self.http.head(u.clone()).timeout(Duration::from_secs(10)).send().await.ok()?;
            let is_storage = res.headers().get_all("link").iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).any(|l| l.contains("<http://www.w3.org/ns/pim/space#Storage>") && l.contains("type"));
            if is_storage {
                return Some(u.into());
            }
        }
        None
    }

    pub async fn sign_in(&self, id: &str) -> Result<(), String> {
        let l = self.login(id)?;
        l.connect(&self.http).await;
        Ok(())
    }

    /// Log out until the user logs in again or the app restarts. The Keychain entry stays.
    pub async fn sign_out(&self, id: &str) -> Result<(), String> {
        let l = self.login(id)?;
        l.set(Status::SignedOut, None);
        *l.token.lock().await = None;
        Ok(())
    }

    /// Revoke the credential at the provider, check that it is dead, then delete the Keychain
    /// entry. If revoking fails nothing is deleted, unless the user chose `local_only`.
    pub async fn forget(&self, id: &str, password: Option<&str>, local_only: bool) -> Result<Forgotten, String> {
        let l = self.login(id)?;
        let r = l.record();
        let failed = |m: String| Ok(Forgotten { status: "revokeFailed", revoked: false, message: Some(m) });
        let mut message = None;
        let mut revoked = false;
        if local_only {
            message = Some(format!("Removed from this Mac only. The app login “Data Kitchen (Mac)” still works at {} until you delete it on the account page there.", r.issuer));
        } else if l.locked {
            return failed("macOS did not allow access to the Keychain entry, so the login cannot be revoked from here.".into());
        } else {
            // Already revoked at the provider? Then no password is needed.
            revoked = matches!(l.request_token(&self.http).await, Err(TokenError::Rejected(_)));
            if !revoked {
                let Some(password) = password.filter(|p| !p.is_empty()) else {
                    return failed("The provider only revokes a login after you confirm with the account password.".into());
                };
                let session = match Issuer::parse(&r.issuer, self.loopback_http) {
                    Ok(i) => i.sign_in(&self.http, &r.email, password).await,
                    Err(e) => Err(e),
                };
                let session = match session {
                    Ok(s) => s,
                    Err(e) => return failed(e),
                };
                let done = session.revoke(&self.http, &r.resource).await;
                session.end(&self.http).await;
                if let Err(e) = done {
                    return failed(e);
                }
                match l.request_token(&self.http).await {
                    Err(TokenError::Rejected(_)) => revoked = true,
                    Ok(_) => return failed("The provider says the login is revoked, but it still works. Nothing was deleted here.".into()),
                    Err(TokenError::Unavailable(e)) => message = Some(format!("The provider accepted the revocation, but it could not be checked: {e}")),
                }
            }
        }
        tokio::task::block_in_place(|| self.vault.delete(&r.key())).map_err(|e| {
            if revoked { format!("The login is revoked, but the Keychain entry could not be deleted. {e}") } else { e }
        })?;
        l.set(Status::SignedOut, None);
        *l.token.lock().await = None;
        guard(&self.logins).retain(|x| x.id() != id);
        Ok(Forgotten { status: "forgotten", revoked, message })
    }

    /// Does this pod need the user's confirmation, or does it sit where the account already is?
    pub fn needs_confirmation(&self, id: &str, pod: &str) -> Result<bool, String> {
        let p = pod_prefix(pod)?;
        let r = self.login(id)?.record();
        let known = r.pods.iter().chain(&r.added_pods).chain([&r.web_id]).filter_map(|x| Url::parse(x).ok()).any(|u| u.origin() == p.origin());
        Ok(!known)
    }

    fn change_pods(&self, id: &str, f: impl FnOnce(&mut Record)) -> Result<(), String> {
        let l = self.login(id)?;
        if l.locked {
            return Err("macOS did not allow access to the Keychain entry.".into());
        }
        let mut r = l.record();
        f(&mut r);
        self.vault.put(&r)?;
        *guard(&l.record) = r;
        Ok(())
    }

    /// The caller has asked the user if `needs_confirmation`.
    pub fn add_pod(&self, id: &str, pod: &str) -> Result<(), String> {
        let p: String = pod_prefix(pod)?.into();
        self.change_pods(id, |r| {
            if !r.pods.contains(&p) && !r.added_pods.contains(&p) {
                r.added_pods.push(p);
            }
        })
    }

    pub fn remove_pod(&self, id: &str, pod: &str) -> Result<(), String> {
        let p: String = pod_prefix(pod)?.into();
        self.change_pods(id, |r| r.added_pods.retain(|x| *x != p))
    }

    /// An authenticated request, only to the account's pods. `local_pod`: the embedded pod, if
    /// it trusts this account's provider.
    pub async fn fetch(&self, id: &str, req: Request, local_pod: Option<&str>) -> Result<ProxyResponse, String> {
        let l = self.login(id)?;
        if !matches!(l.status(), Status::Ready | Status::Unreachable) {
            return Err("This account is not logged in.".into());
        }
        let mut pods: Vec<String> = l.view().pods;
        pods.extend(local_pod.map(String::from));
        let mut url = Url::parse(&req.url).map_err(|e| format!("bad URL: {e}"))?;
        url.set_fragment(None);
        if !in_pods(&url, &pods) {
            return Err(format!("{} is not in a pod of {}; the login is not sent there.", url, guard(&l.record).web_id));
        }
        let mut method = Method::from_bytes(req.method.to_ascii_uppercase().as_bytes()).map_err(|_| "bad method")?;
        if matches!(method, Method::CONNECT | Method::TRACE) {
            return Err(format!("{method} is not allowed"));
        }
        let mut body = req.body.filter(|b| !b.is_empty());
        if body.as_ref().is_some_and(|b| b.len() > MAX_BODY) {
            return Err(format!("Files over {} MB cannot be sent this way.", MAX_BODY / 1024 / 1024));
        }
        let headers: Vec<_> = req.headers.into_iter().filter(|(k, _)| header_allowed(k)).collect();
        for _ in 0..=MAX_REDIRECTS {
            let res = self.send(&l, &method, &url, &headers, body.as_deref()).await?;
            let st = res.status();
            let safe = matches!(method, Method::GET | Method::HEAD | Method::OPTIONS);
            let follow = matches!(st.as_u16(), 307 | 308) || (safe && matches!(st.as_u16(), 301 | 302)) || st == StatusCode::SEE_OTHER;
            let target = res.headers().get("location").and_then(|v| v.to_str().ok()).and_then(|v| url.join(v).ok());
            let (true, Some(mut next)) = (follow, target) else { return read(res, &url).await };
            next.set_fragment(None);
            if !in_pods(&next, &pods) {
                return Err(format!("{} redirects to {}, which is not in a pod of this account; the login is not sent there.", url, next));
            }
            if st == StatusCode::SEE_OTHER && method != Method::HEAD {
                method = Method::GET;
                body = None;
            }
            url = next;
        }
        Err("too many redirects".into())
    }

    /// One request with a fresh proof; repeated for a new DPoP nonce and for a refused token.
    async fn send(&self, l: &Login, method: &Method, url: &Url, headers: &[(String, String)], body: Option<&[u8]>) -> Result<reqwest::Response, String> {
        let mut stale: Option<String> = None;
        let (mut nonce_retry, mut token_retry) = (false, false);
        loop {
            let token = match l.access_token(&self.http, stale.as_deref()).await {
                Ok(t) => t,
                Err(e) => {
                    let status = if matches!(e, TokenError::Rejected(_)) { Status::Rejected } else { Status::Unreachable };
                    let m = e.text();
                    // Not after a logout that happened meanwhile.
                    if l.status() != Status::SignedOut {
                        l.set(status, Some(m.clone()));
                    }
                    return Err(m);
                }
            };
            if l.status() == Status::SignedOut {
                return Err("This account was logged out.".into());
            }
            if l.status() == Status::Unreachable {
                l.set(Status::Ready, None);
            }
            let nonce = l.nonce(url);
            let proof = l.key.proof(method.as_str(), url, Some(&token), nonce.as_deref())?;
            let mut rb = self.http.request(method.clone(), url.clone());
            for (k, v) in headers {
                rb = rb.header(k, v);
            }
            rb = rb.header("authorization", format!("DPoP {token}")).header("dpop", proof);
            if let Some(b) = body {
                rb = rb.body(b.to_vec());
            }
            let res = rb.send().await.map_err(|e| format!("{} cannot be reached: {}", url.host_str().unwrap_or("?"), e.without_url()))?;
            let new_nonce = l.learn_nonce(url, &res, nonce.as_deref());
            if res.status() == StatusCode::UNAUTHORIZED {
                let wants_nonce = res.headers().get_all("www-authenticate").iter().any(|v| v.to_str().is_ok_and(|v| v.contains("use_dpop_nonce")));
                if new_nonce && !nonce_retry && (wants_nonce || nonce.is_none()) {
                    nonce_retry = true;
                    continue;
                }
                let old_enough = l.token.lock().await.as_ref().is_some_and(|t| t.value != token || t.issued.elapsed() >= MIN_TOKEN_AGE);
                if !token_retry && old_enough {
                    token_retry = true;
                    stale = Some(token);
                    continue;
                }
            }
            return Ok(res);
        }
    }
}

async fn read(mut res: reqwest::Response, url: &Url) -> Result<ProxyResponse, String> {
    let status = res.status();
    let headers = res
        .headers()
        .iter()
        .filter(|(k, _)| !matches!(k.as_str(), "set-cookie" | "dpop-nonce" | "content-encoding" | "content-length" | "transfer-encoding" | "connection"))
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_string())))
        .collect();
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| format!("read failed: {}", e.without_url()))? {
        if body.len() + chunk.len() > MAX_BODY {
            return Err(format!("response larger than {} MB", MAX_BODY / 1024 / 1024));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(ProxyResponse {
        url: url.to_string(),
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
        body_base64: base64::engine::general_purpose::STANDARD.encode(body),
    })
}

/// No redirects (they are checked hop by hop in `fetch`), no cookies. `test_ca`: E2E runs only.
pub fn http_client(test_ca: Option<&std::path::Path>) -> Result<Client, String> {
    let mut b = Client::builder()
        .user_agent(concat!("DataKitchen/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120));
    if let Some(p) = test_ca {
        let pem = std::fs::read(p).map_err(|e| e.to_string())?;
        b = b.add_root_certificate(reqwest::Certificate::from_pem(&pem).map_err(|e| e.to_string())?);
    }
    b.build().map_err(|e| e.to_string())
}

// ---- commands (main window only) ----------------------------------------------------------

type Mgr<'a> = tauri::State<'a, Arc<Manager>>;

fn main_only(w: &crate::MainWindow) -> Result<(), String> {
    if w.label() == "main" { Ok(()) } else { Err("only the main window may use logins".into()) }
}

fn announce(w: &crate::MainWindow, m: &Manager) {
    let _ = w.emit_to("main", "accounts-changed", m.list());
}

#[tauri::command]
pub fn accounts_list(window: crate::MainWindow, m: Mgr<'_>) -> Result<Vec<View>, String> {
    main_only(&window)?;
    Ok(m.list())
}

#[tauri::command]
pub async fn accounts_start(window: crate::MainWindow, m: Mgr<'_>) -> Result<Vec<View>, String> {
    main_only(&window)?;
    m.start().await?;
    Ok(m.list())
}

#[tauri::command]
pub async fn accounts_probe(window: crate::MainWindow, m: Mgr<'_>, issuer: String) -> Result<Probe, String> {
    main_only(&window)?;
    Ok(m.probe(&issuer).await)
}

#[tauri::command]
pub async fn accounts_remember(window: crate::MainWindow, m: Mgr<'_>, issuer: String, email: String, password: String, web_id: Option<String>) -> Result<Remembered, String> {
    main_only(&window)?;
    m.remember(&issuer, email.trim(), &password, web_id.as_deref()).await
}

#[tauri::command]
pub async fn accounts_remember_pick(window: crate::MainWindow, m: Mgr<'_>, flow: String, web_id: String) -> Result<Remembered, String> {
    main_only(&window)?;
    m.remember_pick(&flow, &web_id).await
}

#[tauri::command]
pub async fn accounts_forget(window: crate::MainWindow, m: Mgr<'_>, id: String, password: Option<String>, local_only: bool) -> Result<Forgotten, String> {
    main_only(&window)?;
    m.forget(&id, password.as_deref(), local_only).await
}

#[tauri::command]
pub async fn accounts_sign_in(window: crate::MainWindow, m: Mgr<'_>, id: String) -> Result<(), String> {
    main_only(&window)?;
    m.sign_in(&id).await
}

#[tauri::command]
pub async fn accounts_sign_out(window: crate::MainWindow, m: Mgr<'_>, id: String) -> Result<(), String> {
    main_only(&window)?;
    m.sign_out(&id).await
}

/// Ask in a system dialog, which the page cannot answer or cover, before a login may go to a
/// server the account has nothing to do with yet.
fn confirm_pod(web_id: &str, pod: &str) -> Result<bool, String> {
    let script = "on run argv\n\
        display dialog (item 1 of argv) with title \"Data Kitchen\" buttons {\"Cancel\", \"Allow\"} default button \"Cancel\" cancel button \"Cancel\" with icon caution\n\
        end run";
    let text = format!("Send the login of {web_id} to this pod?\n\n{pod}\n\nIts server will see who you are. Allow this only for a pod you know.");
    std::process::Command::new("/usr/bin/osascript").arg("-e").arg(script).arg(text).output().map(|o| o.status.success()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn accounts_add_pod(window: crate::MainWindow, m: Mgr<'_>, ctx: tauri::State<'_, crate::AppCtx>, id: String, url: String) -> Result<(), String> {
    main_only(&window)?;
    if m.needs_confirmation(&id, &url)? {
        let pod: String = pod_prefix(&url)?.into();
        let web_id = m.login(&id)?.view().web_id;
        let ok = match &ctx.e2e {
            Some(e) => e.scenario["confirmPods"].as_bool().unwrap_or(false),
            None => tauri::async_runtime::spawn_blocking(move || confirm_pod(&web_id, &pod)).await.map_err(|e| e.to_string())??,
        };
        if !ok {
            return Err("Not allowed: the login will not be sent to this pod.".into());
        }
    }
    m.add_pod(&id, &url)
}

#[tauri::command]
pub async fn accounts_remove_pod(window: crate::MainWindow, m: Mgr<'_>, id: String, url: String) -> Result<(), String> {
    main_only(&window)?;
    m.remove_pod(&id, &url)
}

fn same_issuer(a: &str, b: &str) -> bool {
    matches!((Url::parse(a), Url::parse(b)), (Ok(a), Ok(b)) if a.as_str().trim_end_matches('/') == b.as_str().trim_end_matches('/'))
}

#[tauri::command]
pub async fn accounts_fetch(window: crate::MainWindow, m: Mgr<'_>, ctx: tauri::State<'_, crate::AppCtx>, id: String, url: String, method: String, headers: Vec<(String, String)>, body_base64: Option<String>) -> Result<ProxyResponse, String> {
    main_only(&window)?;
    let login = m.login(&id)?;
    let before = login.status();
    let issuer = guard(&login.record).issuer.clone();
    let pod = ctx.pod.status();
    let local = pod.base_url.filter(|_| pod.state == crate::pod::PodState::Running && pod.trusted_issuers.iter().any(|i| same_issuer(i, &issuer)));
    let body = body_base64.map(|b| base64::engine::general_purpose::STANDARD.decode(b)).transpose().map_err(|e| e.to_string())?;
    let r = m.fetch(&id, Request { url, method, headers, body }, local.as_deref()).await;
    if login.status() != before {
        announce(&window, &m);
    }
    r
}

/// Create the manager for the app. In E2E runs the test provider's CA is trusted.
pub fn install(app: &tauri::App, e2e: Option<&crate::e2e::E2e>) -> Result<(), String> {
    let ca = e2e.and_then(|e| e.idp.as_ref()).map(|i| i.ca_file.clone());
    let service = vault::service_name(std::env::var_os("DK_DATA_DIR").as_deref());
    let m = Manager::new(Box::new(vault::Keychain { service }), http_client(ca.as_deref())?, false);
    app.manage(Arc::new(m));
    Ok(())
}
