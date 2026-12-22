//! A small provider and pod on 127.0.0.1, enough of the CSS account API and of DPoP to check what
//! the manager sends, where, and what it refuses to send.
use super::vault::{Entry, Record, Vault};
use super::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;

#[derive(Clone, Debug)]
struct Seen {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: String,
}

type Reply = (u16, Vec<(&'static str, String)>, String);
type Handler = Arc<dyn Fn(&Seen, &str) -> Reply + Send + Sync>;

struct Server {
    base: String,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Server {
    fn start(handler: Handler) -> Server {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}/", l.local_addr().unwrap().port());
        let seen = Arc::new(Mutex::new(vec![]));
        let (s2, b2) = (seen.clone(), base.clone());
        std::thread::spawn(move || {
            for c in l.incoming().flatten() {
                let (seen, base, handler) = (s2.clone(), b2.clone(), handler.clone());
                std::thread::spawn(move || {
                    let mut r = BufReader::new(c.try_clone().unwrap());
                    let mut line = String::new();
                    if r.read_line(&mut line).unwrap_or(0) == 0 {
                        return;
                    }
                    let mut p = line.split_whitespace();
                    let (method, path) = (p.next().unwrap().to_string(), p.next().unwrap().to_string());
                    let mut headers = HashMap::new();
                    loop {
                        let mut h = String::new();
                        r.read_line(&mut h).unwrap();
                        let Some((k, v)) = h.trim_end().split_once(": ") else { break };
                        headers.insert(k.to_ascii_lowercase(), v.to_string());
                    }
                    let mut body = vec![0; headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0)];
                    r.read_exact(&mut body).unwrap();
                    let req = Seen { method, path, headers, body: String::from_utf8_lossy(&body).into() };
                    seen.lock().unwrap().push(req.clone());
                    let (st, hs, b) = handler(&req, &base);
                    let extra: String = hs.iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect();
                    let mut c = c;
                    let _ = write!(c, "HTTP/1.1 {st} X\r\ncontent-length: {}\r\nconnection: close\r\n{extra}\r\n{b}", b.len());
                });
            }
        });
        Server { base, seen }
    }
    fn seen(&self, path: &str) -> Vec<Seen> {
        self.seen.lock().unwrap().iter().filter(|s| s.path == path).cloned().collect()
    }
}

#[derive(Default)]
struct MemVault(Mutex<HashMap<String, Record>>);
impl Vault for Arc<MemVault> {
    fn load(&self) -> Result<Vec<Entry>, String> {
        Ok(self.0.lock().unwrap().values().cloned().map(Entry::Open).collect())
    }
    fn put(&self, r: &Record) -> Result<(), String> {
        self.0.lock().unwrap().insert(r.key(), r.clone());
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(key);
        Ok(())
    }
}

fn decode(part: &str) -> Value {
    serde_json::from_slice(&B64.decode(part).unwrap()).unwrap()
}

/// Verify a proof's signature with the key in its own header; return its claims.
fn verify(proof: &str) -> Value {
    let p: Vec<&str> = proof.split('.').collect();
    let h = decode(p[0]);
    assert_eq!((h["alg"].as_str(), h["typ"].as_str()), (Some("ES256"), Some("dpop+jwt")));
    assert!(h["jwk"]["d"].is_null(), "the private key must not be in the proof");
    let mut point = vec![4u8];
    point.extend(B64.decode(h["jwk"]["x"].as_str().unwrap()).unwrap());
    point.extend(B64.decode(h["jwk"]["y"].as_str().unwrap()).unwrap());
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, point).verify(format!("{}.{}", p[0], p[1]).as_bytes(), &B64.decode(p[2]).unwrap()).expect("signature");
    decode(p[1])
}

struct Idp {
    /// Tokens handed out so far; the newest one is the only one the pod accepts.
    tokens: Mutex<Vec<String>>,
    revoked: Mutex<bool>,
    refuse_revoke: bool,
    web_ids: Vec<&'static str>,
    /// Ask for this nonce at the token endpoint and the pod.
    nonce: Option<&'static str>,
    expires_in: u64,
}

impl Default for Idp {
    fn default() -> Self {
        Idp { tokens: Mutex::default(), revoked: Mutex::new(false), refuse_revoke: false, web_ids: vec!["alice/profile/card#me"], nonce: None, expires_in: 600 }
    }
}

