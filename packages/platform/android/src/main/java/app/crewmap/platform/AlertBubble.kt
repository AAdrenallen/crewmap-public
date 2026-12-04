package app.crewmap.platform

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.DisplayMetrics
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Transient alert bubble drawn over other apps (Waze / Google Maps) while driving (D85). JS decides what to show and
 * when (one alert at a time, queued and coalesced in `@crewmap/shared/alertBubble`); this object only draws it.
 *
 * - Process-scoped like [NavOverlay]: the location foreground service keeps the process alive while driving. Process
 *   death takes the window with it, and the module's OnDestroy removes it on a JS reload, so no bubble is orphaned.
 * - Auto-hides natively after `durationMs` (2–15 s) even if no JS runs, then emits `onAlertBubble` {key, reason}.
 * - Always pinned to the left or right edge and to the top 30 % or bottom 30 % band, at most 60 % of the screen wide,
 *   so it never covers the centre of the screen; a drag moves it and release snaps it back to the nearest edge/band
 *   (remembered).
 * - Android 12+: the window is opaque, only as large as its content and not touch-modal, so untrusted-touch blocking
 *   never applies to the navigation app underneath. Tapping opens CrewMap while the bubble is still visible (holding
 *   SYSTEM_ALERT_WINDOW with a visible overlay is what exempts the start from background-activity-launch limits on 14+).
 * - Permission revoked: `canDrawOverlays` is checked on every show and every add/update runs in runCatching; a failure
 *   ends the alert with reason `failed`.
 */
internal object AlertBubble {
  private const val MIN_MS = 2_000L
  private const val MAX_MS = 15_000L
  private const val AFTER_DRAG_MS = 3_000L
  private const val TOP_BAND = 0.30f
  private const val BOTTOM_BAND = 0.70f
  private const val MAX_WIDTH_FRACTION = 0.60f

  private val main = Handler(Looper.getMainLooper())
  private var root: FrameLayout? = null
  private var params: WindowManager.LayoutParams? = null
  private var key: String? = null
  private var url: String? = null
  private var right = true
  private val timeout = Runnable { end("timeout") }

  fun show(ctx: Context, json: String): Boolean {
    val app = ctx.applicationContext
    if (!Settings.canDrawOverlays(app)) return false
    val s = runCatching { JSONObject(json) }.getOrNull() ?: return false
    val k = str(s, "key") ?: return false
    main.post { present(app, s, k) }
    return true
  }

  /** Removes the bubble without an end event (JS asked for it). */
  fun hide() {
    main.post {
      main.removeCallbacks(timeout)
      remove()
    }
  }

  private fun wm(ctx: Context) = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager

