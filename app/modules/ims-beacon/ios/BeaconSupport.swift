import Foundation
import Security

/// Detection rules set by the server (signal limit per room, check-in interval). Mirrors `DetectionPolicy` in
/// src/ImsBeacon.types.ts. iOS uses the room limits and the interval; the wait before checking in is Android only
/// (iOS gives the app about 25 s in the background, too short to wait first).
struct DetectionPolicy: Equatable {
  var heartbeatSeconds: Int
  var dwellSeconds: Int
  var stayGapSeconds: Int
  var roomMinRssi: [Int: Int]

  func toJson() -> [String: Any] {
    var rooms: [String: Int] = [:]
    for (room, min) in roomMinRssi { rooms[String(room)] = min }
    return ["heartbeatSeconds": heartbeatSeconds, "dwellSeconds": dwellSeconds, "stayGapSeconds": stayGapSeconds, "roomMinRssi": rooms]
  }

  static func fromJson(_ json: [String: Any]?) -> DetectionPolicy? {
    guard let json = json else { return nil }
    var rooms: [Int: Int] = [:]
    for (key, value) in (json["roomMinRssi"] as? [String: Any]) ?? [:] {
      if let room = Int(key), let min = value as? Int { rooms[room] = min }
    }
    return DetectionPolicy(
      heartbeatSeconds: json["heartbeatSeconds"] as? Int ?? 0,
      dwellSeconds: json["dwellSeconds"] as? Int ?? 0,
      stayGapSeconds: json["stayGapSeconds"] as? Int ?? 0,
      roomMinRssi: rooms
    )
  }

  /// The server's reply format: { heartbeat_seconds, dwell_seconds, stay_gap_seconds, rooms: [{ room, min_rssi }] }.
  /// A reply may cover only some rooms: those are updated, the others kept from `base`.
  static func mergeServer(_ base: DetectionPolicy?, _ json: [String: Any]) -> DetectionPolicy {
    var rooms = base?.roomMinRssi ?? [:]
    for item in (json["rooms"] as? [[String: Any]]) ?? [] {
      guard let room = item["room"] as? Int else { continue }
      if let min = item["min_rssi"] as? Int { rooms[room] = min } else { rooms.removeValue(forKey: room) }
    }
    return DetectionPolicy(
      heartbeatSeconds: json["heartbeat_seconds"] as? Int ?? base?.heartbeatSeconds ?? 0,
      dwellSeconds: json["dwell_seconds"] as? Int ?? base?.dwellSeconds ?? 0,
      stayGapSeconds: json["stay_gap_seconds"] as? Int ?? base?.stayGapSeconds ?? 0,
      roomMinRssi: rooms
    )
  }
}

/// Persisted configuration. Mirrors `BeaconConfig` in src/ImsBeacon.types.ts.
struct BeaconConfig: Equatable {
  static let mockApiBaseUrl = "mock"
  static let empty = BeaconConfig(uuid: "", apiBaseUrl: "", headers: [:], userId: "", cooldownSeconds: 600, minRssi: -100)

  var uuid: String
  var apiBaseUrl: String
  var headers: [String: String]
  var userId: String
  var cooldownSeconds: Int
  var minRssi: Int
  var policy: DetectionPolicy? = nil

  var isComplete: Bool { !uuid.isEmpty && !apiBaseUrl.isEmpty && !userId.isEmpty }
  var isMock: Bool { apiBaseUrl == BeaconConfig.mockApiBaseUrl }
}

enum Time {
  static func iso(_ date: Date = Date()) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }

  static func parse(_ value: String?) -> Date? {
    guard let value = value, !value.isEmpty else { return nil }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = formatter.date(from: value) { return date }
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.date(from: value)
  }
}

enum JSON {
  static func encode(_ object: Any) -> Data? {
    guard JSONSerialization.isValidJSONObject(object) else { return nil }
    return try? JSONSerialization.data(withJSONObject: object)
  }

