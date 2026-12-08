package expo.modules.imsbeacon

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

/**
 * Detection rules set by the server (signal limit per room, check-in interval, wait before checking in), so a student
 * cannot loosen them in the app. Mirrors `DetectionPolicy` in src/ImsBeacon.types.ts.
 */
data class DetectionPolicy(
  val heartbeatSeconds: Int,
  val dwellSeconds: Int,
  val stayGapSeconds: Int,
  /** room (iBeacon major) → weakest accepted RSSI; rooms without a limit are absent */
  val roomMinRssi: Map<Int, Int>,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("heartbeatSeconds", heartbeatSeconds)
    .put("dwellSeconds", dwellSeconds)
    .put("stayGapSeconds", stayGapSeconds)
    .put("roomMinRssi", JSONObject().apply { roomMinRssi.forEach { (room, min) -> put(room.toString(), min) } })

  companion object {
    fun fromJson(json: JSONObject?): DetectionPolicy? {
      if (json == null) return null
      val rooms = json.optJSONObject("roomMinRssi")
      return DetectionPolicy(
        heartbeatSeconds = json.optInt("heartbeatSeconds", 0).coerceIn(0, 3600),
        dwellSeconds = json.optInt("dwellSeconds", 0).coerceIn(0, 600),
        stayGapSeconds = json.optInt("stayGapSeconds", 0).coerceIn(0, 7200),
        roomMinRssi = rooms?.keys()?.asSequence()?.mapNotNull { k -> k.toIntOrNull()?.let { it to rooms.getInt(k) } }?.toMap() ?: emptyMap(),
      )
    }

    /**
     * The server's reply format: { heartbeat_seconds, dwell_seconds, stay_gap_seconds, rooms: [{ room, min_rssi }] }.
     * A reply may cover only some rooms: those are updated, the others kept from `base`.
     */
    fun mergeServer(base: DetectionPolicy?, json: JSONObject): DetectionPolicy {
      val rooms = (base?.roomMinRssi ?: emptyMap()).toMutableMap()
      json.optJSONArray("rooms")?.let { list ->
        for (i in 0 until list.length()) {
          val item = list.optJSONObject(i) ?: continue
          val room = item.optInt("room", -1).takeIf { it >= 0 } ?: continue
          if (item.isNull("min_rssi")) rooms.remove(room) else rooms[room] = item.optInt("min_rssi")
        }
      }
      return DetectionPolicy(
        heartbeatSeconds = json.optInt("heartbeat_seconds", base?.heartbeatSeconds ?: 0).coerceIn(0, 3600),
        dwellSeconds = json.optInt("dwell_seconds", base?.dwellSeconds ?: 0).coerceIn(0, 600),
        stayGapSeconds = json.optInt("stay_gap_seconds", base?.stayGapSeconds ?: 0).coerceIn(0, 7200),
        roomMinRssi = rooms,
      )
    }
  }
}

/** Persisted configuration. Mirrors `BeaconConfig` in src/ImsBeacon.types.ts. */
data class BeaconConfig(
  val uuid: String,
  val apiBaseUrl: String,
  val headers: Map<String, String>,
  val userId: String,
  val cooldownSeconds: Int,
  val minRssi: Int,
  val notificationTitle: String,
  val notificationText: String,
  val policy: DetectionPolicy? = null,
) {
  val isComplete: Boolean get() = uuid.isNotBlank() && apiBaseUrl.isNotBlank() && userId.isNotBlank()
  val isMock: Boolean get() = apiBaseUrl == MOCK_API_BASE_URL

  companion object {
    const val MOCK_API_BASE_URL = "mock"
    val EMPTY = BeaconConfig("", "", emptyMap(), "", 600, -100, "IMS Attendance", "Looking for your classroom beacon")
    private val UUID_REGEX = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
    fun isValidUuid(value: String) = UUID_REGEX.matches(value)
  }
}

/** JS → native `policy` inside `configure()`. */
class DetectionPolicyRecord : Record {
  @Field val heartbeatSeconds: Int = 0
  @Field val dwellSeconds: Int = 0
  @Field val stayGapSeconds: Int = 0
  @Field val roomMinRssi: Map<String, Int> = emptyMap()

  fun toPolicy() = DetectionPolicy(
    heartbeatSeconds = heartbeatSeconds.coerceIn(0, 3600),
    dwellSeconds = dwellSeconds.coerceIn(0, 600),
    stayGapSeconds = stayGapSeconds.coerceIn(0, 7200),
    roomMinRssi = roomMinRssi.mapNotNull { (k, v) -> k.toIntOrNull()?.let { it to v.coerceIn(-127, 0) } }.toMap(),
  )
}

/** JS → native argument of `configure()`. */
class BeaconConfigRecord : Record {
  @Field val uuid: String = ""
  @Field val apiBaseUrl: String = ""
  @Field val headers: Map<String, String> = emptyMap()
  @Field val userId: String = ""
  @Field val cooldownSeconds: Int = 600
  @Field val minRssi: Int = -100
  @Field val androidNotificationTitle: String = "IMS Attendance"
  @Field val androidNotificationText: String = "Looking for your classroom beacon"
  @Field val policy: DetectionPolicyRecord? = null

  fun toConfig() = BeaconConfig(
    uuid = uuid.trim(),
    apiBaseUrl = apiBaseUrl.trim(),
    headers = headers,
    userId = userId.trim(),
    cooldownSeconds = cooldownSeconds.coerceIn(0, 24 * 3600),
    minRssi = minRssi.coerceIn(-127, 0),
    notificationTitle = androidNotificationTitle,
    notificationText = androidNotificationText,
    policy = policy?.toPolicy(),
  )
}

internal object Time {
  private val UTC: TimeZone = TimeZone.getTimeZone("UTC")

  /** ISO-8601 UTC with milliseconds. SimpleDateFormat is not thread-safe, so one per call. */
  fun iso(ms: Long = System.currentTimeMillis()): String =
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = UTC }.format(Date(ms))

  fun parseIso(value: String?): Long? {
    if (value.isNullOrBlank()) return null
    for (pattern in listOf("yyyy-MM-dd'T'HH:mm:ss.SSSX", "yyyy-MM-dd'T'HH:mm:ssX")) {
      try {
        return SimpleDateFormat(pattern, Locale.US).apply { timeZone = UTC }.parse(value)?.time
      } catch (_: Exception) {
        // try the next pattern
      }
    }
    return null
  }
}

/** org.json → plain Kotlin collections, so values cross into JS as objects/arrays/null. */
internal fun JSONObject.toMap(): Map<String, Any?> =
  keys().asSequence().associateWith { key -> unwrapJson(opt(key)) }

private fun unwrapJson(value: Any?): Any? = when (value) {
  null, JSONObject.NULL -> null
  is JSONObject -> value.toMap()
  is JSONArray -> (0 until value.length()).map { unwrapJson(value.opt(it)) }
  else -> value
}
