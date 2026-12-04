package app.crewmap.platform

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import org.json.JSONObject

/**
 * Crewmate SOS as an incoming-call style alert (D80). A MAX-priority, insistent notification on the `sosAlarm` channel
 * (created by expo-notifications in JS with ALARM usage + DND bypass) carrying a full-screen intent to
 * [SosAlertActivity], which shows over the lock screen and turns the screen on. Android 14+ only allows the
 * full-screen intent after the user grants it; without the grant the same notification is a heads-up.
 * All labels arrive translated from JS.
 */
internal object SosAlert {
  private const val CHANNEL = "sosAlarm"
  private const val TAG_PREFIX = "crewmap-sos:"
  const val EXTRA_SPEC = "app.crewmap.platform.SOS_SPEC"

  private fun nm(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  fun canFullScreen(ctx: Context): Boolean =
    if (Build.VERSION.SDK_INT >= 34) nm(ctx).canUseFullScreenIntent() else true

  fun requestFullScreen(ctx: Context): Boolean {
    if (Build.VERSION.SDK_INT < 34) return false
    val i = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${ctx.packageName}"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return runCatching { ctx.startActivity(i) }.isSuccess
  }

  fun hasDndAccess(ctx: Context): Boolean = nm(ctx).isNotificationPolicyAccessGranted

  fun requestDndAccess(ctx: Context): Boolean {
    val i = Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return runCatching { ctx.startActivity(i) }.isSuccess
  }

  fun show(ctx: Context, json: String): Boolean {
    val spec = runCatching { JSONObject(json) }.getOrNull() ?: return false
    val key = spec.optString("key").takeIf { it.isNotEmpty() } ?: return false
    // Posting to a missing channel is dropped silently; report failure so JS falls back to the expo alarm.
    if (nm(ctx).getNotificationChannel(CHANNEL) == null) return false
    val screen = Intent(ctx, SosAlertActivity::class.java)
      .putExtra(EXTRA_SPEC, json)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val pi = PendingIntent.getActivity(
      ctx, key.hashCode(), screen, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val b = NotificationCompat.Builder(ctx, CHANNEL)
      .setSmallIcon(smallIcon(ctx))
      .setContentTitle(spec.optString("title"))
      .setContentText(spec.optString("body"))
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setContentIntent(pi)
    // Same end as the receiver inbox (D73): the alarm cannot outlive a sender who went silent.
    val left = spec.optLong("expiresAt", 0L) - System.currentTimeMillis()
    if (left > 0) b.setTimeoutAfter(left)
    if (canFullScreen(ctx)) b.setFullScreenIntent(pi, true)
    val n = b.build()
    // Ring until the user acts, like an incoming call.
    n.flags = n.flags or Notification.FLAG_INSISTENT
    return runCatching { nm(ctx).notify(TAG_PREFIX + key, 1, n) }.isSuccess
  }

  fun cancel(ctx: Context, key: String) {
    cancelNotification(ctx, key)
    SosAlertActivity.finishFor(key)
  }

  /** Stops the ringing only (the screen stays up, e.g. while the keyguard is being dismissed). */
  fun cancelNotification(ctx: Context, key: String) {
    runCatching { nm(ctx).cancel(TAG_PREFIX + key, 1) }
  }

  private fun smallIcon(ctx: Context): Int {
    val id = ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName)
    return if (id != 0) id else ctx.applicationInfo.icon
  }
}
