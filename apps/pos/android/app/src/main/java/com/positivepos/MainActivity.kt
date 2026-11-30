package com.positivepos

import android.view.KeyEvent
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.positivepos.hardware.ScanInput

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "PositivePos"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  // Every key reaches the activity here first. A scanner gun's keys are taken out before the
  // screen sees them (see ScanInput): a barcode must become a line of the sale, never text in
  // whatever field happens to have the cursor.
  override fun dispatchKeyEvent(event: KeyEvent): Boolean = ScanInput.key(event) || super.dispatchKeyEvent(event)
}
