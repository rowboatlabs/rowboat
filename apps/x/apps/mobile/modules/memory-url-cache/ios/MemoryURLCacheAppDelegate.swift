import ExpoModulesCore

// No HTTP request reaches the disk (2026-12-12, #1477). React Native's fetch
// runs on a default URLSession, whose shared URLCache keeps request and
// response pairs in Library/Caches/<bundle>/Cache.db. On the simulator it
// held a POST with a message secret's value in its body, and the same path
// would keep a Claude Code key at creation or a platform key on Connect. At
// launch, before JS makes its first request, the old cache is emptied and replaced with
// one that lives in memory only. Images keep their own caches (expo-image),
// so nothing a screen shows is fetched more often for this.
public class MemoryURLCacheAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    URLCache.shared.removeAllCachedResponses()
    URLCache.shared = URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 0, directory: nil)
    return true
  }
}
