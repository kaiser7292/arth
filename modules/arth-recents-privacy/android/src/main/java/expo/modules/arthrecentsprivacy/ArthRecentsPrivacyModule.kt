package expo.modules.arthrecentsprivacy

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Hides Arth's screen in the recent-apps view (a blank card instead of your balances), on
 * Android 13 and later. Screenshots still work: only the preview Android keeps for the app
 * switcher is left out. Older Android versions have no such switch, so nothing changes there.
 *
 * Android forgets the choice when the screen is rebuilt, so it is applied again every time
 * Arth comes to the foreground.
 */
class ArthRecentsPrivacyModule : Module() {
  private var hidden = false

  private fun applyHidden() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val activity = appContext.currentActivity ?: return
    activity.runOnUiThread {
      try {
        activity.setRecentsScreenshotEnabled(!hidden)
      } catch (e: Exception) {
        // Never let a missing preview switch take the app down.
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("ArthRecentsPrivacy")

    /** True: show a blank card for Arth in recent apps. */
    Function("setHidden") { value: Boolean ->
      hidden = value
      applyHidden()
    }

    OnActivityEntersForeground { applyHidden() }
  }
}
