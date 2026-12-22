//! What other programs and web pages on this Mac get from the embedded pod, against the real sparq
//! binary: public files can be read, private ones and every change need a login, answers are only
//! shared with the app's own window, and nothing listens outside this Mac.
use data_kitchen_lib::pod::{free_port, PodManager, PodPaths, PodSettings, PodState};
use std::io::{Read, Write};
use std::net::{TcpStream, UdpSocket};
use std::path::PathBuf;
use std::time::Duration;

const APP: &str = "http://localhost:47391";
const TTL: &str = "Content-Type: text/turtle\r\n";

/// One raw request without a login; returns the status and the lower-cased response head.
fn send(port: u16, method: &str, path: &str, headers: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(2)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    write!(s, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n{body}", body.len()).unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).unwrap();
    let text = String::from_utf8_lossy(&buf).to_string();
    let head = text.split("\r\n\r\n").next().unwrap().to_lowercase();
    (head.split_whitespace().nth(1).unwrap().parse().unwrap(), head)
}

fn allow_origin(head: &str) -> Option<String> {
    head.lines().find_map(|l| l.strip_prefix("access-control-allow-origin:")).map(|v| v.trim().to_string())
}

#[test]
fn outsiders_get_public_files_only() {
    let d = tempfile::tempdir().unwrap();
    let port = free_port().unwrap();
    let m = PodManager::new(
        PodPaths {
            bin: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(if cfg!(target_os = "macos") { "binaries/sparq-lws-core-aarch64-apple-darwin" } else { "binaries/sparq-lws-core-x86_64-unknown-linux-gnu" }),
            data_dir: d.path().join("pod"),
            log_file: d.path().join("logs/pod.log"),
            watchdog_exe: None,
        },
        PodSettings {
            owner_web_id: "https://id.example/profile/card#me".into(),
            trusted_issuers: vec!["https://idp.example/".into()],
            preferred_port: port,
            cors_origins: vec![APP.into()],
            ssrf_allow_ipv4: String::new(),
            extra_ca_file: None,
            allow_loopback: false,
        },
    );
    let st = m.start();
    assert_eq!(st.state, PodState::Running, "{:?}", st.error);
    let port = st.port.unwrap();
    let status = |method: &str, path: &str, headers: &str, body: &str| send(port, method, path, headers, body).0;

    // Reading without a login.
    assert_eq!(status("GET", "/me/public/test.ttl", "", ""), 200);
    for path in ["/me/", "/me/settings/prefs.ttl", "/me/.acl", "/me/public/.acl"] {
        assert_eq!(status("GET", path, "", ""), 401, "GET {path}");
    }
    assert_eq!(status("GET", "/me/settings/prefs.ttl", "Authorization: Bearer made-up\r\n", ""), 401, "made-up token");
    assert_eq!(status("GET", "/me/settings/prefs.ttl", &format!("Origin: {APP}\r\n"), ""), 401, "the app's origin is no login");

    // Changing anything without a login, also in the public folder and the permissions.
    for path in ["/me/public/new.ttl", "/me/public/test.ttl", "/me/.acl", "/me/public/.acl"] {
        assert_eq!(status("PUT", path, TTL, "<#a> <#b> <#c>."), 401, "PUT {path}");
    }
    assert_eq!(status("DELETE", "/me/public/test.ttl", "", ""), 401);
    assert_eq!(status("POST", "/me/public/", TTL, "<#a> <#b> <#c>."), 401);
    assert_eq!(status("GET", "/me/public/test.ttl", "", ""), 200, "still there");

    // Only the app's window may read answers in a web view or browser.
    let origin_for = |o: &str| allow_origin(&send(port, "GET", "/me/public/test.ttl", &format!("Origin: {o}\r\n"), "").1);
    assert_eq!(origin_for(APP).as_deref(), Some(APP));
    for o in ["https://evil.example", "http://localhost:1", "null"] {
        assert_eq!(origin_for(o), None, "{o}");
    }

    // Not reachable over the network: this Mac's own LAN address refuses the connection.
    // (connect() on a UDP socket only picks the route; nothing is sent.)
    let lan = UdpSocket::bind("0.0.0.0:0").and_then(|s| { s.connect("192.0.2.1:9")?; s.local_addr() }).map(|a| a.ip());
    match lan {
        Ok(ip) if !ip.is_loopback() && !ip.is_unspecified() => assert!(TcpStream::connect_timeout(&(ip, port).into(), Duration::from_secs(1)).is_err(), "pod answers on {ip}"),
        _ => eprintln!("no network: LAN check skipped"),
    }
    m.stop();
}
