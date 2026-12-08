package expo.modules.imsbeacon

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * The 15-minute wake-up check scheduled by BeaconController while detection is on. If Android had stopped the app,
 * this alarm starts it again (Application.onCreate → bootstrap), so detection does not wait for the student to open it.
 */
class WatchdogReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    runCatching { BeaconController.watchdog(context) }
  }
}