impl Idp {
    fn serve(self: Arc<Self>, elsewhere: String) -> Server {
        Server::start(Arc::new(move |r, base| {
            let ok = |v: Value| (200, vec![("content-type", "application/json".to_string())], v.to_string());
            let account = r.headers.get("authorization").map(String::as_str) == Some("CSS-Account-Token acct");
            let nonce_ok = |p: &Value| self.nonce.is_none() || p["nonce"].as_str() == self.nonce;
            match (r.method.as_str(), r.path.as_str()) {
                ("GET", "/.well-known/openid-configuration") => ok(json!({"token_endpoint": format!("{base}token")})),
                ("GET", "/.account/") => {
                    let mut c = json!({"password": {"login": format!("{base}.account/login/")}});
                    if account {
                        c["account"] = json!({"webId": format!("{base}.account/webid/"), "pod": format!("{base}.account/pod/"), "clientCredentials": format!("{base}.account/cc/"), "logout": format!("{base}.account/logout/")});
                    }
                    ok(json!({"controls": c}))
                }
                ("POST", "/.account/login/") => match serde_json::from_str::<Value>(&r.body).unwrap()["password"].as_str() {
                    Some("right") => ok(json!({"authorization": "acct"})),
                    _ => (403, vec![], "{}".into()),
                },
                ("GET", "/.account/webid/") if account => ok(json!({"webIdLinks": self.web_ids.iter().map(|w| (format!("{base}{w}"), json!("x"))).collect::<serde_json::Map<_, _>>()})),
                ("GET", "/.account/pod/") if account => ok(json!({"pods": {format!("{base}alice/"): "x"}})),
                ("POST", "/.account/cc/") if account => ok(json!({"id": "app id", "secret": "s:cret", "resource": format!("{base}.account/cc/1/")})),
                ("DELETE", "/.account/cc/1/") if account && !self.refuse_revoke => {
                    *self.revoked.lock().unwrap() = true;
                    ok(json!({}))
                }
                ("DELETE", _) => (500, vec![], "{}".into()),
                ("POST", "/.account/logout/") => ok(json!({})),
                ("POST", "/token") => {
                    let p = verify(&r.headers["dpop"]);
                    assert_eq!(p["htu"], json!(format!("{base}token")));
                    if !nonce_ok(&p) {
                        return (400, vec![("dpop-nonce", self.nonce.unwrap().into())], json!({"error": "use_dpop_nonce"}).to_string());
                    }
                    if *self.revoked.lock().unwrap() || r.headers["authorization"] != format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("app+id:s%3Acret")) {
                        return (401, vec![], json!({"error": "invalid_client"}).to_string());
                    }
                    let mut t = self.tokens.lock().unwrap();
                    let n = t.len();
                    t.push(format!("h.{}.{n}", B64.encode(json!({"webid": format!("{base}alice/profile/card#me")}).to_string())));
                    ok(json!({"access_token": t[n], "expires_in": self.expires_in}))
                }
                ("GET", "/alice/away") => (302, vec![("location", format!("{elsewhere}steal"))], String::new()),
                ("GET", "/alice/out") => (302, vec![("location", "/bob/secret".into())], String::new()),
                ("GET", "/alice/moved") => (302, vec![("location", "note".into())], String::new()),
                (_, p) if p.starts_with("/alice/") && r.headers.contains_key("authorization") => {
                    let proof = verify(&r.headers["dpop"]);
                    let token = r.headers["authorization"].strip_prefix("DPoP ").unwrap();
                    assert_eq!(proof["ath"], json!(B64.encode(ring::digest::digest(&ring::digest::SHA256, token.as_bytes()))));
                    assert_eq!(proof["htm"], json!(r.method));
                    assert_eq!(proof["htu"], json!(format!("{}{}", base.trim_end_matches('/'), p.split('?').next().unwrap())));
                    if !nonce_ok(&proof) {
                        return (401, vec![("dpop-nonce", self.nonce.unwrap().into()), ("www-authenticate", "DPoP error=\"use_dpop_nonce\"".into())], String::new());
                    }
                    if self.tokens.lock().unwrap().last().map(String::as_str) != Some(token) {
                        return (401, vec![("www-authenticate", "DPoP error=\"invalid_token\"".into())], String::new());
                    }
                    (200, vec![("set-cookie", "a=b".into())], format!("{} {}", r.method, r.body))
                }
                _ => (404, vec![], String::new()),
            }
        }))
    }
}

