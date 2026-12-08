package expo.modules.imsbeacon

import android.app.Activity
import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/**
 * Found by Expo autolinking (file name ends in Package.kt). Lets detection resume without JS:
 *  - Application.onCreate: process started, e.g. after a reboot (needs background location).
 *  - Activity.onResume: app opened; the foreground service may legally start now, and stalled detection restarts.
 *  - Activity.onPause: app left; from now on Android may refuse to start the foreground service.
 */
class ImsBeaconPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
        runCatching { BeaconController.bootstrap(application) }
      }
    })

  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOf(object : ReactActivityLifecycleListener {
      override fun onResume(activity: Activity) {
        runCatching { BeaconController.onAppForeground(activity) }
      }

      override fun onPause(activity: Activity) {
        runCatching { BeaconController.onAppBackground() }
      }
    })
}
