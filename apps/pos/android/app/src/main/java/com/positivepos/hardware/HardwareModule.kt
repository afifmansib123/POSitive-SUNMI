package com.positivepos.hardware

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

// The one door between the app's TypeScript and the device's hardware. Its face is
// src/native/NativeHardware.ts; React Native generates NativeHardwareSpec from that file when
// the app is built, and this class fills it in. Everything goes in and out as JSON text, so the
// face stays small.
class HardwareModule(private val context: ReactApplicationContext) : NativeHardwareSpec(context) {
  private val printer = SunmiPrinter(context.applicationContext)
  private val work = Executors.newSingleThreadExecutor() // one job at a time, off the screen's thread
  private val main = Handler(Looper.getMainLooper())
  private var customer: CustomerScreen? = null

  override fun getName() = NAME

  // ---------- scanners ----------
  // Two kinds of scanner end in the same event. A gun types like a keyboard (ScanInput). The
  // scanner built into a Sunmi handheld is announced by the system as a broadcast.
  private val builtIn = object : BroadcastReceiver() {
    override fun onReceive(c: Context?, intent: Intent?) {
      val code = intent?.getStringExtra("data")?.trim().orEmpty()
      if (code.isNotEmpty()) emitOnScan(JSONObject().put("code", code).put("source", "built-in scanner").put("at", System.currentTimeMillis()).toString())
    }
  }

  override fun initialize() {
    super.initialize()
    ScanInput.listener = { scan -> emitOnScan(scan) }
    val filter = IntentFilter("com.sunmi.scanner.ACTION_DATA_CODE_RECEIVED")
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(builtIn, filter, Context.RECEIVER_EXPORTED) else context.registerReceiver(builtIn, filter)
  }

  override fun invalidate() {
    ScanInput.listener = null
    runCatching { context.unregisterReceiver(builtIn) }
    super.invalidate()
  }

  override fun printerInfo(promise: Promise) {
    printer.connect { s ->
      val o = JSONObject()
      if (s == null) { promise.resolve(o.put("present", false).toString()); return@connect }
      try {
        o.put("present", true).put("state", s.updatePrinterState()).put("paper", if (s.printerPaper == 1) 58 else 80)
          .put("model", s.printerModal).put("version", s.printerVersion).put("service", s.serviceVersion).put("density", runCatching { s.printerDensity }.getOrDefault(-1))
        promise.resolve(o.toString())
      } catch (e: Exception) { promise.reject("PRINTER", e.message, e) }
    }
  }

  // Draws the receipt and saves the picture in the app's cache, without printing: to look at it.
  override fun renderReceipt(receipt: String, widthDots: Double, promise: Promise) {
    work.execute {
      try {
        val t0 = SystemClock.elapsedRealtime()
        val picture = ReceiptRenderer.render(JSONObject(receipt), widthDots.toInt())
        val ms = SystemClock.elapsedRealtime() - t0
        val file = File(context.cacheDir, "receipt-preview.png")
        file.outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
        promise.resolve(JSONObject().put("path", file.absolutePath).put("width", picture.width).put("height", picture.height).put("renderMs", ms).toString())
      } catch (e: Exception) { promise.reject("RENDER", e.message, e) }
    }
  }

  // Draws and prints. Answers when the paper is out (or the printer said why not), with the times.
  override fun printReceipt(receipt: String, widthDots: Double, cut: Boolean, promise: Promise) {
    val t0 = SystemClock.elapsedRealtime()
    printer.connect { s ->
      if (s == null) { promise.resolve(JSONObject().put("ok", false).put("code", 505).put("message", "no printer").toString()); return@connect }
      work.execute {
        try {
          val state = s.updatePrinterState()
          if (state != 1) { promise.resolve(JSONObject().put("ok", false).put("code", state).put("message", "printer not ready").toString()); return@execute }
          val picture = ReceiptRenderer.render(JSONObject(receipt), widthDots.toInt())
          val drawn = SystemClock.elapsedRealtime() - t0
          printer.print(s, picture, cut) { ok, code, message ->
            promise.resolve(JSONObject().put("ok", ok).put("code", code).put("message", message)
              .put("width", picture.width).put("height", picture.height)
              .put("drawnMs", drawn).put("sentMs", sent - t0).put("doneMs", SystemClock.elapsedRealtime() - t0).toString())
          }
          sent = SystemClock.elapsedRealtime()
        } catch (e: Exception) { promise.reject("PRINT", e.message, e) }
      }
    }
  }
  @Volatile private var sent = 0L

