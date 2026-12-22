// Test only: place <pid> <x> <y> <width> <height> [front] moves the window of one process there, once;
// with "front" it also comes to the front. Needs accessibility rights; without them it says so (exit 3)
// and never asks for them.
#import <ApplicationServices/ApplicationServices.h>
#import <Foundation/Foundation.h>
int main(int n, char **v) {
  if (n < 6 || atoi(v[1]) <= 1) return 2;
  if (!AXIsProcessTrusted()) { fprintf(stderr, "no accessibility rights\n"); return 3; }
  AXUIElementRef app = AXUIElementCreateApplication(atoi(v[1]));
  for (int i = 0; i < 50; i++, usleep(100000)) {
    CFTypeRef all = NULL;
    if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &all) || !CFArrayGetCount(all)) continue;
    AXUIElementRef w = (AXUIElementRef)CFArrayGetValueAtIndex(all, 0);
    CGPoint p = CGPointMake(atof(v[2]), atof(v[3])); CGSize s = CGSizeMake(atof(v[4]), atof(v[5]));
    AXValueRef at = AXValueCreate(kAXValueCGPointType, &p), size = AXValueCreate(kAXValueCGSizeType, &s);
    AXError a = AXUIElementSetAttributeValue(w, kAXPositionAttribute, at), b = AXUIElementSetAttributeValue(w, kAXSizeAttribute, size);
    AXUIElementSetAttributeValue(w, kAXPositionAttribute, at);
    if (n > 6 && !strcmp(v[6], "front")) {
      AXUIElementPerformAction(w, kAXRaiseAction);
      AXUIElementSetAttributeValue(app, kAXFrontmostAttribute, kCFBooleanTrue);
    }
    return a || b ? 4 : 0;
  }
  return 5;
}