  static func decodeObject(_ data: Data?) -> [String: Any]? {
    guard let data = data else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }
}

/// Generic-password Keychain item, readable after first unlock so a background relaunch on a
/// locked phone can still authenticate the check-in.
enum Keychain {
  private static let service = "com.imsindia.attendance.ims-beacon"

  static func set(_ data: Data, account: String) {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
    SecItemDelete(query as CFDictionary)
    var attributes = query
    attributes[kSecValueData as String] = data
    attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(attributes as CFDictionary, nil)
  }

  static func get(account: String) -> Data? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
    return item as? Data
  }
}

/// Native copy of config + state (UserDefaults; auth headers in the Keychain).
final class BeaconStore {
  private let defaults = UserDefaults.standard
  private let prefix = "imsBeacon."

  private func key(_ name: String) -> String { prefix + name }

  func loadConfig() -> BeaconConfig {
    let empty = BeaconConfig.empty
    var headers: [String: String] = [:]
    if let data = Keychain.get(account: "headers"),
       let decoded = (try? JSONSerialization.jsonObject(with: data)) as? [String: String] {
      headers = decoded
    }
    return BeaconConfig(
      uuid: defaults.string(forKey: key("uuid")) ?? empty.uuid,
      apiBaseUrl: defaults.string(forKey: key("apiBaseUrl")) ?? empty.apiBaseUrl,
      headers: headers,
      userId: defaults.string(forKey: key("userId")) ?? empty.userId,
      cooldownSeconds: defaults.object(forKey: key("cooldownSeconds")) as? Int ?? empty.cooldownSeconds,
      minRssi: defaults.object(forKey: key("minRssi")) as? Int ?? empty.minRssi,
      policy: DetectionPolicy.fromJson(JSON.decodeObject(defaults.data(forKey: key("policy"))))
    )
  }

  func saveConfig(_ config: BeaconConfig) {
    defaults.set(config.uuid, forKey: key("uuid"))
    defaults.set(config.apiBaseUrl, forKey: key("apiBaseUrl"))
    defaults.set(config.userId, forKey: key("userId"))
    defaults.set(config.cooldownSeconds, forKey: key("cooldownSeconds"))
    defaults.set(config.minRssi, forKey: key("minRssi"))
    defaults.set(config.policy.flatMap { JSON.encode($0.toJson()) }, forKey: key("policy"))
    if let data = JSON.encode(config.headers) {
      Keychain.set(data, account: "headers")
    }
  }

  var enabled: Bool {
    get { defaults.bool(forKey: key("enabled")) }
    set { defaults.set(newValue, forKey: key("enabled")) }
  }

  var lockedUntil: Date? {
    get { defaults.object(forKey: key("lockedUntil")) as? Date }
    set { defaults.set(newValue, forKey: key("lockedUntil")) }
  }

  /// room → time of the last accepted check-in (the cooldown survives relaunches).
  func loadAcceptedAt() -> [Int: Date] {
    guard let raw = defaults.dictionary(forKey: key("acceptedAt")) as? [String: Double] else { return [:] }
    var result: [Int: Date] = [:]
    for (room, seconds) in raw {
      if let roomId = Int(room) { result[roomId] = Date(timeIntervalSince1970: seconds) }
    }
    return result
  }

  func saveAcceptedAt(_ map: [Int: Date]) {
    var raw: [String: Double] = [:]
    for (room, date) in map { raw[String(room)] = date.timeIntervalSince1970 }
    defaults.set(raw, forKey: key("acceptedAt"))
  }

  /// The student the cooldown, lock and unsent check-ins belong to. Another student signing in starts fresh.
  var cooldownUser: String? {
    get { defaults.string(forKey: key("cooldownUser")) }
    set { defaults.set(newValue, forKey: key("cooldownUser")) }
  }

  /// Check-ins heard but not delivered yet (no network), oldest first. JSON, like lastCheckin.
  var pending: [[String: Any]] {
    get {
      guard let data = defaults.data(forKey: key("pendingCheckins")),
            let list = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { return [] }
      return list
    }
    set { defaults.set(JSON.encode(newValue), forKey: key("pendingCheckins")) }
  }

