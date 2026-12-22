// window-id.swift <pid|name>: prints the CGWindowID of the first on-screen window of a process.
import CoreGraphics
import Foundation
let arg = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "data-kitchen"
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
for w in list {
  let pid = w[kCGWindowOwnerPID as String] as? Int ?? -1
  let owner = w[kCGWindowOwnerName as String] as? String ?? ""
  let layer = w[kCGWindowLayer as String] as? Int ?? 1
  if layer == 0 && (String(pid) == arg || owner == arg) {
    print(w[kCGWindowNumber as String] as? Int ?? 0)
    exit(0)
  }
}
exit(1)
