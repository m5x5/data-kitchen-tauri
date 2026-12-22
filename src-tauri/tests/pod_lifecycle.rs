//! Sidecar lifecycle against the real bundled sparq binary: start on a free/stable port, health
//! check, restart, stop, port conflict, stale-pid cleanup, watchdog after SIGKILL of the "app",
//! data persistence. Every process started here is stopped here (by PID).
use data_kitchen_lib::pod::{free_port, http_status, pid_alive, PodManager, PodPaths, PodSettings, PodState};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

const OWNER: &str = "https://id.example/profile/card#me";

fn bin() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(if cfg!(target_os = "macos") { "binaries/sparq-lws-core-aarch64-apple-darwin" } else { "binaries/sparq-lws-core-x86_64-unknown-linux-gnu" })
}

fn manager(dir: &std::path::Path, port: u16, watchdog: Option<PathBuf>) -> PodManager {
    PodManager::new(
        PodPaths { bin: bin(), data_dir: dir.join("pod"), log_file: dir.join("logs/pod.log"), watchdog_exe: watchdog },
        PodSettings {
            owner_web_id: OWNER.into(),
            trusted_issuers: vec!["https://idp.example/".into()],
            preferred_port: port,
            cors_origins: vec!["http://localhost:47391".into()],
            ssrf_allow_ipv4: String::new(),
            extra_ca_file: None,
            allow_loopback: false,
        },
    )
}

fn get(port: u16, path: &str) -> Option<u16> {
    http_status(port, path, Duration::from_secs(2))
}

fn wait_dead(pid: u32, secs: u64) -> bool {
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(secs) {
        if !pid_alive(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    !pid_alive(pid)
}

#[test]
fn start_health_restart_stop_persist() {
    let d = tempfile::tempdir().unwrap();
    let port = free_port().unwrap();
    let m = manager(d.path(), port, None);
    let st = m.start();
    assert_eq!(st.state, PodState::Running, "{:?}", st.error);
    assert_eq!(st.port, Some(port));
    assert_eq!(st.pod_url.as_deref(), Some(format!("http://127.0.0.1:{port}/me/").as_str()));
    assert!(st.seeded);
    let pid1 = st.pid.unwrap();
    assert_eq!(get(port, "/livez"), Some(200));
    assert_eq!(get(port, "/me/public/test.ttl"), Some(200), "public data readable");
    assert_eq!(get(port, "/me/settings/prefs.ttl"), Some(401), "private data needs a login");
    // pid file written
    assert_eq!(std::fs::read_to_string(d.path().join("pod/sparq.pid")).unwrap().trim(), pid1.to_string());
    // a second start is a no-op
    assert_eq!(m.start().pid, Some(pid1));

    let st = m.restart();
    assert_eq!(st.state, PodState::Running);
    let pid2 = st.pid.unwrap();
    assert_ne!(pid1, pid2);
    assert!(wait_dead(pid1, 3), "old process gone after restart");
    assert_eq!(st.port, Some(port), "port stays stable");
    assert!(!st.seeded, "no re-seed on restart");

    let st = m.stop();
    assert_eq!(st.state, PodState::Stopped);
    assert!(wait_dead(pid2, 3), "process gone after stop");
    assert_eq!(get(port, "/livez"), None);
    assert!(!d.path().join("pod/sparq.pid").exists());
    // data dir layout
    assert!(d.path().join("pod/root/me/profile/card$.ttl").exists());
    assert_eq!(std::fs::read_to_string(d.path().join("pod/base-url")).unwrap(), format!("http://127.0.0.1:{port}"));
    assert!(std::fs::read_to_string(d.path().join("logs/pod.log")).unwrap().contains("starting sparq"));
}

#[test]
fn port_conflict_moves_and_rebases() {
    let d = tempfile::tempdir().unwrap();
    let port = free_port().unwrap();
    let m = manager(d.path(), port, None);
    assert_eq!(m.start().state, PodState::Running);
    m.stop();
    // Someone else takes the port.
    let blocker = listen_reuse(port);
    let st = m.start();
    assert_eq!(st.state, PodState::Running, "{:?}", st.error);
    let new_port = st.port.unwrap();
    assert_ne!(new_port, port);
    assert_eq!(st.port_changed_from, Some(port));
    assert_eq!(get(new_port, "/me/public/test.ttl"), Some(200));
    let card = std::fs::read_to_string(d.path().join("pod/base-url")).unwrap();
    assert_eq!(card, format!("http://127.0.0.1:{new_port}"));
    let pid = st.pid.unwrap();
    m.stop();
    assert!(wait_dead(pid, 3));
    drop(blocker);
}

#[test]
fn missing_binary_is_unavailable() {
    let d = tempfile::tempdir().unwrap();
    let m = PodManager::new(
        PodPaths { bin: d.path().join("nope"), data_dir: d.path().join("pod"), log_file: d.path().join("pod.log"), watchdog_exe: None },
        PodSettings { owner_web_id: OWNER.into(), trusted_issuers: vec![], preferred_port: free_port().unwrap(), cors_origins: vec![], ssrf_allow_ipv4: String::new(), extra_ca_file: None, allow_loopback: false },
    );
    let st = m.start();
    assert_eq!(st.state, PodState::Unavailable);
    assert!(st.error.unwrap().contains("not found"));
}

#[test]
fn stale_pid_cleanup_only_kills_our_binary() {
    let d = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(d.path().join("pod")).unwrap();
    let m = manager(d.path(), free_port().unwrap(), None);
    // An unrelated process in the pid file must survive.
    let mut sleeper = Command::new("/bin/sleep").arg("30").spawn().unwrap();
    std::fs::write(d.path().join("pod/sparq.pid"), sleeper.id().to_string()).unwrap();
    assert_eq!(m.cleanup_stale(), None);
    assert!(pid_alive(sleeper.id()));
    sleeper.kill().unwrap();
    sleeper.wait().unwrap();
    // A leftover sparq (started outside the manager, like after a crash) is stopped.
    let port = free_port().unwrap();
    let mut orphan = Command::new(bin())
        .env_clear()
        .env("PSS_SPARQ_BACKEND", "embedded")
        .env("SOLID_SERVER_BIND", format!("127.0.0.1:{port}"))
        .env("SOLID_SERVER_BASE_URL", format!("http://127.0.0.1:{port}"))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let t0 = Instant::now();
    while get(port, "/livez") != Some(200) && t0.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    std::fs::write(d.path().join("pod/sparq.pid"), orphan.id().to_string()).unwrap();
    assert_eq!(m.cleanup_stale(), Some(orphan.id()));
    let _ = orphan.wait();
    assert_eq!(get(port, "/livez"), None);
}

#[test]
fn watchdog_stops_pod_when_app_dies() {
    // Simulate the app with a child process (`sleep`), the pod with sparq, and run the real
    // watchdog mode of the app binary between them. Kill -9 the "app": the pod must stop.
    let exe = PathBuf::from(env!("CARGO_BIN_EXE_data-kitchen"));
    let port = free_port().unwrap();
    let mut app = Command::new("/bin/sleep").arg("60").spawn().unwrap();
    let mut pod = Command::new(bin())
        .env_clear()
        .env("PSS_SPARQ_BACKEND", "embedded")
        .env("SOLID_SERVER_BIND", format!("127.0.0.1:{port}"))
        .env("SOLID_SERVER_BASE_URL", format!("http://127.0.0.1:{port}"))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let mut wd = Command::new(&exe).arg("--dk-pod-watchdog").arg(app.id().to_string()).arg(pod.id().to_string()).spawn().unwrap();
    let t0 = Instant::now();
    while get(port, "/livez") != Some(200) && t0.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(300));
    assert!(pid_alive(pod.id()));
    unsafe { libc_kill(app.id() as i32, 9) };
    let _ = app.wait();
    let t0 = Instant::now();
    let mut gone = false;
    while t0.elapsed() < Duration::from_secs(8) {
        if let Ok(Some(_)) = pod.try_wait() {
            gone = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    if !gone {
        let _ = pod.kill();
        let _ = pod.wait();
    }
    let _ = wd.wait();
    assert!(gone, "pod survived the app");
}

/// A listener on 127.0.0.1:port with SO_REUSEADDR (the port may still be in TIME_WAIT).
fn listen_reuse(port: u16) -> TcpListener {
    use std::os::fd::FromRawFd;
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0);
        assert!(fd >= 0);
        let one: libc::c_int = 1;
        libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_REUSEADDR, &one as *const _ as *const libc::c_void, std::mem::size_of::<libc::c_int>() as u32);
        let mut addr: libc::sockaddr_in = std::mem::zeroed();
        #[cfg(target_os = "macos")]
        {
            addr.sin_len = std::mem::size_of::<libc::sockaddr_in>() as u8;
        }
        addr.sin_family = libc::AF_INET as libc::sa_family_t;
        addr.sin_port = port.to_be();
        addr.sin_addr.s_addr = u32::from_ne_bytes([127, 0, 0, 1]);
        assert_eq!(libc::bind(fd, &addr as *const _ as *const libc::sockaddr, std::mem::size_of::<libc::sockaddr_in>() as u32), 0, "bind {port}");
        assert_eq!(libc::listen(fd, 8), 0);
        TcpListener::from_raw_fd(fd)
    }
}

