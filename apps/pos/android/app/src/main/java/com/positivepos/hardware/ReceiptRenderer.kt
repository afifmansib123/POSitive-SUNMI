package com.positivepos.hardware

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatWriter
import com.google.zxing.qrcode.QRCodeWriter
import org.json.JSONObject

// Turns a receipt (the data made by saleReceipt() in packages/documents) into one picture as
// wide as the paper has dots: 576 for 80 mm, 384 for 58 mm.
//
// Why a picture and not text: Bangla is a complex script. "ক্ষ" is three codes drawn as one shape,
// and the vowel sign of "কি" is drawn BEFORE its consonant. A thermal printer's own text mode
// prints one shape per code, in order, and gets both wrong. Android's text layout gets them right
// (it is what draws Bangla on the screen), so the receipt is laid out here and printed as dots.
// It also means the same receipt comes out the same on every printer that can print a picture.
object ReceiptRenderer {
  private val SIZES = mapOf("s" to 20f, "m" to 24f, "l" to 30f, "xl" to 42f)
  private const val GAP = 10 // dots between two columns

  private interface Piece { val height: Int; fun draw(c: Canvas, top: Float) }

  private fun text(s: String, width: Int, size: String?, bold: Boolean, align: String?): StaticLayout {
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.BLACK
      textSize = SIZES[size] ?: SIZES.getValue("m")
      typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
    }
    val a = when (align) { "center" -> Layout.Alignment.ALIGN_CENTER; "right" -> Layout.Alignment.ALIGN_OPPOSITE; else -> Layout.Alignment.ALIGN_NORMAL }
    val b = StaticLayout.Builder.obtain(s, 0, s.length, paint, maxOf(width, 1)).setAlignment(a).setIncludePad(true).setLineSpacing(0f, 1.05f)
    // A line that holds Bangla is taller than a line of Latin letters. Without this the signs
    // above and below a Bangla letter are cut by the next line.
    if (Build.VERSION.SDK_INT >= 28) b.setUseLineSpacingFromFallbacks(true)
    return b.build()
  }

  // A picture file as black dots on white, at most `maxWidth` wide and never enlarged.
  // Each dot becomes black or white, and what was lost by that choice is passed on to the
  // dots not yet decided (Floyd and Steinberg's way): a grey area comes out as a pattern of
  // dots that looks grey from arm's length, where a plain threshold would make it a black or
  // a white patch. Transparent counts as paper.
  fun picture(src: String, maxWidth: Int): Bitmap? = try {
    val path = src.removePrefix("file://")
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(path, bounds)
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= maxWidth) sample *= 2
    val full = BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })!!
    val w = minOf(maxWidth, full.width)
    val h = maxOf(1, full.height * w / full.width)
    val scaled = if (w == full.width) full else Bitmap.createScaledBitmap(full, w, h, true)
    val px = IntArray(w * h)
    scaled.getPixels(px, 0, w, 0, 0, w, h)
    val grey = FloatArray(w * h) { i ->
      val p = px[i]
      val a = Color.alpha(p) / 255f
      (0.299f * Color.red(p) + 0.587f * Color.green(p) + 0.114f * Color.blue(p)) * a + 255f * (1 - a)
    }
    for (y in 0 until h) for (x in 0 until w) {
      val i = y * w + x
      val black = grey[i] < 128f
      val error = grey[i] - if (black) 0f else 255f
      px[i] = if (black) Color.BLACK else Color.WHITE
      if (x + 1 < w) grey[i + 1] += error * 7 / 16
      if (y + 1 < h) {
        if (x > 0) grey[i + w - 1] += error * 3 / 16
        grey[i + w] += error * 5 / 16
        if (x + 1 < w) grey[i + w + 1] += error * 1 / 16
      }
    }
    Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
  } catch (_: Throwable) { null }

  fun render(receipt: JSONObject, width: Int): Bitmap {
    val blocks = receipt.getJSONArray("blocks")
    val pieces = ArrayList<Piece>()
    for (i in 0 until blocks.length()) {
      val b = blocks.getJSONObject(i)
      when (b.getString("t")) {
        "text" -> {
          val l = text(b.getString("text"), width, b.optString("size", "m"), b.optBoolean("bold"), b.optString("align", "left"))
          pieces += object : Piece { override val height = l.height; override fun draw(c: Canvas, top: Float) { c.save(); c.translate(0f, top); l.draw(c); c.restore() } }
        }
        "cols" -> {
          // Cells share the width by their weights. Each cell wraps inside its own column, so a
          // long product name takes more lines and never pushes the amount off the paper.
          val cells = b.getJSONArray("cells")
          val total = (0 until cells.length()).sumOf { cells.getJSONObject(it).getDouble("w") }
          val usable = width - GAP * (cells.length() - 1)
          var x = 0f
          val laid = ArrayList<Pair<Float, StaticLayout>>()
          for (j in 0 until cells.length()) {
            val cell = cells.getJSONObject(j)
            val w = (usable * cell.getDouble("w") / total).toInt()
            laid += x to text(cell.getString("text"), w, b.optString("size", "m"), cell.optBoolean("bold"), cell.optString("align", "left"))
            x += w + GAP
          }
          pieces += object : Piece {
            override val height = laid.maxOf { it.second.height }
            override fun draw(c: Canvas, top: Float) { for ((left, l) in laid) { c.save(); c.translate(left, top); l.draw(c); c.restore() } }
          }
        }
        "rule" -> {
          val p = Paint().apply { color = Color.BLACK; strokeWidth = 2f; style = Paint.Style.STROKE; if (b.optBoolean("dashed")) pathEffect = DashPathEffect(floatArrayOf(8f, 6f), 0f) }
          pieces += object : Piece { override val height = 14; override fun draw(c: Canvas, top: Float) { c.drawLine(0f, top + 7f, width.toFloat(), top + 7f, p) } }
        }
        "qr" -> {
          val m = QRCodeWriter().encode(b.getString("value"), BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 0))
          val dot = maxOf(1, b.optInt("px", 200) / m.width) // whole dots per module: a QR code must not be blurred
          val side = m.width * dot
          val p = Paint().apply { color = Color.BLACK }
          pieces += object : Piece {
            override val height = side + 16
            override fun draw(c: Canvas, top: Float) {
              val left = (width - side) / 2f
              for (y in 0 until m.height) for (x in 0 until m.width) if (m.get(x, y)) c.drawRect(left + x * dot, top + 8 + y * dot, left + (x + 1) * dot, top + 8 + (y + 1) * dot, p)
            }
          }
        }
        "barcode" -> {
          // Code 128 (chapter 34: a shelf label). Every bar is a whole number of dots wide, or a
          // scanner misreads it; the widest such that fits the paper, at most three dots.
          val m = MultiFormatWriter().encode(b.getString("value"), BarcodeFormat.CODE_128, 0, 1, mapOf(EncodeHintType.MARGIN to 0))
          val dot = minOf(3, maxOf(1, (width - 40) / m.width))
          val h = b.optInt("height", 70)
          val p = Paint().apply { color = Color.BLACK }
          pieces += object : Piece {
            override val height = h + 12
            override fun draw(c: Canvas, top: Float) {
              val left = (width - m.width * dot) / 2f
              for (x in 0 until m.width) if (m.get(x, 0)) c.drawRect(left + x * dot, top + 6, left + (x + 1) * dot, top + 6 + h, p)
            }
          }
        }
        "picture" -> {
          // The shop's logo, or a picture at the foot (chapter 29). A printer has black and
          // nothing: the picture is made into dots here, so that what is drawn is what prints.
          // A picture that is not on the device (not fetched yet, removed) is left out.
          val dots = picture(b.optString("src"), width * b.optInt("width", 100).coerceIn(10, 100) / 100)
          if (dots != null) pieces += object : Piece {
            override val height = dots.height + 12
            override fun draw(c: Canvas, top: Float) { c.drawBitmap(dots, (width - dots.width) / 2f, top + 6, null) }
          }
        }
        "feed" -> { val h = b.optInt("lines", 1) * 24; pieces += object : Piece { override val height = h; override fun draw(c: Canvas, top: Float) {} } }
      }
    }
    val bitmap = Bitmap.createBitmap(width, maxOf(1, pieces.sumOf { it.height }), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(Color.WHITE)
    var y = 0f
    for (p in pieces) { p.draw(canvas, y); y += p.height }
    return bitmap
  }
}
