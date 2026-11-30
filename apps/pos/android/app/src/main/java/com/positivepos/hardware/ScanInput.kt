package com.positivepos.hardware

import android.os.Build
import android.view.InputDevice
import android.view.KeyEvent
import org.json.JSONObject

// A scanner gun on USB or Bluetooth is, to Android, a keyboard. It "types" the barcode very fast
// and presses Enter. Nothing tells the app that the keys came from a scanner, so this object
// decides, and turns such a burst of keys into one scan.
//
// The rule: keys from an EXTERNAL keyboard are taken away from the screen and collected. When
// Enter (or Tab) arrives and the keys before it came without a pause, that is a scan.
// The on-screen keyboard is not external, so typing on the screen is never touched.
object ScanInput {
  @Volatile var listener: ((String) -> Unit)? = null

  private const val PAUSE = 100L // ms. A gun sends its keys a few ms apart; no person types this evenly.
  private const val SHORTEST = 3 // fewer characters than this is not a barcode
  private val text = StringBuilder()
  private var first = 0L
  private var last = 0L

  // Called by MainActivity for every key before anything else sees it. true: the key was ours.
  fun key(event: KeyEvent): Boolean {
    val device = event.device ?: return false
    if (device.isVirtual || (device.sources and InputDevice.SOURCE_KEYBOARD) != InputDevice.SOURCE_KEYBOARD) return false
    if (device.keyboardType != InputDevice.KEYBOARD_TYPE_ALPHABETIC) return false // power, volume and other buttons are "keyboards" too
    if (Build.VERSION.SDK_INT >= 29 && !device.isExternal) return false
    if (event.action != KeyEvent.ACTION_DOWN) return true // the key going up again: ours too, nothing to do

    val now = event.eventTime
    if (text.isNotEmpty() && now - last > PAUSE) text.setLength(0) // a pause: whatever came before was not one scan
    when (event.keyCode) {
      KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_TAB -> {
        if (text.length >= SHORTEST) {
          listener?.invoke(JSONObject().put("code", text.toString()).put("source", device.name)
            .put("keys", text.length).put("typedMs", last - first).put("at", System.currentTimeMillis()).toString())
        }
        text.setLength(0)
      }
      else -> {
        val c = event.unicodeChar // 0 for Shift and the like
        if (c != 0 && !Character.isISOControl(c)) {
          if (text.isEmpty()) first = now
          text.append(c.toChar())
          last = now
        }
      }
    }
    return true
  }
}
