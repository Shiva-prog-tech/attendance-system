import ExpoModulesCore
import UIKit

/// Creates the CLLocationManager at launch. When iOS relaunches a closed app for a region event,
/// the delegate must exist before the event is delivered, long before the JS bundle has loaded.
public class ImsBeaconAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    BeaconController.shared.bootstrap(launchedForLocation: launchOptions?[.location] != nil)
    return true
  }
}
