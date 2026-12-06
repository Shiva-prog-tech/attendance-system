import CoreBluetooth
import CoreLocation
import Foundation
import UIKit
import UserNotifications

/// Detection + check-in, independent of the JS runtime. Everything runs on the main thread:
/// the CLLocationManager is created on main (so delegate callbacks arrive on main), module functions
/// use `.runOnQueue(.main)`, and HTTP replies are dispatched back to main.
/// Rules: docs/02-architecture.md §3.2. Mirrors android/.../BeaconController.kt.
final class BeaconController: NSObject, CLLocationManagerDelegate, CBCentralManagerDelegate {
  static let shared = BeaconController()

  private static let regionId = "ims-campus"
  private static let minAttemptInterval: TimeInterval = 10
  private static let maxRejectionsPerVisit = 2
  /// iOS grants roughly 30 s of background time; stop a little earlier.
  private static let backgroundWindow: TimeInterval = 25
  private static let manualTimeout: TimeInterval = 15
  private static let defaultLock: TimeInterval = 30 * 60

  /// Set by ImsBeaconModule while the JS runtime is alive.
  var emitter: ((String, [String: Any]) -> Void)?

  let log = EventLog()
  private let store: BeaconStore
  private var locationManager: CLLocationManager?
  private var centralManager: CBCentralManager?
  private var bluetoothWaiters: [(String) -> Void] = []

  private var config: BeaconConfig
  private var regionState = "unknown"
  private var ranging = false
  private var lastBeacon: [String: Any]?
  private var lastCheckin: [String: Any]?
  private var lastRangeLogKey: String?
  private var inFlight = false
  private var lastAttemptAt = Date.distantPast
  private var attemptsThisVisit = 0
  private var rejectedThisVisit: [Int: Set<Int>] = [:]
  private var acceptedAt: [Int: Date]
  private var lockedUntil: Date?
  private var manualPending = false
  private var manualGeneration = 0
  private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
  private var backgroundGeneration = 0
  private var bootstrapped = false
  private var lastLoggedAuth: String?
  private var lastLoggedBluetooth: String?

  private override init() {
    let store = BeaconStore()
    self.store = store
    config = store.loadConfig()
    acceptedAt = store.loadAcceptedAt()
    lockedUntil = store.lockedUntil
    lastBeacon = store.lastBeacon
    lastCheckin = store.lastCheckin
    super.init()
  }

  // MARK: - Launch

