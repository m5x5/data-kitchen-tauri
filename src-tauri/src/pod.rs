//! The embedded offline pod: a bundled `sparq-lws-core` sidecar on a stable loopback port.
//!
//! Lifecycle: seed (first run) → rebase (if the port changed) → spawn with a clean, explicit
//! environment → ready (JSON ready line on stdout, or GET /livez) → running. Stop sends SIGTERM,
//! then SIGKILL after a grace period. A pid file plus a watchdog process (this executable in
//! `--dk-pod-watchdog` mode, woken by kqueue when the app dies) make sure no sparq process
//! outlives the app, even if the app is killed with SIGKILL.
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::seed;

pub const READY_TIMEOUT: Duration = Duration::from_secs(20);
pub const STOP_GRACE: Duration = Duration::from_secs(5);

#[derive(Clone, Debug)]
pub struct PodSettings {
    pub owner_web_id: String,
    pub trusted_issuers: Vec<String>,
    pub preferred_port: u16,
    pub cors_origins: Vec<String>,
    pub ssrf_allow_ipv4: String,
    /// Test-only: extra CA for the token verifier, and loopback issuer fetches.
    pub extra_ca_file: Option<PathBuf>,
    pub allow_loopback: bool,
}

#[derive(Clone, Debug)]
pub struct PodPaths {
    pub bin: PathBuf,
    pub data_dir: PathBuf,
    pub log_file: PathBuf,
    /// Executable to run as watchdog (`<exe> --dk-pod-watchdog <app pid> <pod pid>`); None = no watchdog.
    pub watchdog_exe: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PodState {
    Stopped,
    Starting,
    Running,
    Stopping,
    Failed,
    Unavailable,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodStatus {
    pub state: PodState,
    pub port: Option<u16>,
    pub base_url: Option<String>,
    /// The pod itself ("./" in the address bar): <base>/me/
    pub pod_url: Option<String>,
    pub pid: Option<u32>,
    pub error: Option<String>,
    pub started_at: Option<u64>,
    pub ready_ms: Option<u64>,
    pub data_dir: String,
    pub log_file: String,
    pub owner_web_id: String,
    pub trusted_issuers: Vec<String>,
    pub mirror_failures: u32,
    pub last_mirror_failure: Option<String>,
    pub port_changed_from: Option<u16>,
    pub seeded: bool,
}

struct Inner {
    child: Option<Child>,
    watchdog: Option<Child>,
    status: PodStatus,
    settings: PodSettings,
    generation: u64,
}

pub type Listener = Arc<dyn Fn(&PodStatus) + Send + Sync>;

#[derive(Clone)]
pub struct PodManager {
    inner: Arc<Mutex<Inner>>,
    paths: PodPaths,
    listener: Arc<Mutex<Option<Listener>>>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn port_is_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

pub fn free_port() -> Option<u16> {
    TcpListener::bind(("127.0.0.1", 0)).ok().and_then(|l| l.local_addr().ok()).map(|a| a.port())
}

/// Minimal HTTP GET on loopback (no TLS, no dependencies): returns the status code.
/// Reveal the pod's own data folder in Finder or the file manager (never launches anything). The path
/// comes from the manager, never from the frontend.
pub fn reveal_folder_command(dir: &std::path::Path) -> std::process::Command {
    crate::platform::reveal_command(dir)
}

pub fn http_status(port: u16, path: &str, timeout: Duration) -> Option<u16> {
    let mut s = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), timeout).ok()?;
    s.set_read_timeout(Some(timeout)).ok()?;
    s.set_write_timeout(Some(timeout)).ok()?;
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").ok()?;
    let mut buf = [0u8; 64];
    let n = s.read(&mut buf).ok()?;
    let head = String::from_utf8_lossy(&buf[..n]);
    head.split_whitespace().nth(1)?.parse().ok()
}

pub fn pid_alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as i32, 0) == 0 }
}

