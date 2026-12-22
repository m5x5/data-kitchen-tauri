//! Which addresses belong to this computer or the home network, and the content rules that keep web
//! pages away from them. WebKit (macOS, and WebKitGTK on Linux) checks the rules for every request of
//! a page: fetch, XHR, WebSocket, forms, frames, images, workers, and again after each redirect.
//!
//! The rules see names, not the addresses names resolve to: a public name that points to 127.0.0.1 or
//! 192.168.x.x passes.
use std::net::{IpAddr, Ipv4Addr};
use url::{Host, Url};

/// Names that only exist on this computer, in a home or company network or in a tailnet.
const LOCAL_NAMES: &[&str] = &["localhost", "local", "internal", "lan", "home", "home.arpa", "intranet", "ts.net"];

/// (first, last) of the IPv4 ranges that are not on the internet. Also written as rules below.
const V4_RANGES: &[([u8; 4], [u8; 4])] = &[
    ([0, 0, 0, 0], [0, 255, 255, 255]),
    ([10, 0, 0, 0], [10, 255, 255, 255]),
    ([100, 64, 0, 0], [100, 127, 255, 255]), // CGNAT, used by Tailscale
    ([127, 0, 0, 0], [127, 255, 255, 255]),
    ([169, 254, 0, 0], [169, 254, 255, 255]),
    ([172, 16, 0, 0], [172, 31, 255, 255]),
    ([192, 0, 0, 0], [192, 0, 0, 255]),
    ([192, 168, 0, 0], [192, 168, 255, 255]),
    ([198, 18, 0, 0], [198, 19, 255, 255]),
    ([224, 0, 0, 0], [255, 255, 255, 255]), // multicast, reserved, broadcast
];

pub fn is_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let n = u32::from(v);
            V4_RANGES.iter().any(|(a, b)| (u32::from(Ipv4Addr::from(*a))..=u32::from(Ipv4Addr::from(*b))).contains(&n))
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            // Addresses that carry an IPv4 address (mapped, compatible, NAT64, 6to4) are refused
            // altogether: no ordinary site is linked that way.
            s[..5] == [0; 5] || (s[0] == 0x64 && s[1] == 0xff9b) || s[0] == 0x2002
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xff80) == 0xfe80 // link-local and the old site-local range
                || (s[0] & 0xff00) == 0xff00
        }
    }
}

/// The host as WebKit writes it, without the dot at the end.
pub fn host_key(u: &Url) -> Option<String> {
    let h = u.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    (!h.is_empty()).then_some(h)
}

/// The host, if it is on this computer or in the local network (as far as the name tells).
pub fn local_host(u: &Url) -> Option<String> {
    let key = host_key(u)?;
    let local = match u.host()? {
        Host::Ipv4(ip) => is_local_ip(ip.into()),
        Host::Ipv6(ip) => is_local_ip(ip.into()),
        // A name without a dot ("router", "nas") is looked up in the local network.
        Host::Domain(_) => !key.contains('.') || LOCAL_NAMES.iter().any(|n| key == *n || key.strip_suffix(n).is_some_and(|r| r.ends_with('.'))),
    };
    local.then_some(key)
}

const SCHEME: &str = "^[^:/]+://([^/]*@)?";
const PORT: &str = "(:[0-9]+)?/";

fn escape(s: &str) -> String {
    s.chars().flat_map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':' { vec![c] } else { vec!['\\', c] }).collect()
}

/// `lo..=hi` as patterns without "|", which content rules do not know.
fn byte_patterns(lo: u8, hi: u8) -> Vec<String> {
    if (lo, hi) == (0, 255) {
        return vec!["[0-9]+".into()];
    }
    let mut out = Vec::new();
    let mut n = lo as u16;
    while n <= hi as u16 {
        if n % 10 == 0 && n >= 10 && n + 9 <= hi as u16 {
            out.push(format!("{}[0-9]", n / 10));
            n += 10;
        } else {
            out.push(n.to_string());
            n += 1;
        }
    }
    out
}

/// Patterns for the local hosts, as the URL parser of WebKit writes them (127.1 and 0x7f000001 have
/// become 127.0.0.1 by then).
fn host_patterns() -> Vec<String> {
    let mut out: Vec<String> = LOCAL_NAMES.iter().map(|n| format!(r"([^/@]*\.)?{}\.?", escape(n))).collect();
    out.push(r"[^/.:@\[]+\.?".into());
    for (a, b) in V4_RANGES {
        // Every range above is "fixed bytes, one byte from-to, anything".
        let mut heads = vec![String::new()];
        for i in 0..4 {
            let dot = if i == 0 { "" } else { r"\." };
            let parts = byte_patterns(a[i], b[i]);
            heads = heads.iter().flat_map(|h| parts.iter().map(move |p| format!("{h}{dot}{p}"))).collect();
        }
        out.extend(heads);
    }
    for p in ["::", "64:ff9b:", "2002:", "f[cd][0-9a-f][0-9a-f]:", "fe[89a-f][0-9a-f]:", "ff[0-9a-f][0-9a-f]:"] {
        out.push(format!(r"\[{p}[0-9a-f:.]*\]"));
    }
    out
}

