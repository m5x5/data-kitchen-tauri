//! Keeps the window from staying blank or frozen without a word.
//!
//! - The page never arrives (dev server not up, frontend missing): after LOAD_TIMEOUT the window
//!   goes to a small built-in error page with a "Try again" link. Dev builds retry every 2 s.
//! - The page arrived but the app never answered (it calls `app_ready` once its window is drawn):
//!   the usual cause is macOS asking, in a separate Keychain dialog, whether this build may use the
//!   key WebKit keeps for the stored login; WebKit waits for that answer with the page frozen.
//!   After STALL_NOTICE_AFTER a native notice in the window says so. A page that arrived is never
//!   reloaded or replaced, however long it takes: a reload would throw away the load while the user
//!   is still reading the prompt. The notice goes away as soon as the app answers.
//!
//! No false alarms: macOS throttles or suspends timers in hidden windows and while asleep, so only
//! time in which the window is visible and the Mac awake counts; after waking up or becoming
//! visible the count starts again; and once the app has answered after a page load, there is no
//! notice for that load any more.
use base64::Engine;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::AppHandle;

pub const LOAD_TIMEOUT: Duration = Duration::from_secs(20);
pub const STALL_NOTICE_AFTER: Duration = Duration::from_secs(8);
const TICK: Duration = Duration::from_millis(500);
/// A tick that took this long means the process was suspended (sleep) in between.
const SUSPENDED_GAP: Duration = Duration::from_secs(3);

pub const STALL_NOTICE: &str = "Data Kitchen is waiting for macOS.\n\
macOS may be asking whether Data Kitchen may use its key (\u{201c}WebCrypto Master Key\u{201d}). \
This happens after an update or a new build, because macOS treats it as a different program. \
Look for that dialog and choose Always Allow; the window carries on by itself afterwards. \
If there is no such dialog, the window did not start: quit and reopen Data Kitchen.";

#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    Wait,
    ShowErrorPage,
    ShowStallNotice,
    HideStallNotice,
}

/// The watcher's state, advanced by `tick` (pure, for tests).
#[derive(Debug, Default)]
pub struct Watch {
    /// The app's own page began to load (WebKit committed its document).
    pub arrived: bool,
    /// The window shows the app's page (not a login provider's page during a login).
    pub on_app_page: bool,
    /// The app answered (app_ready) since the last page load.
    pub answered: bool,
    /// Time without a page, while awake.
    waiting_for_page: Duration,
    /// Visible, awake time since the page arrived without an answer.
    stalled: Duration,
    was_visible: bool,
    pub notice: bool,
}

impl Watch {
    pub fn page_started(&mut self, ours: bool) {
        self.on_app_page = ours;
        if ours {
            self.arrived = true;
            self.answered = false;
            self.stalled = Duration::ZERO;
        }
    }
    pub fn answered(&mut self) {
        self.answered = true;
    }
    /// `dt`: time since the last tick; `visible`: the window is on screen (not hidden, minimised
    /// or fully covered, display awake).
    pub fn tick(&mut self, dt: Duration, visible: bool) -> Verdict {
        let awake = dt < SUSPENDED_GAP;
        if !awake || (visible && !self.was_visible) {
            self.stalled = Duration::ZERO;
        }
        self.was_visible = visible;
        if self.notice && (self.answered || !self.on_app_page) {
            self.notice = false;
            return Verdict::HideStallNotice;
        }
        if !self.arrived && !self.answered {
            if awake {
                self.waiting_for_page += dt;
            }
            return if self.waiting_for_page >= LOAD_TIMEOUT { Verdict::ShowErrorPage } else { Verdict::Wait };
        }
        if self.on_app_page && !self.answered && visible && awake {
            self.stalled += dt;
            if !self.notice && self.stalled >= STALL_NOTICE_AFTER {
                self.notice = true;
                return Verdict::ShowStallNotice;
            }
        }
        Verdict::Wait
    }
}

