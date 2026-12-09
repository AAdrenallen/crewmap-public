package app.crewmap.platform

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.google.android.gms.location.ActivityRecognitionResult
import com.google.android.gms.location.ActivityTransitionResult
import com.google.android.gms.location.DetectedActivity

/** Receives Activity Recognition updates (periodic detections + transitions) and forwards them to JS. */
class ActivityReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (ActivityRecognitionResult.hasResult(intent)) {
      val r = ActivityRecognitionResult.extractResult(intent) ?: return
      val a = r.mostProbableActivity
      publish(context, nameOf(a.type), a.confidence, r.time, transition = false)
    } else if (ActivityTransitionResult.hasResult(intent)) {
      val r = ActivityTransitionResult.extractResult(intent) ?: return
      for (e in r.transitionEvents) {
        if (e.transitionType == com.google.android.gms.location.ActivityTransition.ACTIVITY_TRANSITION_ENTER) {
          // elapsedRealtimeNanos → wall clock
          val wall = System.currentTimeMillis() - (android.os.SystemClock.elapsedRealtimeNanos() - e.elapsedRealTimeNanos) / 1_000_000
          publish(context, nameOf(e.activityType), 100, wall, transition = true)
        }
      }
    }
  }

  private fun publish(ctx: Context, activity: String, confidence: Int, t: Long, transition: Boolean) {
    val prefs = CrewmapBus.prefs(ctx)
    // Skip redundant disk writes & JS wakeups when periodic recognition keeps reporting "still".
    if (activity == "still" && prefs.getString("lastActivity", null) == "still") return
    prefs.edit()
      .putString("lastActivity", activity)
      .putInt("lastActivityConfidence", confidence)
      .putLong("lastActivityAt", t)
      .apply()
    val delivered = CrewmapBus.emit("onActivity", Bundle().apply {
      putString("activity", activity)
      putInt("confidence", confidence)
      putDouble("t", t.toDouble())
    })
    // D129: no JS to hear it (the process was killed, e.g. by the OEM) and the user shares: start the app headlessly.
    // tracking reads lastActivity at start; a start from an activity-transition broadcast falls under Android 12+'s
    // foreground-service exemptions, so the location service can come back without the user opening the app.
    // Transitions only (not the periodic detections), at most once per 10 min: a refused service start must not turn
    // every OEM kill into a stream of JS cold starts.
    val now = System.currentTimeMillis()
    if (transition && !delivered && activity != "still" && activity != "unknown" && prefs.getBoolean("sharingEnabled", false) &&
      now - prefs.getLong("activityBootAt", 0L) > 10 * 60_000L
    ) {
      prefs.edit().putLong("activityBootAt", now).apply()
      CrewmapSyncTaskService.start(ctx, "activity")
    }
  }

  companion object {
    fun nameOf(type: Int): String = when (type) {
      DetectedActivity.IN_VEHICLE -> "automotive"
      DetectedActivity.ON_BICYCLE -> "cycling"
      DetectedActivity.RUNNING -> "running"
      DetectedActivity.WALKING, DetectedActivity.ON_FOOT -> "walking"
      DetectedActivity.STILL -> "still"
      else -> "unknown"
    }
  }
}