  override fun customerDisplay(promise: Promise) {
    val d = CustomerScreen.find(context)
    val o = JSONObject().put("present", d != null)
    if (d != null) { val size = android.graphics.Point(); @Suppress("DEPRECATION") d.getRealSize(size); o.put("width", size.x).put("height", size.y).put("name", d.name) }
    promise.resolve(o.toString())
  }

  override fun showCustomer(content: String, promise: Promise) {
    main.post {
      try {
        val display = CustomerScreen.find(context)
        val activity = context.currentActivity
        if (display == null || activity == null) { promise.resolve(false); return@post }
        val screen = customer?.takeIf { it.isShowing && it.display.displayId == display.displayId } ?: CustomerScreen(activity, display).also { it.show(); customer = it }
        screen.show(JSONObject(content))
        promise.resolve(true)
      } catch (e: Exception) { promise.reject("CUSTOMER_DISPLAY", e.message, e) }
    }
  }

  override fun clearCustomer(promise: Promise) {
    main.post { runCatching { customer?.dismiss() }; customer = null; promise.resolve(true) }
  }

  // ---------- the cash drawer ----------
  // The drawer hangs on a socket of the terminal that the printer's electronics drive, so it is
  // the printer service that opens it. A drawer is a magnet and a spring: nothing in it can say
  // "I am here", and on the device this was built on the service's "is it open" stayed false
  // while a person watched the drawer open. So the only thing reported back is that the command
  // was given, and the service's own count of openings.
  override fun drawerInfo(promise: Promise) {
    printer.connect { s ->
      val o = JSONObject().put("service", s != null)
      if (s != null) runCatching { o.put("opened", s.openDrawerTimes) }
      promise.resolve(o.toString())
    }
  }

  override fun openDrawer(promise: Promise) {
    printer.connect { s ->
      if (s == null) { promise.resolve(JSONObject().put("ok", false).put("why", "no drawer port on this device").toString()); return@connect }
      try {
        s.openDrawer(null)
        promise.resolve(JSONObject().put("ok", true).toString())
      } catch (e: Exception) { promise.resolve(JSONObject().put("ok", false).put("why", e.message ?: e.javaClass.simpleName).toString()) }
    }
  }

  // ---------- the proof of a PIN ----------
  // Not hardware. It is here because it must not run in the app's JavaScript, where it would
  // take many times longer. Even here it is slow on a small device: measured on a Sunmi V2s,
  // 120,000 rounds took 2.9 seconds, which is why the backend asks for 20,000 (password.ts).
  // The same function, with the same numbers, is pinOffline() in the backend's password.ts.
  override fun pinProof(pin: String, saltHex: String, iterations: Double, promise: Promise) {
    work.execute {
      try {
        val salt = ByteArray(saltHex.length / 2) { saltHex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        val key = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec(pin.toCharArray(), salt, iterations.toInt(), 256)).encoded
        promise.resolve(key.joinToString("") { "%02x".format(it) })
      } catch (e: Exception) { promise.reject("PIN", e.message, e) }
    }
  }

  // ---------- the device itself (chapter 41) ----------
  // Its serial number. Android keeps Build.getSerial() for system apps; a Sunmi device also
  // writes the number into system properties an ordinary app may read. They are asked in this
  // order and the first that answers is taken; a device that has none answers "".
  override fun deviceInfo(promise: Promise) {
    var serial = ""
    var from = ""
    try {
      val get = Class.forName("android.os.SystemProperties").getMethod("get", String::class.java)
      for (name in listOf("ro.sunmi.serial", "ro.serialno", "ro.boot.serialno")) {
        val value = (get.invoke(null, name) as? String).orEmpty().trim()
        if (value.isNotEmpty() && value != "unknown") { serial = value; from = name; break }
      }
    } catch (_: Throwable) { /* not a device that tells */ }
    promise.resolve(JSONObject().put("serial", serial).put("from", from).put("model", Build.MODEL).put("brand", Build.BRAND).put("android", Build.VERSION.RELEASE).toString())
  }

  companion object { const val NAME = "Hardware" }
}
