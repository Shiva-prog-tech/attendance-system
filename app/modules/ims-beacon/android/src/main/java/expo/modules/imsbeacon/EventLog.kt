package expo.modules.imsbeacon

import android.content.Context
import android.util.Log
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * Persistent debug log (JSON lines in app-private storage). Survives process death so the
 * reliability tests can see what happened while the UI was closed. Capped at MAX_ENTRIES.
 */
internal class EventLog(context: Context) {
  private val file = File(context.filesDir, "ims_beacon_log.jsonl")
  private val entries = ArrayDeque<JSONObject>() // oldest first
  private val lock = Any()
  private val writer = Executors.newSingleThreadExecutor()

  init {
    runCatching {
      if (file.exists()) {
        file.forEachLine { line -> runCatching { JSONObject(line) }.getOrNull()?.let { entries.addLast(it) } }
        while (entries.size > MAX_ENTRIES) entries.removeFirst()
      }
    }.onFailure { Log.w(TAG, "Could not read log file", it) }
  }

  fun append(type: String, message: String, data: JSONObject? = null): JSONObject {
    val entry = JSONObject()
      .put("id", UUID.randomUUID().toString())
      .put("ts", Time.iso())
      .put("type", type)
      .put("message", message)
      .put("data", data ?: JSONObject.NULL)
    val snapshot: List<JSONObject>?
    synchronized(lock) {
      entries.addLast(entry)
      snapshot = if (entries.size > MAX_ENTRIES) {
        while (entries.size > KEEP_AFTER_TRIM) entries.removeFirst()
        entries.toList()
      } else {
        null
      }
    }
    writer.execute {
      runCatching {
        if (snapshot != null) {
          file.writeText(snapshot.joinToString(separator = "\n", postfix = "\n") { it.toString() })
        } else {
          file.appendText(entry.toString() + "\n")
        }
      }.onFailure { Log.w(TAG, "Could not write log file", it) }
    }
    Log.i(TAG, "$type $message")
    return entry
  }

  /** Newest first. */
  fun recent(limit: Int): List<JSONObject> = synchronized(lock) {
    entries.reversed().take(limit.coerceIn(1, MAX_ENTRIES))
  }

  fun clear() {
    synchronized(lock) { entries.clear() }
    writer.execute { runCatching { file.delete() } }
  }

  private companion object {
    const val TAG = "ImsBeacon"
    const val MAX_ENTRIES = 2000
    const val KEEP_AFTER_TRIM = 1500
  }
}