  // Stored as JSON because the dictionaries contain NSNull, which UserDefaults rejects.
  var lastBeacon: [String: Any]? {
    get { JSON.decodeObject(defaults.data(forKey: key("lastBeacon"))) }
    set { defaults.set(newValue.flatMap { JSON.encode($0) }, forKey: key("lastBeacon")) }
  }

  var lastCheckin: [String: Any]? {
    get { JSON.decodeObject(defaults.data(forKey: key("lastCheckin"))) }
    set { defaults.set(newValue.flatMap { JSON.encode($0) }, forKey: key("lastCheckin")) }
  }
}

/// Persistent debug log (JSON lines in Application Support), capped at `maxEntries`.
final class EventLog {
  private static let maxEntries = 2000
  private static let keepAfterTrim = 1500

  private var entries: [[String: Any]] = [] // oldest first
  private let lock = NSLock()
  private let writeQueue = DispatchQueue(label: "ims-beacon.log")
  private let fileURL: URL

  init() {
    let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    fileURL = dir.appendingPathComponent("ims_beacon_log.jsonl")
    if let text = try? String(contentsOf: fileURL, encoding: .utf8) {
      for line in text.split(separator: "\n") {
        if let entry = JSON.decodeObject(line.data(using: .utf8)) { entries.append(entry) }
      }
      if entries.count > EventLog.maxEntries { entries.removeFirst(entries.count - EventLog.maxEntries) }
    }
  }

  @discardableResult
  func append(_ type: String, _ message: String, _ data: [String: Any]? = nil) -> [String: Any] {
    let entry: [String: Any] = [
      "id": UUID().uuidString,
      "ts": Time.iso(),
      "type": type,
      "message": message,
      "data": data ?? NSNull(),
    ]
    var snapshot: [[String: Any]]?
    lock.lock()
    entries.append(entry)
    if entries.count > EventLog.maxEntries {
      entries.removeFirst(entries.count - EventLog.keepAfterTrim)
      snapshot = entries
    }
    lock.unlock()

    let url = fileURL
    writeQueue.async {
      if let snapshot = snapshot {
        let text = snapshot.compactMap { JSON.encode($0).flatMap { String(data: $0, encoding: .utf8) } }.joined(separator: "\n") + "\n"
        try? text.write(to: url, atomically: true, encoding: .utf8)
      } else if let data = JSON.encode(entry), var line = String(data: data, encoding: .utf8) {
        line += "\n"
        if let handle = try? FileHandle(forWritingTo: url) {
          handle.seekToEndOfFile()
          handle.write(line.data(using: .utf8)!)
          handle.closeFile()
        } else {
          try? line.write(to: url, atomically: true, encoding: .utf8)
        }
      }
    }
    NSLog("[ImsBeacon] %@ %@", type, message)
    return entry
  }

  /// Newest first.
  func recent(_ limit: Int) -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    return Array(entries.reversed().prefix(max(1, min(limit, EventLog.maxEntries))))
  }

  func clear() {
    lock.lock()
    entries.removeAll()
    lock.unlock()
    let url = fileURL
    writeQueue.async { try? FileManager.default.removeItem(at: url) }
  }
}

/// POST {apiBaseUrl}/checkins and turn the reply into a CheckinResult (see src/ImsBeacon.types.ts).
enum CheckinClient {
  private static let defaultLock: TimeInterval = 30 * 60

  static func mockResult(room: Int, code: Int, rssi: Int, trigger: String) -> [String: Any] {
    var result = base(room: room, code: code, rssi: rssi, trigger: trigger, status: 0, latencyMs: 0)
    result["accepted"] = true
    result["reason"] = "mock"
    result["mock"] = true
    result["message"] = "Mock mode: nothing was sent to a server"
    result["lockedUntil"] = NSNull()
    return result
  }

