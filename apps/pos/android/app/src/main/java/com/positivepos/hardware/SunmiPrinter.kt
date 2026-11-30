package com.positivepos.hardware

import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import com.sunmi.peripheral.printer.InnerPrinterCallback
import com.sunmi.peripheral.printer.InnerPrinterManager
import com.sunmi.peripheral.printer.InnerResultCallback
import com.sunmi.peripheral.printer.SunmiPrinterService
import java.util.concurrent.atomic.AtomicBoolean

// The printer built into a Sunmi device. It is not driven directly: a system service on the
// device owns it, and an app asks that service to print. The same service, under the same
// name, is on the handhelds (58 mm) and the counter terminals (80 mm).
class SunmiPrinter(private val context: Context) {
  @Volatile private var service: SunmiPrinterService? = null
  private val main = Handler(Looper.getMainLooper())
  private val waiting = ArrayList<(SunmiPrinterService?) -> Unit>()
  private var binding = false

  private val connection = object : InnerPrinterCallback() {
    override fun onConnected(s: SunmiPrinterService) { service = s; answer(s) }
    override fun onDisconnected() { service = null; binding = false }
  }

  private fun answer(s: SunmiPrinterService?) {
    val all = synchronized(waiting) { ArrayList(waiting).also { waiting.clear() } }
    all.forEach { it(s) }
  }

  // Hands over the service, connecting first when needed. null: this device has none.
  fun connect(then: (SunmiPrinterService?) -> Unit) {
    service?.let { then(it); return }
    synchronized(waiting) { waiting += then }
    if (binding) return
    binding = true
    val asked = try { InnerPrinterManager.getInstance().bindService(context, connection) } catch (e: Exception) { false }
    if (!asked) { binding = false; answer(null); return }
    main.postDelayed({ if (service == null) { binding = false; answer(null) } }, 3000)
  }

  // Prints one picture and reports when the PAPER is out, not when the job was accepted.
  // The printer's "buffer" mode is what makes that possible: everything between enter and exit
  // is one job, and the callback of exit is called once that job has been printed, or has failed.
  fun print(s: SunmiPrinterService, picture: Bitmap, cut: Boolean, done: (ok: Boolean, code: Int, message: String) -> Unit) {
    val once = AtomicBoolean(false)
    val finish = { ok: Boolean, code: Int, message: String -> if (once.compareAndSet(false, true)) done(ok, code, message) }
    try {
      s.enterPrinterBuffer(true)
      s.printBitmap(picture, null)
      s.lineWrap(3, null)
      // Only a printer with a cutter may be asked to cut. A handheld's 58 mm printer has none, and
      // it does not ignore the request: it fails the whole job with "this model does not support
      // this method" after the paper is already out. The service has no "have you a cutter?" to
      // ask, so the paper width decides: the 80 mm printers of the counter terminals cut, the
      // 58 mm printers of the handhelds are torn off by hand.
      if (cut && s.printerPaper != 1) s.cutPaper(null)
      s.exitPrinterBufferWithCallback(true, object : InnerResultCallback() {
        override fun onRunResult(isSuccess: Boolean) {}
        override fun onReturnString(result: String?) {}
        override fun onRaiseException(code: Int, msg: String?) { finish(false, code, msg ?: "printer error") }
        override fun onPrintResult(code: Int, msg: String?) { finish(code == 0, code, msg ?: "") }
      })
      main.postDelayed({ finish(false, -1, "the printer did not answer in 30 seconds") }, 30000)
    } catch (e: Exception) {
      finish(false, -2, e.message ?: e.javaClass.simpleName)
    }
  }
}
