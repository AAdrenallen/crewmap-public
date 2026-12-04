package app.crewmap.platform

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.lang.ref.WeakReference

/**
 * Full-screen crewmate SOS (D80), shown over the lock screen like an incoming call: sender, distance, Route, Dismiss,
 * and a small "Mute SOS from <name>". Views are built in code (no AppCompat, no layout XML). Route and Mute dismiss the
 * keyguard, then open the app on the deep link JS passed in; Dismiss removes the alarm notification.
 */
class SosAlertActivity : Activity() {
  private var spec: JSONObject? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    bind(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    bind(intent)
  }

  override fun onDestroy() {
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  private fun bind(i: Intent?) {
    val s = i?.getStringExtra(SosAlert.EXTRA_SPEC)?.let { runCatching { JSONObject(it) }.getOrNull() }
    if (s == null) {
      finish()
      return
    }
    spec = s
    current = WeakReference(this)
    setContentView(build(s))
  }

  private fun key() = spec?.optString("key") ?: ""

  private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

  private fun build(s: JSONObject): LinearLayout {
    val red = Color.rgb(0xC6, 0x28, 0x28)
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(red)
      setPadding(dp(24f), dp(48f), dp(24f), dp(48f))
    }
    val title = TextView(this).apply {
      text = s.optString("title")
      setTextColor(Color.WHITE)
      textSize = 34f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    }
    root.addView(title)
    val body = s.optString("body")
    if (body.isNotEmpty()) {
      root.addView(TextView(this).apply {
        text = body
        setTextColor(Color.WHITE)
        textSize = 22f
        gravity = Gravity.CENTER
        setPadding(0, dp(12f), 0, 0)
      })
    }
    val spacer = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(64f)).apply { topMargin = dp(40f) }
    root.addView(button(s.optString("routeLabel"), Color.WHITE, red, filled = true) { open(s.optString("routeUrl")) }, spacer)
    val next = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(64f)).apply { topMargin = dp(16f) }
    root.addView(button(s.optString("dismissLabel"), Color.WHITE, Color.WHITE, filled = false) { dismiss() }, next)
    val small = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(48f)).apply { topMargin = dp(32f) }
    root.addView(TextView(this).apply {
      text = s.optString("muteLabel")
      setTextColor(Color.WHITE)
      textSize = 16f
      gravity = Gravity.CENTER
      setPadding(dp(16f), 0, dp(16f), 0)
      contentDescription = text
      setOnClickListener { open(s.optString("muteUrl")) }
    }, small)
    return root
  }

  private fun button(label: String, bg: Int, fg: Int, filled: Boolean, onClick: () -> Unit) = TextView(this).apply {
    text = label
    textSize = 22f
    typeface = Typeface.DEFAULT_BOLD
    gravity = Gravity.CENTER
    contentDescription = label
    background = GradientDrawable().apply {
      cornerRadius = dp(32f).toFloat()
      if (filled) setColor(bg) else setStroke(dp(2f), bg)
    }
    setTextColor(if (filled) fg else bg)
    setOnClickListener { onClick() }
  }

  private fun dismiss() {
    SosAlert.cancel(applicationContext, key())
    finish()
  }

  /** Stops the alarm, unlocks (the user confirms on the keyguard), then opens the app on [url]. */
  private fun open(url: String) {
    SosAlert.cancelNotification(applicationContext, key())
    val launch = {
      if (url.isNotEmpty()) {
        val i = Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { startActivity(i) }
      }
      finish()
    }
    val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (!km.isKeyguardLocked) {
      launch()
      return
    }
    km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() = launch()
    })
  }

  companion object {
    private var current: WeakReference<SosAlertActivity>? = null

    /** Closes the screen if it shows this sender's SOS (stop, expiry, mute). */
    fun finishFor(key: String) {
      val a = current?.get() ?: return
      if (a.key() == key) a.runOnUiThread { a.finish() }
    }
  }
}
