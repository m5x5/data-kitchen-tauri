//! Web tabs on macOS: plain WKWebViews over the app's page. See ../web.rs.
use super::*;
use block2::{Block, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, sel, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSModalResponseOK, NSOpenPanel, NSView};
use objc2_foundation::{
    NSArray, NSError, NSPoint, NSRect, NSSize, NSString, NSURLAuthenticationChallenge, NSURLAuthenticationMethodClientCertificate, NSURLAuthenticationMethodNTLM,
    NSURLAuthenticationMethodNegotiate, NSURLCredential, NSURLRequest, NSURLSessionAuthChallengeDisposition, NSUUID, NSURL,
};
use objc2_web_kit::{
    WKContentRuleList, WKContentRuleListStore, WKFrameInfo, WKMediaCaptureType, WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationResponse,
    WKNavigationResponsePolicy, WKNavigationType, WKOpenPanelParameters, WKPermissionDecision, WKPreferences, WKSecurityOrigin, WKUIDelegate, WKUserContentController, WKWebView,
    WKWebViewConfiguration, WKWebsiteDataStore, WKWindowFeatures,
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ptr::null;

pub struct Ivars {
    app: AppHandle,
    id: String,
    policy: Policy,
    gate: RefCell<Gate>,
    error: RefCell<Option<String>>,
    blocked: RefCell<Option<String>>,
}

impl Ivars {
    fn request(&self, kind: &'static str, url: String) {
        send_request(&self.app, &self.id, kind, url);
    }
    fn failed(&self, e: &NSError) {
        // -999: superseded by another load, which has its own result.
        if e.code() == -999 {
            return;
        }
        self.gate.borrow_mut().load_failed();
        // 102 and 104: a policy decision or a content rule of ours stopped it.
        if !matches!(e.code(), 102 | 104) {
            *self.error.borrow_mut() = Some(e.localizedDescription().to_string());
        }
    }
    fn refused(&self, host: String) {
        self.blocked.borrow_mut().get_or_insert(host);
    }
}

fn request_url(action: &WKNavigationAction) -> String {
    unsafe { action.request() }.URL().and_then(|u| u.absoluteString()).map(|s| s.to_string()).unwrap_or_default()
}

fn view_url(view: &WKWebView) -> Option<String> {
    unsafe { view.URL() }.and_then(|u| u.absoluteString()).map(|s| s.to_string())
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    pub struct WebPageDelegate;

    unsafe impl NSObjectProtocol for WebPageDelegate {}

    unsafe impl WKNavigationDelegate for WebPageDelegate {
        /// Asked before every navigation of the page and its frames, and again for each redirect.
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_action(&self, _view: &WKWebView, action: &WKNavigationAction, handler: &Block<dyn Fn(WKNavigationActionPolicy)>) {
            let iv = self.ivars();
            let url = request_url(action);
            let main = unsafe { action.targetFrame() }.is_none_or(|f| unsafe { f.isMainFrame() });
            let kind = unsafe { action.navigationType() };
            let decision = {
                let mut gate = iv.gate.borrow_mut();
                // Back and forward by a swipe do not come through `nav`.
                if main && kind == WKNavigationType::BackForward {
                    gate.user_returns();
                }
                decide(&url, main, &iv.policy, gate.local_ok())
            };
            let allow = match decision {
                Decision::Allow if unsafe { action.shouldPerformDownload() } => {
                    iv.request("download", url);
                    false
                }
                Decision::Allow => true,
                Decision::External => {
                    // Only a link the user clicked, not a script that opens Mail in a loop.
                    if kind == WKNavigationType::LinkActivated {
                        iv.request("external", url);
                    }
                    false
                }
                Decision::Local(host) => {
                    if main && iv.gate.borrow().user_is_loading() {
                        iv.gate.borrow_mut().load_failed();
                        *iv.error.borrow_mut() = Some(redirect_refused(&host));
                    } else {
                        iv.refused(host);
                    }
                    false
                }
                Decision::Cancel => false,
            };
            handler.call((if allow { WKNavigationActionPolicy::Allow } else { WKNavigationActionPolicy::Cancel },));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_response(&self, _view: &WKWebView, response: &WKNavigationResponse, handler: &Block<dyn Fn(WKNavigationResponsePolicy)>) {
            let show = unsafe { response.canShowMIMEType() };
            if !show && unsafe { response.isForMainFrame() } {
                if let Some(u) = unsafe { response.response() }.URL().and_then(|u| u.absoluteString()) {
                    self.ivars().request("download", u.to_string());
                }
            }
            handler.call((if show { WKNavigationResponsePolicy::Allow } else { WKNavigationResponsePolicy::Cancel },));
        }

        /// Certificates are checked by the system as usual and a site's own password works as usual.
        /// Logins this Mac could answer by itself (company single sign-on, client certificates) are
        /// not offered to web pages.
        #[unsafe(method(webView:didReceiveAuthenticationChallenge:completionHandler:))]
        fn challenge(&self, _view: &WKWebView, c: &NSURLAuthenticationChallenge, handler: &Block<dyn Fn(NSURLSessionAuthChallengeDisposition, *mut NSURLCredential)>) {
            let method = c.protectionSpace().authenticationMethod();
            let own = unsafe { [NSURLAuthenticationMethodNTLM, NSURLAuthenticationMethodNegotiate, NSURLAuthenticationMethodClientCertificate] };
            let d = if own.iter().any(|m| **m == *method) { NSURLSessionAuthChallengeDisposition::RejectProtectionSpace } else { NSURLSessionAuthChallengeDisposition::PerformDefaultHandling };
            handler.call((d, std::ptr::null_mut()));
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn did_start(&self, _view: &WKWebView, _nav: Option<&WKNavigation>) {
            *self.ivars().error.borrow_mut() = None;
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        fn did_commit(&self, view: &WKWebView, _nav: Option<&WKNavigation>) {
            let iv = self.ivars();
            iv.gate.borrow_mut().arrived(&view_url(view).unwrap_or_default(), &iv.policy);
            *iv.blocked.borrow_mut() = None;
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(&self, _view: &WKWebView, _nav: Option<&WKNavigation>, error: &NSError) {
            self.ivars().failed(error);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail(&self, _view: &WKWebView, _nav: Option<&WKNavigation>, error: &NSError) {
            self.ivars().failed(error);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn process_gone(&self, _view: &WKWebView) {
            *self.ivars().error.borrow_mut() = Some("The page stopped working. Reload it to try again.".into());
        }
    }

    impl WebPageDelegate {
        /// A content rule stopped a request. Not in Apple's public headers: if WebKit drops it, pages
        /// are blocked all the same, only the note in the tab is missing.
        #[unsafe(method(_webView:contentRuleListWithIdentifier:performedAction:forURL:))]
        fn rule_applied(&self, _view: &WKWebView, _list: &NSString, action: &AnyObject, url: &NSURL) {
            let known: bool = unsafe { msg_send![action, respondsToSelector: sel!(blockedLoad)] };
            if !known || !unsafe { msg_send![action, blockedLoad] } {
                return;
            }
            let u = url.absoluteString().and_then(|s| url::Url::parse(&s.to_string()).ok());
            if let Some(h) = u.and_then(|u| block::local_host(&u)) {
                self.ivars().refused(h);
            }
        }
    }

    unsafe impl WKUIDelegate for WebPageDelegate {
        /// window.open and target=_blank: never a second native window, always a tab of the app.
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn create_view(&self, _view: &WKWebView, _cfg: &WKWebViewConfiguration, action: &WKNavigationAction, _f: &WKWindowFeatures) -> Option<Retained<WKWebView>> {
            let iv = self.ivars();
            let url = request_url(action);
            // Bound first: the borrow must not last into the arms.
            let decision = decide(&url, true, &iv.policy, iv.gate.borrow().local_ok());
            match decision {
                Decision::Allow if check_open(&url, &iv.policy.app_origin).is_ok() => iv.request("new-tab", url),
                Decision::Local(h) => iv.refused(h),
                _ => {}
            }
            None
        }

        /// <input type=file>: only what the user picks in the system panel, and only in the tab on screen.
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn open_panel(&self, view: &WKWebView, params: &WKOpenPanelParameters, _frame: &WKFrameInfo, handler: &Block<dyn Fn(*const NSArray<NSURL>)>) {
            if view.isHidden() {
                return handler.call((null(),));
            }
            let panel: Option<Retained<NSOpenPanel>> = unsafe { msg_send![NSOpenPanel::class(), openPanel] };
            let Some(panel) = panel else { return handler.call((null(),)) };
            panel.setCanChooseFiles(true);
            panel.setAllowsMultipleSelection(unsafe { params.allowsMultipleSelection() });
            panel.setCanChooseDirectories(unsafe { params.allowsDirectories() });
            if panel.runModal() == NSModalResponseOK {
                let urls = panel.URLs();
                handler.call((Retained::as_ptr(&urls),));
            } else {
                handler.call((null(),));
            }
        }

        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn media(&self, _view: &WKWebView, _o: &WKSecurityOrigin, _f: &WKFrameInfo, _t: WKMediaCaptureType, handler: &Block<dyn Fn(WKPermissionDecision)>) {
            handler.call((WKPermissionDecision::Deny,));
        }
    }
);

impl WebPageDelegate {
    fn new(mtm: MainThreadMarker, ivars: Ivars) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(ivars);
        unsafe { msg_send![super(this), init] }
    }
}

struct Entry {
    view: Retained<WKWebView>,
    app_view: Retained<WKWebView>,
    delegate: Retained<WebPageDelegate>,
    rect: Rect,
    visible: bool,
    /// Counts the addresses opened here; a slow one must not replace a newer one.
    load: u64,
}

impl Entry {
    fn place(&self) {
        let Some(parent) = (unsafe { self.view.superview() }) else { return };
        let r = NSRect::new(NSPoint::new(self.rect.x, self.rect.y), NSSize::new(self.rect.width.max(0.0), self.rect.height.max(0.0)));
        let app_view: &NSView = &self.app_view;
        // Let AppKit convert from the app page's (top-left) coordinates to the parent's.
        self.view.setFrame(parent.convertRect_fromView(r, Some(app_view)));
        self.view.setHidden(!self.visible || self.rect.width < 1.0 || self.rect.height < 1.0);
    }
    fn close(self) {
        unsafe {
            self.view.stopLoading();
            self.view.setNavigationDelegate(None);
            self.view.setUIDelegate(None);
        }
        self.view.removeFromSuperview();
    }
}

thread_local! {
    /// Main thread only.
    static VIEWS: RefCell<HashMap<String, Entry>> = RefCell::new(HashMap::new());
    /// Compiled content rules by their text. Main thread only.
    static RULES: RefCell<HashMap<String, Retained<WKContentRuleList>>> = RefCell::new(HashMap::new());
}

/// Compile the content rules, if that has not happened yet. Waits; not on the main thread.
pub fn prepare_rules(app: &AppHandle, json: &str) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let json = json.to_string();
    let dir = app.state::<AppCtx>().data_root.join("web-rules");
    std::fs::create_dir_all(&dir).map_err(|e| format!("{BLOCK_FAILED}: {e}"))?;
    on_main(app, move || {
        if RULES.with_borrow(|r| r.contains_key(&json)) {
            let _ = tx.send(Ok(()));
            return;
        }
        let Some(mtm) = MainThreadMarker::new() else { return };
        let path = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(&dir.display().to_string()), true);
        let Some(store) = (unsafe { WKContentRuleListStore::storeWithURL(Some(&path), mtm) }) else {
            let _ = tx.send(Err(BLOCK_FAILED.into()));
            return;
        };
        let name = {
            use sha2::Digest;
            format!("{:x}", sha2::Sha256::digest(json.as_bytes()))
        };
        let text = NSString::from_str(&json);
        let done = RcBlock::new(move |list: *mut WKContentRuleList, error: *mut NSError| {
            let r = match unsafe { Retained::retain(list) } {
                Some(l) => {
                    RULES.with_borrow_mut(|r| r.insert(json.clone(), l));
                    Ok(())
                }
                None => Err(format!("{BLOCK_FAILED}: {}", unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default())),
            };
            let _ = tx.send(r);
        });
        unsafe { store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(Some(&name_ns(&name)), Some(&text), Some(&done)) };
    })?;
    rx.recv_timeout(Duration::from_secs(20)).map_err(|_| BLOCK_FAILED.to_string())?
}

fn name_ns(s: &str) -> Retained<NSString> {
    NSString::from_str(s)
}

/// Replace the rules of a view with prepared ones. Main thread. False if they are not there.
pub fn use_rules(controller: &WKUserContentController, json: &str) -> bool {
    RULES.with_borrow(|r| match r.get(json) {
        Some(list) => {
            unsafe {
                controller.removeAllContentRuleLists();
                controller.addContentRuleList(list);
            }
            true
        }
        None => false,
    })
}

/// Settings both backends share. WebRTC connects to servers a page names without asking the content
/// rules (seen on macOS 26.7: a "turn:127.0.0.1?transport=tcp" server got a connection). Camera and
/// microphone are refused anyway, so it is switched off. The setting is not in Apple's public headers.
pub fn harden(prefs: &WKPreferences) {
    unsafe {
        prefs.setJavaScriptCanOpenWindowsAutomatically(false);
        let known: bool = msg_send![prefs, respondsToSelector: sel!(_setPeerConnectionEnabled:)];
        if known {
            let _: () = msg_send![prefs, _setPeerConnectionEnabled: false];
        }
    }
}

pub fn has_named_stores() -> bool {
    unsafe { msg_send![WKWebsiteDataStore::class(), respondsToSelector: sel!(dataStoreForIdentifier:)] }
}

/// One persistent store for all web pages, separate from the app's (per data dir in tests).
fn data_store(app: &AppHandle, kind: &str, mtm: MainThreadMarker) -> Retained<WKWebsiteDataStore> {
    if !has_named_stores() {
        return unsafe { WKWebsiteDataStore::nonPersistentDataStore(mtm) }; // macOS 13
    }
    unsafe { WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(store_id(app, kind)), mtm) }
}

/// Empty the website data store `kind` and wait for it.
pub fn clear_store(app: &AppHandle, kind: &'static str) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let a = app.clone();
    on_main(app, move || {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let done = RcBlock::new(move || {
            let _ = tx.send(());
        });
        unsafe {
            data_store(&a, kind, mtm).removeDataOfTypes_modifiedSince_completionHandler(&WKWebsiteDataStore::allWebsiteDataTypes(mtm), &objc2_foundation::NSDate::dateWithTimeIntervalSince1970(0.0), &done);
        }
    })?;
    rx.recv_timeout(Duration::from_secs(60)).map_err(|_| "The website data could not be deleted".to_string())
}

fn load(view: &WKWebView, url: &str) -> Result<(), String> {
    let u = NSURL::URLWithString(&NSString::from_str(url)).ok_or("bad address")?;
    unsafe { view.loadRequest(&NSURLRequest::requestWithURL(&u)) };
    Ok(())
}

/// The web view of the app's own page.
fn app_view(app: &AppHandle) -> Result<Retained<WKWebView>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    crate::main_window(app)
        .ok_or("no main window")?
        .with_webview(move |wv| {
            let _ = tx.send(wv.inner() as usize);
        })
        .map_err(|e| e.to_string())?;
    // On the main thread Tauri runs the closure at once.
    let ptr = rx.try_recv().map_err(|_| "the window has no web view")?;
    // SAFETY: the window's live WKWebView, retained on the main thread.
    unsafe { Retained::retain(ptr as *mut WKWebView) }.ok_or_else(|| "the window has no web view".into())
}

fn create(app: &AppHandle, id: &str, rect: Rect) -> Result<Entry, String> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let app_view = app_view(app)?;
    let parent = unsafe { app_view.superview() }.ok_or("the window has no content view")?;
    let view = unsafe {
        let cfg = WKWebViewConfiguration::new(mtm);
        cfg.setWebsiteDataStore(&data_store(app, "web-pages", mtm));
        // Many sites refuse a WebKit without a browser version in its user agent.
        cfg.setApplicationNameForUserAgent(Some(&NSString::from_str("Version/18.0 Safari/605.1.15")));
        harden(&cfg.preferences());
        WKWebView::initWithFrame_configuration(mtm.alloc(), NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0)), &cfg)
    };
    let delegate = WebPageDelegate::new(
        mtm,
        Ivars { app: app.clone(), id: id.into(), policy: Policy::of(app), gate: Default::default(), error: Default::default(), blocked: Default::default() },
    );
    unsafe {
        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        view.setUIDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        view.setAllowsBackForwardNavigationGestures(true);
        let can_inspect: bool = msg_send![&*view, respondsToSelector: sel!(setInspectable:)];
        if can_inspect {
            view.setInspectable(cfg!(debug_assertions)); // "Inspect Element", development builds only
        }
    }
    #[cfg(feature = "e2e")]
    keep_painting(app, &view);
    // Follows the window while it is resized; the page then reports the exact rectangle.
    view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
    parent.addSubview(&view);
    Ok(Entry { view, app_view, delegate, rect, visible: true, load: 0 })
}