/// Executable path of a pid (macOS proc_pidpath, Linux /proc), to make sure we only ever kill our own sparq.
#[cfg(target_os = "macos")]
pub fn pid_path(pid: u32) -> Option<PathBuf> {
    let mut buf = vec![0u8; 4096];
    let n = unsafe { libc::proc_pidpath(pid as i32, buf.as_mut_ptr() as *mut libc::c_void, buf.len() as u32) };
    if n <= 0 {
        return None;
    }
    buf.truncate(n as usize);
    Some(PathBuf::from(String::from_utf8_lossy(&buf).to_string()))
}

#[cfg(target_os = "linux")]
pub fn pid_path(pid: u32) -> Option<PathBuf> {
    let p = fs::read_link(format!("/proc/{pid}/exe")).ok()?;
    // Linux adds this when the file was replaced or its AppImage is gone.
    Some(p.to_str().and_then(|s| s.strip_suffix(" (deleted)")).map(PathBuf::from).unwrap_or(p))
}

impl PodManager {
    /// Reveal this pod's data folder in Finder.
    pub fn reveal_data_dir(&self) -> Result<(), String> {
        let dir = &self.paths.data_dir;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let st = reveal_folder_command(dir).status().map_err(|e| e.to_string())?;
        if st.success() { Ok(()) } else { Err(format!("the folder could not be shown: {st}")) }
    }

    pub fn data_dir(&self) -> &std::path::Path {
        &self.paths.data_dir
    }

    pub fn new(paths: PodPaths, settings: PodSettings) -> Self {
        let status = PodStatus {
            state: if paths.bin.exists() { PodState::Stopped } else { PodState::Unavailable },
            port: None,
            base_url: None,
            pod_url: None,
            pid: None,
            error: if paths.bin.exists() { None } else { Some(format!("pod binary not found at {}", paths.bin.display())) },
            started_at: None,
            ready_ms: None,
            data_dir: paths.data_dir.display().to_string(),
            log_file: paths.log_file.display().to_string(),
            owner_web_id: settings.owner_web_id.clone(),
            trusted_issuers: settings.trusted_issuers.clone(),
            mirror_failures: 0,
            last_mirror_failure: None,
            port_changed_from: None,
            seeded: false,
        };
        PodManager {
            inner: Arc::new(Mutex::new(Inner { child: None, watchdog: None, status, settings, generation: 0 })),
            paths,
            listener: Arc::new(Mutex::new(None)),
        }
    }

    pub fn set_listener(&self, l: Listener) {
        *self.listener.lock().unwrap() = Some(l);
    }

    fn notify(&self, st: &PodStatus) {
        let l = self.listener.lock().unwrap().clone();
        if let Some(l) = l {
            l(st)
        }
    }

    pub fn status(&self) -> PodStatus {
        self.inner.lock().unwrap().status.clone()
    }

    pub fn settings(&self) -> PodSettings {
        self.inner.lock().unwrap().settings.clone()
    }

    pub fn update_settings(&self, s: PodSettings) {
        let mut g = self.inner.lock().unwrap();
        g.status.owner_web_id = s.owner_web_id.clone();
        g.status.trusted_issuers = s.trusted_issuers.clone();
        g.settings = s;
    }

    fn pid_file(&self) -> PathBuf {
        self.paths.data_dir.join("sparq.pid")
    }

    /// Kill a sparq left over from a crashed run (pid file), but only if that pid is really
    /// our pod binary. Returns the killed pid.
    pub fn cleanup_stale(&self) -> Option<u32> {
        let pid: u32 = fs::read_to_string(self.pid_file()).ok()?.trim().parse().ok()?;
        let _ = fs::remove_file(self.pid_file());
        if !pid_alive(pid) {
            return None;
        }
        let exe = pid_path(pid)?;
        let ours = exe.file_name() == self.paths.bin.file_name()
            || fs::canonicalize(&exe).ok() == fs::canonicalize(&self.paths.bin).ok();
        if !ours {
            return None;
        }
        terminate(pid, STOP_GRACE);
        Some(pid)
    }

