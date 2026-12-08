package expo.modules.imsbeacon

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native copy of config + state, readable while JS is not running (foreground service, after reboot).
 * App-private SharedPreferences. Phase 1 trade-off: the auth header is not additionally encrypted;
 * before a student pilot, wrap it with an Android Keystore key (docs/04-mobile-app.md §1).
 */
internal class BeaconStore(context: Context) {
  private val prefs = context.getSharedPreferences("ims_beacon", Context.MODE_PRIVATE)

  fun loadConfig(): BeaconConfig {
    val d = BeaconConfig.EMPTY
    val headers = runCatching {
      val json = JSONObject(prefs.getString(K_HEADERS, "{}") ?: "{}")
      json.keys().asSequence().associateWith { json.getString(it) }
    }.getOrDefault(emptyMap())
    return BeaconConfig(
      uuid = prefs.getString(K_UUID, d.uuid) ?: d.uuid,
      apiBaseUrl = prefs.getString(K_API, d.apiBaseUrl) ?: d.apiBaseUrl,
      headers = headers,
      userId = prefs.getString(K_USER, d.userId) ?: d.userId,
      cooldownSeconds = prefs.getInt(K_COOLDOWN, d.cooldownSeconds),
      minRssi = prefs.getInt(K_MIN_RSSI, d.minRssi),
      notificationTitle = prefs.getString(K_TITLE, d.notificationTitle) ?: d.notificationTitle,
      notificationText = prefs.getString(K_TEXT, d.notificationText) ?: d.notificationText,
      policy = prefs.getString(K_POLICY, null)?.let { runCatching { DetectionPolicy.fromJson(JSONObject(it)) }.getOrNull() },
    )
  }

  fun saveConfig(c: BeaconConfig) {
    prefs.edit()
      .putString(K_UUID, c.uuid)
      .putString(K_API, c.apiBaseUrl)
      .putString(K_HEADERS, JSONObject(c.headers).toString())
      .putString(K_USER, c.userId)
      .putInt(K_COOLDOWN, c.cooldownSeconds)
      .putInt(K_MIN_RSSI, c.minRssi)
      .putString(K_TITLE, c.notificationTitle)
      .putString(K_TEXT, c.notificationText)
      .putString(K_POLICY, c.policy?.toJson()?.toString())
      .apply()
  }

  var enabled: Boolean
    get() = prefs.getBoolean(K_ENABLED, false)
    set(value) = prefs.edit().putBoolean(K_ENABLED, value).apply()

  var lockedUntilMs: Long
    get() = prefs.getLong(K_LOCKED_UNTIL, 0L)
    set(value) = prefs.edit().putLong(K_LOCKED_UNTIL, value).apply()

  /** room → epoch ms of the last accepted check-in (cooldown survives process restarts). */
  fun loadAcceptedAt(): MutableMap<Int, Long> = runCatching {
    val json = JSONObject(prefs.getString(K_ACCEPTED, "{}") ?: "{}")
    json.keys().asSequence().associate { it.toInt() to json.getLong(it) }.toMutableMap()
  }.getOrDefault(mutableMapOf())

  fun saveAcceptedAt(map: Map<Int, Long>) {
    val json = JSONObject()
    map.forEach { (room, at) -> json.put(room.toString(), at) }
    prefs.edit().putString(K_ACCEPTED, json.toString()).apply()
  }

  /** The student the cooldown, lock and unsent check-ins belong to. Another student signing in starts fresh. */
  var cooldownUser: String?
    get() = prefs.getString(K_COOLDOWN_USER, null)
    set(value) = prefs.edit().putString(K_COOLDOWN_USER, value).apply()

  /** Check-ins heard but not delivered yet (no network), oldest first. Survives the app being closed. */
  fun loadPending(): MutableList<JSONObject> = runCatching {
    val array = JSONArray(prefs.getString(K_PENDING, "[]") ?: "[]")
    (0 until array.length()).map { array.getJSONObject(it) }.toMutableList()
  }.getOrDefault(mutableListOf())

  fun savePending(list: List<JSONObject>) {
    prefs.edit().putString(K_PENDING, JSONArray(list).toString()).apply()
  }

  var lastBeacon: JSONObject?
    get() = prefs.getString(K_LAST_BEACON, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    set(value) = prefs.edit().putString(K_LAST_BEACON, value?.toString()).apply()

  var lastCheckin: JSONObject?
    get() = prefs.getString(K_LAST_CHECKIN, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    set(value) = prefs.edit().putString(K_LAST_CHECKIN, value?.toString()).apply()

  private companion object {
    const val K_UUID = "uuid"
    const val K_API = "apiBaseUrl"
    const val K_HEADERS = "headers"
    const val K_USER = "userId"
    const val K_COOLDOWN = "cooldownSeconds"
    const val K_MIN_RSSI = "minRssi"
    const val K_TITLE = "notificationTitle"
    const val K_TEXT = "notificationText"
    const val K_POLICY = "policy"
    const val K_ENABLED = "enabled"
    const val K_LOCKED_UNTIL = "lockedUntil"
    const val K_ACCEPTED = "acceptedAt"
    const val K_LAST_BEACON = "lastBeacon"
    const val K_LAST_CHECKIN = "lastCheckin"
    const val K_COOLDOWN_USER = "cooldownUser"
    const val K_PENDING = "pendingCheckins"
  }
}
