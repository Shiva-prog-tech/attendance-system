package expo.modules.imsbeacon

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.altbeacon.beacon.Beacon
import org.altbeacon.beacon.BeaconManager
import org.altbeacon.beacon.BeaconParser
import org.altbeacon.beacon.Identifier
import org.altbeacon.beacon.MonitorNotifier
import org.altbeacon.beacon.RangeNotifier
import org.altbeacon.beacon.Region
import org.altbeacon.beacon.Settings as BeaconSettings
import org.json.JSONObject

/**
 * Detection + check-in, independent of the JS runtime. Every method runs on the main thread:
 * module functions use Queues.MAIN, AltBeacon delivers callbacks on main, HTTP replies are posted back.
 * Rules: docs/02-architecture.md §3.2.
 */
@SuppressLint("MissingPermission") // every Bluetooth/notification call is guarded by a permission check
object BeaconController : MonitorNotifier, RangeNotifier {
  private const val REGION_ID = "ims-campus"
  private const val IBEACON_LAYOUT = "m:2-3=0215,i:4-19,i:20-21,i:22-23,p:24-24"
  private const val SERVICE_CHANNEL = "ims_beacon_service"
  private const val ALERT_CHANNEL = "ims_beacon_alerts"
  private const val SERVICE_NOTIFICATION_ID = 4601
  private const val ALERT_NOTIFICATION_ID = 4602
  private const val WATCHDOG_REQUEST_CODE = 4603
  private const val LOCATION_ALERT_NOTIFICATION_ID = 4604
  /** At most one scanner restart in this time (Android blocks apps that start scans more than 5 times in 30 s). */
  private const val MIN_RESTART_INTERVAL_MS = 30_000L
  /** Between stopping and starting again in a restart, so the old scan is gone first. */
  private const val RESTART_GAP_MS = 1_500L
  /** After Bluetooth or Location comes back on, give the system a moment before scanning again. */
  private const val SETTLE_AFTER_SWITCH_MS = 2_000L
  /** Wake-up check that brings detection back if Android stopped the app (inexact: Android may batch it). */
  private const val WATCHDOG_INTERVAL_MS = 15 * 60_000L
  private const val MIN_ATTEMPT_INTERVAL_MS = 10_000L
  private const val MAX_REJECTIONS_PER_VISIT = 2
  private const val MANUAL_TIMEOUT_MS = 15_000L
  private const val MOCK_DELAY_MS = 150L
  /** A check-in that could not be sent (no network) is kept and retried this long; the server accepts it for 10 min. */
  private const val PENDING_MAX_AGE_MS = 9 * 60_000L
  private const val MAX_PENDING = 5
  /** Wait before each retry: 15 s, 30 s, then every minute. */
  private val RETRY_DELAYS_MS = longArrayOf(15_000L, 30_000L, 60_000L)
  /** A gap this long in hearing a room (at the required signal) starts the wait before checking in again. */
  private const val DWELL_BREAK_MS = 15_000L
  /** Not heard at the required signal for this long while still near other beacons: left that room. */
  private const val ROOM_EXIT_MS = 60_000L
  /**
   * Signal strength jumps by 10 dB or more from one reading to the next. Every decision (in range, the wait before
   * checking in, leaving, the signal sent to the server) uses each room's median over this window instead of a single
   * reading, so one strong reading in the corridor never checks a student in.
   */
  private const val RSSI_WINDOW_MS = 10_000L
  /** ...and only once the window holds this many readings (one scan cycle gives about one a second). */
  private const val RSSI_MIN_SAMPLES = 3
  /** Leaving is reported only for a room with an accepted check-in this recent. */
  private const val EXIT_MAX_AGE_MS = 12 * 3600_000L
  private val EXIT_RETRY_DELAYS_MS = longArrayOf(15_000L, 30_000L, 60_000L)

  private lateinit var appContext: Context
  private lateinit var store: BeaconStore
  internal lateinit var log: EventLog
    private set

  private val main = Handler(Looper.getMainLooper())
  private val io: ExecutorService = Executors.newSingleThreadExecutor()

  /** Set by ImsBeaconModule while the JS runtime is alive. */
  @Volatile var emitter: ((String, Map<String, Any?>) -> Unit)? = null

  private var config = BeaconConfig.EMPTY
  private var beaconManager: BeaconManager? = null
  private var region: Region? = null
  private var monitoring = false
  private var foregroundServiceEnabled = false
  private var rangingForManual = false
  private var regionState = "unknown"
  private var lastBeacon: JSONObject? = null
  private var lastCheckin: JSONObject? = null
  private var lastRangeLogKey: String? = null
  private var inFlight = false
  private var lastAttemptAt = 0L
  private var attemptsThisVisit = 0
  private val rejectedThisVisit = mutableMapOf<Int, MutableSet<Int>>()
  private var acceptedAt = mutableMapOf<Int, Long>()
  private var lockedUntil = 0L
  private var manualPending = false
  private var systemReceiverRegistered = false
  /** An Activity of this app is on screen. Android 12+ lets the foreground service start then. */
  private var appVisible = false
  /** elapsedRealtime when monitoring last started: no restart within MIN_RESTART_INTERVAL_MS of it. */
  private var scannerStartedAt = 0L
  private var restartReason: String? = null
  private val restartRunnable = Runnable { finishRestart() }
  private var deferredRestartReason: String? = null
  private val deferredRestartRunnable = Runnable { deferredRestartReason?.let { deferredRestartReason = null; restartScanning(it, deferIfTooSoon = true) } }
  private var locationWasOn: Boolean? = null
  /** room → when it was first heard at the required signal in this visit (the wait before checking in counts from here). */
  private val strongSince = mutableMapOf<Int, Long>()
  /** room → when it was last heard at the required signal. */
  private val lastStrongAt = mutableMapOf<Int, Long>()
  /** Rooms whose leaving was already reported in this visit. */
  private val exitReported = mutableSetOf<Int>()
  /** Rooms for which "waiting before checking in" was already logged in this visit. */
  private val dwellLogged = mutableSetOf<Int>()
  /** room → recent readings (time, RSSI), oldest first, at most RSSI_WINDOW_MS old. */
  private val rssiWindows = mutableMapOf<Int, ArrayDeque<Pair<Long, Int>>>()
  /** Unsent check-ins: { body, room, code, rssi, trigger, heardAt, attempts }, oldest first (BeaconStore). */
  private var pending = mutableListOf<JSONObject>()
  private val retryRunnable = Runnable { retryPending() }

