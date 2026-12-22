// Test only: real AppKit drags in the app's own WKWebView without moving the mouse.
// Loaded with DYLD_INSERT_LIBRARIES into a test build (scripts: e2e/archive/run.sh), never shipped.
// The page (an E2E "eval" step) pushes commands to window.__drag; results go to window.__dragDone.
//   {id, from:[x,y], to:[x,y], end:"copy"|"none"}   press, drag; drop at `to`, or without `to` outside
//                                                   the window with that result
//   {id, file:"file"|"folder"|"image", to:[x,y]}   $DK_DROP_FILE, _FOLDER or _IMAGE dragged in from Finder
//   {id, click:[x,y]}                              a real mouse click
//   {id, snap:"name"}                               a picture of the web view in $DK_SNAP_DIR
//   {id, url:"…", to:[x,y]}                         a link dragged in from another app
// This is how WebKit's own tests simulate drags (DragAndDropSimulatorMac.mm).
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#import <netinet/in.h>
#import <sys/socket.h>

// Port 47800 may be the user's own Pod Archive. Nothing of this app may reach it: connections of the
// app itself are refused here, those of the page by a WebKit rule (below). Each attempt is written to
// $DK_FORBIDDEN_LOG as "<port> <who>". $DK_CANARY_PORT is treated the same, to show that this works.
static void forbidden(int port, const char *who) {
  const char *path = getenv("DK_FORBIDDEN_LOG");
  FILE *f = path ? fopen(path, "a") : NULL;
  if (f) { fprintf(f, "%d %s\n", port, who); fclose(f); }
}
static int canary(void) { const char *c = getenv("DK_CANARY_PORT"); return c ? atoi(c) : -1; }
static BOOL closed(const struct sockaddr *a) {
  if (!a) return NO;
  int port = a->sa_family == AF_INET ? ntohs(((const struct sockaddr_in *)a)->sin_port) : a->sa_family == AF_INET6 ? ntohs(((const struct sockaddr_in6 *)a)->sin6_port) : -1;
  if (port != 47800 && port != canary()) {
    // The native side does talk to the test pod: shows that its connections come through here.
    static BOOL seen;
    const char *pod = getenv("DK_POD_PORT");
    if (!seen && pod && port == atoi(pod)) { seen = YES; forbidden(port, "watched"); }
    return NO;
  }
  forbidden(port, "native");
  errno = ECONNREFUSED;
  return YES;
}
static int guardedConnect(int s, const struct sockaddr *a, socklen_t n) { return closed(a) ? -1 : connect(s, a, n); }
static int guardedConnectx(int s, const sa_endpoints_t *e, sae_associd_t i, unsigned int f, const struct iovec *v, unsigned int c, size_t *l, sae_connid_t *d) {
  return closed(e ? e->sae_dstaddr : NULL) ? -1 : connectx(s, e, i, f, v, c, l, d);
}
__attribute__((used, section("__DATA,__interpose"))) static struct { const void *now, *was; } interposed[] = {
  { (const void *)guardedConnect, (const void *)connect }, { (const void *)guardedConnectx, (const void *)connectx },
};

@interface DKDragInfo : NSObject <NSDraggingInfo>
@property (strong) NSPasteboard *pb;
@property (weak) NSWindow *win;
@property NSPoint at;
@property (weak) id src;
@property NSDragOperation mask;
@end
@implementation DKDragInfo
- (NSWindow *)draggingDestinationWindow { return self.win; }
- (NSDragOperation)draggingSourceOperationMask { return self.mask; }
- (NSPoint)draggingLocation { return self.at; }
- (NSPoint)draggedImageLocation { return self.at; }
- (NSImage *)draggedImage { return nil; }
- (NSPasteboard *)draggingPasteboard { return self.pb; }
- (id)draggingSource { return self.src; }
- (NSInteger)draggingSequenceNumber { return 1; }
- (void)slideDraggedImageTo:(NSPoint)p {}
- (NSArray *)namesOfPromisedFilesDroppedAtDestination:(NSURL *)u { return nil; }
@synthesize draggingFormation, animatesToDestination, numberOfValidItemsForDrop;
- (NSSpringLoadingHighlight)springLoadingHighlight { return NSSpringLoadingHighlightNone; }
- (void)resetSpringLoading {}
- (void)enumerateDraggingItemsWithOptions:(NSDraggingItemEnumerationOptions)o forView:(NSView *)v classes:(NSArray *)c searchOptions:(NSDictionary *)s usingBlock:(void (^)(NSDraggingItem *, NSInteger, BOOL *))b {}
@end

