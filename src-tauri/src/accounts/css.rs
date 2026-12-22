//! Community Solid Server account API (v7, `<issuer>/.account/`): log in once with e-mail and
//! password, create or revoke a client credential, log out again. Every URL the provider hands
//! back is only used if it is on the provider's own origin, and redirects are never followed, so
//! the password and the account token cannot be sent anywhere else.
use reqwest::{Client, Method, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;
use url::Url;

const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone)]
pub struct Issuer {
    pub url: Url,
}

pub fn is_loopback(u: &Url) -> bool {
    matches!(u.host_str(), Some("localhost") | Some("127.0.0.1") | Some("[::1]"))
}

impl Issuer {
    /// `loopback_http`: tests only.
    pub fn parse(raw: &str, loopback_http: bool) -> Result<Self, String> {
        let mut url = Url::parse(raw.trim()).map_err(|_| "This is not a provider address.".to_string())?;
        if url.scheme() != "https" && !(url.scheme() == "http" && loopback_http && is_loopback(&url)) {
            return Err("The provider must use https.".into());
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err("The provider address must not contain credentials.".into());
        }
        url.set_query(None);
        url.set_fragment(None);
        if !url.path().ends_with('/') {
            let p = format!("{}/", url.path());
            url.set_path(&p);
        }
        Ok(Issuer { url })
    }

    /// Resolve a URL the provider returned; it must stay on the provider's origin.
    fn own(&self, raw: &str, what: &str) -> Result<Url, String> {
        let u = self.url.join(raw).map_err(|_| format!("The provider returned a bad {what} address."))?;
        if u.origin() != self.url.origin() {
            return Err(format!("The provider returned a {what} address on another server ({}); refused.", u.host_str().unwrap_or("?")));
        }
        Ok(u)
    }

    pub async fn token_endpoint(&self, http: &Client) -> Result<Url, String> {
        let u = self.url.join(".well-known/openid-configuration").map_err(|e| e.to_string())?;
        let (st, v) = call(http, Method::GET, u, None, None).await?;
        let te = v["token_endpoint"].as_str().ok_or_else(|| format!("No login configuration at this address (HTTP {st})."))?;
        self.own(te, "token")
    }

    async fn login_control(&self, http: &Client) -> Result<Url, String> {
        let u = self.url.join(".account/").map_err(|e| e.to_string())?;
        let (_, v) = call(http, Method::GET, u, None, None).await?;
        let login = v["controls"]["password"]["login"].as_str().ok_or("This provider has no account interface for app logins (it is not a current Community Solid Server).")?;
        self.own(login, "login")
    }

    /// Can logins at this provider be remembered? Err = the reason why not.
    pub async fn probe(&self, http: &Client) -> Result<(), String> {
        self.login_control(http).await.map(|_| ())
    }

    pub async fn sign_in(&self, http: &Client, email: &str, password: &str) -> Result<AccountSession, String> {
        let login = self.login_control(http).await?;
        let (st, v) = call(http, Method::POST, login, None, Some(json!({"email": email, "password": password}))).await?;
        let token = match v["authorization"].as_str() {
            Some(t) if st.is_success() => t.to_string(),
            _ if st.is_client_error() => return Err("E-mail or password is wrong.".into()),
            _ => return Err(format!("The provider refused the login (HTTP {st}).")),
        };
        let u = self.url.join(".account/").map_err(|e| e.to_string())?;
        let (_, v) = call(http, Method::GET, u, Some(&token), None).await?;
        Ok(AccountSession { issuer: self.clone(), token, controls: v["controls"].clone() })
    }
}

/// A short-lived login at the account API. Never stored; ended with `end()`.
pub struct AccountSession {
    pub issuer: Issuer,
    token: String,
    controls: Value,
}

pub struct Created {
    pub client_id: String,
    pub secret: String,
    pub resource: Url,
}

impl AccountSession {
    fn control(&self, group: &str, name: &str) -> Result<Url, String> {
        let raw = self.controls[group][name].as_str().ok_or_else(|| format!("This provider's account interface has no {name} function."))?;
        self.issuer.own(raw, name)
    }

    async fn keys_of(&self, http: &Client, control: &str, field: &str) -> Result<Vec<String>, String> {
        let (_, v) = call(http, Method::GET, self.control("account", control)?, Some(&self.token), None).await?;
        Ok(v[field].as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default())
    }

    pub async fn web_ids(&self, http: &Client) -> Result<Vec<String>, String> {
        self.keys_of(http, "webId", "webIdLinks").await
    }

    /// Base URLs of the pods in this account.
    pub async fn pods(&self, http: &Client) -> Result<Vec<String>, String> {
        self.keys_of(http, "pod", "pods").await
    }

    pub async fn create_credential(&self, http: &Client, name: &str, web_id: &str) -> Result<Created, String> {
        let u = self.control("account", "clientCredentials")?;
        let (st, v) = call(http, Method::POST, u, Some(&self.token), Some(json!({"name": name, "webId": web_id}))).await?;
        match (v["id"].as_str(), v["secret"].as_str(), v["resource"].as_str()) {
            (Some(id), Some(secret), Some(res)) if st.is_success() => Ok(Created { client_id: id.into(), secret: secret.into(), resource: self.issuer.own(res, "credential")? }),
            _ => Err(format!("The provider did not create an app login (HTTP {st}).")),
        }
    }

    /// Revoke a credential. One that is already gone counts as revoked.
    pub async fn revoke(&self, http: &Client, resource: &str) -> Result<(), String> {
        let u = self.issuer.own(resource, "credential")?;
        let (st, _) = call(http, Method::DELETE, u, Some(&self.token), None).await?;
        if st.is_success() || st == StatusCode::NOT_FOUND {
            Ok(())
        } else {
            Err(format!("The provider did not revoke the login (HTTP {st})."))
        }
    }

    /// Log out of the account API (best effort: the session also expires by itself).
    pub async fn end(self, http: &Client) {
        if let Ok(u) = self.control("account", "logout") {
            let _ = call(http, Method::POST, u, Some(&self.token), Some(json!({}))).await;
        }
    }
}

async fn call(http: &Client, m: Method, u: Url, token: Option<&str>, body: Option<Value>) -> Result<(StatusCode, Value), String> {
    let host = u.host_str().unwrap_or("?").to_string();
    let mut rb = http.request(m, u).header("accept", "application/json").timeout(TIMEOUT);
    if let Some(t) = token {
        rb = rb.header("authorization", format!("CSS-Account-Token {t}"));
    }
    if let Some(b) = &body {
        rb = rb.json(b);
    }
    // reqwest's error text can contain the URL but never headers or the body.
    let res = rb.send().await.map_err(|e| format!("{host} cannot be reached: {}", e.without_url()))?;
    let st = res.status();
    Ok((st, res.json().await.unwrap_or(Value::Null)))
}
