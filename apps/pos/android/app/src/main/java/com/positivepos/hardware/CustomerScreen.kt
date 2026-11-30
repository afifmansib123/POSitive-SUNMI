package com.positivepos.hardware

import android.app.Activity
import android.app.Presentation
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.hardware.display.DisplayManager
import android.os.Bundle
import android.view.Display
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

// The screen that faces the customer. To Android it is simply a second display, so it is
// driven with Android's own class for that, Presentation: a window that lives on another screen.
// Nothing here is Sunmi's; any terminal with a second screen works the same.
class CustomerScreen(activity: Activity, display: Display) : Presentation(activity, display) {
  private lateinit var title: TextView
  private lateinit var rows: LinearLayout
  private lateinit var totalLabel: TextView
  private lateinit var total: TextView
  private var pending: JSONObject? = null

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
    setContentView(LinearLayout(c).apply {
      orientation = LinearLayout.VERTICAL; setBackgroundColor(Color.WHITE); setPadding(48, 40, 48, 40)
      addView(title)
      addView(ScrollView(c).apply { addView(rows) }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
      addView(foot)
    })
    pending?.let { show(it) }
  }

  // content: { title, rows: [{ left, right }], totalLabel, total }
  fun show(content: JSONObject) {
    if (!::title.isInitialized) { pending = content; return }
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

  companion object {
    // The first display the system offers for presentations; null on a device with one screen.
    fun find(context: Context): Display? =
      (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).firstOrNull()
  }
}
