package com.positivepos.hardware

import android.app.Activity
import android.app.Presentation
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.hardware.display.DisplayManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Display
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

// The screen that faces the customer. To Android it is simply a second display, so it is
// driven with Android's own class for that, Presentation: a window that lives on another screen.
// Nothing here is Sunmi's; any terminal with a second screen works the same.
//
// It shows one of two things (chapter 29). A sale: its lines and total, and when the content
// says `payment`, the shop's payment background behind them. Or, with no sale in progress, the
// shop's own pictures, one after another (CF-005). The pictures are files the app keeps; this
// class is told their paths and never fetches anything.
class CustomerScreen(activity: Activity, display: Display) : Presentation(activity, display) {
  private lateinit var title: TextView
  private lateinit var rows: LinearLayout
  private lateinit var totalLabel: TextView
  private lateinit var total: TextView
  private lateinit var sale: LinearLayout
  private lateinit var paymentPicture: ImageView
  private lateinit var advert: ImageView
  private var pending: JSONObject? = null
  private var pendingIdle = false

  private var idle = listOf<String>()
  private var payment: String? = null
  private var seconds = 8
  private var at = 0
  private val clock = Handler(Looper.getMainLooper())
  private val next = object : Runnable { override fun run() { if (isIdle && idle.isNotEmpty()) { at = (at + 1) % idle.size; draw(); clock.postDelayed(this, seconds * 1000L) } } }
  var isIdle = false
    private set

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val c = context
    fun label(size: Float, bold: Boolean = false) = TextView(c).apply { textSize = size; setTextColor(Color.rgb(20, 20, 20)); if (bold) typeface = Typeface.DEFAULT_BOLD }
    title = label(30f, true).apply { setPadding(0, 0, 0, 24) }
    rows = LinearLayout(c).apply { orientation = LinearLayout.VERTICAL }
    totalLabel = label(28f)
    total = label(64f, true).apply { gravity = Gravity.END }
    val foot = LinearLayout(c).apply {
      orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, 24, 0, 0)
      addView(totalLabel, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
      addView(total, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 2f))
    }
    sale = LinearLayout(c).apply {
      orientation = LinearLayout.VERTICAL; setBackgroundColor(Color.WHITE); setPadding(48, 40, 48, 40)
      addView(title)
      addView(ScrollView(c).apply { addView(rows) }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
      addView(foot)
    }
    // Three layers: the payment background, the sale over it, and over both the idle picture.
    paymentPicture = ImageView(c).apply { scaleType = ImageView.ScaleType.CENTER_CROP; visibility = View.GONE }
    advert = ImageView(c).apply { scaleType = ImageView.ScaleType.FIT_CENTER; setBackgroundColor(Color.BLACK); visibility = View.GONE }
    val whole = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
    setContentView(FrameLayout(c).apply { addView(paymentPicture, whole); addView(sale, whole); addView(advert, whole) })
    pending?.let { show(it) }
    if (pendingIdle) idle()
  }

  // { idle: [path], payment: path | null, seconds }
  fun pictures(p: JSONObject) {
    val list = p.optJSONArray("idle")
    idle = (0 until (list?.length() ?: 0)).map { list!!.getString(it) }
    payment = p.optString("payment", "").ifEmpty { null }
    seconds = p.optInt("seconds", 8).coerceIn(3, 60)
    if (at >= idle.size) at = 0
    if (isIdle && ::advert.isInitialized) { clock.removeCallbacks(next); draw(); if (idle.size > 1) clock.postDelayed(next, seconds * 1000L) }
  }

  // No sale: the shop's pictures, from the first.
  fun idle() {
    if (!::advert.isInitialized) { pendingIdle = true; pending = null; return }
    isIdle = true
    at = 0
    clock.removeCallbacks(next)
    draw()
    if (idle.size > 1) clock.postDelayed(next, seconds * 1000L)
  }

  private fun draw() {
    val bitmap = idle.getOrNull(at)?.let { load(it) }
    advert.setImageBitmap(bitmap)
    advert.visibility = if (isIdle && bitmap != null) View.VISIBLE else View.GONE
  }

  // A picture no larger than the screen needs: a phone's photograph is not held whole in memory.
  private fun load(path: String): Bitmap? = try {
    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(path, size)
    val want = maxOf(display.mode.physicalWidth, display.mode.physicalHeight).coerceAtLeast(1)
    var sample = 1
    while (maxOf(size.outWidth, size.outHeight) / (sample * 2) >= want) sample *= 2
    BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })
  } catch (_: Throwable) { null }

  // content: { title, rows: [{ left, right }], totalLabel, total, payment? }
  fun show(content: JSONObject) {
    if (!::title.isInitialized) { pending = content; pendingIdle = false; return }
    isIdle = false
    clock.removeCallbacks(next)
    advert.visibility = View.GONE
    // The background shows through a sale that is being paid; the figures stay black on white.
    val behind = if (content.optBoolean("payment")) payment?.let { load(it) } else null
    paymentPicture.setImageBitmap(behind)
    paymentPicture.visibility = if (behind != null) View.VISIBLE else View.GONE
    sale.setBackgroundColor(if (behind != null) Color.argb(215, 255, 255, 255) else Color.WHITE)
    title.text = content.optString("title")
    rows.removeAllViews()
    val list = content.optJSONArray("rows")
    for (i in 0 until (list?.length() ?: 0)) {
      val r = list!!.getJSONObject(i)
      rows.addView(LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL; setPadding(0, 10, 0, 10)
        addView(TextView(context).apply { text = r.optString("left"); textSize = 26f; setTextColor(Color.rgb(30, 30, 30)) }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 3f))
        addView(TextView(context).apply { text = r.optString("right"); textSize = 26f; gravity = Gravity.END; setTextColor(Color.rgb(30, 30, 30)) }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
      })
    }
    totalLabel.text = content.optString("totalLabel")
    total.text = content.optString("total")
  }

  override fun onStop() { clock.removeCallbacks(next); super.onStop() }

  companion object {
    // The first display the system offers for presentations; null on a device with one screen.
    fun find(context: Context): Display? =
      (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).firstOrNull()
  }
}
