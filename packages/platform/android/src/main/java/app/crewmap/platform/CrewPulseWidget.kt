package app.crewmap.platform

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject

/**
 * Crew pulse home/lock-screen widget (D113). JS writes a small JSON (`{ v, title, rows: [{ n, i, s, f }] }`: names and
 * translated status words, never coordinates) to SharedPreferences and this provider redraws placed widgets. It never
 * schedules its own updates (`updatePeriodMillis=0`): it changes only when the app receives presence. With no data
 * (setting off, or never written) it shows a neutral "Open CrewMap". Light/dark colours come from `values-night`.
 */
class CrewPulseWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) render(context, manager, id)
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
    render(context, manager, id)
  }

  companion object {
    private const val PREFS = "crewmap.pulseWidget"
    private const val KEY_JSON = "json"
    private const val KEY_EMPTY = "empty"
    private const val MAX_JSON = 2048
    /** Below this height (dp) the widget is one row tall (4x1): four cells side by side. */
    private const val TALL_MIN_DP = 100

    private val CELLS = arrayOf(
      intArrayOf(R.id.crewmap_pulse_cell0, R.id.crewmap_pulse_icon0, R.id.crewmap_pulse_name0, R.id.crewmap_pulse_status0),
      intArrayOf(R.id.crewmap_pulse_cell1, R.id.crewmap_pulse_icon1, R.id.crewmap_pulse_name1, R.id.crewmap_pulse_status1),
      intArrayOf(R.id.crewmap_pulse_cell2, R.id.crewmap_pulse_icon2, R.id.crewmap_pulse_name2, R.id.crewmap_pulse_status2),
      intArrayOf(R.id.crewmap_pulse_cell3, R.id.crewmap_pulse_icon3, R.id.crewmap_pulse_name3, R.id.crewmap_pulse_status3),
    )

    fun set(ctx: Context, json: String): Boolean {
      if (json.length > MAX_JSON || runCatching { JSONObject(json) }.isFailure) return false
      prefs(ctx).edit().putString(KEY_JSON, json).apply()
      redraw(ctx)
      return true
    }

    fun clear(ctx: Context, label: String) {
      prefs(ctx).edit().remove(KEY_JSON).putString(KEY_EMPTY, label.take(40)).apply()
      redraw(ctx)
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Redraws placed widgets only; with none placed the data just waits in prefs for `onUpdate`. */
    private fun redraw(ctx: Context) {
      val manager = AppWidgetManager.getInstance(ctx) ?: return
      val ids = runCatching { manager.getAppWidgetIds(ComponentName(ctx, CrewPulseWidget::class.java)) }.getOrNull() ?: return
      for (id in ids) render(ctx, manager, id)
    }

    private fun icon(kind: String): Int = when (kind) {
      "car" -> R.drawable.crewmap_pulse_car
      "home" -> R.drawable.crewmap_pulse_home
      "music" -> R.drawable.crewmap_pulse_music
      "walk" -> R.drawable.crewmap_pulse_walk
      else -> R.drawable.crewmap_pulse_pin
    }

    private fun render(ctx: Context, manager: AppWidgetManager, id: Int) {
      val minH = runCatching { manager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT) }.getOrDefault(0)
      val tall = minH >= TALL_MIN_DP
      val v = RemoteViews(ctx.packageName, if (tall) R.layout.widget_crew_pulse else R.layout.widget_crew_pulse_wide)
      ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let { i ->
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        val pi = PendingIntent.getActivity(ctx, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        v.setOnClickPendingIntent(android.R.id.background, pi)
      }
      val p = prefs(ctx)
      val data = p.getString(KEY_JSON, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
      val rows = data?.optJSONArray("rows")
      if (data == null || rows == null || rows.length() == 0) {
        v.setViewVisibility(R.id.crewmap_pulse_list, View.GONE)
        v.setViewVisibility(R.id.crewmap_pulse_title, View.GONE)
        v.setViewVisibility(R.id.crewmap_pulse_empty, View.VISIBLE)
        val label = p.getString(KEY_EMPTY, null)
        if (!label.isNullOrBlank()) v.setTextViewText(R.id.crewmap_pulse_empty, label)
      } else {
        v.setViewVisibility(R.id.crewmap_pulse_empty, View.GONE)
        v.setViewVisibility(R.id.crewmap_pulse_list, View.VISIBLE)
        val title = data.optString("title")
        v.setViewVisibility(R.id.crewmap_pulse_title, if (tall && title.isNotBlank()) View.VISIBLE else View.GONE)
        v.setTextViewText(R.id.crewmap_pulse_title, title)
        for ((i, ids) in CELLS.withIndex()) {
          val r = if (i < rows.length()) rows.optJSONObject(i) else null
          if (r == null) {
            v.setViewVisibility(ids[0], if (tall) View.INVISIBLE else View.GONE)
            continue
          }
          v.setViewVisibility(ids[0], View.VISIBLE)
          v.setImageViewResource(ids[1], icon(r.optString("i")))
          v.setInt(ids[1], "setImageAlpha", if (r.optInt("f", 1) == 1) 255 else 110)
          v.setTextViewText(ids[2], r.optString("n"))
          v.setTextViewText(ids[3], r.optString("s"))
        }
      }
      runCatching { manager.updateAppWidget(id, v) }
    }
  }
}