    fn last_port(&self) -> Option<u16> {
        let base = fs::read_to_string(self.paths.data_dir.join("base-url")).ok()?;
        url::Url::parse(base.trim()).ok()?.port()
    }

    fn choose_port(&self, preferred: u16) -> (u16, Option<u16>) {
        let wanted = self.last_port().unwrap_or(preferred);
        if port_is_free(wanted) {
            return (wanted, None);
        }
        if wanted != preferred && port_is_free(preferred) {
            return (preferred, Some(wanted));
        }
        (free_port().unwrap_or(0), Some(wanted))
    }

    fn env(&self, s: &PodSettings, port: u16) -> Vec<(String, String)> {
        let root = self.paths.data_dir.join("root");
        let mut env = vec![
            ("PSS_SPARQ_BACKEND", "embedded".to_string()),
            ("SOLID_SERVER_BIND", format!("127.0.0.1:{port}")),
            ("SOLID_SERVER_BASE_URL", format!("http://127.0.0.1:{port}")),
            ("SOLID_SERVER_IMPORT_CSS_DIR", root.display().to_string()),
            ("SOLID_SERVER_CSS_MIRROR_DIR", root.display().to_string()),
            ("SOLID_SERVER_BLOB_DIR", self.paths.data_dir.join("blobs").display().to_string()),
            ("SOLID_SERVER_TRUSTED_ISSUER", s.trusted_issuers.join(",")),
            ("SOLID_SERVER_AUDIENCE", "solid".to_string()),
            ("SOLID_SERVER_ALLOW_MISSING_ATH", "1".to_string()),
            ("SOLID_SERVER_READY_STDOUT", "1".to_string()),
            ("SOLID_SERVER_MAX_BODY_BYTES", "268435456".to_string()),
        ];
        if !s.cors_origins.is_empty() {
            env.push(("SOLID_SERVER_CORS_ORIGINS", s.cors_origins.join(",")));
        }
        if !s.ssrf_allow_ipv4.trim().is_empty() {
            env.push(("SOLID_OIDC_SSRF_ALLOW_IPV4", s.ssrf_allow_ipv4.trim().to_string()));
        }
        if let Some(ca) = &s.extra_ca_file {
            env.push(("SOLID_SERVER_EXTRA_CA_FILE", ca.display().to_string()));
        }
        if s.allow_loopback {
            env.push(("SOLID_SERVER_ALLOW_LOOPBACK", "1".to_string()));
        }
        // Keep only what a process needs from the parent; never leak e.g. SOLID_* from a shell.
        for k in ["HOME", "PATH", "TMPDIR", "USER", "LANG"] {
            if let Ok(v) = std::env::var(k) {
                env.push((k, v));
            }
        }
        env.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
    }

    /// Start the pod (blocking until ready or failed). No-op if it already runs.
    pub fn start(&self) -> PodStatus {
        {
            let g = self.inner.lock().unwrap();
            if matches!(g.status.state, PodState::Running | PodState::Starting) {
                return g.status.clone();
            }
        }
        let st = match self.start_inner() {
            Ok(st) => st,
            Err(e) => {
                let mut g = self.inner.lock().unwrap();
                if let Some(mut c) = g.child.take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
                if let Some(mut w) = g.watchdog.take() {
                    let _ = w.kill();
                    let _ = w.wait();
                }
                g.status.state = if self.paths.bin.exists() { PodState::Failed } else { PodState::Unavailable };
                g.status.error = Some(e);
                g.status.pid = None;
                let _ = fs::remove_file(self.pid_file());
                g.status.clone()
            }
        };
        self.notify(&st);
        st
    }

