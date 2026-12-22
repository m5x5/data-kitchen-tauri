//! CORS-free fallback fetch for public linked data (dbpedia, wikidata, plain Turtle files).
//! Least privilege: GET/HEAD only, no cookies, no credentials, only an Accept header from the
//! page, public hosts only (loopback, private, link-local, CGNAT and .local are refused, also
//! after redirects and after DNS resolution), 30 s timeout, 32 MB body limit.
use base64::Engine;
use serde::Serialize;
use std::net::IpAddr;
use std::time::Duration;

pub const MAX_BODY: usize = 32 * 1024 * 1024;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProxyResponse {
    pub url: String,
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body_base64: String,
}

pub fn ip_is_public(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xC0) == 64)
                || (o[0] == 198 && (o[1] & 0xFE) == 18))
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            if let Some(v4) = v6.to_ipv4_mapped() {
                return ip_is_public(&IpAddr::V4(v4));
            }
            !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80)
        }
    }
}

pub fn host_is_blocked(host: &str) -> bool {
    let h = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal") {
        return true;
    }
    match h.parse::<IpAddr>() {
        Ok(ip) => !ip_is_public(&ip),
        Err(_) => false,
    }
}

pub fn check_url(raw: &str) -> Result<url::Url, String> {
    let u = url::Url::parse(raw).map_err(|e| format!("bad URL: {e}"))?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err("only http and https can be fetched".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("URLs with credentials are not fetched".into());
    }
    let host = u.host_str().ok_or("URL without host")?;
    if host_is_blocked(host) {
        return Err(format!("{host} is a local or private address; the fallback only fetches public hosts"));
    }
    Ok(u)
}

async fn resolves_public(u: &url::Url) -> Result<(), String> {
    let host = u.host_str().unwrap_or_default();
    if host.parse::<IpAddr>().is_ok() || host.starts_with('[') {
        return Ok(());
    }
    let port = u.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((host, port)).await.map_err(|e| format!("cannot resolve {host}: {e}"))?;
    for a in addrs {
        if !ip_is_public(&a.ip()) {
            return Err(format!("{host} resolves to a private address ({})", a.ip()));
        }
    }
    Ok(())
}

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(concat!("DataKitchen/", env!("CARGO_PKG_VERSION"), " (linked data browser)"))
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 10 {
                attempt.error("too many redirects")
            } else if check_url(attempt.url().as_str()).is_err() {
                attempt.error("redirect to a private address refused")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .expect("http client")
}

pub async fn fetch(client: &reqwest::Client, raw_url: &str, method: &str, accept: Option<String>) -> Result<ProxyResponse, String> {
    let u = check_url(raw_url)?;
    resolves_public(&u).await?;
    let m = match method.to_ascii_uppercase().as_str() {
        "GET" => reqwest::Method::GET,
        "HEAD" => reqwest::Method::HEAD,
        other => return Err(format!("method {other} is not allowed through the fallback")),
    };
    let accept = accept
        .filter(|a| a.len() < 1024 && !a.contains(['\r', '\n']))
        .unwrap_or_else(|| "text/turtle;q=1.0, application/ld+json;q=0.9, application/rdf+xml;q=0.8, text/html;q=0.5, */*;q=0.1".into());
    let mut res = client.request(m, u).header("Accept", accept).send().await.map_err(|e| format!("fetch failed: {e}"))?;
    let status = res.status();
    let final_url = res.url().to_string();
    let headers: Vec<(String, String)> = res
        .headers()
        .iter()
        .filter(|(k, _)| !matches!(k.as_str(), "set-cookie" | "content-encoding" | "content-length" | "transfer-encoding" | "connection"))
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_string())))
        .collect();
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| format!("read failed: {e}"))? {
        if body.len() + chunk.len() > MAX_BODY {
            return Err(format!("response larger than {} MB", MAX_BODY / 1024 / 1024));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(ProxyResponse {
        url: final_url,
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        headers,
        body_base64: base64::engine::general_purpose::STANDARD.encode(body),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_hosts() {
        for h in ["localhost", "a.localhost", "printer.local", "127.0.0.1", "10.0.0.1", "192.168.1.1", "172.20.0.1", "169.254.0.1", "100.64.7.88", "[::1]", "fd00::1", "fe80::1", "0.0.0.0", "::ffff:127.0.0.1"] {
            assert!(host_is_blocked(h), "{h}");
        }
        for h in ["dbpedia.org", "8.8.8.8", "172.32.0.1", "2606:4700::1111", "box.tail1234.ts.net"] {
            assert!(!host_is_blocked(h), "{h}");
        }
    }

    #[test]
    fn checks_urls() {
        assert!(check_url("https://dbpedia.org/resource/Berlin").is_ok());
        assert!(check_url("file:///etc/passwd").is_err());
        assert!(check_url("http://user:pw@example.org/").is_err());
        assert!(check_url("http://127.0.0.1:47392/me/").is_err());
        assert!(check_url("not a url").is_err());
    }

    #[test]
    fn refuses_methods_and_private_targets() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let c = client();
        assert!(rt.block_on(fetch(&c, "https://example.org/", "POST", None)).unwrap_err().contains("not allowed"));
        assert!(rt.block_on(fetch(&c, "http://localhost:1/", "GET", None)).unwrap_err().contains("private"));
    }
}