  static func post(
    baseUrl: String, headers: [String: String], body: [String: Any],
    room: Int, code: Int, rssi: Int, trigger: String,
    completion: @escaping ([String: Any]) -> Void
  ) {
    let started = Date()
    var trimmed = baseUrl
    while trimmed.hasSuffix("/") { trimmed.removeLast() }
    guard let url = URL(string: trimmed + "/checkins"), let payload = JSON.encode(body) else {
      completion(interpret(status: 0, data: nil, error: "Invalid server URL", room: room, code: code, rssi: rssi, trigger: trigger, latencyMs: 0))
      return
    }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    request.httpBody = payload
    URLSession.shared.dataTask(with: request) { data, response, error in
      let latency = Int(Date().timeIntervalSince(started) * 1000)
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      completion(interpret(status: status, data: data, error: error?.localizedDescription,
                           room: room, code: code, rssi: rssi, trigger: trigger, latencyMs: latency))
    }.resume()
  }

  /// Accepts the CRM envelope `{ success, message, data: { accepted, reason, locked_until } }`
  /// and a bare `{ accepted, reason }` from a minimal server.
  static func interpret(
    status: Int, data: Data?, error: String?,
    room: Int, code: Int, rssi: Int, trigger: String, latencyMs: Int
  ) -> [String: Any] {
    var result = base(room: room, code: code, rssi: rssi, trigger: trigger, status: status, latencyMs: latencyMs)
    result["mock"] = false
    if let error = error {
      result["accepted"] = false
      result["reason"] = "network_error"
      result["message"] = error
      result["lockedUntil"] = NSNull()
      return result
    }
    let json = JSON.decodeObject(data)
    let payload = (json?["data"] as? [String: Any]) ?? json
    let ok = (200...299).contains(status)
    let serverAccepted = payload?["accepted"] as? Bool ?? false
    let serverReason = (payload?["reason"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    let reason: String
    if status == 401 || status == 403 {
      reason = "unauthorized"
    } else if let serverReason = serverReason {
      reason = serverReason
    } else if status == 429 {
      reason = "locked"
    } else if !ok {
      reason = "http_\(status)"
    } else if json == nil {
      reason = "bad_response"
    } else {
      reason = serverAccepted ? "ok" : "unknown"
    }
    var lockedUntil: Any = NSNull()
    if reason == "locked" {
      let until = Time.parse(payload?["locked_until"] as? String) ?? Date().addingTimeInterval(defaultLock)
      lockedUntil = Time.iso(until)
    }
    result["accepted"] = ok && serverAccepted
    result["reason"] = reason
    result["message"] = (json?["message"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? NSNull()
    result["lockedUntil"] = lockedUntil
    // Detection rules from the server; BeaconController takes them out before the result goes to JS.
    if let policy = payload?["policy"] as? [String: Any] { result["policy"] = policy }
    return result
  }

  /// POST {apiBaseUrl}/exits: the phone left the room. Completion: HTTP status (0 when no reply) and an error text.
  static func postExit(baseUrl: String, headers: [String: String], body: [String: Any], completion: @escaping (Int, String?) -> Void) {
    var trimmed = baseUrl
    while trimmed.hasSuffix("/") { trimmed.removeLast() }
    guard let url = URL(string: trimmed + "/exits"), let payload = JSON.encode(body) else {
      completion(0, "Invalid server URL")
      return
    }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    request.httpBody = payload
    URLSession.shared.dataTask(with: request) { _, response, error in
      completion((response as? HTTPURLResponse)?.statusCode ?? 0, error?.localizedDescription)
    }.resume()
  }

  private static func base(room: Int, code: Int, rssi: Int, trigger: String, status: Int, latencyMs: Int) -> [String: Any] {
    return [
      "room": room,
      "code": code,
      "rssi": rssi,
      "trigger": trigger,
      "httpStatus": status,
      "latencyMs": latencyMs,
      "at": Time.iso(),
    ]
  }
}
