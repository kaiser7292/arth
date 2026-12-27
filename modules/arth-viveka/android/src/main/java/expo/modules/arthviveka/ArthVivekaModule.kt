package expo.modules.arthviveka

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * An optional companion app on the same phone that knows your Groww shares. Arth asks it only when you tap Check, and only
 * if it is signed with the owner's own key, so another app with the same name is never asked. Nothing goes over the internet.
 */
class ArthVivekaModule : Module() {
  private var waiting: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("ArthViveka")

    /** "none": not on this phone, or not genuine. "old": there, but can't answer yet. "ready": can be asked. */
    Function("status") {
      val context = appContext.reactContext ?: return@Function "none"
      if (!genuine(context)) "none" else if (context.packageManager.resolveActivity(question(), 0) == null) "old" else "ready"
    }

    Function("open") {
      val context = appContext.reactContext ?: return@Function false
      if (!genuine(context)) return@Function false
      val intent = context.packageManager.getLaunchIntentForPackage(APP) ?: return@Function false
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      true
    }

    /** Opens the companion app's answer screen and resolves with what it sent, or null when it was closed without one. */
    AsyncFunction("askHoldings") { request: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || !genuine(activity)) {
        promise.resolve(null)
        return@AsyncFunction
      }
      waiting?.resolve(null)
      waiting = promise
      try {
        activity.startActivityForResult(question().putExtra("version", 1).putExtra("request", request).putExtra("broker", "groww"), CODE)
      } catch (e: Exception) {
        waiting = null
        promise.resolve(null)
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, result ->
      if (result.requestCode == CODE) {
        val answer = if (result.resultCode == Activity.RESULT_OK) result.data?.getStringExtra("answer") else null
        waiting?.resolve(answer)
        waiting = null
      }
    }
  }

  private fun question() = Intent("app.viveka.tablet.HOLDINGS").setPackage(APP)

  private fun genuine(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return false
    val want = SIGNED.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    return try {
      context.packageManager.hasSigningCertificate(APP, want, PackageManager.CERT_INPUT_SHA256)
    } catch (e: Exception) {
      false
    }
  }

  private companion object {
    const val APP = "app.viveka.tablet"
    const val CODE = 48107
    /** SHA-256 of the companion app's signing certificate. Public; it can't be used to sign anything. */
    const val SIGNED = "19509eb8b1191e9f2330badc7066084867dfa241f098d24b3176099bc3e5bc95"
  }
}