  val isInitialized: Boolean get() = ::appContext.isInitialized

  fun init(context: Context) {
    if (isInitialized) return
    appContext = context.applicationContext
    store = BeaconStore(appContext)
    log = EventLog(appContext)
    config = store.loadConfig()
    acceptedAt = store.loadAcceptedAt()
    lockedUntil = store.lockedUntilMs
    lastBeacon = store.lastBeacon
    lastCheckin = store.lastCheckin
    pending = store.loadPending()
    scheduleRetry()
  }

  // ── Lifecycle hooks (ImsBeaconPackage) ─────────────────────────────────────────────────────

  /** Application.onCreate: e.g. after a reboot. Only resumes when background location is granted. */
  fun bootstrap(context: Context) {
    init(context)
    if (store.enabled && config.isComplete && missingPermissions().isEmpty() && hasBackgroundLocation()) {
      scheduleWatchdog() // also when Android refuses the start below: the wake-up check tries again later
      tryStartScanning("app process started")
    }
  }

  /**
   * Activity.onResume: the app is in the foreground, so the foreground service may start.
   * Detection that stopped hearing anything is restarted here, the same as "Stop detection" then "Start detection":
   * a phone in the room is "inside" within seconds, so anything else may be a scan that Android dropped.
   */
  fun onAppForeground(context: Context) {
    init(context)
    appVisible = true
    if (store.enabled && config.isComplete && missingPermissions().isEmpty()) {
      val bm = beaconManager
      when {
        !monitoring -> tryStartScanning("app opened")
        bm != null && bm.foregroundServiceStartFailed() -> retryForegroundService("app opened")
        regionState != "inside" -> restartScanning("app opened")
      }
    }
    emitStatus()
  }

  /** Activity.onPause: from now on Android may refuse to start the foreground service, unless battery optimisation is off. */
  fun onAppBackground() {
    appVisible = false
  }

  /**
   * The 15-minute wake-up check (WatchdogReceiver). If Android stopped the app, the alarm starts it again and
   * bootstrap() has already run; this also covers a foreground service that Android refused to start earlier.
   */
  fun watchdog(context: Context) {
    init(context)
    if (!store.enabled || !config.isComplete || missingPermissions().isNotEmpty() || !hasBackgroundLocation()) return
    val bm = beaconManager
    when {
      !monitoring -> tryStartScanning("wake-up check")
      bm != null && bm.foregroundServiceStartFailed() && canStartForegroundService() -> retryForegroundService("wake-up check")
    }
  }