struct World {
    idp: Arc<Idp>,
    server: Server,
    other: Server,
    vault: Arc<MemVault>,
    m: Manager,
}

fn world(idp: Idp) -> World {
    let idp = Arc::new(idp);
    let other = Server::start(Arc::new(|_, _| (200, vec![], "other server".into())));
    let server = idp.clone().serve(other.base.clone());
    let vault = Arc::new(MemVault::default());
    let m = Manager::new(Box::new(vault.clone()), http_client(None).unwrap(), true);
    World { idp, server, other, vault, m }
}

impl World {
    async fn remember(&self) -> View {
        match self.m.remember(&self.server.base, "a@example.org", "right", None).await {
            Ok(Remembered::Remembered { account }) => account,
            Ok(_) => panic!("asked for a WebID"),
            Err(e) => panic!("{e}"),
        }
    }
    async fn get(&self, id: &str, path: &str) -> Result<(u16, String), String> {
        self.request(id, "GET", &format!("{}{path}", self.server.base), None).await
    }
    async fn request(&self, id: &str, method: &str, url: &str, body: Option<&str>) -> Result<(u16, String), String> {
        let headers = vec![("Authorization".into(), "Bearer from-the-page".into()), ("Cookie".into(), "c=1".into()), ("Accept".into(), "text/turtle".into())];
        let r = self.m.fetch(id, Request { url: url.into(), method: method.into(), headers, body: body.map(|b| b.as_bytes().to_vec()) }, None).await?;
        assert!(!r.headers.iter().any(|(k, _)| k == "set-cookie" || k == "dpop-nonce"));
        Ok((r.status, String::from_utf8(base64::engine::general_purpose::STANDARD.decode(r.body_base64).unwrap()).unwrap()))
    }
}

macro_rules! test {
    ($name:ident, $body:expr) => {
        #[test]
        fn $name() {
            tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on($body)
        }
    };
}

#[test]
fn dpop_proof_is_signed_and_bound() {
    let k = DpopKey::generate().unwrap();
    let u = Url::parse("https://pod.example/a%20b/c?x=1#f").unwrap();
    let p1 = k.proof("PUT", &u, Some("token"), Some("n1")).unwrap();
    let c = verify(&p1);
    assert_eq!(c["htm"], "PUT");
    assert_eq!(c["htu"], "https://pod.example/a%20b/c");
    assert_eq!(c["nonce"], "n1");
    assert_eq!(c["ath"], json!(B64.encode(ring::digest::digest(&ring::digest::SHA256, b"token"))));
    assert!(c["iat"].as_u64().unwrap().abs_diff(now()) < 5);
    let c2 = verify(&k.proof("PUT", &u, None, None).unwrap());
    assert_ne!(c["jti"], c2["jti"]);
    assert!(c2["ath"].is_null() && c2["nonce"].is_null());
    let mut point = vec![4u8];
    point.extend(B64.decode(k.public_jwk()["x"].as_str().unwrap()).unwrap());
    point.extend(B64.decode(k.public_jwk()["y"].as_str().unwrap()).unwrap());
    assert_eq!(point, k.public_point());
}

#[test]
fn pod_matching_uses_parsed_urls() {
    let pods = vec!["https://pod.example/alice/".to_string()];
    let yes = |u: &str| assert!(in_pods(&Url::parse(u).unwrap(), &pods), "{u}");
    let no = |u: &str| assert!(!in_pods(&Url::parse(u).unwrap(), &pods), "{u}");
    yes("https://pod.example/alice/x");
    yes("https://pod.example:443/alice");
    no("https://pod.example/alicex/");
    no("https://pod.example/alice/../bob/");
    no("https://pod.example/alice/%2e%2e/bob/");
    no("https://pod.example:444/alice/x");
    no("http://pod.example/alice/x");
    no("https://pod.example.evil.test/alice/x");
    no("https://evil.test/https://pod.example/alice/");
    no("https://pod.example@evil.test/alice/x");
    no("https://user:pw@pod.example/alice/x");
    assert!(pod_prefix("http://pod.example/").is_err());
    assert!(pod_prefix("http://127.0.0.1:47392/").is_ok());
    assert!(pod_prefix("https://a:b@pod.example/").is_err());
}