extern "C" {
    #[link_name = "kill"]
    fn libc_kill(pid: i32, sig: i32) -> i32;
}

#[test]
fn reveal_folder_uses_open_dash_r_on_the_pod_dir_only() {
    let d = tempfile::tempdir().unwrap();
    let m = manager(d.path(), free_port().unwrap(), None);
    let c = data_kitchen_lib::pod::reveal_folder_command(m.data_dir());
    let args: Vec<_> = c.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    if cfg!(target_os = "macos") {
        assert_eq!(c.get_program(), "/usr/bin/open");
        assert_eq!(args, vec!["-R".to_string(), d.path().join("pod").display().to_string()]);
    } else {
        // The folder itself when it exists, else the one it will be in.
        assert_eq!(c.get_program(), "xdg-open");
        assert_eq!(args, vec![d.path().display().to_string()]);
    }
}

#[test]
fn open_external_refuses_file_urls() {
    assert!(data_kitchen_lib::open_external_url("file:///Users/").is_err());
    assert!(data_kitchen_lib::open_external_url("javascript:alert(1)").is_err());
}

#[test]
fn every_registered_command_is_in_the_app_manifest() {
    // lib.rs generate_handler! and commands.rs must list the same commands, or the release
    // window gets "<command> not allowed".
    let src = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();
    let start = src.find("generate_handler![").unwrap();
    let end = src[start..].find(']').unwrap() + start;
    let mut handler: Vec<String> = src[start + 18..end]
        .split(',')
        .map(|s| s.trim().rsplit("::").next().unwrap().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let mut manifest: Vec<String> = data_kitchen_lib::commands::APP_COMMANDS.iter().map(|s| s.to_string()).collect();
    handler.sort();
    manifest.sort();
    assert_eq!(handler, manifest);
}