  /// Called from `application(_:didFinishLaunchingWithOptions:)` on the main thread.
  func bootstrap(launchedForLocation: Bool) {
    guard !bootstrapped else { return }
    bootstrapped = true
    let manager = CLLocationManager()
    manager.delegate = self
    locationManager = manager
    if launchedForLocation {
      append("SYSTEM", "iOS launched the app in the background for a location event")
    }
    // Only create the Bluetooth manager if that will not trigger a permission prompt.
    if CBManager.authorization == .allowedAlways {
      createCentralManager()
    }
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(appDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(appDidEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    if store.enabled && config.isComplete {
      startMonitoring(reason: "app launched")
    }
  }

  // MARK: - Module API

  func configure(_ newConfig: BeaconConfig) throws {
    bootstrap(launchedForLocation: false)
    if !newConfig.uuid.isEmpty && UUID(uuidString: newConfig.uuid) == nil {
      throw BeaconError("Invalid beacon UUID: \(newConfig.uuid)")
    }
    let previous = config
    config = newConfig
    store.saveConfig(newConfig)
    if previous != newConfig {
      // Never log header values: they hold the auth token.
      append("SYSTEM", "Configuration updated", [
        "uuid": newConfig.uuid,
        "server": newConfig.isMock ? "mock" : newConfig.apiBaseUrl,
        "user": newConfig.userId,
        "cooldownSeconds": newConfig.cooldownSeconds,
        "minRssi": newConfig.minRssi,
      ])
    }
    if isMonitoring && previous.uuid.lowercased() != newConfig.uuid.lowercased() {
      stopMonitoringAll()
      startMonitoring(reason: "UUID changed")
    }
    emitStatus()
  }

  func start() throws {
    bootstrap(launchedForLocation: false)
    store.enabled = true
    guard config.isComplete else { throw BeaconError("Configure the module before calling start()") }
    let auth = locationManager?.authorizationStatus ?? .notDetermined
    guard auth == .authorizedAlways || auth == .authorizedWhenInUse else {
      append("ERROR", "Cannot start: location permission is \(locationAuth())")
      emitStatus()
      throw BeaconError("Location permission is required")
    }
    if auth == .authorizedWhenInUse {
      append("SYSTEM", "Location is 'While Using the App': detection works only while the app is open")
    }
    startMonitoring(reason: "start() called")
    if auth == .authorizedWhenInUse && isAppActive {
      startRanging() // region monitoring needs Always; ranging works in the foreground
    }
  }

  func stop() {
    bootstrap(launchedForLocation: false)
    store.enabled = false
    stopMonitoringAll()
    append("SYSTEM", "Detection stopped")
    emitStatus()
  }

  func checkInNow() throws {
    bootstrap(launchedForLocation: false)
    guard config.isComplete else { throw BeaconError("Not configured") }
    manualPending = true
    manualGeneration += 1
    let generation = manualGeneration
    startRanging()
    append("SYSTEM", "Manual check-in requested")
    DispatchQueue.main.asyncAfter(deadline: .now() + BeaconController.manualTimeout) { [weak self] in
      guard let self = self, self.manualGeneration == generation, self.manualPending else { return }
      self.manualPending = false
      self.append("CHECKIN", "Manual check-in: no beacon heard within \(Int(BeaconController.manualTimeout)) s")
      self.stopRangingUnlessNeeded()
    }
  }

  func requestBluetooth(_ completion: @escaping (String) -> Void) {
    bootstrap(launchedForLocation: false)
    if let central = centralManager, central.state != .unknown {
      completion(bluetoothState())
      return
    }
    bluetoothWaiters.append(completion)
    createCentralManager() // shows the Bluetooth prompt if not yet decided
  }

  func status() -> [String: Any] {
    bootstrap(launchedForLocation: false)
    var locked: Any = NSNull()
    if let until = lockedUntil, until > Date() { locked = Time.iso(until) }
    return [
      "platform": "ios",
      "configured": config.isComplete,
      "enabled": store.enabled,
      "monitoring": isMonitoring,
      "regionState": regionState,
      "bluetooth": bluetoothState(),
      "location": locationAuth(),
      "preciseLocation": locationManager?.accuracyAuthorization == .fullAccuracy,
      "scanPermission": "notApplicable",
      "lastBeacon": lastBeacon ?? NSNull(),
      "lastCheckin": lastCheckin ?? NSNull(),
      "lockedUntil": locked,
    ]
  }

  // MARK: - Monitoring and ranging

  private var isMonitoring: Bool {
    locationManager?.monitoredRegions.contains { $0.identifier == BeaconController.regionId } ?? false
  }

  private var isAppActive: Bool { UIApplication.shared.applicationState == .active }

  private func startMonitoring(reason: String) {
    guard let manager = locationManager, let uuid = UUID(uuidString: config.uuid) else { return }
    guard CLLocationManager.isMonitoringAvailable(for: CLBeaconRegion.self) else {
      append("ERROR", "Beacon monitoring is not available on this device")
      return
    }
    for region in manager.monitoredRegions where region.identifier == BeaconController.regionId {
      if let beaconRegion = region as? CLBeaconRegion, beaconRegion.uuid != uuid {
        manager.stopMonitoring(for: beaconRegion)
      }
    }
    // UUID only: one region, i.e. one of the 20 regions iOS allows per app.
    let region = CLBeaconRegion(uuid: uuid, identifier: BeaconController.regionId)
    region.notifyOnEntry = true
    region.notifyOnExit = true
    region.notifyEntryStateOnDisplay = true // re-check when the screen turns on
    manager.startMonitoring(for: region)
    manager.requestState(for: region)
    append("SYSTEM", "Monitoring started (\(reason))", ["uuid": config.uuid])
    emitStatus()
  }

  private func stopMonitoringAll() {
    if let manager = locationManager {
      for region in manager.monitoredRegions where region.identifier == BeaconController.regionId {
        manager.stopMonitoring(for: region)
      }
    }
    manualPending = false
    stopRanging()
    endBackgroundWindow()
    regionState = "unknown"
    resetVisit()
  }

  private func startRanging() {
    guard !ranging, let manager = locationManager, let uuid = UUID(uuidString: config.uuid) else { return }
    guard CLLocationManager.isRangingAvailable() else {
      append("ERROR", "Beacon ranging is not available on this device")
      return
    }
    manager.startRangingBeacons(satisfying: CLBeaconIdentityConstraint(uuid: uuid))
    ranging = true
  }

  private func stopRanging() {
    guard let manager = locationManager else { return }
    for constraint in manager.rangedBeaconConstraints {
      manager.stopRangingBeacons(satisfying: constraint)
    }
    ranging = false
  }

  /// Keep ranging only while it is useful: in the foreground inside the region, or during a manual check-in.
  private func stopRangingUnlessNeeded() {
    if manualPending { return }
    if isAppActive && regionState == "inside" { return }
    stopRanging()
    endBackgroundWindow()
  }

  private func resetVisit() {
    attemptsThisVisit = 0
    rejectedThisVisit.removeAll()
    lastRangeLogKey = nil
  }

  // MARK: - Background time

  private func beginBackgroundWindow() {
    guard backgroundTask == .invalid else { return }
    backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "ims-beacon-checkin") { [weak self] in
      self?.append("SYSTEM", "Background time expired")
      self?.stopRanging()
      self?.endBackgroundWindow()
    }
    backgroundGeneration += 1
    let generation = backgroundGeneration
    DispatchQueue.main.asyncAfter(deadline: .now() + BeaconController.backgroundWindow) { [weak self] in
      guard let self = self, self.backgroundGeneration == generation, self.backgroundTask != .invalid else { return }
      if !self.isAppActive && !self.manualPending { self.stopRanging() }
      self.endBackgroundWindow()
    }
  }

  private func endBackgroundWindow() {
    guard backgroundTask != .invalid else { return }
    UIApplication.shared.endBackgroundTask(backgroundTask)
    backgroundTask = .invalid
  }

  @objc private func appDidBecomeActive() {
    endBackgroundWindow()
    if let manager = locationManager {
      for region in manager.monitoredRegions where region.identifier == BeaconController.regionId {
        manager.requestState(for: region)
      }
    }
    emitStatus()
  }

  @objc private func appDidEnterBackground() {
    guard ranging else { return }
    if let room = lastBeacon?["room"] as? Int, let at = acceptedAt[room],
       Date().timeIntervalSince(at) < TimeInterval(config.cooldownSeconds), !manualPending {
      stopRanging() // already checked in here; save battery
    } else {
      beginBackgroundWindow()
    }
  }

  // MARK: - CLLocationManagerDelegate

  func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
    guard region.identifier == BeaconController.regionId else { return }
    append("ENTER", "Entered beacon region")
  }