#[test]
fn providers_must_use_https() {
    assert!(Issuer::parse("http://idp.example/", false).is_err());
    assert!(Issuer::parse("http://127.0.0.1:1/", false).is_err());
    assert!(Issuer::parse("http://idp.example/", true).is_err());
    assert!(Issuer::parse("https://u:p@idp.example/", false).is_err());
    assert_eq!(Issuer::parse("https://idp.example", false).unwrap().url.as_str(), "https://idp.example/");
}

test!(remember_fetch_and_restart, async {
    let w = world(Idp::default());
    let a = w.remember().await;
    assert_eq!(a.pods, vec![format!("{}alice/", w.server.base)]);
    assert_eq!(a.status, Status::Ready);
    assert_eq!(w.get(&a.id, "alice/note?v=1").await.unwrap(), (200, "GET ".into()));
    let url = format!("{}alice/note", w.server.base);
    assert_eq!(w.request(&a.id, "PUT", &url, Some("hello")).await.unwrap(), (200, "PUT hello".into()));
    let seen = w.server.seen("/alice/note");
    assert!(seen[0].headers["authorization"].starts_with("DPoP ") && !seen[0].headers.contains_key("cookie"));
    // The password went to the login form only, and nothing derived from it is stored or shown.
    let with_pw: Vec<_> = w.server.seen.lock().unwrap().iter().filter(|s| s.body.contains("right")).map(|s| s.path.clone()).collect();
    assert_eq!(with_pw, vec!["/.account/login/"]);
    assert!(!serde_json::to_string(&w.vault.0.lock().unwrap().values().next().unwrap()).unwrap().contains("right"));
    let shown = serde_json::to_string(&w.m.list()).unwrap();
    assert!(!shown.contains("s:cret") && !shown.contains("app id"), "{shown}");
    assert_eq!(w.server.seen("/.account/logout/").len(), 1);

    // "Restart": a new manager on the same vault logs in silently, without the password.
    let m2 = Manager::new(Box::new(w.vault.clone()), http_client(None).unwrap(), true);
    m2.start().await.unwrap();
    assert_eq!(m2.list()[0].status, Status::Ready);
    assert_eq!(w.server.seen("/.account/login/").len(), 1);
    // Signed out stays signed out across a page reload.
    m2.sign_out(&a.id).await.unwrap();
    m2.start().await.unwrap();
    assert_eq!(m2.list()[0].status, Status::SignedOut);
    assert!(m2.fetch(&a.id, Request { url, method: "GET".into(), headers: vec![], body: None }, None).await.is_err());
});

test!(token_is_renewed_when_expired_and_when_refused, async {
    // Expires at once (30 s safety margin): every request fetches a new token.
    let w = world(Idp { expires_in: 20, ..Default::default() });
    let a = w.remember().await;
    let n = w.idp.tokens.lock().unwrap().len();
    w.get(&a.id, "alice/note").await.unwrap();
    assert_eq!(w.idp.tokens.lock().unwrap().len(), n + 1);

    // The pod refuses a token that is still valid by its date: one renewal, then success.
    let w = world(Idp::default());
    let a = w.remember().await;
    w.idp.tokens.lock().unwrap().push("somebody-elses".into());
    let l = w.m.login(&a.id).unwrap();
    l.token.lock().await.as_mut().unwrap().issued = Instant::now() - Duration::from_secs(60);
    assert_eq!(w.get(&a.id, "alice/note").await.unwrap().0, 200);
    assert_eq!(w.server.seen("/alice/note").len(), 2);
    assert_eq!(w.idp.tokens.lock().unwrap().len(), 3);
});

test!(parallel_requests_share_one_renewal, async {
    let w = world(Idp::default());
    let a = w.remember().await;
    let l = w.m.login(&a.id).unwrap();
    *l.token.lock().await = None;
    let (x, y, z) = tokio::join!(w.get(&a.id, "alice/1"), w.get(&a.id, "alice/2"), w.get(&a.id, "alice/3"));
    assert!([x, y, z].iter().all(|r| r.as_ref().unwrap().0 == 200));
    assert_eq!(w.idp.tokens.lock().unwrap().len(), 2);
});

