package expo.modules.imsbeacon

import android.Manifest
import android.annotation.SuppressLint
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
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.altbeacon.beacon.Beacon
import org.altbeacon.beacon.BeaconManager
import org.altbeacon.beacon.BeaconParser
import org.altbeacon.beacon.Identifier
import org.altbeacon.beacon.MonitorNotifier
import org.altbeacon.beacon.RangeNotifier
import org.altbeacon.beacon.Region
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
  private const val MIN_ATTEMPT_INTERVAL_MS = 10_000L
  private const val MAX_REJECTIONS_PER_VISIT = 2
  private const val MANUAL_TIMEOUT_MS = 15_000L
  private const val MOCK_DELAY_MS = 150L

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
  private var bluetoothReceiverRegistered = false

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
  }

  // ── Lifecycle hooks (ImsBeaconPackage) ─────────────────────────────────────────────────────

  /** Application.onCreate: e.g. after a reboot. Only resumes when background location is granted. */
  fun bootstrap(context: Context) {
    init(context)
    if (store.enabled && config.isComplete && missingPermissions().isEmpty() && hasBackgroundLocation()) {
      tryStartScanning("app process started")
    }
  }

  /** Activity.onResume: the app is in the foreground, so the foreground service may start. */
  fun onAppForeground(context: Context) {
    init(context)
    if (store.enabled && !monitoring && config.isComplete && missingPermissions().isEmpty()) {
      tryStartScanning("app opened")
    }
    emitStatus()
  }

  // ── Module API ─────────────────────────────────────────────────────────────────────────────

  fun configure(newConfig: BeaconConfig) {
    if (newConfig.uuid.isNotEmpty() && !BeaconConfig.isValidUuid(newConfig.uuid)) {
      throw BeaconException("Invalid beacon UUID: ${newConfig.uuid}")
    }
    val previous = config
    config = newConfig
    store.saveConfig(newConfig)
    if (previous != newConfig) {
      // Never log header values: they hold the auth token.
      append(
        "SYSTEM", "Configuration updated",
        JSONObject()
          .put("uuid", newConfig.uuid)
          .put("server", if (newConfig.isMock) "mock" else newConfig.apiBaseUrl)
          .put("user", newConfig.userId)
          .put("cooldownSeconds", newConfig.cooldownSeconds)
          .put("minRssi", newConfig.minRssi),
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
  )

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
    registerBluetoothReceiver()
    append(
      "SYSTEM", "Monitoring started ($reason)",
      JSONObject().put("uuid", config.uuid).put("foregroundService", foregroundServiceEnabled),
    )
    emitStatus()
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
    unregisterBluetoothReceiver()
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
    val best = beacons
      .filter { it.rssi != 0 && it.rssi >= config.minRssi && it.id1.toString().equals(config.uuid, ignoreCase = true) }
      .maxByOrNull { it.rssi }
      ?: return
    val room = best.id2.toInt()
    val code = best.id3.toInt()
    val rssi = best.rssi
    val reading = JSONObject().put("room", room).put("code", code).put("rssi", rssi).put("seenAt", Time.iso())
    lastBeacon = reading
    store.lastBeacon = reading
    emit("onBeacon", reading.toMap())
    val key = "$room:$code"
    if (key != lastRangeLogKey) {
      lastRangeLogKey = key
      append(
        "RANGE", "Room $room · code $code · RSSI $rssi",
        JSONObject().put("room", room).put("code", code).put("rssi", rssi).put("visible", beacons.size),
      )
    }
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
      if (accepted != null && now - accepted < config.cooldownSeconds * 1000L) return
      val rejected = rejectedThisVisit[room]
      if (rejected != null && (rejected.size >= MAX_REJECTIONS_PER_VISIT || code in rejected)) return
    }
    manualPending = false
    inFlight = true
    lastAttemptAt = now
    attemptsThisVisit++

    if (config.isMock) {
      main.postDelayed({ finishCheckin(CheckinClient.mockResult(room, code, rssi, trigger)) }, MOCK_DELAY_MS)
      return
    }
    val url = config.apiBaseUrl.trimEnd('/') + "/checkins"
    val headers = config.headers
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
    val started = SystemClock.elapsedRealtime()
    io.execute {
      val response = CheckinClient.post(url, headers, body)
      val latency = SystemClock.elapsedRealtime() - started
      main.post { finishCheckin(CheckinClient.interpret(response, room, code, rssi, trigger, latency)) }
    }
  }

  private fun finishCheckin(result: JSONObject) {
    inFlight = false
    val room = result.getInt("room")
    val code = result.getInt("code")
    val accepted = result.getBoolean("accepted")
    val reason = result.getString("reason")
    if (accepted) {
      acceptedAt[room] = System.currentTimeMillis()
      store.saveAcceptedAt(acceptedAt)
    } else if (reason == "invalid_code") {
      rejectedThisVisit.getOrPut(room) { mutableSetOf() }.add(code)
    }
    if (reason == "locked") {
      lockedUntil = Time.parseIso(result.optString("lockedUntil")) ?: (System.currentTimeMillis() + 30 * 60_000L)
      store.lockedUntilMs = lockedUntil
    }
    lastCheckin = result
    store.lastCheckin = result
    append("CHECKIN", if (accepted) "Accepted · room $room" else "Not accepted · $reason · room $room", result)
    emit("onCheckin", result.toMap())
    if (reason == "unauthorized") {
      postAlert("Sign in again", "Your attendance session has expired. Open the app to sign in.")
    }
    stopManualRanging()
    emitStatus()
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

  // ── Bluetooth on/off ───────────────────────────────────────────────────────────────────────

  private val bluetoothReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      when (intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)) {
        BluetoothAdapter.STATE_OFF -> {
          append("SYSTEM", "Bluetooth turned off")
          postAlert("Bluetooth is off", "Attendance cannot be detected until Bluetooth is turned on.")
        }
        BluetoothAdapter.STATE_ON -> {
          append("SYSTEM", "Bluetooth turned on")
          notificationManager()?.cancel(ALERT_NOTIFICATION_ID)
        }
      }
      emitStatus()
    }
  }

  private fun registerBluetoothReceiver() {
    if (bluetoothReceiverRegistered) return
    val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      appContext.registerReceiver(bluetoothReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      appContext.registerReceiver(bluetoothReceiver, filter)
    }
    bluetoothReceiverRegistered = true
  }

  private fun unregisterBluetoothReceiver() {
    if (!bluetoothReceiverRegistered) return
    runCatching { appContext.unregisterReceiver(bluetoothReceiver) }
    bluetoothReceiverRegistered = false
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

  private fun postAlert(title: String, text: String) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !granted(Manifest.permission.POST_NOTIFICATIONS)) return
    createChannels()
    val notification = builder(ALERT_CHANNEL)
      .setSmallIcon(android.R.drawable.stat_sys_warning)
      .setContentTitle(title)
      .setContentText(text)
      .setAutoCancel(true)
      .setContentIntent(launchIntent())
      .build()
    notificationManager()?.notify(ALERT_NOTIFICATION_ID, notification)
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