static WKWebView *web;
static BOOL began, ready;
static NSDraggingSession *session;

static void after(double s, dispatch_block_t b) { dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(s * NSEC_PER_SEC)), dispatch_get_main_queue(), b); }

static id beginSession(id self, SEL _cmd, NSArray<NSDraggingItem *> *items, NSEvent *event, id source) {
  NSPasteboard *pb = [NSPasteboard pasteboardWithName:NSPasteboardNameDrag];
  [pb clearContents];
  NSMutableArray *w = [NSMutableArray new];
  for (NSDraggingItem *i in items) if (i.item) [w addObject:i.item];
  [pb writeObjects:w];
  began = YES;
  session = [[NSDraggingSession alloc] init];
  return session;
}
static void dragImage(id self, SEL _cmd, NSImage *img, NSPoint at, NSSize off, NSEvent *e, NSPasteboard *pb, id src, BOOL slide) { began = YES; }

static void find(NSView *v) { if ([v isKindOfClass:WKWebView.class]) web = (WKWebView *)v; else for (NSView *s in v.subviews) find(s); }

static NSPoint inWindow(NSArray *xy) { return [web convertPoint:NSMakePoint([xy[0] doubleValue], [xy[1] doubleValue]) toView:nil]; }
static NSEvent *mouse(NSEventType t, NSPoint p) {
  return [NSEvent mouseEventWithType:t location:p modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:web.window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:t == NSEventTypeLeftMouseUp ? 0 : 1];
}
static void done(id ident, NSDictionary *r) {
  NSData *d = [NSJSONSerialization dataWithJSONObject:r options:0 error:nil];
  NSString *js = [NSString stringWithFormat:@"(window.__dragDone = window.__dragDone || {})[%@] = %@", ident, [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding]];
  [web evaluateJavaScript:js completionHandler:nil];
}
static NSArray *types(NSPasteboard *pb) {
  NSMutableArray *a = [NSMutableArray new];
  for (NSString *t in pb.types) {
    NSData *d = [pb dataForType:t];
    NSString *s = d.length < 300 ? [[NSString alloc] initWithData:d encoding:NSASCIIStringEncoding] : nil;
    [a addObject:[NSString stringWithFormat:@"%@ (%lu) %@", t, d.length, s ?: @""]];
  }
  return a;
}

static void dropAt(DKDragInfo *info, int n, void (^then)(NSDragOperation, BOOL)) {
  NSDragOperation op = n == 0 ? [web draggingEntered:info] : [web draggingUpdated:info];
  if (n < 5) { after(0.12, ^{ dropAt(info, n + 1, then); }); return; }
  op &= info.mask; // like AppKit: what the source does not allow is no drop
  BOOL ok = op != NSDragOperationNone && [web prepareForDragOperation:info] && [web performDragOperation:info];
  if (ok) [web concludeDragOperation:info];
  after(0.2, ^{ then(op, ok); });
}

