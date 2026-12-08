package expo.modules.imsbeacon

import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS bridge only. All detection and check-in logic lives in BeaconController so it runs without JS. */
class ImsBeaconModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ImsBeacon")

    Events("onLog", "onBeacon", "onCheckin", "onStatus")

    OnCreate {
      appContext.reactContext?.let { BeaconController.init(it) }
      BeaconController.emitter = { name, body -> this@ImsBeaconModule.sendEvent(name, body) }
    }

    OnDestroy {
      BeaconController.emitter = null
    }

    AsyncFunction("configure") { config: BeaconConfigRecord ->
      requireInit()
      BeaconController.configure(config.toConfig())
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("start") {
      requireInit()
      BeaconController.start()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") {
      requireInit()
      BeaconController.stop()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getStatus") {
      requireInit()
      BeaconController.status()
    }.runOnQueue(Queues.MAIN)

    // Android has no runtime prompt for reading the adapter state; BLUETOOTH_SCAN is requested from JS.
    AsyncFunction("requestBluetoothPermission") {
      requireInit()
      BeaconController.bluetoothState()
    }.runOnQueue(Queues.MAIN)

    // Opens Android's "let this app run in the background?" question (battery optimisation off).
    AsyncFunction("requestIgnoreBatteryOptimizations") {
      requireInit()
      BeaconController.requestIgnoreBatteryOptimizations()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("checkInNow") {
      requireInit()
      BeaconController.checkInNow()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getLog") { limit: Int? ->
      requireInit()
      BeaconController.log.recent(limit ?: 500).map { it.toMap() }
    }

    AsyncFunction("clearLog") {
      requireInit()
      BeaconController.log.clear()
    }
  }

  private fun requireInit() {
    if (!BeaconController.isInitialized) {
      val context = appContext.reactContext ?: throw BeaconException("React context is not available")
      BeaconController.init(context)
    }
  }
}
