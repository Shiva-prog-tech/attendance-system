package expo.modules.imsbeacon

import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** POST {apiBaseUrl}/checkins and turn the reply into a CheckinResult (see src/ImsBeacon.types.ts). */
internal object CheckinClient {
  private const val TIMEOUT_MS = 10_000
  private const val DEFAULT_LOCK_MS = 30 * 60_000L

  data class Response(val httpStatus: Int, val body: String?, val error: String?)

  /** Blocking. Call from a background thread. */
  fun post(url: String, headers: Map<String, String>, json: JSONObject): Response {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = TIMEOUT_MS
        readTimeout = TIMEOUT_MS
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        setRequestProperty("Accept", "application/json")
        headers.forEach { (name, value) -> setRequestProperty(name, value) }
      }
      conn.outputStream.use { it.write(json.toString().toByteArray(Charsets.UTF_8)) }
      val status = conn.responseCode
      val stream = if (status in 200..399) conn.inputStream else conn.errorStream
      val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
      Response(status, body, null)
    } catch (e: Exception) {
      Response(0, null, "${e.javaClass.simpleName}: ${e.message ?: "no message"}")
    } finally {
      conn?.disconnect()
    }
  }

  fun mockResult(room: Int, code: Int, rssi: Int, trigger: String): JSONObject =
    base(room, code, rssi, trigger, 0, 0)
      .put("accepted", true)
      .put("reason", "mock")
      .put("mock", true)
      .put("message", "Mock mode: nothing was sent to a server")
      .put("lockedUntil", JSONObject.NULL)

  /**
   * Accepts the CRM envelope `{ success, message, data: { accepted, reason, locked_until } }`
   * and a bare `{ accepted, reason }` from a minimal server.
   */
  fun interpret(resp: Response, room: Int, code: Int, rssi: Int, trigger: String, latencyMs: Long): JSONObject {
    val result = base(room, code, rssi, trigger, resp.httpStatus, latencyMs).put("mock", false)
    if (resp.error != null) {
      return result.put("accepted", false).put("reason", "network_error").put("message", resp.error)
        .put("lockedUntil", JSONObject.NULL)
    }
    val json = resp.body?.let { runCatching { JSONObject(it) }.getOrNull() }
    val data = json?.optJSONObject("data") ?: json
    val ok = resp.httpStatus in 200..299
    val serverAccepted = data?.optBoolean("accepted", false) ?: false
    val serverReason = data?.optString("reason")?.takeIf { it.isNotBlank() && it != "null" }
    val reason = when {
      resp.httpStatus == 401 || resp.httpStatus == 403 -> "unauthorized"
      serverReason != null -> serverReason
      resp.httpStatus == 429 -> "locked"
      !ok -> "http_${resp.httpStatus}"
      json == null -> "bad_response"
      serverAccepted -> "ok"
      else -> "unknown"
    }
    val lockedUntil = if (reason == "locked") {
      Time.parseIso(data?.optString("locked_until")) ?: (System.currentTimeMillis() + DEFAULT_LOCK_MS)
    } else {
      null
    }
    // Detection rules from the server; BeaconController takes them out before the result goes to JS.
    data?.optJSONObject("policy")?.let { result.put("policy", it) }
    return result
      .put("accepted", ok && serverAccepted)
      .put("reason", reason)
      .put("message", json?.optString("message")?.takeIf { it.isNotBlank() } ?: JSONObject.NULL)
      .put("lockedUntil", lockedUntil?.let { Time.iso(it) } ?: JSONObject.NULL)
  }

  private fun base(room: Int, code: Int, rssi: Int, trigger: String, status: Int, latencyMs: Long) = JSONObject()
    .put("room", room)
    .put("code", code)
    .put("rssi", rssi)
    .put("trigger", trigger)
    .put("httpStatus", status)
    .put("latencyMs", latencyMs)
    .put("at", Time.iso())
}