/// The content rules (WebKit's JSON format) of a web view. `granted`: the local host the user opened
/// in it; only pages of that host may load from it. `app_origin` stays blocked even then.
/// `test_public`: an origin that E2E tests treat like a site on the internet.
pub fn rules(granted: Option<&str>, app_origin: &str, test_public: Option<&str>) -> String {
    let block = |filter: String| serde_json::json!({ "trigger": { "url-filter": filter }, "action": { "type": "block" } });
    let mut list: Vec<serde_json::Value> = host_patterns().into_iter().map(|h| block(format!("{SCHEME}{h}{PORT}"))).collect();
    // The app's own schemes: only a Tauri child view knows them, and a page has no use for them.
    for s in ["ipc", "tauri", "asset", crate::music::SCHEME] {
        list.push(block(format!("^{}:", escape(s))));
    }
    if let Some(p) = test_public {
        list.push(serde_json::json!({ "trigger": { "url-filter": format!("^{}/", escape(p)) }, "action": { "type": "ignore-previous-rules" } }));
    }
    if let Some(h) = granted {
        let f = format!(r"{SCHEME}{}\.?{PORT}", escape(h));
        list.push(serde_json::json!({ "trigger": { "url-filter": f, "if-top-url": [f] }, "action": { "type": "ignore-previous-rules" } }));
    }
    if let Some(port) = Url::parse(app_origin).ok().and_then(|u| u.port_or_known_default()) {
        for h in [r"([^/@]*\.)?localhost\.?", r"127\.[0-9]+\.[0-9]+\.[0-9]+", r"0\.0\.0\.0", r"\[::[0-9a-f:.]*\]"] {
            list.push(block(format!("{SCHEME}{h}:{port}/")));
        }
    }
    serde_json::Value::Array(list).to_string()
}