#[derive(Default)]
pub struct LoadGuard {
    watch: Mutex<Watch>,
    ready: AtomicBool,
    /// Last known visibility, read on the main thread without ever waiting for it.
    visible: AtomicBool,
    /// How often the notice was shown (E2E checks for false alarms).
    pub notices: AtomicU32,
    /// Set right before we navigate to the error page; lets exactly that one data: navigation through.
    showing_error: AtomicBool,
}

impl LoadGuard {
    /// The app answered: called by the frontend once its window is drawn (and by the E2E runner).
    pub fn mark_ready(&self) {
        self.ready.store(true, Ordering::SeqCst);
        self.watch.lock().unwrap().answered();
    }
    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
    }
    /// A page started loading in the window (on_page_load Started).
    pub fn page_started(&self, url: &str, origin: &str) {
        let ours = url.starts_with(origin);
        if ours {
            eprintln!("[loadguard] page started: {origin}");
        }
        self.watch.lock().unwrap().page_started(ours);
    }
    /// on_navigation: allow a data: URL only if it is our own error page being shown right now.
    pub fn allow_error_navigation(&self, url: &str) -> bool {
        url.starts_with("data:text/html;base64,") && self.showing_error.swap(false, Ordering::SeqCst)
    }

    pub fn watch(self: Arc<Self>, app: AppHandle, origin: String, dev: bool) {
        self.visible.store(true, Ordering::SeqCst);
        std::thread::spawn(move || {
            let mut last = Instant::now();
            let mut last_visible = true;
            loop {
                std::thread::sleep(TICK);
                let now = Instant::now();
                let dt = now - last;
                last = now;
                // Ask the main thread for the window's visibility; never wait for the answer (the
                // main thread may be busy), use the last one we got.
                if let Some(w) = crate::main_window(&app) {
                    let (g, w2) = (self.clone(), w.clone());
                    let _ = w.run_on_main_thread(move || g.visible.store(window_visible(&w2), Ordering::SeqCst));
                }
                let vis = self.visible.load(Ordering::SeqCst);
                if vis != last_visible {
                    eprintln!("[loadguard] window {}", if vis { "visible" } else { "not visible (time not counted)" });
                    last_visible = vis;
                }
                let v = self.watch.lock().unwrap().tick(dt, vis);
                match v {
                    Verdict::Wait => {}
                    Verdict::ShowErrorPage => {
                        eprintln!("[loadguard] the window did not load {origin} within {LOAD_TIMEOUT:?}; showing the retry page");
                        let Some(w) = crate::main_window(&app) else { return };
                        let Ok(url) = error_page_url(&origin, dev).parse() else { return };
                        self.showing_error.store(true, Ordering::SeqCst);
                        let _ = w.navigate(url);
                        return;
                    }
                    Verdict::ShowStallNotice => {
                        eprintln!("[loadguard] the page arrived but the app has not answered for {STALL_NOTICE_AFTER:?} of visible time; showing the keychain notice, not reloading");
                        self.notices.fetch_add(1, Ordering::SeqCst);
                        set_notice(&app, true);
                    }
                    Verdict::HideStallNotice => {
                        eprintln!("[loadguard] the app answers; notice removed");
                        set_notice(&app, false);
                    }
                }
            }
        });
    }
}

/// On the main thread: is the window on screen (visible, not minimised or fully covered)?
fn window_visible(w: &crate::MainWindow) -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSWindow, NSWindowOcclusionState};
        if let Ok(ptr) = w.ns_window() {
            // SAFETY: Tauri hands out the window's NSWindow; this runs on the main thread.
            let win: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
            return win.isVisible() && !win.isMiniaturized() && win.occlusionState().contains(NSWindowOcclusionState::Visible);
        }
    }
    w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false)
}

/// Shows or removes the native notice over the top of the web view (main thread).
fn set_notice(app: &AppHandle, show: bool) {
    let Some(w) = crate::main_window(&app) else { return };
    let w2 = w.clone();
    let _ = w.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        native::set(&w2, show);
        #[cfg(not(target_os = "macos"))]
        let _ = (&w2, show);
    });
}