    fn start_inner(&self) -> Result<PodStatus, String> {
        if !self.paths.bin.exists() {
            return Err(format!("pod binary not found at {}", self.paths.bin.display()));
        }
        let settings = self.settings();
        let data = &self.paths.data_dir;
        fs::create_dir_all(data.join("root")).map_err(|e| format!("create data dir: {e}"))?;
        fs::create_dir_all(data.join("blobs")).map_err(|e| format!("create blob dir: {e}"))?;
        if let Some(p) = self.paths.log_file.parent() {
            let _ = fs::create_dir_all(p);
        }
        self.cleanup_stale();

        // Seed on first run; the recorded owner is the one in the ACLs.
        let seeded = seed::seed_if_needed(&data.join("root"), &settings.owner_web_id)?;
        if seeded || seed::recorded_owner(data).is_none() {
            seed::record_owner(data, &settings.owner_web_id)?;
        }
        let owner_in_acls = seed::recorded_owner(data).unwrap_or_default();

        let (port, changed_from) = self.choose_port(settings.preferred_port);
        if port == 0 {
            return Err("no free port on 127.0.0.1".into());
        }
        let base = format!("http://127.0.0.1:{port}");
        let rebased = seed::rebase(data, &base)?;

        {
            let mut g = self.inner.lock().unwrap();
            g.generation += 1;
            g.status = PodStatus {
                state: PodState::Starting,
                port: Some(port),
                base_url: Some(base.clone()),
                pod_url: Some(format!("{base}/{}/", seed::POD_NAME)),
                pid: None,
                error: None,
                started_at: Some(now_ms()),
                ready_ms: None,
                data_dir: data.display().to_string(),
                log_file: self.paths.log_file.display().to_string(),
                owner_web_id: owner_in_acls,
                trusted_issuers: settings.trusted_issuers.clone(),
                mirror_failures: 0,
                last_mirror_failure: None,
                port_changed_from: changed_from,
                seeded,
            };
        }
        self.notify(&self.status());

        let mut log = OpenOptions::new().create(true).append(true).open(&self.paths.log_file).map_err(|e| format!("open log: {e}"))?;
        let _ = writeln!(log, "---- {} starting sparq on {base} (rebased {rebased} files) ----", now_ms());

        let mut cmd = Command::new(&self.paths.bin);
        cmd.env_clear().envs(self.env(&settings, port)).current_dir(data).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        unsafe {
            use std::os::unix::process::CommandExt;
            cmd.pre_exec(|| {
                let lim = libc::rlimit { rlim_cur: 8192, rlim_max: 8192 };
                let mut cur = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
                libc::getrlimit(libc::RLIMIT_NOFILE, &mut cur);
                let want = libc::rlimit { rlim_cur: lim.rlim_cur.min(cur.rlim_max), rlim_max: cur.rlim_max };
                libc::setrlimit(libc::RLIMIT_NOFILE, &want);
                Ok(())
            });
        }
        let t0 = Instant::now();
        let mut child = cmd.spawn().map_err(|e| format!("spawn {}: {e}", self.paths.bin.display()))?;
        let pid = child.id();
        let _ = fs::write(self.pid_file(), pid.to_string());

        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<()>();
        let generation = self.inner.lock().unwrap().generation;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        self.pipe_reader(stdout, log.try_clone().map_err(|e| e.to_string())?, Some(ready_tx), generation, true);
        self.pipe_reader(stderr, log, None, generation, false);

        let watchdog = self.paths.watchdog_exe.as_ref().and_then(|exe| {
            Command::new(exe)
                .arg("--dk-pod-watchdog")
                .arg(std::process::id().to_string())
                .arg(pid.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok()
        });
        {
            let mut g = self.inner.lock().unwrap();
            g.child = Some(child);
            g.watchdog = watchdog;
            g.status.pid = Some(pid);
        }

        // Ready: the JSON ready line, or /livez = 200. Fail fast if the process exits.
        let deadline = t0 + READY_TIMEOUT;
        loop {
            if ready_rx.try_recv().is_ok() || http_status(port, "/livez", Duration::from_millis(300)) == Some(200) {
                break;
            }
            {
                let mut g = self.inner.lock().unwrap();
                if let Some(c) = g.child.as_mut() {
                    if let Ok(Some(code)) = c.try_wait() {
                        drop(g);
                        return Err(format!("sparq exited during start-up ({code}); see {}", self.paths.log_file.display()) + &tail_hint(&self.paths.log_file));
                    }
                }
            }
            if Instant::now() > deadline {
                return Err(format!("sparq did not become ready within {}s", READY_TIMEOUT.as_secs()));
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let mut g = self.inner.lock().unwrap();
        g.status.state = PodState::Running;
        g.status.ready_ms = Some(t0.elapsed().as_millis() as u64);
        Ok(g.status.clone())
    }

    fn pipe_reader<R: Read + Send + 'static>(&self, r: R, mut log: File, ready: Option<std::sync::mpsc::Sender<()>>, generation: u64, is_stdout: bool) {
        let me = self.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(r);
            for line in reader.lines().map_while(Result::ok) {
                let _ = writeln!(log, "{}", crate::applog::redact(&line));
                if let Some(tx) = &ready {
                    if line.contains("\"native-listening\"") || line.starts_with("SOLID_SERVER_READY") {
                        let _ = tx.send(());
                    }
                }
                if line.contains("CSS-MIRROR-FAILED") {
                    let st = {
                        let mut g = me.inner.lock().unwrap();
                        if g.generation != generation {
                            continue;
                        }
                        g.status.mirror_failures += 1;
                        g.status.last_mirror_failure = Some(line.chars().take(400).collect());
                        g.status.clone()
                    };
                    me.notify(&st);
                }
            }
            // stdout closed: the process ended. If nobody asked for it, report a crash.
            if is_stdout {
                std::thread::sleep(Duration::from_millis(100));
                let st = {
                    let mut g = me.inner.lock().unwrap();
                    if g.generation != generation || g.status.state != PodState::Running {
                        return;
                    }
                    let code = g.child.as_mut().and_then(|c| c.try_wait().ok().flatten());
                    g.child = None;
                    if let Some(mut w) = g.watchdog.take() {
                        let _ = w.kill();
                        let _ = w.wait();
                    }
                    g.status.state = PodState::Failed;
                    g.status.pid = None;
                    g.status.error = Some(format!("the pod stopped unexpectedly ({})", code.map(|c| c.to_string()).unwrap_or_else(|| "unknown status".into())));
                    g.status.clone()
                };
                let _ = fs::remove_file(me.pid_file());
                me.notify(&st);
            }
        });
    }