/// Covered test windows keep painting (see E2e::keep_rendering).
#[cfg(feature = "e2e")]
pub fn keep_painting(app: &AppHandle, view: &WKWebView) {
    unsafe {
        let ok: bool = msg_send![view, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
        if ok && app.state::<AppCtx>().e2e.is_some() {
            let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: false];
        }
    }
}

/// Open an address of the user's in an existing view: first the rules, then the page.
fn go(app: &AppHandle, id: &str, url: url::Url) -> Result<(), String> {
    let policy = Policy::of(app);
    let rules = policy.rules(policy.local_host(&url).as_deref());
    let id = id.to_string();
    let id2 = id.clone();
    let turn = on_main(app, move || {
        VIEWS.with_borrow_mut(|v| {
            v.get_mut(&id2).map(|e| {
                e.load += 1;
                e.load
            })
        })
    })?
    .ok_or("no such web page")?;
    prepare_rules(app, &rules)?;
    on_main(app, move || {
        VIEWS.with_borrow(|v| {
            let Some(e) = v.get(&id).filter(|e| e.load == turn) else { return Ok(()) }; // closed, or a newer address
            let controller = unsafe { e.view.configuration().userContentController() };
            if !use_rules(&controller, &rules) {
                return Err(BLOCK_FAILED.to_string());
            }
            let iv = e.delegate.ivars();
            iv.gate.borrow_mut().user_opens(&url, &iv.policy);
            load(&e.view, url.as_str())
        })
    })?
}