static void run(NSDictionary *c) {
  id ident = c[@"id"];
  if (c[@"snap"]) {
    NSString *dir = NSProcessInfo.processInfo.environment[@"DK_SNAP_DIR"];
    NSString *file = [dir stringByAppendingPathComponent:[[c[@"snap"] lastPathComponent] stringByAppendingString:@".png"]];
    WKSnapshotConfiguration *k = [WKSnapshotConfiguration new];
    k.afterScreenUpdates = NO;
    [web takeSnapshotWithConfiguration:k completionHandler:^(NSImage *img, NSError *e) {
      NSData *png = img ? [[NSBitmapImageRep imageRepWithData:img.TIFFRepresentation] representationUsingType:NSBitmapImageFileTypePNG properties:@{}] : nil;
      BOOL ok = file && [png writeToFile:file atomically:YES];
      done(ident, ok ? @{@"saved": file} : @{@"error": e.localizedDescription ?: @"could not write the picture"});
    }];
    return;
  }
  if (c[@"click"]) {
    NSPoint p = inWindow(c[@"click"]);
    [web mouseMoved:mouse(NSEventTypeMouseMoved, p)];
    [web mouseDown:mouse(NSEventTypeLeftMouseDown, p)];
    after(0.05, ^{ [web mouseUp:mouse(NSEventTypeLeftMouseUp, p)]; after(0.15, ^{ done(ident, @{@"clicked": @YES}); }); });
    return;
  }
  if (c[@"file"]) {
    NSString *path = NSProcessInfo.processInfo.environment[[@"DK_DROP_" stringByAppendingString:[c[@"file"] uppercaseString]]];
    NSPasteboard *pb = [NSPasteboard pasteboardWithUniqueName];
    [pb declareTypes:@[NSFilenamesPboardType, NSPasteboardTypeFileURL] owner:nil];
    [pb setPropertyList:@[path] forType:NSFilenamesPboardType];
    [pb setString:[NSURL fileURLWithPath:path].absoluteString forType:NSPasteboardTypeFileURL];
    DKDragInfo *i = [DKDragInfo new];
    i.pb = pb; i.win = web.window; i.at = inWindow(c[@"to"]);
    i.mask = NSDragOperationEvery;
    dropAt(i, 0, ^(NSDragOperation op, BOOL ok) { done(ident, @{@"op": @(op), @"performed": @(ok)}); });
    return;
  }
  if (c[@"url"]) {
    NSPasteboard *pb = [NSPasteboard pasteboardWithUniqueName];
    // The types WebKit writes for a link: legacy URL type, its name, and the address as text.
    NSString *name = c[@"url"];
    [pb declareTypes:@[NSURLPboardType, @"public.url-name", NSPasteboardTypeString] owner:nil];
    [[NSURL URLWithString:name] writeToPasteboard:pb];
    [pb setString:name forType:@"public.url-name"];
    [pb setString:name forType:NSPasteboardTypeString];
    DKDragInfo *i = [DKDragInfo new];
    i.pb = pb; i.win = web.window; i.at = inWindow(c[@"to"]);
    i.mask = NSDragOperationCopy; // Pod Archive: effectAllowed = 'copy'
    dropAt(i, 0, ^(NSDragOperation op, BOOL ok) { done(ident, @{@"op": @(op), @"performed": @(ok)}); });
    return;
  }
  NSPoint a = inWindow(c[@"from"]);
  began = NO;
  [web mouseMoved:mouse(NSEventTypeMouseMoved, a)];
  [web mouseDown:mouse(NSEventTypeLeftMouseDown, a)];
  for (int k = 1; k <= 8; k++) after(0.2 + 0.05 * k, ^{ if (!began) [web mouseDragged:mouse(NSEventTypeLeftMouseDragged, NSMakePoint(a.x + 10 * k, a.y - 3 * k))]; });
  after(1.0, ^{
    if (!began) { [web mouseUp:mouse(NSEventTypeLeftMouseUp, a)]; done(ident, @{@"began": @NO}); return; }
    NSPasteboard *pb = [NSPasteboard pasteboardWithName:NSPasteboardNameDrag];
    NSArray *t = types(pb);
    NSString *u = [NSURL URLFromPasteboard:pb].absoluteString ?: @"", *s = [pb stringForType:NSPasteboardTypeString] ?: @"";
    void (^finish)(NSDragOperation, BOOL) = ^(NSDragOperation op, BOOL ok) {
      NSPoint end = [web.window convertPointToScreen:c[@"to"] ? inWindow(c[@"to"]) : NSMakePoint(-500, -500)];
      id<NSDraggingSource> src = (id<NSDraggingSource>)web;
      [src draggingSession:session endedAtPoint:end operation:op];
      after(0.2, ^{ done(ident, @{@"began": @YES, @"types": t, @"url": u, @"text": s, @"op": @(op), @"performed": @(ok)}); });
    };
    if (c[@"to"]) {
      DKDragInfo *i = [DKDragInfo new];
      i.pb = pb; i.win = web.window; i.at = inWindow(c[@"to"]); i.src = web;
      i.mask = NSDragOperationEvery;
      dropAt(i, 0, finish);
    } else finish([c[@"end"] isEqual:@"none"] ? NSDragOperationNone : NSDragOperationCopy, NO);
  });
}