    /// Stop the pod: SIGTERM, then SIGKILL after the grace period. Blocking.
    pub fn stop(&self) -> PodStatus {
        let (child, watchdog) = {
            let mut g = self.inner.lock().unwrap();
            g.generation += 1;
            if g.child.is_some() {
                g.status.state = PodState::Stopping;
            }
            (g.child.take(), g.watchdog.take())
        };
        if let Some(mut c) = child {
            let pid = c.id();
            unsafe { libc::kill(pid as i32, libc::SIGTERM) };
            let t0 = Instant::now();
            loop {
                match c.try_wait() {
                    Ok(Some(_)) => break,
                    _ if t0.elapsed() > STOP_GRACE => {
                        let _ = c.kill();
                        let _ = c.wait();
                        break;
                    }
                    _ => std::thread::sleep(Duration::from_millis(20)),
                }
            }
        }
        if let Some(mut w) = watchdog {
            let _ = w.kill();
            let _ = w.wait();
        }
        let _ = fs::remove_file(self.pid_file());
        let st = {
            let mut g = self.inner.lock().unwrap();
            if g.status.state != PodState::Unavailable {
                g.status.state = PodState::Stopped;
            }
            g.status.pid = None;
            g.status.ready_ms = None;
            g.status.clone()
        };
        self.notify(&st);
        st
    }

    pub fn restart(&self) -> PodStatus {
        self.stop();
        self.start()
    }

    /// Change the owner WebID in the stored ACLs (pod stopped meanwhile) and restart if it ran.
    pub fn set_owner(&self, owner: &str) -> Result<PodStatus, String> {
        seed::validate_owner(owner)?;
        let was_running = matches!(self.status().state, PodState::Running | PodState::Starting);
        self.stop();
        let data = &self.paths.data_dir;
        if data.join("root").join(seed::POD_NAME).is_dir() {
            seed::change_owner(data, owner)?;
        }
        let mut s = self.settings();
        s.owner_web_id = owner.to_string();
        self.update_settings(s);
        Ok(if was_running { self.start() } else { self.status() })
    }
}