#[cfg(feature = "e2e")]
pub fn simulate(id: &str, url: &str, html: &str) -> Result<(), String> {
    VIEWS.with_borrow(|v| simulate_in(&v.get(id).ok_or("no such web page")?.view, url, html))
}

#[cfg(feature = "e2e")]
pub fn simulate_in(view: &WKWebView, url: &str, html: &str) -> Result<(), String> {
    let u = NSURL::URLWithString(&NSString::from_str(url)).ok_or("bad address")?;
    unsafe { view.loadSimulatedRequest_responseHTMLString(&NSURLRequest::requestWithURL(&u), &NSString::from_str(html)) };
    Ok(())
}

pub struct Native;

impl Views for Native {
    fn open(&self, app: &AppHandle, id: &str, url: url::Url, rect: Rect) -> Result<(), String> {
        let (a, i) = (app.clone(), id.to_string());
        on_main(app, move || {
            let known = VIEWS.with_borrow_mut(|v| {
                v.get_mut(&i).map(|e| {
                    e.rect = rect;
                    e.visible = true;
                    e.place();
                })
            });
            if known.is_none() {
                let e = create(&a, &i, rect)?;
                e.place();
                if let Some(w) = e.view.window() {
                    w.makeFirstResponder(Some(&e.view));
                }
                VIEWS.with_borrow_mut(|v| v.insert(i, e));
            }
            Ok::<(), String>(())
        })??;
        go(app, id, url)
    }