test!(nonce_is_retried_once_and_remembered, async {
    let w = world(Idp { nonce: Some("n-1"), ..Default::default() });
    let a = w.remember().await;
    assert_eq!(w.server.seen("/token").len(), 2, "refused without a nonce, repeated with it");
    // Provider and pod share an origin here, so the pod request already carries the nonce.
    w.m.login(&a.id).unwrap().nonces.lock().unwrap().clear();
    assert_eq!(w.get(&a.id, "alice/note").await.unwrap().0, 200);
    assert_eq!(w.server.seen("/alice/note").len(), 2);
    assert_eq!(w.get(&a.id, "alice/note").await.unwrap().0, 200);
    assert_eq!(w.server.seen("/alice/note").len(), 3);
});

test!(login_never_leaves_the_accounts_pods, async {
    let w = world(Idp::default());
    let a = w.remember().await;
    for u in [format!("{}x", w.other.base), format!("{}bob/secret", w.server.base), "https://example.org/".into()] {
        assert!(w.request(&a.id, "GET", &u, None).await.unwrap_err().contains("not in a pod"), "{u}");
    }
    assert!(w.get(&a.id, "alice/away").await.unwrap_err().contains("redirects"));
    assert!(w.get(&a.id, "alice/out").await.unwrap_err().contains("redirects"));
    assert!(w.other.seen.lock().unwrap().is_empty(), "the other server was contacted");
    assert!(w.server.seen("/bob/secret").is_empty());
    // Inside the pod a redirect is followed, with a proof for the new address.
    assert_eq!(w.get(&a.id, "alice/moved").await.unwrap().0, 200);
    // Another server is only reachable after it was added (the command asks the user first).
    assert!(w.m.needs_confirmation(&a.id, &w.other.base).unwrap());
    assert!(!w.m.needs_confirmation(&a.id, &format!("{}shared/", w.server.base)).unwrap());
    w.m.add_pod(&a.id, &w.other.base).unwrap();
    assert_eq!(w.request(&a.id, "GET", &format!("{}x", w.other.base), None).await.unwrap().1, "other server");
    w.m.remove_pod(&a.id, &w.other.base).unwrap();
    assert!(w.request(&a.id, "GET", &format!("{}x", w.other.base), None).await.is_err());
});

test!(password_is_not_sent_to_a_foreign_login_address, async {
    let other = Server::start(Arc::new(|_, _| (200, vec![], json!({"authorization": "t"}).to_string())));
    let o = other.base.clone();
    let evil = Server::start(Arc::new(move |_, _| (200, vec![], json!({"controls": {"password": {"login": format!("{o}login")}}}).to_string())));
    let m = Manager::new(Box::new(Arc::new(MemVault::default())), http_client(None).unwrap(), true);
    let e = m.remember(&evil.base, "a@example.org", "right", None).await.err().unwrap();
    assert!(e.contains("another server"), "{e}");
    assert!(other.seen.lock().unwrap().is_empty());
});

test!(forget_revokes_and_checks, async {
    let w = world(Idp::default());
    let a = w.remember().await;
    let f = w.m.forget(&a.id, None, false).await.unwrap();
    assert_eq!((f.status, f.revoked), ("revokeFailed", false));
    let f = w.m.forget(&a.id, Some("wrong"), false).await.unwrap();
    assert_eq!(f.status, "revokeFailed");
    assert_eq!(w.vault.0.lock().unwrap().len(), 1, "nothing deleted while the login still works");
    // forget() asked for a token of its own, and this test pod accepts only the newest one.
    *w.m.login(&a.id).unwrap().token.lock().await = None;
    assert_eq!(w.get(&a.id, "alice/note").await.unwrap().0, 200);
    let f = w.m.forget(&a.id, Some("right"), false).await.unwrap();
    assert_eq!(f, Forgotten { status: "forgotten", revoked: true, message: None });
    assert!(*w.idp.revoked.lock().unwrap());
    assert!(w.vault.0.lock().unwrap().is_empty() && w.m.list().is_empty());
    assert!(w.get(&a.id, "alice/note").await.is_err());
});

test!(forget_says_when_revoking_fails, async {
    let w = world(Idp { refuse_revoke: true, ..Default::default() });
    let a = w.remember().await;
    let f = w.m.forget(&a.id, Some("right"), false).await.unwrap();
    assert_eq!((f.status, f.revoked), ("revokeFailed", false));
    assert!(f.message.unwrap().contains("500"));
    let f = w.m.forget(&a.id, None, true).await.unwrap();
    assert_eq!((f.status, f.revoked), ("forgotten", false));
    assert!(f.message.unwrap().contains(&format!("{} only", crate::platform::words::THIS)));
    assert!(w.vault.0.lock().unwrap().is_empty());
});