fn tail_hint(log: &Path) -> String {
    let Ok(text) = fs::read_to_string(log) else { return String::new() };
    let lines: Vec<_> = text.lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect();
    if lines.is_empty() {
        String::new()
    } else {
        format!(": {}", lines.join(" | ").chars().take(500).collect::<String>())
    }
}

/// SIGTERM, wait, SIGKILL.
pub fn terminate(pid: u32, grace: Duration) {
    unsafe { libc::kill(pid as i32, libc::SIGTERM) };
    let t0 = Instant::now();
    while pid_alive(pid) && t0.elapsed() < grace {
        std::thread::sleep(Duration::from_millis(20));
    }
    if pid_alive(pid) {
        unsafe { libc::kill(pid as i32, libc::SIGKILL) };
    }
}

/// Watchdog mode on Linux: the same with pidfd, or a look every half second on kernels without it.
#[cfg(target_os = "linux")]
pub fn run_watchdog(app_pid: u32, pod_pid: u32) -> ! {
    unsafe {
        let open = |pid: u32| libc::syscall(libc::SYS_pidfd_open, pid as libc::pid_t, 0) as i32;
        let mut fds = [app_pid, pod_pid].map(|p| libc::pollfd { fd: open(p), events: libc::POLLIN, revents: 0 });
        // Checked after opening: a pid that is gone has no pidfd and is not alive.
        while pid_alive(app_pid) && pid_alive(pod_pid) {
            let wait = if fds.iter().all(|f| f.fd >= 0) { -1 } else { 500 };
            if libc::poll(fds.as_mut_ptr(), 2, wait) > 0 {
                break;
            }
        }
        let pod_ended = fds[1].revents != 0 || !pid_alive(pod_pid);
        if !pod_ended {
            terminate(pod_pid, STOP_GRACE);
        }
        libc::_exit(0)
    }
}

/// Watchdog mode: wait (kqueue, no polling) until either the app or the pod exits; if the app
/// died first, stop the pod. Runs as `<app exe> --dk-pod-watchdog <app pid> <pod pid>`.
#[cfg(target_os = "macos")]
pub fn run_watchdog(app_pid: u32, pod_pid: u32) -> ! {
    unsafe {
        let kq = libc::kqueue();
        let mk = |pid: u32| libc::kevent {
            ident: pid as usize,
            filter: libc::EVFILT_PROC,
            flags: libc::EV_ADD | libc::EV_ONESHOT,
            fflags: libc::NOTE_EXIT,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        let changes = [mk(app_pid), mk(pod_pid)];
        let mut out: [libc::kevent; 2] = std::mem::zeroed();
        // Registering fails for a pid that is already gone: treat as "exited".
        let n = libc::kevent(kq, changes.as_ptr(), 2, std::ptr::null_mut(), 0, std::ptr::null());
        let app_gone = !pid_alive(app_pid);
        if n < 0 || app_gone || !pid_alive(pod_pid) {
            if app_gone && pid_alive(pod_pid) {
                terminate(pod_pid, STOP_GRACE);
            }
            libc::_exit(0);
        }
        loop {
            let got = libc::kevent(kq, std::ptr::null(), 0, out.as_mut_ptr(), 2, std::ptr::null());
            if got < 0 {
                if *libc::__error() == libc::EINTR {
                    continue;
                }
                libc::_exit(1);
            }
            for ev in out.iter().take(got as usize) {
                if ev.ident == app_pid as usize {
                    if pid_alive(pod_pid) {
                        terminate(pod_pid, STOP_GRACE);
                    }
                    libc::_exit(0);
                }
                if ev.ident == pod_pid as usize {
                    libc::_exit(0);
                }
            }
        }
    }
}