    fn layout(&self, app: &AppHandle, id: &str, rect: Rect, visible: bool) -> Result<(), String> {
        let id = id.to_string();
        on_main(app, move || {
            VIEWS.with_borrow_mut(|v| {
                let Some(e) = v.get_mut(&id) else { return };
                let hiding = e.visible && !visible;
                e.rect = rect;
                e.visible = visible;
                e.place();
                if hiding {
                    // Typing must not go to a page that is no longer on screen.
                    if let Some(w) = e.view.window() {
                        w.makeFirstResponder(Some(&e.app_view));
                    }
                }
            })
        })
    }

    fn nav(&self, app: &AppHandle, id: &str, action: Nav) -> Result<(), String> {
        let i = id.to_string();
        let open = match action {
            Nav::Go(u) => Some(u),
            action => on_main(app, move || {
                VIEWS.with_borrow(|v| {
                    let e = v.get(&i).ok_or("no such web page")?;
                    if !matches!(action, Nav::Stop) {
                        e.delegate.ivars().gate.borrow_mut().user_returns();
                    }
                    unsafe {
                        match action {
                            Nav::Back => drop(e.view.goBack()),
                            Nav::Forward => drop(e.view.goForward()),
                            Nav::Stop => e.view.stopLoading(),
                            // After a failed first load there is nothing to reload.
                            Nav::Reload(Some(u)) if e.view.URL().is_none() => return Ok(Some(u)),
                            _ => drop(e.view.reload()),
                        }
                    }
                    Ok::<_, String>(None)
                })
            })??,
        };
        open.map_or(Ok(()), |u| go(app, id, u))
    }