// WebKit reports blocked requests to the navigation delegate (private, test only).
static void ruleHit(id self, SEL _cmd, WKWebView *v, NSString *list, id action, NSURL *url) { forbidden(url.port.intValue, "page"); }

static void closePort(void) {
  id del = web.navigationDelegate;
  SEL s = NSSelectorFromString(@"_webView:contentRuleListWithIdentifier:performedAction:forURL:");
  if (del) {
    class_addMethod(object_getClass(del), s, (IMP)ruleHit, "v@:@@@@");
    web.navigationDelegate = nil; // WebKit asks only once what a delegate can do
    web.navigationDelegate = del;
  }
  NSMutableArray *rules = [NSMutableArray new];
  for (NSNumber *p in @[@47800, @(canary())])
    [rules addObject:@{@"trigger": @{@"url-filter": [NSString stringWithFormat:@"^[a-z]+://[^/]*:%@/", p]}, @"action": @{@"type": @"block"}}];
  NSString *json = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:rules options:0 error:nil] encoding:NSUTF8StringEncoding];
  WKContentRuleListStore *store = [WKContentRuleListStore storeWithURL:[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[NSString stringWithFormat:@"dragsim-%d", getpid()]]]];
  [store compileContentRuleListForIdentifier:@"closed" encodedContentRuleList:json completionHandler:^(WKContentRuleList *l, NSError *e) {
    if (!l) { NSLog(@"dragsim: no rules: %@", e); return; }
    [web.configuration.userContentController addContentRuleList:l];
    ready = YES;
  }];
}

static void poll(void) {
  after(0.1, ^{ poll(); });
  if (!web) {
    for (NSWindow *w in NSApp.windows) if (w.contentView) find(w.contentView);
    if (!web) return;
    SEL b = @selector(beginDraggingSessionWithItems:event:source:), d = @selector(dragImage:at:offset:event:pasteboard:source:slideBack:);
    closePort();
    // DK_PLACE="x y width height" from the top left of the screen: next to the other app, once.
    double x, y, w, h;
    if (getenv("DK_PLACE") && sscanf(getenv("DK_PLACE"), "%lf %lf %lf %lf", &x, &y, &w, &h) == 4)
      after(0.5, ^{ [web.window setFrame:NSMakeRect(x, NSScreen.screens[0].frame.size.height - y - h, w, h) display:YES]; });
    if (getenv("DK_REAL_DRAGS")) return; // drags are done by hand, with the mouse
    class_replaceMethod(object_getClass(web), b, (IMP)beginSession, method_getTypeEncoding(class_getInstanceMethod(NSView.class, b)));
    class_replaceMethod(object_getClass(web), d, (IMP)dragImage, method_getTypeEncoding(class_getInstanceMethod(NSView.class, d)));
  }
  if (ready) [web evaluateJavaScript:@"window.__dragRules = true" completionHandler:nil];
  [web evaluateJavaScript:@"JSON.stringify(window.__drag?.splice(0) ?? [])" completionHandler:^(id r, NSError *e) {
    if (![r isKindOfClass:NSString.class] || [r length] < 3) return;
    for (NSDictionary *c in [NSJSONSerialization JSONObjectWithData:[r dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]) run(c);
  }];
}

__attribute__((constructor)) static void start(void) {
  unsetenv("DYLD_INSERT_LIBRARIES"); // not for the pod sidecar
  if (![NSProcessInfo.processInfo.processName isEqual:@"data-kitchen"]) return;
  const char *me = getenv("DK_PID_FILE");
  FILE *f = me ? fopen(me, "w") : NULL;
  if (f) { fprintf(f, "%d", getpid()); fclose(f); }
  dispatch_async(dispatch_get_main_queue(), ^{ poll(); });
}
