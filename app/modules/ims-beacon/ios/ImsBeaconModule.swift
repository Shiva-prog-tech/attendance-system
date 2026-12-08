import ExpoModulesCore

/// JS → native `policy` inside `configure()`. Mirrors `DetectionPolicy` in src/ImsBeacon.types.ts.
struct DetectionPolicyRecord: Record {
  @Field var heartbeatSeconds: Int = 0
  @Field var dwellSeconds: Int = 0
  @Field var stayGapSeconds: Int = 0
  @Field var roomMinRssi: [String: Int] = [:]

  func toPolicy() -> DetectionPolicy {
    var rooms: [Int: Int] = [:]
    for (key, value) in roomMinRssi {
      if let room = Int(key) { rooms[room] = min(max(value, -127), 0) }
    }
    return DetectionPolicy(
      heartbeatSeconds: min(max(heartbeatSeconds, 0), 3600),
      dwellSeconds: min(max(dwellSeconds, 0), 600),
      stayGapSeconds: min(max(stayGapSeconds, 0), 7200),
      roomMinRssi: rooms
    )
  }
}

/// JS → native argument of `configure()`. Mirrors `BeaconConfig` in src/ImsBeacon.types.ts.
struct BeaconConfigRecord: Record {
  @Field var uuid: String = ""
  @Field var apiBaseUrl: String = ""
  @Field var headers: [String: String] = [:]
  @Field var userId: String = ""
  @Field var cooldownSeconds: Int = 600
  @Field var minRssi: Int = -100
  @Field var androidNotificationTitle: String = ""
  @Field var androidNotificationText: String = ""
  @Field var policy: DetectionPolicyRecord? = nil

  func toConfig() -> BeaconConfig {
    BeaconConfig(
      uuid: uuid.trimmingCharacters(in: .whitespacesAndNewlines),
      apiBaseUrl: apiBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
      headers: headers,
      userId: userId.trimmingCharacters(in: .whitespacesAndNewlines),
      cooldownSeconds: min(max(cooldownSeconds, 0), 24 * 3600),
      minRssi: min(max(minRssi, -127), 0),
      policy: policy?.toPolicy()
    )
  }
}

final class BeaconError: Exception {
  private let text: String

  init(_ text: String) {
    self.text = text
    super.init()
  }

  override var reason: String { text }
}

/// JS bridge only. All detection and check-in logic lives in BeaconController so it runs without JS.
public class ImsBeaconModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImsBeacon")

    Events("onLog", "onBeacon", "onCheckin", "onStatus")

    OnCreate {
      BeaconController.shared.emitter = { [weak self] name, body in
        self?.sendEvent(name, body)
      }
    }

    OnDestroy {
      BeaconController.shared.emitter = nil
    }

    AsyncFunction("configure") { (config: BeaconConfigRecord) in
      try BeaconController.shared.configure(config.toConfig())
    }.runOnQueue(.main)

    AsyncFunction("start") {
      try BeaconController.shared.start()
    }.runOnQueue(.main)

    AsyncFunction("stop") {
      BeaconController.shared.stop()
    }.runOnQueue(.main)

    AsyncFunction("getStatus") { () -> [String: Any] in
      BeaconController.shared.status()
    }.runOnQueue(.main)

    AsyncFunction("requestBluetoothPermission") { (promise: Promise) in
      BeaconController.shared.requestBluetooth { state in promise.resolve(state) }
    }.runOnQueue(.main)

    AsyncFunction("checkInNow") {
      try BeaconController.shared.checkInNow()
    }.runOnQueue(.main)

    AsyncFunction("getLog") { (limit: Int?) -> [[String: Any]] in
      BeaconController.shared.log.recent(limit ?? 500)
    }

    AsyncFunction("clearLog") {
      BeaconController.shared.log.clear()
    }
  }
}