  private fun dp(ctx: Context, v: Float) =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.resources.displayMetrics).roundToInt()

  private fun str(s: JSONObject, name: String): String? =
    if (!s.has(name) || s.isNull(name)) null else s.optString(name).takeIf { it.isNotEmpty() }

  private fun screen(ctx: Context): Pair<Int, Int> {
    val measured = runCatching {
      val w = wm(ctx)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val b = w.currentWindowMetrics.bounds
        b.width() to b.height()
      } else {
        val m = DisplayMetrics()
        @Suppress("DEPRECATION")
        w.defaultDisplay.getRealMetrics(m)
        m.widthPixels to m.heightPixels
      }
    }.getOrNull()
    if (measured != null && measured.first > 0 && measured.second > 0) return measured
    val d = ctx.resources.displayMetrics
    return d.widthPixels to d.heightPixels
  }

  private fun emitEnd(k: String, reason: String) {
    CrewmapBus.emit("onAlertBubble", Bundle().apply {
      putString("key", k)
      putString("reason", reason)
    })
  }

  private fun remove() {
    root?.let { r -> runCatching { wm(r.context).removeViewImmediate(r) } }
    root = null
    params = null
    key = null
    url = null
  }

  private fun end(reason: String) {
    val k = key ?: return
    main.removeCallbacks(timeout)
    remove()
    emitEnd(k, reason)
  }

  private fun present(ctx: Context, s: JSONObject, k: String) {
    main.removeCallbacks(timeout)
    if (!Settings.canDrawOverlays(ctx)) {
      remove()
      emitEnd(k, "failed")
      return
    }
    val (sw, sh) = screen(ctx)
    val maxW = min(dp(ctx, 320f), (sw * MAX_WIDTH_FRACTION).toInt())
    val r = root ?: FrameLayout(ctx).also { attachTouch(ctx, it) }
    r.removeAllViews()
    val title = str(s, "title").orEmpty()
    val body = str(s, "body")
    r.addView(card(ctx, s, title, body, maxW))
    r.contentDescription = listOfNotNull(title, body).joinToString(". ")
    r.measure(
      View.MeasureSpec.makeMeasureSpec(maxW, View.MeasureSpec.AT_MOST),
      View.MeasureSpec.makeMeasureSpec(sh, View.MeasureSpec.AT_MOST),
    )
    val fresh = root == null
    val p = params ?: newParams()
    if (fresh) {
      val prefs = CrewmapBus.prefs(ctx)
      right = prefs.getBoolean("bubbleRight", true)
      p.y = (prefs.getFloat("bubbleY", 0.08f) * sh).roundToInt()
    }
    place(ctx, p, r.measuredWidth, r.measuredHeight, p.y, sw, sh)
    val ok = if (fresh) {
      runCatching { wm(ctx).addView(r, p) }.isSuccess
    } else {
      // The system may have dropped the window (permission revoked and granted again): re-add once.
      runCatching { wm(ctx).updateViewLayout(r, p) }.isSuccess ||
        run {
          runCatching { wm(ctx).removeViewImmediate(r) }
          runCatching { wm(ctx).addView(r, p) }.isSuccess
        }
    }
    if (!ok) {
      root = null
      params = null
      key = null
      url = null
      emitEnd(k, "failed")
      return
    }
    root = r
    params = p
    if (key != k) r.announceForAccessibility(r.contentDescription)
    key = k
    url = str(s, "url")
    val dur = s.optLong("durationMs", 5_000L)
    if (dur in 1L..MAX_MS) {
      main.postDelayed(timeout, dur.coerceIn(MIN_MS, MAX_MS))
    }
  }

  private fun newParams() = WindowManager.LayoutParams(
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
    PixelFormat.TRANSLUCENT,
  ).apply {
    gravity = Gravity.TOP or Gravity.START
    alpha = 1f
  }

  /** Pins x to the current edge and y into the nearest allowed band (top or bottom), away from the screen centre. */
  private fun place(ctx: Context, p: WindowManager.LayoutParams, w: Int, h: Int, wantY: Int, sw: Int, sh: Int) {
    val m = dp(ctx, 12f)
    p.x = if (right) max(m, sw - w - m) else m
    val topMax = max(m, (sh * TOP_BAND).toInt() - h)
    val bottomMin = (sh * BOTTOM_BAND).toInt()
    // Clear of the navigation bar and the nav app's own bottom sheet.
    val bottomMax = max(bottomMin, sh - h - dp(ctx, 120f))
    p.y = if (wantY + h / 2 < sh / 2) wantY.coerceIn(m, topMax) else wantY.coerceIn(bottomMin, bottomMax)
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun attachTouch(ctx: Context, r: FrameLayout) {
    val slop = ViewConfiguration.get(ctx).scaledTouchSlop
    var downX = 0f
    var downY = 0f
    var startX = 0
    var startY = 0
    var dragging = false
    r.setOnClickListener { tap(ctx) }
    r.setOnTouchListener { v, e ->
      val p = params ?: return@setOnTouchListener false
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = e.rawX
          downY = e.rawY
          startX = p.x
          startY = p.y
          dragging = false
          true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = e.rawX - downX
          val dy = e.rawY - downY
          if (!dragging && (abs(dx) > slop || abs(dy) > slop)) {
            dragging = true
            main.removeCallbacks(timeout)
          }
          if (dragging) {
            p.x = startX + dx.roundToInt()
            p.y = startY + dy.roundToInt()
            runCatching { wm(ctx).updateViewLayout(v, p) }
          }
          true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          if (dragging) {
            dragging = false
            snap(ctx, v, p)
            main.removeCallbacks(timeout)
            main.postDelayed(timeout, AFTER_DRAG_MS)
          } else if (e.actionMasked == MotionEvent.ACTION_UP) {
            v.performClick()
          }
          true
        }
        else -> false
      }
    }
  }

  private fun snap(ctx: Context, v: View, p: WindowManager.LayoutParams) {
    val (sw, sh) = screen(ctx)
    right = p.x + v.width / 2 > sw / 2
    place(ctx, p, v.width, v.height, p.y, sw, sh)
    runCatching { wm(ctx).updateViewLayout(v, p) }
    if (sh > 0) CrewmapBus.prefs(ctx).edit().putBoolean("bubbleRight", right).putFloat("bubbleY", p.y.toFloat() / sh).apply()
  }

  /** Opens CrewMap (the alert's deep link when it has one) while the bubble is still on screen, then ends it. */
  private fun tap(ctx: Context) {
    if (key == null) return
    val deep = url?.let { u ->
      runCatching {
        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u)).setPackage(ctx.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }.isSuccess
    } ?: false
    if (!deep) {
      ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let { i ->
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        runCatching { ctx.startActivity(i) }
      }
    }
    end("tap")
  }

  private fun parseColor(s: String?, fallback: Int) = runCatching { Color.parseColor(s) }.getOrDefault(fallback)

  private fun card(ctx: Context, s: JSONObject, title: String, body: String?, maxW: Int): View {
    val sos = str(s, "kind") == "sos"
    val accent = parseColor(str(s, "color"), Color.parseColor("#4F5BFF"))
    val row = LinearLayout(ctx).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(ctx, 48f)
      setPadding(dp(ctx, 12f), dp(ctx, 8f), dp(ctx, 14f), dp(ctx, 8f))
      background = GradientDrawable().apply {
        setColor(Color.parseColor(if (sos) "#C8102E" else "#151B2B"))
        cornerRadius = dp(ctx, 16f).toFloat()
        setStroke(dp(ctx, 2f), if (sos) Color.WHITE else accent)
      }
    }
    row.addView(
      View(ctx).apply {
        background = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(if (sos) Color.WHITE else accent)
        }
      },
      LinearLayout.LayoutParams(dp(ctx, 12f), dp(ctx, 12f)).apply { marginEnd = dp(ctx, 10f) },
    )
    val count = s.optInt("count", 1)
    val badge = if (count > 1) "×$count" else null
    // Text column width: the card's cap minus padding, dot and badge.
    val textMax = max(dp(ctx, 80f), maxW - dp(ctx, if (badge != null) 96f else 56f))
    val col = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
    col.addView(text(ctx, title, 14f, true, Color.WHITE, 1, textMax))
    if (body != null) col.addView(text(ctx, body, 13f, false, Color.parseColor(if (sos) "#FFE5E8" else "#D5DAE6"), 2, textMax))
    row.addView(col)
    if (badge != null) {
      row.addView(text(ctx, badge, 13f, true, Color.WHITE, 1, dp(ctx, 48f)).apply { setPadding(dp(ctx, 8f), 0, 0, 0) })
    }
    return row
  }

  private fun text(ctx: Context, s: String, sp: Float, bold: Boolean, color: Int, lines: Int, maxW: Int) = TextView(ctx).apply {
    text = s
    setTextColor(color)
    setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
    if (bold) typeface = Typeface.DEFAULT_BOLD
    maxLines = lines
    ellipsize = TextUtils.TruncateAt.END
    maxWidth = maxW
  }
}
