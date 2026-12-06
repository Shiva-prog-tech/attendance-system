package expo.modules.imsbeacon

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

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

  fun toConfig() = BeaconConfig(
    uuid = uuid.trim(),
    apiBaseUrl = apiBaseUrl.trim(),
    headers = headers,
    userId = userId.trim(),
    cooldownSeconds = cooldownSeconds.coerceIn(0, 24 * 3600),
    minRssi = minRssi.coerceIn(-127, 0),
    notificationTitle = androidNotificationTitle,
    notificationText = androidNotificationText,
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