  func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
    guard region.identifier == BeaconController.regionId else { return }
    append("EXIT", "Left beacon region")
  }

  func locationManager(_ manager: CLLocationManager, didDetermineState state: CLRegionState, for region: CLRegion) {
    guard region.identifier == BeaconController.regionId else { return }
    switch state {
    case .inside:
      let changed = regionState != "inside"
      if changed {
        regionState = "inside"
        resetVisit()
        append("STATE", "Region state: inside")
      }
      // Also on screen-on while already inside: a chance to check in again once the cooldown has passed.
      startRanging()
      if !isAppActive { beginBackgroundWindow() }
      if changed { emitStatus() }
    case .outside:
      let changed = regionState != "outside"
      regionState = "outside"
      resetVisit()
      stopRangingUnlessNeeded()
      if changed {
        append("STATE", "Region state: outside")
        emitStatus()
      }
    case .unknown:
      break
    @unknown default:
      break
    }
  }

  func locationManager(_ manager: CLLocationManager, didRange beacons: [CLBeacon], satisfying beaconConstraint: CLBeaconIdentityConstraint) {
    let candidates = beacons.filter { $0.rssi != 0 && $0.rssi >= config.minRssi }
    guard let best = candidates.max(by: { $0.rssi < $1.rssi }) else { return }
    let room = best.major.intValue
    let code = best.minor.intValue
    let rssi = best.rssi
    let reading: [String: Any] = ["room": room, "code": code, "rssi": rssi, "seenAt": Time.iso()]
    lastBeacon = reading
    store.lastBeacon = reading
    emit("onBeacon", reading)
    let key = "\(room):\(code)"
    if key != lastRangeLogKey {
      lastRangeLogKey = key
      append("RANGE", "Room \(room) · code \(code) · RSSI \(rssi)", [
        "room": room, "code": code, "rssi": rssi, "visible": beacons.count, "proximity": proximityName(best.proximity),
      ])
    }
    let trigger = manualPending ? "manual" : (attemptsThisVisit == 0 ? "enter" : "ranging")
    considerCheckin(room: room, code: code, rssi: rssi, trigger: trigger)
  }

  func locationManager(_ manager: CLLocationManager, didFailRangingFor beaconConstraint: CLBeaconIdentityConstraint, error: Error) {
    append("ERROR", "Ranging failed: \(error.localizedDescription)")
  }

  func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {
    append("ERROR", "Monitoring failed: \(error.localizedDescription)")
    emitStatus()
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    append("ERROR", "Location error: \(error.localizedDescription)")
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let auth = locationAuth()
    let precise = manager.accuracyAuthorization == .fullAccuracy
    let summary = "\(auth), precise: \(precise)"
    if summary != lastLoggedAuth {
      lastLoggedAuth = summary
      append("SYSTEM", "Location permission: \(summary)")
    }
    if store.enabled && config.isComplete && manager.authorizationStatus == .authorizedAlways && !isMonitoring {
      startMonitoring(reason: "permission granted")
    }
    emitStatus()
  }

  // MARK: - CBCentralManagerDelegate

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    let state = bluetoothState()
    let waiters = bluetoothWaiters
    bluetoothWaiters.removeAll()
    waiters.forEach { $0(state) }
    if state != lastLoggedBluetooth {
      let previous = lastLoggedBluetooth
      lastLoggedBluetooth = state
      append("SYSTEM", "Bluetooth: \(state)")
      if state == "off" && previous != nil {
        postAlert(title: "Bluetooth is off", body: "Attendance cannot be detected until Bluetooth is turned on.")
      }
    }
    emitStatus()
  }

  // MARK: - Check-in

  private func considerCheckin(room: Int, code: Int, rssi: Int, trigger: String) {
    guard config.isComplete, !inFlight else { return }
    let now = Date()
    let manual = trigger == "manual"
    if let until = lockedUntil, until > now {
      if manual {
        manualPending = false
        append("CHECKIN", "Skipped: locked by the server until \(Time.iso(until))")
        stopRangingUnlessNeeded()
      }
      return
    }
    if !manual {
      if now.timeIntervalSince(lastAttemptAt) < BeaconController.minAttemptInterval { return }
      if let accepted = acceptedAt[room], now.timeIntervalSince(accepted) < TimeInterval(config.cooldownSeconds) {
        if !isAppActive { stopRangingUnlessNeeded() } // nothing to do here in the background
        return
      }
      if let rejected = rejectedThisVisit[room],
         rejected.count >= BeaconController.maxRejectionsPerVisit || rejected.contains(code) {
        return
      }
    }
    manualPending = false
    inFlight = true
    lastAttemptAt = now
    attemptsThisVisit += 1

    if config.isMock {
      let result = CheckinClient.mockResult(room: room, code: code, rssi: rssi, trigger: trigger)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in self?.finishCheckin(result) }
      return
    }
    let body: [String: Any] = [
      "user": config.userId,
      "room": room,
      "code": code,
      "rssi": rssi,
      "observed_at": Time.iso(now),
      "trigger": trigger,
      "platform": "ios",
      "os_version": UIDevice.current.systemVersion,
      "device_model": deviceModel(),
      "app_version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
    ]
    CheckinClient.post(baseUrl: config.apiBaseUrl, headers: config.headers, body: body,
                       room: room, code: code, rssi: rssi, trigger: trigger) { [weak self] result in
      DispatchQueue.main.async { self?.finishCheckin(result) }
    }
  }

  private func finishCheckin(_ result: [String: Any]) {
    inFlight = false
    let room = result["room"] as? Int ?? -1
    let code = result["code"] as? Int ?? -1
    let accepted = result["accepted"] as? Bool ?? false
    let reason = result["reason"] as? String ?? "unknown"
    if accepted {
      acceptedAt[room] = Date()
      store.saveAcceptedAt(acceptedAt)
    } else if reason == "invalid_code" {
      rejectedThisVisit[room, default: []].insert(code)
    }
    if reason == "locked" {
      lockedUntil = Time.parse(result["lockedUntil"] as? String) ?? Date().addingTimeInterval(BeaconController.defaultLock)
      store.lockedUntil = lockedUntil
    }
    lastCheckin = result
    store.lastCheckin = result
    append("CHECKIN", accepted ? "Accepted · room \(room)" : "Not accepted · \(reason) · room \(room)", result)
    emit("onCheckin", result)
    if reason == "unauthorized" {
      postAlert(title: "Sign in again", body: "Your attendance session has expired. Open the app to sign in.")
    }
    if !isAppActive && (accepted || reason == "locked" || reason == "unauthorized") {
      stopRangingUnlessNeeded()
    } else if regionState != "inside" {
      stopRangingUnlessNeeded() // a manual check-in outside the region is done
    }
    emitStatus()
  }

  // MARK: - Helpers

  private func createCentralManager() {
    guard centralManager == nil else { return }
    centralManager = CBCentralManager(delegate: self, queue: nil, options: [CBCentralManagerOptionShowPowerAlertKey: false])
  }

  func bluetoothState() -> String {
    guard let central = centralManager else {
      switch CBManager.authorization {
      case .notDetermined: return "notDetermined"
      case .denied, .restricted: return "unauthorized"
      default: return "unknown"
      }
    }
    switch central.state {
    case .poweredOn: return "on"
    case .poweredOff: return "off"
    case .unauthorized: return "unauthorized"
    case .unsupported: return "unsupported"
    default: return "unknown"
    }
  }

  private func locationAuth() -> String {
    switch locationManager?.authorizationStatus ?? .notDetermined {
    case .authorizedAlways: return "always"
    case .authorizedWhenInUse: return "whenInUse"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "notDetermined"
    }
  }

  private func proximityName(_ proximity: CLProximity) -> String {
    switch proximity {
    case .immediate: return "immediate"
    case .near: return "near"
    case .far: return "far"
    default: return "unknown"
    }
  }

  private func deviceModel() -> String {
    var info = utsname()
    uname(&info)
    let mirror = Mirror(reflecting: info.machine)
    return mirror.children.reduce("") { result, element in
      guard let value = element.value as? Int8, value != 0 else { return result }
      return result + String(UnicodeScalar(UInt8(value)))
    }
  }

  private func postAlert(title: String, body: String) {
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    let request = UNNotificationRequest(identifier: "ims-beacon-alert", content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
  }

  private func append(_ type: String, _ message: String, _ data: [String: Any]? = nil) {
    let entry = log.append(type, message, data)
    emit("onLog", entry)
  }

  private func emit(_ name: String, _ body: [String: Any]) {
    emitter?(name, body)
  }

  private func emitStatus() {
    emit("onStatus", status())
  }
}