#[cfg(target_os = "macos")]
mod native {
    use objc2::rc::Retained;
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSAutoresizingMaskOptions, NSBox, NSBoxType, NSColor, NSFont, NSTextField, NSTitlePosition, NSView, NSWindow, NSWindowOrderingMode};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use std::cell::RefCell;

    thread_local! {
        static NOTICE: RefCell<Option<Retained<NSBox>>> = const { RefCell::new(None) };
    }

    pub fn set(w: &crate::MainWindow, show: bool) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        NOTICE.with(|n| {
            if let Some(old) = n.borrow_mut().take() {
                old.removeFromSuperview();
            }
            if !show {
                return;
            }
            let Ok(ptr) = w.ns_window() else { return };
            // SAFETY: Tauri hands out the window's NSWindow; we are on the main thread.
            let win: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
            let Some(content) = win.contentView() else { return };
            let b = content.bounds();
            let (margin, height) = (16.0, 104.0);
            let frame = NSRect::new(
                NSPoint::new(margin, (b.size.height - 52.0 - height).max(0.0)),
                NSSize::new((b.size.width - 2.0 * margin).max(200.0), height),
            );
            let bx = NSBox::initWithFrame(NSBox::alloc(mtm), frame);
            bx.setBoxType(NSBoxType::Custom);
            bx.setTitlePosition(NSTitlePosition::NoTitle);
            bx.setCornerRadius(10.0);
            bx.setBorderWidth(1.0);
            bx.setBorderColor(&NSColor::systemOrangeColor());
            bx.setFillColor(&NSColor::windowBackgroundColor());
            bx.setContentViewMargins(NSSize::new(14.0, 10.0));
            let label = NSTextField::wrappingLabelWithString(&NSString::from_str(super::STALL_NOTICE), mtm);
            label.setFont(Some(&NSFont::systemFontOfSize(13.0)));
            label.setTextColor(Some(&NSColor::labelColor()));
            bx.setContentView(Some(&label));
            bx.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewMinYMargin);
            let view: &NSView = &bx;
            content.addSubview_positioned_relativeTo(view, NSWindowOrderingMode::Above, None);
            eprintln!("[loadguard] native notice is in the window ({} subviews)", content.subviews().count());
            *n.borrow_mut() = Some(bx);
        });
    }
}