test!(revoked_elsewhere_is_reported_and_needs_no_password, async {
    let w = world(Idp::default());
    let a = w.remember().await;
    *w.idp.revoked.lock().unwrap() = true;
    let m2 = Manager::new(Box::new(w.vault.clone()), http_client(None).unwrap(), true);
    m2.start().await.unwrap();
    assert_eq!(m2.list()[0].status, Status::Rejected);
    assert_eq!(m2.forget(&a.id, None, false).await.unwrap(), Forgotten { status: "forgotten", revoked: true, message: None });
});

test!(several_web_ids_are_offered_without_a_second_password, async {
    let w = world(Idp { web_ids: vec!["alice/profile/card#me", "work/profile/card#me"], ..Default::default() });
    let Ok(Remembered::ChooseWebId { flow, web_ids }) = w.m.remember(&w.server.base, "a@example.org", "right", None).await else { panic!() };
    assert_eq!(web_ids.len(), 2);
    assert!(w.m.remember_pick(&flow, &web_ids[0]).await.is_ok());
    assert!(w.m.remember_pick(&flow, &web_ids[0]).await.is_err(), "a flow works once");
    assert_eq!(w.server.seen("/.account/login/").len(), 1);
});

test!(probe_explains_other_providers, async {
    let w = world(Idp::default());
    assert!(w.m.probe(&w.server.base).await.supported);
    let p = w.m.probe(&w.other.base).await;
    assert!(!p.supported && p.reason.unwrap().contains("Community Solid Server"));
});

#[test]
fn own_data_dir_gets_its_own_keychain_service() {
    assert_eq!(vault::service_name(None), vault::SERVICE);
    let t = vault::service_name(Some(std::ffi::OsStr::new("/tmp/x")));
    assert!(t.starts_with(vault::SERVICE) && t != vault::SERVICE);
}

/// The real store of this system, under a service name of its own that is emptied again. On Linux only
/// where a Secret Service runs and DK_TEST_KEYRING says so (CI).
#[test]
fn keychain_roundtrip() {
    if cfg!(target_os = "linux") && std::env::var_os("DK_TEST_KEYRING").is_none() {
        eprintln!("skipped: no DK_TEST_KEYRING");
        return;
    }
    let k = vault::system(format!("{}.unittest-{}", vault::SERVICE, std::process::id()));
    let r = Record { client_id: "id".into(), secret: "s".into(), web_id: "https://a.example/#me".into(), issuer: "https://a.example/".into(), token_endpoint: String::new(), resource: String::new(), email: String::new(), pods: vec![], added_pods: vec![], created_at: 1 };
    k.put(&r).unwrap();
    k.put(&Record { secret: "s2".into(), ..r.clone() }).unwrap();
    let l = k.load().unwrap();
    k.delete(&r.key()).unwrap();
    assert_eq!(l.len(), 1);
    assert!(matches!(&l[0], Entry::Open(x) if x.secret == "s2" && x.web_id == r.web_id));
    assert!(k.load().unwrap().is_empty());
    k.delete(&r.key()).unwrap();
}

/// Without a Secret Service a login is not remembered, and nothing is written anywhere else.
#[cfg(target_os = "linux")]
#[test]
fn no_keyring_means_no_remembered_login() {
    if std::env::var_os("DK_TEST_NO_KEYRING").is_none() {
        eprintln!("skipped: no DK_TEST_NO_KEYRING");
        return;
    }
    let k = vault::system(format!("{}.unittest-none", vault::SERVICE));
    let r = Record { client_id: "id".into(), secret: "s".into(), web_id: "https://a.example/#me".into(), issuer: "https://a.example/".into(), token_endpoint: String::new(), resource: String::new(), email: String::new(), pods: vec![], added_pods: vec![], created_at: 1 };
    let e = k.put(&r).unwrap_err();
    assert!(e.contains("cannot be remembered"), "{e}");
    // A keyring service without a keyring answers, but has nothing.
    assert!(k.load().map_or(true, |l| l.is_empty()));
}