  /** Android settings → this app's "battery optimisation" question. Off = the app may keep running when closed. */
  fun requestIgnoreBatteryOptimizations() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isIgnoringBatteryOptimizations()) return
    val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${appContext.packageName}"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      appContext.startActivity(ask)
    } catch (_: Exception) {
      // Some phones hide the direct question: open the list of apps instead.
      appContext.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }

  // ── Module API ─────────────────────────────────────────────────────────────────────────────

  fun configure(newConfig: BeaconConfig) {
    if (newConfig.uuid.isNotEmpty() && !BeaconConfig.isValidUuid(newConfig.uuid)) {
      throw BeaconException("Invalid beacon UUID: ${newConfig.uuid}")
    }
    val previous = config
    config = newConfig
    store.saveConfig(newConfig)
    switchStudentIfNeeded(newConfig.userId)
    if (previous != newConfig) {
      // Never log header values: they hold the auth token.
      append(
        "SYSTEM", "Configuration updated",
        JSONObject()
          .put("uuid", newConfig.uuid)
          .put("server", if (newConfig.isMock) "mock" else newConfig.apiBaseUrl)
          .put("user", newConfig.userId)
          .put("cooldownSeconds", newConfig.cooldownSeconds)
          .put("minRssi", newConfig.minRssi)
          .put("policy", newConfig.policy?.toJson() ?: JSONObject.NULL),
      )
    }
    if (monitoring && !previous.uuid.equals(newConfig.uuid, ignoreCase = true)) {
      stopScanning()
      tryStartScanning("UUID changed")
    }
    emitStatus()
  }

  fun start() {
    store.enabled = true
    if (!config.isComplete) throw BeaconException("Configure the module before calling start()")
    val missing = missingPermissions()
    if (missing.isNotEmpty()) {
      append("ERROR", "Cannot start: missing ${missing.joinToString()}")
      emitStatus()
      throw BeaconException("Missing permissions: ${missing.joinToString()}")
    }
    startScanning("start() called")
  }

  fun stop() {
    store.enabled = false
    main.removeCallbacks(restartRunnable)
    main.removeCallbacks(deferredRestartRunnable)
    restartReason = null
    deferredRestartReason = null
    cancelWatchdog()
    stopScanning()
    append("SYSTEM", "Detection stopped")
    emitStatus()
  }

  fun checkInNow() {
    if (!config.isComplete) throw BeaconException("Not configured")
    if (missingPermissions().isNotEmpty()) throw BeaconException("Missing permissions")
    val bm = ensureManager()
    val r = region ?: buildRegion().also { region = it }
    manualPending = true
    if (regionState != "inside") {
      rangingForManual = true
      bm.startRangingBeacons(r)
    }
    append("SYSTEM", "Manual check-in requested")
    main.postDelayed({
      if (manualPending) {
        manualPending = false
        append("CHECKIN", "Manual check-in: no beacon heard within ${MANUAL_TIMEOUT_MS / 1000} s")
        stopManualRanging()
      }
    }, MANUAL_TIMEOUT_MS)
  }

  fun status(): Map<String, Any?> = mapOf(
    "platform" to "android",
    "configured" to config.isComplete,
    "enabled" to store.enabled,
    "monitoring" to monitoring,
    "regionState" to regionState,
    "bluetooth" to bluetoothState(),
    "location" to locationAuth(),
    "preciseLocation" to granted(Manifest.permission.ACCESS_FINE_LOCATION),
    "scanPermission" to scanPermission(),
    "lastBeacon" to lastBeacon?.toMap(),
    "lastCheckin" to lastCheckin?.toMap(),
    "lockedUntil" to (if (lockedUntil > System.currentTimeMillis()) Time.iso(lockedUntil) else null),
    "pendingCheckins" to pending.size,
    "locationServices" to isLocationOn(),
    "batteryUnrestricted" to isIgnoringBatteryOptimizations(),
  )

  /** The Location switch in quick settings. Off: Android gives the app no beacon at all (it derives location). */
  fun isLocationOn(): Boolean {
    val lm = appContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return true
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      lm.isLocationEnabled
    } else {
      @Suppress("DEPRECATION")
      Settings.Secure.getInt(appContext.contentResolver, Settings.Secure.LOCATION_MODE, Settings.Secure.LOCATION_MODE_OFF) !=
        Settings.Secure.LOCATION_MODE_OFF
    }
  }

  /** True when the user turned battery optimisation off for this app (Android 6+; older phones have none). */
  fun isIgnoringBatteryOptimizations(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
    val pm = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
    return pm.isIgnoringBatteryOptimizations(appContext.packageName)
  }

  fun bluetoothState(): String {
    val adapter = (appContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
      ?: return "unsupported"
    return try {
      if (adapter.isEnabled) "on" else "off"
    } catch (_: SecurityException) {
      "unauthorized"
    }
  }

  // ── Scanning ───────────────────────────────────────────────────────────────────────────────

  private fun buildRegion() = Region(REGION_ID, Identifier.parse(config.uuid), null, null)

  private fun ensureManager(): BeaconManager {
    beaconManager?.let { return it }
    val bm = BeaconManager.getInstanceForApplication(appContext)
    BeaconManager.setDebug(false)
    bm.beaconParsers.clear()
    bm.beaconParsers.add(BeaconParser().setBeaconLayout(IBEACON_LAYOUT))
    // "Outside" only after a minute without hearing any campus beacon, like leaving one room (ROOM_EXIT_MS). AltBeacon's
    // default is 10 s: near the room's signal limit a phone misses the beacon that long while sitting still, and each
    // miss told the server the student had left until the next check-in, up to 5 minutes later.
    BeaconManager.setRegionExitPeriod(ROOM_EXIT_MS)
    // Scanning never pauses between cycles (between-scan period 0), so AltBeacon starts the Android scan once and keeps
    // it. If Android drops that scan (Bluetooth off and on, a Bluetooth restart, long-scan limits), AltBeacon does not
    // notice and the phone hears nothing until monitoring is restarted. With this, AltBeacon replaces the scan at least
    // every 10 minutes, app open or not. Read once when its service starts, so it must be set before startMonitoring.
    runCatching { bm.adjustSettings(BeaconSettings(longScanForcingEnabled = true)) }
      .onFailure { append("ERROR", "Could not turn on the scan refresh: ${it.message}") }
    try {
      // Without a foreground service Android 8+ scans in the background only about every 15 minutes.
      createChannels()
      bm.enableForegroundServiceScanning(serviceNotification(), SERVICE_NOTIFICATION_ID)
      bm.setEnableScheduledScanJobs(false)
      bm.setBackgroundBetweenScanPeriod(0L)
      bm.setBackgroundScanPeriod(1100L)
      foregroundServiceEnabled = true
    } catch (e: IllegalStateException) {
      append("ERROR", "Foreground service scanning not enabled: ${e.message}")
    }
    bm.removeAllMonitorNotifiers()
    bm.removeAllRangeNotifiers()
    bm.addMonitorNotifier(this)
    bm.addRangeNotifier(this)
    beaconManager = bm
    return bm
  }

  private fun startScanning(reason: String) {
    val bm = ensureManager()
    if (monitoring) return
    val r = buildRegion()
    region = r
    bm.startMonitoring(r)
    monitoring = true
    scannerStartedAt = SystemClock.elapsedRealtime()
    main.removeCallbacks(deferredRestartRunnable) // this fresh scan is what a waiting restart was for
    deferredRestartReason = null
    registerSystemReceiver()
    scheduleWatchdog()
    append(
      "SYSTEM", "Monitoring started ($reason)",
      JSONObject()
        .put("uuid", config.uuid)
        .put("foregroundService", foregroundServiceEnabled)
        .put("serviceRefused", bm.foregroundServiceStartFailed())
        .put("batteryUnrestricted", isIgnoringBatteryOptimizations())
        .put("locationOn", isLocationOn()),
    )
    emitStatus()
  }

  /**
   * Stop and start monitoring again, so AltBeacon begins a brand-new Bluetooth scan: what "Stop detection" then
   * "Start detection" did by hand. Stopping the only region also stops AltBeacon's foreground service, and Android 12+
   * only lets it start again while the app is on screen or battery optimisation is off. Otherwise this waits: the scan
   * refresh (ensureManager) replaces the scan within 10 minutes anyway.
   * deferIfTooSoon: a switch that went off and on again needs a fresh scan even if one started moments ago, so wait
   * out the limit instead of dropping the restart.
   */
  private fun restartScanning(reason: String, deferIfTooSoon: Boolean = false) {
    if (!store.enabled || !config.isComplete || missingPermissions().isNotEmpty()) return
    if (!monitoring) {
      if (restartReason == null) tryStartScanning(reason)
      return
    }
    val sinceStart = SystemClock.elapsedRealtime() - scannerStartedAt
    if (sinceStart < MIN_RESTART_INTERVAL_MS) {
      if (deferIfTooSoon) {
        deferredRestartReason = reason
        main.removeCallbacks(deferredRestartRunnable)
        main.postDelayed(deferredRestartRunnable, MIN_RESTART_INTERVAL_MS - sinceStart)
      }
      return
    }
    if (!canStartForegroundService()) {
      append("SYSTEM", "Scanner not restarted ($reason): Android allows it only while the app is open or battery optimisation is off. The scan refreshes itself within 10 minutes.")
      return
    }
    append("SYSTEM", "Restarting the scanner ($reason)")
    stopScanning()
    restartReason = reason
    main.removeCallbacks(restartRunnable)
    main.postDelayed(restartRunnable, RESTART_GAP_MS)
  }

  private fun finishRestart() {
    val reason = restartReason ?: return
    restartReason = null
    if (store.enabled && config.isComplete && missingPermissions().isEmpty() && !monitoring) tryStartScanning(reason)
  }

  /** AltBeacon swallows Android's refusal to start its service and falls back to occasional scans: ask again. */
  private fun retryForegroundService(reason: String) {
    append("SYSTEM", "The scanning service had been refused by Android; starting it again ($reason)")
    runCatching { beaconManager?.retryForegroundServiceScanning() }
      .onFailure { append("ERROR", "Could not start the scanning service ($reason): ${it.javaClass.simpleName}: ${it.message}") }
  }

  private fun canStartForegroundService(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S || appVisible || isIgnoringBatteryOptimizations()

  private fun watchdogIntent(): PendingIntent = PendingIntent.getBroadcast(
    appContext, WATCHDOG_REQUEST_CODE, Intent(appContext, WatchdogReceiver::class.java),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )

  /** Not a wake-up alarm: it fires when the phone is awake anyway, so it costs no battery. Replaces any earlier one. */
  private fun scheduleWatchdog() {
    val am = appContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    runCatching {
      am.setInexactRepeating(
        AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + WATCHDOG_INTERVAL_MS, WATCHDOG_INTERVAL_MS, watchdogIntent(),
      )
    }.onFailure { append("ERROR", "Could not schedule the wake-up check: ${it.message}") }
  }

  private fun cancelWatchdog() {
    val am = appContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    runCatching { am.cancel(watchdogIntent()) }
  }

  /** Android 12+ refuses to start a foreground service from the background; log instead of crashing. */
  private fun tryStartScanning(reason: String) {
    try {
      startScanning(reason)
    } catch (e: Exception) {
      monitoring = false
      append("ERROR", "Could not start monitoring ($reason): ${e.javaClass.simpleName}: ${e.message}")
    }
  }

  private fun stopScanning() {
    val bm = beaconManager
    val r = region
    if (bm != null && r != null) {
      runCatching { bm.stopRangingBeacons(r) }
      runCatching { bm.stopMonitoring(r) }
    }
    monitoring = false
    rangingForManual = false
    regionState = "unknown"
    resetVisit()
    unregisterSystemReceiver()
  }

  private fun stopManualRanging() {
    if (!rangingForManual) return
    rangingForManual = false
    if (regionState != "inside") {
      val bm = beaconManager
      val r = region
      if (bm != null && r != null) runCatching { bm.stopRangingBeacons(r) }
    }
  }

  private fun resetVisit() {
    attemptsThisVisit = 0
    rejectedThisVisit.clear()
    lastRangeLogKey = null
    strongSince.clear()
    lastStrongAt.clear()
    exitReported.clear()
    dwellLogged.clear()
    rssiWindows.clear()
  }

  /**
   * Adds this cycle's reading for a room (null: not heard this cycle), drops readings older than the window, and returns
   * the median of what is left: the weaker middle one for an even count. Null while the window has too few readings.
   */
  private fun medianRssi(room: Int, now: Long, rssi: Int?): Int? {
    val window = rssiWindows.getOrPut(room) { ArrayDeque() }
    if (rssi != null) window.addLast(now to rssi)
    while (window.isNotEmpty() && now - window.first().first > RSSI_WINDOW_MS) window.removeFirst()
    if (window.isEmpty()) rssiWindows.remove(room)
    if (window.size < RSSI_MIN_SAMPLES) return null
    val sorted = window.map { it.second }.sorted()
    return sorted[(sorted.size - 1) / 2]
  }

  // ── Rules from the server ──────────────────────────────────────────────────────────────────

  /** Check in again this often while in the room: the server's interval, else the configured cooldown. */
  private fun heartbeatSeconds(): Int = config.policy?.heartbeatSeconds?.takeIf { it > 0 } ?: config.cooldownSeconds

  /** Weakest reading that counts for a room: the room's limit from the server, never looser than the app setting. */
  private fun minRssiFor(room: Int): Int = maxOf(config.minRssi, config.policy?.roomMinRssi?.get(room) ?: -127)

  private fun dwellMs(): Long = (config.policy?.dwellSeconds ?: 0) * 1000L

  /** The server counts a student as gone after this long without a check-in (same rule as server/src/lib/presence.ts). */
  private fun stayGapMs(): Long = (config.policy?.stayGapSeconds?.takeIf { it > 0 } ?: (2 * heartbeatSeconds() + 60)) * 1000L

  /** A reply carried the server's rules (every reply does): keep them, so weaker readings are not even sent. */
  private fun applyServerPolicy(json: JSONObject) {
    val merged = DetectionPolicy.mergeServer(config.policy, json)
    if (merged == config.policy) return
    config = config.copy(policy = merged)
    store.saveConfig(config)
    append("SYSTEM", "Rules from the server updated", merged.toJson())
  }

  // ── AltBeacon callbacks ────────────────────────────────────────────────────────────────────

  override fun didEnterRegion(region: Region) {
    append("ENTER", "Entered beacon region")
  }

  override fun didExitRegion(region: Region) {
    append("EXIT", "Left beacon region")
  }

  override fun didDetermineStateForRegion(state: Int, region: Region) {
    val newState = if (state == MonitorNotifier.INSIDE) "inside" else "outside"
    if (newState == regionState) return
    if (regionState == "inside" && newState == "outside") {
      // No beacon heard any more: tell the server which rooms were left and when they were last heard.
      lastStrongAt.forEach { (room, at) -> if (room !in exitReported) reportExit(room, at) }
    }
    regionState = newState
    append("STATE", "Region state: $newState")
    resetVisit()
    val bm = beaconManager
    if (bm != null) {
      if (newState == "inside") {
        bm.startRangingBeacons(region)
      } else if (!rangingForManual) {
        bm.stopRangingBeacons(region)
      }
    }
    emitStatus()
  }

  override fun didRangeBeaconsInRegion(beacons: Collection<Beacon>, region: Region) {
    val now = System.currentTimeMillis()
    // This cycle's reading per room (the strongest, if a room was heard more than once).
    val heard = beacons
      .filter { it.rssi != 0 && it.id1.toString().equals(config.uuid, ignoreCase = true) }
      .groupBy { it.id2.toInt() }
      .mapValues { (_, list) -> list.maxByOrNull { it.rssi }!! }
    // Each room's median over the last 10 seconds (see RSSI_WINDOW_MS); rooms not heard this cycle age out.
    val median = mutableMapOf<Int, Int>()
    for (room in rssiWindows.keys + heard.keys) {
      medianRssi(room, now, heard[room]?.rssi)?.let { median[room] = it }
    }
    // Only rooms whose median reaches the room's required signal count: the corridor and the next room are ignored.
    val strong = median.filter { (room, rssi) -> rssi >= minRssiFor(room) }
    for (room in strong.keys) {
      if (now - (lastStrongAt[room] ?: 0L) > DWELL_BREAK_MS) {
        strongSince[room] = now
        dwellLogged.remove(room)
      }
      lastStrongAt[room] = now
      exitReported.remove(room)
    }
    // Still near the campus beacons but no longer hearing a room well enough: left that room.
    lastStrongAt.forEach { (room, at) ->
      if (now - at > ROOM_EXIT_MS && exitReported.add(room)) reportExit(room, at)
    }
    // The room to show and maybe check in to: the best one that counts, else the best one heard (shown, not used),
    // so a person can read the signal both inside and outside the room.
    val best = strong.keys.filter { it in heard }.maxByOrNull { strong.getValue(it) }
    val room = best ?: heard.keys.maxByOrNull { median[it] ?: heard.getValue(it).rssi } ?: return
    val beacon = heard.getValue(room)
    val code = beacon.id3.toInt()
    val rssi = median[room] ?: beacon.rssi
    val samples = rssiWindows[room]?.size ?: 0
    val counts = best != null
    val limit = minRssiFor(room)
    val reading = JSONObject().put("room", room).put("code", code).put("rssi", rssi).put("latestRssi", beacon.rssi)
      .put("samples", samples).put("minRssi", limit).put("inRange", counts).put("seenAt", Time.iso())
    emit("onBeacon", reading.toMap())
    val key = "$room:$code:$counts"
    if (key != lastRangeLogKey) {
      lastRangeLogKey = key
      val text = when {
        counts -> "Room $room · code $code · RSSI $rssi (median of $samples)"
        median[room] == null -> "Room $room heard · RSSI ${beacon.rssi} (measuring: $samples of $RSSI_MIN_SAMPLES readings)"
        else -> "Room $room heard · RSSI $rssi (median of $samples), room needs $limit: not counted"
      }
      append("RANGE", text, JSONObject().put("room", room).put("code", code).put("rssi", rssi).put("latestRssi", beacon.rssi)
        .put("samples", samples).put("minRssi", limit).put("inRange", counts).put("visible", beacons.size))
    }
    if (!counts) return
    lastBeacon = reading
    store.lastBeacon = reading
    val trigger = when {
      manualPending -> "manual"
      attemptsThisVisit == 0 -> "enter"
      else -> "ranging"
    }
    considerCheckin(room, code, rssi, trigger)
  }

  // ── Check-in ───────────────────────────────────────────────────────────────────────────────

  private fun considerCheckin(room: Int, code: Int, rssi: Int, trigger: String) {
    if (!config.isComplete || inFlight) return
    val now = System.currentTimeMillis()
    val manual = trigger == "manual"
    if (lockedUntil > now) {
      if (manual) {
        manualPending = false
        append("CHECKIN", "Skipped: locked by the server until ${Time.iso(lockedUntil)}")
        stopManualRanging()
      }
      return
    }
    if (!manual) {
      if (now - lastAttemptAt < MIN_ATTEMPT_INTERVAL_MS) return
      val accepted = acceptedAt[room]
      if (accepted != null && now - accepted < heartbeatSeconds() * 1000L) return
      val rejected = rejectedThisVisit[room]
      if (rejected != null && (rejected.size >= MAX_REJECTIONS_PER_VISIT || code in rejected)) return
      // Arriving (not already in the room): hear the beacon for a while first, so walking past the door is not enough.
      val continuing = accepted != null && now - accepted < stayGapMs()
      val wait = dwellMs()
      if (!continuing && wait > 0 && now - (strongSince[room] ?: now) < wait) {
        if (dwellLogged.add(room)) append("RANGE", "Room $room heard: checking in after ${wait / 1000} s in range (walking past does not count)")
        return
      }
    }
    manualPending = false
    inFlight = true
    lastAttemptAt = now
    attemptsThisVisit++

    if (config.isMock) {
      main.postDelayed({ finishCheckin(CheckinClient.mockResult(room, code, rssi, trigger)) }, MOCK_DELAY_MS)
      return
    }
    val body = JSONObject()
      .put("user", config.userId)
      .put("room", room)
      .put("code", code)
      .put("rssi", rssi)
      .put("observed_at", Time.iso(now))
      .put("trigger", trigger)
      .put("platform", "android")
      .put("os_version", Build.VERSION.RELEASE)
      .put("device_model", "${Build.MANUFACTURER} ${Build.MODEL}")
      .put("app_version", appVersion())
      .put("heartbeat_s", heartbeatSeconds()) // this phone checks in again this often while in the room
    send(body, room, code, rssi, trigger, retryOf = null)
  }

  /** POST on the background thread; the reply is handled on main. `retryOf`: the unsent check-in this sends again. */
  private fun send(body: JSONObject, room: Int, code: Int, rssi: Int, trigger: String, retryOf: JSONObject?) {
    val url = config.apiBaseUrl.trimEnd('/') + "/checkins"
    val headers = config.headers
    val student = config.userId
    val started = SystemClock.elapsedRealtime()
    io.execute {
      val response = CheckinClient.post(url, headers, body)
      val latency = SystemClock.elapsedRealtime() - started
      main.post { finishCheckin(CheckinClient.interpret(response, room, code, rssi, trigger, latency), body, retryOf, student) }
    }
  }

  private fun finishCheckin(result: JSONObject, body: JSONObject? = null, retryOf: JSONObject? = null, student: String? = null) {
    inFlight = false
    val policy = result.optJSONObject("policy")
    result.remove("policy")
    val room = result.getInt("room")
    val code = result.getInt("code")
    val accepted = result.getBoolean("accepted")
    val reason = result.getString("reason")
    if (student != null && student != config.userId) {
      // Another student signed in while this was on its way: it is not theirs.
      append("CHECKIN", "Reply for the previous student ignored · $reason · room $room", result)
      scheduleRetry()
      return
    }
    if (policy != null) applyServerPolicy(policy)
    val transient = isTransient(reason)
    if (retryOf != null) {
      result.put("delayed", true)
      if (accepted || !transient) {
        pending.remove(retryOf)
      } else {
        retryOf.put("attempts", retryOf.optInt("attempts") + 1)
      }
      store.savePending(pending)
    } else if (!accepted && transient && body != null && !config.isMock) {
      keepForLater(body, room, code, result.optInt("rssi"), result.optString("trigger"))
    }
    if (accepted) {
      acceptedAt[room] = System.currentTimeMillis()
      store.saveAcceptedAt(acceptedAt)
      if (pending.removeAll { it.optInt("room") == room }) store.savePending(pending) // this room is done
    } else if (reason == "invalid_code") {
      rejectedThisVisit.getOrPut(room) { mutableSetOf() }.add(code)
    }
    if (reason == "locked") {
      lockedUntil = Time.parseIso(result.optString("lockedUntil")) ?: (System.currentTimeMillis() + 30 * 60_000L)
      store.lockedUntilMs = lockedUntil
    }
    if ((reason == "locked" || reason == "unauthorized") && pending.isNotEmpty()) {
      pending.clear() // cannot be delivered for this sign-in
      store.savePending(pending)
    }
    val waiting = if (accepted) null else pending.firstOrNull { it.optInt("room") == room }
    result.put("queued", waiting != null)
    result.put("retryUntil", waiting?.let { Time.iso(it.optLong("heardAt") + PENDING_MAX_AGE_MS) } ?: JSONObject.NULL)
    lastCheckin = result
    store.lastCheckin = result
    val message = when {
      accepted && retryOf != null -> "Accepted (sent late) · room $room"
      accepted -> "Accepted · room $room"
      waiting != null -> "Not sent · $reason · room $room · kept, retrying until ${result.optString("retryUntil")}"
      retryOf != null -> "Late check-in not accepted · $reason · room $room"
      else -> "Not accepted · $reason · room $room"
    }
    append("CHECKIN", message, result)
    emit("onCheckin", result.toMap())
    if (reason == "unauthorized") {
      postAlert("Sign in again", "Your attendance session has expired. Open the app to sign in.")
    }
    stopManualRanging()
    scheduleRetry()
    emitStatus()
  }

  // ── Leaving the room ───────────────────────────────────────────────────────────────────────

  /**
   * Tell the server the student left `room`, last heard at `lastHeardMs`, so the dashboard shows it at once. If this
   * never arrives (no network, phone off), the server notices anyway when the repeated check-ins stop.
   */
  private fun reportExit(room: Int, lastHeardMs: Long) {
    val accepted = acceptedAt[room] ?: return
    if (System.currentTimeMillis() - accepted > EXIT_MAX_AGE_MS || !config.isComplete) return
    if (config.isMock) {
      append("EXIT", "Left room $room (mock mode: nothing sent)")
      return
    }
    val body = JSONObject().put("room", room).put("observed_at", Time.iso(lastHeardMs))
    sendExit(body, room, attempt = 0)
  }

  private fun sendExit(body: JSONObject, room: Int, attempt: Int) {
    val url = config.apiBaseUrl.trimEnd('/') + "/exits"
    val headers = config.headers
    val student = config.userId
    io.execute {
      val response = CheckinClient.post(url, headers, body)
      main.post {
        if (student != config.userId) return@post
        when {
          response.httpStatus in 200..299 ->
            append("EXIT", "Left room $room: told the server (last heard ${body.optString("observed_at")})")
          (response.error != null || response.httpStatus >= 500) && attempt < EXIT_RETRY_DELAYS_MS.size ->
            main.postDelayed({ sendExit(body, room, attempt + 1) }, EXIT_RETRY_DELAYS_MS[attempt])
          else -> append(
            "ERROR",
            "Could not tell the server you left room $room (${response.error ?: "HTTP ${response.httpStatus}"}). " +
              "It notices within ${stayGapMs() / 60_000} minutes anyway.",
          )
        }
      }
    }
  }

  // ── Unsent check-ins (no network when the beacon was heard) ─────────────────────────────

  /** No reply, or the server or the network in between failed: worth sending again. A real answer is not. */
  private fun isTransient(reason: String): Boolean {
    if (reason == "network_error" || reason == "bad_response") return true
    val status = reason.removePrefix("http_").takeIf { reason.startsWith("http_") }?.toIntOrNull() ?: return false
    return status >= 500 || status == 408
  }

  /** Keeps the first unsent check-in per room (its time is the arrival), at most MAX_PENDING in all. */
  private fun keepForLater(body: JSONObject, room: Int, code: Int, rssi: Int, trigger: String) {
    if (pending.any { it.optInt("room") == room }) return
    if (pending.size >= MAX_PENDING) pending.removeAt(0)
    val heardAt = Time.parseIso(body.optString("observed_at")) ?: System.currentTimeMillis()
    pending.add(
      JSONObject()
        .put("body", JSONObject(body.toString()))
        .put("room", room).put("code", code).put("rssi", rssi).put("trigger", trigger)
        .put("heardAt", heardAt).put("attempts", 0),
    )
    store.savePending(pending)
  }

  private fun scheduleRetry() {
    main.removeCallbacks(retryRunnable)
    val first = pending.firstOrNull() ?: return
    main.postDelayed(retryRunnable, RETRY_DELAYS_MS[minOf(first.optInt("attempts"), RETRY_DELAYS_MS.size - 1)])
  }

  private fun retryPending() {
    val now = System.currentTimeMillis()
    val expired = pending.filter { now - it.optLong("heardAt") > PENDING_MAX_AGE_MS }
    if (expired.isNotEmpty()) {
      pending.removeAll(expired)
      store.savePending(pending)
      expired.forEach {
        append("CHECKIN", "Gave up: room ${it.optInt("room")}, heard at ${Time.iso(it.optLong("heardAt"))}, could not be sent within 9 minutes (no connection)")
      }
      emitStatus()
    }
    val item = pending.firstOrNull() ?: return
    if (!config.isComplete || config.isMock) {
      scheduleRetry() // signed out for now: try again later (it expires by itself)
      return
    }
    if (inFlight) {
      main.postDelayed(retryRunnable, 2_000L)
      return
    }
    val room = item.optInt("room")
    val acceptedHere = acceptedAt[room]
    if (acceptedHere != null && acceptedHere >= item.optLong("heardAt")) {
      pending.remove(item) // a fresh check-in for this room got through meanwhile
      store.savePending(pending)
      scheduleRetry()
      return
    }
    inFlight = true
    val body = JSONObject(item.getJSONObject("body").toString()).put("delayed", true)
    append("CHECKIN", "Sending a kept check-in again · room $room · attempt ${item.optInt("attempts") + 2}")
    send(body, room, item.optInt("code"), item.optInt("rssi"), item.optString("trigger", "enter"), retryOf = item)
  }

  /** The cooldown, lock and unsent check-ins belong to one student. Another student signing in on this phone starts fresh. */
  private fun switchStudentIfNeeded(userId: String) {
    if (userId.isBlank()) return // signed out: keep them for when the same student signs in again
    val owner = store.cooldownUser
    if (owner == null) {
      store.cooldownUser = userId // first start of this version: they belong to whoever is signed in
      return
    }
    if (owner.equals(userId, ignoreCase = true)) return
    store.cooldownUser = userId
    val dropped = pending.size
    acceptedAt.clear()
    store.saveAcceptedAt(acceptedAt)
    lockedUntil = 0L
    store.lockedUntilMs = 0L
    pending.clear()
    store.savePending(pending)
    main.removeCallbacks(retryRunnable)
    resetVisit()
    lastCheckin = null
    store.lastCheckin = null
    append(
      "SYSTEM",
      "Another student signed in ($userId): the wait after the previous student's check-in no longer applies" +
        if (dropped > 0) "; $dropped unsent check-in(s) of the previous student dropped" else "",
    )
  }

  // ── Permissions ────────────────────────────────────────────────────────────────────────────

  private fun granted(permission: String) =
    appContext.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private fun hasBackgroundLocation() =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)

  private fun scanPermission(): String = when {
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S -> "notApplicable"
    granted(Manifest.permission.BLUETOOTH_SCAN) -> "granted"
    else -> "denied"
  }

  /** Android cannot tell "never asked" from "denied"; the JS permission screen adds that detail. */
  private fun locationAuth(): String {
    val any = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)
    return when {
      !any -> "denied"
      hasBackgroundLocation() -> "always"
      else -> "whenInUse"
    }
  }

  private fun missingPermissions(): List<String> = buildList {
    if (!granted(Manifest.permission.ACCESS_FINE_LOCATION)) add("ACCESS_FINE_LOCATION")
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !granted(Manifest.permission.BLUETOOTH_SCAN)) {
      add("BLUETOOTH_SCAN")
    }
  }

  // ── Bluetooth and Location on/off ──────────────────────────────────────────────────────────

  /**
   * Turning Bluetooth off ends every Bluetooth scan on the phone, and Android does not restart them when it comes back
   * on: the app must. Location off hides all beacons from this app. Both are common at night or to save battery.
   */
  private val systemReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      when (intent.action) {
        BluetoothAdapter.ACTION_STATE_CHANGED -> when (intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)) {
          BluetoothAdapter.STATE_OFF -> {
            append("SYSTEM", "Bluetooth turned off")
            postAlert(ALERT_NOTIFICATION_ID, "Bluetooth is off", "Attendance cannot be detected until Bluetooth is turned on.")
          }
          BluetoothAdapter.STATE_ON -> {
            append("SYSTEM", "Bluetooth turned on")
            notificationManager()?.cancel(ALERT_NOTIFICATION_ID)
            main.postDelayed({ restartScanning("Bluetooth turned on", deferIfTooSoon = true) }, SETTLE_AFTER_SWITCH_MS)
          }
        }
        LocationManager.PROVIDERS_CHANGED_ACTION -> {
          val on = isLocationOn()
          if (on == locationWasOn) return // fires once per provider; only the switch itself matters
          locationWasOn = on
          if (on) {
            append("SYSTEM", "Location turned on")
            notificationManager()?.cancel(LOCATION_ALERT_NOTIFICATION_ID)
            main.postDelayed({ restartScanning("Location turned on", deferIfTooSoon = true) }, SETTLE_AFTER_SWITCH_MS)
          } else {
            append("SYSTEM", "Location turned off")
            postAlert(LOCATION_ALERT_NOTIFICATION_ID, "Location is off", "Attendance cannot be detected until Location is turned on.")
          }
        }
      }
      emitStatus()
    }
  }

  private fun registerSystemReceiver() {
    if (systemReceiverRegistered) return
    locationWasOn = isLocationOn()
    val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED).apply { addAction(LocationManager.PROVIDERS_CHANGED_ACTION) }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      appContext.registerReceiver(systemReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      appContext.registerReceiver(systemReceiver, filter)
    }
    systemReceiverRegistered = true
  }

  private fun unregisterSystemReceiver() {
    if (!systemReceiverRegistered) return
    runCatching { appContext.unregisterReceiver(systemReceiver) }
    systemReceiverRegistered = false
  }

  // ── Notifications ──────────────────────────────────────────────────────────────────────────

  private fun notificationManager() = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager

  private fun createChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = notificationManager() ?: return
    nm.createNotificationChannel(
      NotificationChannel(SERVICE_CHANNEL, "Attendance detection", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shown while the app looks for classroom beacons"
      },
    )
    nm.createNotificationChannel(
      NotificationChannel(ALERT_CHANNEL, "Attendance problems", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Bluetooth off, missing permissions, expired session"
      },
    )
  }

  private fun builder(channel: String): Notification.Builder =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(appContext, channel)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(appContext)
    }

  private fun launchIntent(): PendingIntent? {
    val intent = appContext.packageManager.getLaunchIntentForPackage(appContext.packageName) ?: return null
    return PendingIntent.getActivity(appContext, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun serviceNotification(): Notification = builder(SERVICE_CHANNEL)
    .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
    .setContentTitle(config.notificationTitle)
    .setContentText(config.notificationText)
    .setOngoing(true)
    .setContentIntent(launchIntent())
    .build()

  private fun postAlert(title: String, text: String) = postAlert(ALERT_NOTIFICATION_ID, title, text)

  /** Location has its own id so "Bluetooth turned on" does not clear a "Location is off" warning. */
  private fun postAlert(id: Int, title: String, text: String) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !granted(Manifest.permission.POST_NOTIFICATIONS)) return
    createChannels()
    val notification = builder(ALERT_CHANNEL)
      .setSmallIcon(android.R.drawable.stat_sys_warning)
      .setContentTitle(title)
      .setContentText(text)
      .setAutoCancel(true)
      .setContentIntent(launchIntent())
      .build()
    notificationManager()?.notify(id, notification)
  }

  // ── Plumbing ───────────────────────────────────────────────────────────────────────────────

  private fun appVersion(): String = runCatching {
    appContext.packageManager.getPackageInfo(appContext.packageName, 0).versionName ?: "unknown"
  }.getOrDefault("unknown")

  private fun append(type: String, message: String, data: JSONObject? = null) {
    val entry = log.append(type, message, data)
    emit("onLog", entry.toMap())
  }

  private fun emit(name: String, body: Map<String, Any?>) {
    runCatching { emitter?.invoke(name, body) }
  }

  private fun emitStatus() = emit("onStatus", status())
}

class BeaconException(message: String) : expo.modules.kotlin.exception.CodedException(message)