pub fn error_page_url(origin: &str, dev: bool) -> String {
    let target = format!("{}/", origin.trim_end_matches('/'));
    let esc = target.replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;");
    let auto = if dev {
        format!(r#"<p class="m">Retrying every 2 seconds (development build: is <code>pnpm dev</code> running?)</p><script>setInterval(function(){{location.replace({:?})}},2000)</script>"#, target)
    } else {
        String::new()
    };
    let html = format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Data Kitchen</title>
<style>body{{font:14px/1.5 -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;color:#18181b;background:#fff}}
@media (prefers-color-scheme:dark){{body{{color:#f4f4f5;background:#1c1c1f}}.m{{color:#a1a1aa}}a{{background:#a78bfa;color:#18181b}}}}
main{{max-width:440px;padding:24px}}h1{{font-size:18px;margin:0 0 8px}}.m{{color:#71717a}}code{{font:12px ui-monospace,Menlo,monospace}}
a{{display:inline-block;margin-top:12px;padding:6px 14px;border-radius:7px;background:#6d28d9;color:#fff;text-decoration:none;font-weight:500}}</style></head>
<body><main><h1>Data Kitchen could not load its window</h1><p class="m">The interface at <code>{esc}</code> did not respond.</p>{auto}<a id="retry" href="{esc}">Try again</a></main></body></html>"#
    );
    format!("data:text/html;base64,{}", base64::engine::general_purpose::STANDARD.encode(html))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn decode(u: &str) -> String {
        String::from_utf8(base64::engine::general_purpose::STANDARD.decode(u.trim_start_matches("data:text/html;base64,")).unwrap()).unwrap()
    }
    #[test]
    fn error_page_links_back_and_retries_only_in_dev() {
        let rel = decode(&error_page_url("http://localhost:47391", false));
        assert!(rel.contains(r#"href="http://localhost:47391/""#));
        assert!(!rel.contains("setInterval"));
        let dev = decode(&error_page_url("http://localhost:47390", true));
        assert!(dev.contains("setInterval") && dev.contains("\"http://localhost:47390/\""));
    }
    const T: Duration = Duration::from_millis(500);
    fn run(w: &mut Watch, secs: u64, visible: bool) -> Vec<Verdict> {
        (0..secs * 2).map(|_| w.tick(T, visible)).filter(|v| *v != Verdict::Wait).collect()
    }
    #[test]
    fn no_page_means_the_retry_page_after_20_s() {
        let mut w = Watch::default();
        assert!(run(&mut w, 19, true).is_empty());
        // (the watcher stops after the first ShowErrorPage)
        assert_eq!(run(&mut w, 2, true).first(), Some(&Verdict::ShowErrorPage));
    }
    #[test]
    fn a_frozen_page_gets_the_notice_and_is_never_replaced() {
        let mut w = Watch::default();
        w.page_started(true);
        assert!(run(&mut w, 7, true).is_empty());
        assert_eq!(run(&mut w, 2, true), vec![Verdict::ShowStallNotice]);
        assert!(run(&mut w, 600, true).is_empty(), "no retry page, no second notice");
        w.answered();
        assert_eq!(run(&mut w, 1, true), vec![Verdict::HideStallNotice]);
    }
    #[test]
    fn hidden_time_does_not_count_and_showing_starts_again() {
        let mut w = Watch::default();
        w.page_started(true);
        run(&mut w, 1, true);
        assert!(run(&mut w, 60, false).is_empty(), "hidden: timers are throttled, no notice");
        assert!(run(&mut w, 7, true).is_empty(), "the 8 s start again when it becomes visible");
        assert_eq!(run(&mut w, 2, true), vec![Verdict::ShowStallNotice]);
    }
    #[test]
    fn waking_up_starts_the_count_again() {
        let mut w = Watch::default();
        w.page_started(true);
        run(&mut w, 6, true);
        assert_eq!(w.tick(Duration::from_secs(3600), true), Verdict::Wait, "a long gap is sleep");
        assert!(run(&mut w, 7, true).is_empty());
        assert_eq!(run(&mut w, 2, true), vec![Verdict::ShowStallNotice]);
    }
    #[test]
    fn after_the_first_answer_no_notice_for_that_load() {
        let mut w = Watch::default();
        w.page_started(true);
        run(&mut w, 2, true);
        w.answered();
        assert!(run(&mut w, 600, true).is_empty());
        // A new load (reload, login return) watches again.
        w.page_started(true);
        assert_eq!(run(&mut w, 9, true), vec![Verdict::ShowStallNotice]);
    }
    #[test]
    fn a_login_providers_page_gets_no_notice() {
        let mut w = Watch::default();
        w.page_started(true);
        w.answered();
        w.page_started(false);
        assert!(run(&mut w, 120, true).is_empty());
    }
    #[test]
    fn only_our_own_error_navigation_is_allowed() {
        let g = LoadGuard::default();
        let u = error_page_url("http://localhost:1", false);
        assert!(!g.allow_error_navigation(&u), "not while no error page is being shown");
        g.showing_error.store(true, Ordering::SeqCst);
        assert!(!g.allow_error_navigation("data:text/html,<script>"), "other data: URLs never");
        g.showing_error.store(true, Ordering::SeqCst);
        assert!(g.allow_error_navigation(&u));
        assert!(!g.allow_error_navigation(&u), "one navigation per arm");
    }
}