/// The same block for Chromium (WebView2 on Windows), where content rules do not exist: names and
/// addresses that must not be reached are "not found", for every kind of request.
pub fn chromium_resolver_rules(granted: Option<&str>) -> String {
    let mut out = Vec::new();
    if let Some(h) = granted {
        // EXCLUDE wins over every MAP.
        out.push(format!("EXCLUDE {h}"));
        out.push(format!("EXCLUDE {}", h.trim_matches(['[', ']'])));
    }
    let mut map = |p: String| out.push(format!("MAP {p} ~NOTFOUND"));
    for n in LOCAL_NAMES {
        map(n.to_string());
        map(format!("*.{n}"));
    }
    for (a, b) in V4_RANGES {
        let i = (0..4).find(|&i| a[i] != b[i]).unwrap_or(3);
        let head: String = a[..i].iter().map(|x| format!("{x}.")).collect();
        if (a[i], b[i]) == (0, 255) {
            map(format!("{head}*"));
        } else {
            (a[i]..=b[i]).for_each(|x| map(format!("{head}{x}.*")));
        }
    }
    for p in ["::*", "64:ff9b:*", "2002:*", "fc??:*", "fd??:*", "fe8?:*", "fe9?:*", "fea?:*", "feb?:*", "fec?:*", "fed?:*", "fee?:*", "fef?:*", "ff??:*"] {
        map(p.to_string());
        map(format!("[{p}]"));
    }
    out.join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCAL: &[&str] = &[
        "http://localhost/", "http://LOCALHOST.:3000/x", "https://a.b.localhost/", "http://127.0.0.1/", "http://127.1:80/", "http://127.255.0.9:47392/", "http://2130706433/", "http://0x7f.1/",
        "http://0x7f000001/", "http://0177.0.0.1/", "http://0/", "http://0.0.0.0:8080/", "http://[::1]/", "http://[::]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:192.168.1.1]:81/",
        "http://[0:0:0:0:0:0:0:1]/", "http://[::127.0.0.1]/", "http://[64:ff9b::7f00:1]/", "http://[2002:7f00:1::]/", "http://10.0.0.1/", "http://172.16.0.1/", "http://172.20.0.1/",
        "http://172.31.255.255/", "http://192.168.178.1/", "http://169.254.169.254/latest/", "http://100.64.0.1/", "http://100.70.1.2/", "http://100.99.1.2/", "http://100.127.255.255/", "http://[fd7a:115c:a1e0::1]/", "http://[fc00::1]/",
        "http://[fe80::1]/", "http://[fec0::1]/", "http://[ff02::fb]/", "http://printer.local/", "http://printer.local./", "http://router/", "http://nas:5000/", "https://box.tail1234.ts.net/", "https://box.tail1234.ts.net:3100/me/",
        "http://x.home.arpa/", "http://host.docker.internal/", "http://user:pw@127.0.0.1/", "http://user@localhost:3000/", "ws://127.0.0.1:9/ws", "wss://localhost/ws", "http://198.18.0.1/", "http://192.0.0.8/", "http://224.0.0.251/", "http://255.255.255.255/", "http://239.255.255.250:1900/",
    ];
    const PUBLIC: &[&str] = &[
        "https://example.org/", "https://example.org/?u=http://127.0.0.1/", "https://example.org/http://localhost/", "https://localhost.example.org/", "https://127.0.0.1.example.org/", "https://10.example.org/",
        "http://8.8.8.8/", "http://11.0.0.1/", "http://100.63.255.255/", "http://100.128.0.1/", "http://100.1.0.1/", "http://172.15.0.1/", "http://172.32.0.1/", "http://192.167.0.1/", "http://192.0.1.1/", "http://169.253.0.1/", "http://198.17.0.1/", "http://198.20.0.1/", "http://223.255.255.255/",
        "https://[2606:4700::1111]/", "https://mylocalhost.org/", "https://ts.net.example.org/", "https://user:12@example.org/", "https://local.example/", "https://127.org/", "wss://example.org/ws",
    ];

    fn blocked_by_rules(json: &str, url: &str, top: &str) -> bool {
        // What WebKit does with these rules: the last match decides.
        let list: Vec<serde_json::Value> = serde_json::from_str(json).unwrap();
        let hit = |f: &serde_json::Value, u: &str| regex::RegexBuilder::new(f.as_str().unwrap()).case_insensitive(true).build().unwrap().is_match(u);
        list.iter().fold(false, |blocked, r| {
            let t = &r["trigger"];
            if !hit(&t["url-filter"], url) || t["if-top-url"].as_array().is_some_and(|a| !a.iter().any(|f| hit(f, top))) {
                blocked
            } else {
                r["action"]["type"] == "block"
            }
        })
    }

    #[test]
    fn local_addresses_in_every_spelling() {
        let rules = rules(None, "http://localhost:47391", None);
        for raw in LOCAL {
            let u = Url::parse(raw).unwrap();
            assert!(local_host(&u).is_some(), "{raw}");
            assert!(blocked_by_rules(&rules, u.as_str(), "https://example.org/"), "rules let {raw} pass ({u})");
        }
        for raw in PUBLIC {
            let u = Url::parse(raw).unwrap();
            assert_eq!(local_host(&u), None, "{raw}");
            assert!(!blocked_by_rules(&rules, u.as_str(), "https://example.org/"), "rules block {raw}");
        }
    }

    #[test]
    fn rules_and_address_check_agree_on_ipv4() {
        let rules = rules(None, "http://localhost:47391", None);
        let re: Vec<regex::Regex> = serde_json::from_str::<Vec<serde_json::Value>>(&rules).unwrap().iter().map(|r| regex::Regex::new(r["trigger"]["url-filter"].as_str().unwrap()).unwrap()).collect();
        for a in 0..=255u8 {
            for b in 0..=255u8 {
                for c in [0u8, 1, 255] {
                    let ip = Ipv4Addr::new(a, b, c, 7);
                    let url = format!("http://{ip}:8080/x");
                    assert_eq!(is_local_ip(ip.into()), re.iter().any(|r| r.is_match(&url)), "{ip}");
                }
            }
        }
    }

    #[test]
    fn an_opened_local_host_is_open_only_to_its_own_pages() {
        let r = rules(Some("127.0.0.1"), "http://localhost:47391", None);
        let local = "http://127.0.0.1:3000/";
        assert!(!blocked_by_rules(&r, "http://127.0.0.1:3000/api", local));
        assert!(!blocked_by_rules(&r, "ws://127.0.0.1:4000/ws", local), "other ports of the same host");
        assert!(blocked_by_rules(&r, "http://127.0.0.1:3000/api", "https://example.org/"), "a public page in that tab");
        assert!(blocked_by_rules(&r, "http://localhost:3000/", local), "another local name");
        assert!(blocked_by_rules(&r, "http://192.168.1.1/", local));
        assert!(blocked_by_rules(&r, "http://127.0.0.1:47391/", local), "the app itself");
        let r = rules(Some("[::1]"), "http://localhost:47391", None);
        assert!(!blocked_by_rules(&r, "http://[::1]:3000/", "http://[::1]:3000/"));
        assert!(blocked_by_rules(&r, "http://[::1]:47391/", "http://[::1]:3000/"));
        // A dot is a dot, not "any character".
        let r = rules(Some("a.localhost"), "http://localhost:47391", None);
        assert!(blocked_by_rules(&r, "http://aXlocalhost/", "http://a.localhost/"));
    }

    #[test]
    fn chromium_rules_name_the_same_places() {
        let r = chromium_resolver_rules(Some("[::1]"));
        for want in ["MAP localhost ~NOTFOUND", "MAP *.ts.net ~NOTFOUND", "MAP 127.* ~NOTFOUND", "MAP 100.64.* ~NOTFOUND", "MAP 100.127.* ~NOTFOUND", "MAP 172.31.* ~NOTFOUND", "MAP 192.168.* ~NOTFOUND", "MAP [::*] ~NOTFOUND", "EXCLUDE ::1", "EXCLUDE [::1]"] {
            assert!(r.contains(want), "{want}");
        }
        assert!(!r.contains("100.63") && !r.contains("172.32") && !r.contains('"'));
    }
}