    fn state(&self, app: &AppHandle, id: &str) -> Result<Option<WebState>, String> {
        let id = id.to_string();
        on_main(app, move || {
            VIEWS.with_borrow(|v| {
                v.get(&id).map(|e| unsafe {
                    WebState {
                        url: view_url(&e.view),
                        title: e.view.title().map(|t| t.to_string()).unwrap_or_default(),
                        loading: e.view.isLoading(),
                        progress: e.view.estimatedProgress(),
                        can_go_back: e.view.canGoBack(),
                        can_go_forward: e.view.canGoForward(),
                        error: e.delegate.ivars().error.borrow().clone(),
                        blocked: e.delegate.ivars().blocked.borrow().clone(),
                    }
                })
            })
        })
    }

    fn close(&self, app: &AppHandle, id: Option<&str>) -> Result<(), String> {
        let id = id.map(String::from);
        on_main(app, move || {
            let gone: Vec<Entry> = VIEWS.with_borrow_mut(|v| match id {
                Some(id) => v.remove(&id).into_iter().collect(),
                None => v.drain().map(|(_, e)| e).collect(),
            });
            gone.into_iter().for_each(Entry::close);
        })
    }

    fn clear_data(&self, app: &AppHandle) -> Result<(), String> {
        clear_store(app, "web-pages")
    }
}
