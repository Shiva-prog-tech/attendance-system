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
  /// A check-in that could not be sent (no network) is kept and retried this long; the server accepts it for 10 min.
  private static let pendingMaxAge: TimeInterval = 9 * 60
  private static let maxPending = 5
  /// Wait before each retry: 15 s, 30 s, then every minute (while iOS lets the app run).
  private static let retryDelays: [TimeInterval] = [15, 30, 60]
  /// Leaving is reported only for a room with an accepted check-in this recent.
  private static let exitMaxAge: TimeInterval = 12 * 3600
  /// Signal strength jumps by 10 dB or more between readings: decisions use each room's median over this window...
  private static let rssiWindow: TimeInterval = 10
  /// ...once it holds this many readings (iOS ranges about once a second), so one stray reading never decides.
  private static let rssiMinSamples = 3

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
  /// room → recent readings (time, RSSI), oldest first, at most rssiWindow old.
  private var rssiWindows: [Int: [(Date, Int)]] = [:]
  private var acceptedAt: [Int: Date]
  private var lockedUntil: Date?
  private var manualPending = false
  private var manualGeneration = 0
  private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
  private var backgroundGeneration = 0
  private var bootstrapped = false
  private var lastLoggedAuth: String?
  private var lastLoggedBluetooth: String?
  /// Unsent check-ins: { id, body, room, code, rssi, trigger, heardAt (s since 1970), attempts }, oldest first.
  private var pending: [[String: Any]]
  private var retryGeneration = 0

  private override init() {
    let store = BeaconStore()
    self.store = store
    config = store.loadConfig()
    acceptedAt = store.loadAcceptedAt()
    lockedUntil = store.lockedUntil
    lastBeacon = store.lastBeacon
    lastCheckin = store.lastCheckin
    pending = store.pending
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
    if !pending.isEmpty { scheduleRetry(after: 2) }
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
    switchStudentIfNeeded(newConfig.userId)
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
      "pendingCheckins": pending.count,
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
    rssiWindows.removeAll()
  }

  /// Adds this ranging's reading for a room (nil: not heard), drops readings older than the window, and returns the
  /// median of what is left (the weaker middle one for an even count). Nil while the window has too few readings.
  private func medianRssi(room: Int, now: Date, rssi: Int?) -> Int? {
    var window = rssiWindows[room] ?? []
    if let rssi = rssi { window.append((now, rssi)) }
    window.removeAll { now.timeIntervalSince($0.0) > BeaconController.rssiWindow }
    rssiWindows[room] = window.isEmpty ? nil : window
    guard window.count >= BeaconController.rssiMinSamples else { return nil }
    let sorted = window.map { $0.1 }.sorted()
    return sorted[(sorted.count - 1) / 2]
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
    if !pending.isEmpty { scheduleRetry(after: 1) }
    emitStatus()
  }

  @objc private func appDidEnterBackground() {
    guard ranging else { return }
    if let room = lastBeacon?["room"] as? Int, let at = acceptedAt[room],
       Date().timeIntervalSince(at) < TimeInterval(heartbeatSeconds()), !manualPending {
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
      if regionState == "inside" {
        // Left: tell the server, so the time in the room ends here. iPhones cannot repeat check-ins in the background,
        // so the server keeps an iPhone student "in the room" until this arrives.
        if !isAppActive { beginBackgroundWindow() }
        reportExit()
      }
      regionState = "outside"
      resetVisit()
      stopRangingUnlessNeeded()
      if changed {
        append("STATE", "Region state: outside")
        emitStatus()
      }
      // iOS woke the app for leaving: a chance to deliver a check-in kept for lack of network.
      if !pending.isEmpty {
        if !isAppActive { beginBackgroundWindow() }
        scheduleRetry(after: 1)
      }
    case .unknown:
      break
    @unknown default:
      break
    }
  }

  func locationManager(_ manager: CLLocationManager, didRange beacons: [CLBeacon], satisfying beaconConstraint: CLBeaconIdentityConstraint) {
    let now = Date()
    // This ranging's reading per room (the strongest, if a room was heard more than once).
    var heard: [Int: CLBeacon] = [:]
    for beacon in beacons where beacon.rssi != 0 {
      let room = beacon.major.intValue
      if let seen = heard[room], seen.rssi >= beacon.rssi { continue }
      heard[room] = beacon
    }
    // Each room's median over the last 10 seconds: one strong reading in the corridor never counts.
    var median: [Int: Int] = [:]
    for room in Set(rssiWindows.keys).union(heard.keys) {
      if let value = medianRssi(room: room, now: now, rssi: heard[room]?.rssi) { median[room] = value }
    }
    // Only rooms whose median reaches the room's required signal count: the corridor and the next room are ignored.
    let strong = median.filter { $0.value >= minRssiFor($0.key) }
    // The room to show and maybe check in to: the best one that counts, else the best one heard (shown, not used),
    // so a person can read the signal both inside and outside the room.
    let best = strong.filter { heard[$0.key] != nil }.max { $0.value < $1.value }?.key
    let loudest = heard.max { (median[$0.key] ?? $0.value.rssi) < (median[$1.key] ?? $1.value.rssi) }?.key
    guard let room = best ?? loudest, let beacon = heard[room] else { return }
    let code = beacon.minor.intValue
    let rssi = median[room] ?? beacon.rssi
    let samples = rssiWindows[room]?.count ?? 0
    let counts = best != nil
    let limit = minRssiFor(room)
    let reading: [String: Any] = [
      "room": room, "code": code, "rssi": rssi, "latestRssi": beacon.rssi, "samples": samples,
      "minRssi": limit, "inRange": counts, "seenAt": Time.iso(),
    ]
    emit("onBeacon", reading)
    let key = "\(room):\(code):\(counts)"
    if key != lastRangeLogKey {
      lastRangeLogKey = key
      let text: String
      if counts {
        text = "Room \(room) · code \(code) · RSSI \(rssi) (median of \(samples))"
      } else if median[room] == nil {
        text = "Room \(room) heard · RSSI \(beacon.rssi) (measuring: \(samples) of \(BeaconController.rssiMinSamples) readings)"
      } else {
        text = "Room \(room) heard · RSSI \(rssi) (median of \(samples)), room needs \(limit): not counted"
      }
      append("RANGE", text, [
        "room": room, "code": code, "rssi": rssi, "latestRssi": beacon.rssi, "samples": samples, "minRssi": limit,
        "inRange": counts, "visible": beacons.count, "proximity": proximityName(beacon.proximity),
      ])
    }
    guard counts else { return }
    lastBeacon = reading
    store.lastBeacon = reading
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
      if let accepted = acceptedAt[room], now.timeIntervalSince(accepted) < TimeInterval(heartbeatSeconds()) {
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
      // 0: this phone cannot repeat check-ins in the background; the server waits for the exit instead.
      "heartbeat_s": 0,
    ]
    send(body: body, room: room, code: code, rssi: rssi, trigger: trigger, retryId: nil)
  }

  /// POST in the background; the reply is handled on main. `retryId`: the unsent check-in this sends again.
  private func send(body: [String: Any], room: Int, code: Int, rssi: Int, trigger: String, retryId: String?) {
    let student = config.userId
    CheckinClient.post(baseUrl: config.apiBaseUrl, headers: config.headers, body: body,
                       room: room, code: code, rssi: rssi, trigger: trigger) { [weak self] result in
      DispatchQueue.main.async { self?.finishCheckin(result, body: body, retryId: retryId, student: student) }
    }
  }

  private func finishCheckin(_ reply: [String: Any], body: [String: Any]? = nil, retryId: String? = nil, student: String? = nil) {
    inFlight = false
    var result = reply
    let policy = result.removeValue(forKey: "policy") as? [String: Any]
    let room = result["room"] as? Int ?? -1
    let code = result["code"] as? Int ?? -1
    let accepted = result["accepted"] as? Bool ?? false
    let reason = result["reason"] as? String ?? "unknown"
    if let student = student, student != config.userId {
      // Another student signed in while this was on its way: it is not theirs.
      append("CHECKIN", "Reply for the previous student ignored · \(reason) · room \(room)", result)
      scheduleRetry()
      return
    }
    if let policy = policy { applyServerPolicy(policy) }
    let transient = BeaconController.isTransient(reason)
    if let retryId = retryId {
      result["delayed"] = true
      if accepted || !transient {
        pending.removeAll { ($0["id"] as? String) == retryId }
      } else if let index = pending.firstIndex(where: { ($0["id"] as? String) == retryId }) {
        pending[index]["attempts"] = (pending[index]["attempts"] as? Int ?? 0) + 1
      }
      store.pending = pending
    } else if !accepted && transient && !config.isMock, let body = body {
      keepForLater(body: body, room: room, code: code, rssi: result["rssi"] as? Int ?? 0, trigger: result["trigger"] as? String ?? "enter")
    }
    if accepted {
      acceptedAt[room] = Date()
      store.saveAcceptedAt(acceptedAt)
      let before = pending.count
      pending.removeAll { ($0["room"] as? Int) == room } // this room is done
      if pending.count != before { store.pending = pending }
    } else if reason == "invalid_code" {
      rejectedThisVisit[room, default: []].insert(code)
    }
    if reason == "locked" {
      lockedUntil = Time.parse(result["lockedUntil"] as? String) ?? Date().addingTimeInterval(BeaconController.defaultLock)
      store.lockedUntil = lockedUntil
    }
    if (reason == "locked" || reason == "unauthorized") && !pending.isEmpty {
      pending.removeAll() // cannot be delivered for this sign-in
      store.pending = pending
    }
    let waiting: [String: Any]? = accepted ? nil : pending.first(where: { ($0["room"] as? Int) == room })
    var retryUntil: String?
    if let waiting = waiting, let heard = waiting["heardAt"] as? Double {
      retryUntil = Time.iso(Date(timeIntervalSince1970: heard).addingTimeInterval(BeaconController.pendingMaxAge))
    }
    result["queued"] = waiting != nil
    if let retryUntil = retryUntil { result["retryUntil"] = retryUntil } else { result["retryUntil"] = NSNull() }
    lastCheckin = result
    store.lastCheckin = result
    let message: String
    if accepted && retryId != nil {
      message = "Accepted (sent late) · room \(room)"
    } else if accepted {
      message = "Accepted · room \(room)"
    } else if waiting != nil {
      message = "Not sent · \(reason) · room \(room) · kept, retrying until \(retryUntil ?? "?")"
    } else if retryId != nil {
      message = "Late check-in not accepted · \(reason) · room \(room)"
    } else {
      message = "Not accepted · \(reason) · room \(room)"
    }
    append("CHECKIN", message, result)
    emit("onCheckin", result)
    if reason == "unauthorized" {
      postAlert(title: "Sign in again", body: "Your attendance session has expired. Open the app to sign in.")
    }
    if !isAppActive && (accepted || reason == "locked" || reason == "unauthorized") {
      stopRangingUnlessNeeded()
    } else if regionState != "inside" {
      stopRangingUnlessNeeded() // a manual check-in outside the region is done
    }
    if !pending.isEmpty && !isAppActive { beginBackgroundWindow() } // a little time for the next retry
    scheduleRetry()
    emitStatus()
  }

  // MARK: - Rules from the server

  /// Check in again this often while the app runs in the room: the server's interval, else the configured cooldown.
  private func heartbeatSeconds() -> Int {
    if let seconds = config.policy?.heartbeatSeconds, seconds > 0 { return seconds }
    return config.cooldownSeconds
  }

  /// Weakest reading that counts for a room: the room's limit from the server, never looser than the app setting.
  private func minRssiFor(_ room: Int) -> Int {
    max(config.minRssi, config.policy?.roomMinRssi[room] ?? -127)
  }

  private func applyServerPolicy(_ json: [String: Any]) {
    let merged = DetectionPolicy.mergeServer(config.policy, json)
    guard merged != config.policy else { return }
    config.policy = merged
    store.saveConfig(config)
    append("SYSTEM", "Rules from the server updated", merged.toJson())
  }

  // MARK: - Leaving the room

  /// Tell the server the student left the room last heard. If this never arrives, the day counts until class ends.
  private func reportExit() {
    guard config.isComplete, let reading = lastBeacon, let room = reading["room"] as? Int,
          let accepted = acceptedAt[room], Date().timeIntervalSince(accepted) < BeaconController.exitMaxAge else { return }
    if config.isMock {
      append("EXIT", "Left room \(room) (mock mode: nothing sent)")
      return
    }
    let body: [String: Any] = ["room": room, "observed_at": reading["seenAt"] as? String ?? Time.iso()]
    let student = config.userId
    CheckinClient.postExit(baseUrl: config.apiBaseUrl, headers: config.headers, body: body) { [weak self] status, error in
      DispatchQueue.main.async {
        guard let self = self, student == self.config.userId else { return }
        if (200...299).contains(status) {
          self.append("EXIT", "Left room \(room): told the server")
        } else {
          self.append("ERROR", "Could not tell the server you left room \(room): \(error ?? "HTTP \(status)")")
        }
      }
    }
  }

  // MARK: - Unsent check-ins (no network when the beacon was heard)

  /// No reply, or the server or the network in between failed: worth sending again. A real answer is not.
  private static func isTransient(_ reason: String) -> Bool {
    if reason == "network_error" || reason == "bad_response" { return true }
    guard reason.hasPrefix("http_"), let status = Int(reason.dropFirst(5)) else { return false }
    return status >= 500 || status == 408
  }

  /// Keeps the first unsent check-in per room (its time is the arrival), at most maxPending in all.
  private func keepForLater(body: [String: Any], room: Int, code: Int, rssi: Int, trigger: String) {
    if pending.contains(where: { ($0["room"] as? Int) == room }) { return }
    if pending.count >= BeaconController.maxPending { pending.removeFirst() }
    let heard = Time.parse(body["observed_at"] as? String) ?? Date()
    pending.append([
      "id": UUID().uuidString, "body": body, "room": room, "code": code, "rssi": rssi, "trigger": trigger,
      "heardAt": heard.timeIntervalSince1970, "attempts": 0,
    ])
    store.pending = pending
  }

  private func scheduleRetry(after delay: TimeInterval? = nil) {
    retryGeneration += 1
    guard let first = pending.first else { return }
    let attempts = first["attempts"] as? Int ?? 0
    let wait = delay ?? BeaconController.retryDelays[min(attempts, BeaconController.retryDelays.count - 1)]
    let generation = retryGeneration
    DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
      guard let self = self, self.retryGeneration == generation else { return }
      self.retryPending()
    }
  }

  private func retryPending() {
    let now = Date().timeIntervalSince1970
    let expired = pending.filter { now - ($0["heardAt"] as? Double ?? 0) > BeaconController.pendingMaxAge }
    if !expired.isEmpty {
      let ids = Set(expired.compactMap { $0["id"] as? String })
      pending.removeAll { ids.contains($0["id"] as? String ?? "") }
      store.pending = pending
      for item in expired {
        let heard = Time.iso(Date(timeIntervalSince1970: item["heardAt"] as? Double ?? 0))
        append("CHECKIN", "Gave up: room \(item["room"] as? Int ?? -1), heard at \(heard), could not be sent within 9 minutes (no connection)")
      }
      emitStatus()
    }
    guard let item = pending.first, let id = item["id"] as? String else { return }
    guard config.isComplete, !config.isMock else {
      scheduleRetry() // signed out for now: try again later (it expires by itself)
      return
    }
    if inFlight {
      scheduleRetry(after: 2)
      return
    }
    let room = item["room"] as? Int ?? -1
    let stale = (acceptedAt[room]?.timeIntervalSince1970 ?? 0) >= (item["heardAt"] as? Double ?? 0)
    guard !stale, var body = item["body"] as? [String: Any] else {
      pending.removeAll { ($0["id"] as? String) == id } // a fresh check-in for this room got through meanwhile
      store.pending = pending
      scheduleRetry()
      return
    }
    body["delayed"] = true
    inFlight = true
    if !isAppActive { beginBackgroundWindow() }
    append("CHECKIN", "Sending a kept check-in again · room \(room) · attempt \((item["attempts"] as? Int ?? 0) + 2)")
    send(body: body, room: room, code: item["code"] as? Int ?? 0, rssi: item["rssi"] as? Int ?? 0,
         trigger: item["trigger"] as? String ?? "enter", retryId: id)
  }

  /// The cooldown, lock and unsent check-ins belong to one student. Another student signing in on this phone starts fresh.
  private func switchStudentIfNeeded(_ userId: String) {
    guard !userId.isEmpty else { return } // signed out: keep them for when the same student signs in again
    guard let owner = store.cooldownUser else {
      store.cooldownUser = userId // first start of this version: they belong to whoever is signed in
      return
    }
    if owner.caseInsensitiveCompare(userId) == .orderedSame { return }
    store.cooldownUser = userId
    let dropped = pending.count
    acceptedAt.removeAll()
    store.saveAcceptedAt(acceptedAt)
    lockedUntil = nil
    store.lockedUntil = nil
    pending.removeAll()
    store.pending = pending
    retryGeneration += 1
    resetVisit()
    lastCheckin = nil
    store.lastCheckin = nil
    var note = "Another student signed in (\(userId)): the wait after the previous student's check-in no longer applies"
    if dropped > 0 { note += "; \(dropped) unsent check-in(s) of the previous student dropped" }
    append("SYSTEM", note)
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
