package app.crewmap.platform

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.media.MediaMetadata
import android.media.browse.MediaBrowser
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors

/** Players shown first in the picker (package-visibility `<queries>` in apps/mobile/plugins/withExternalNav.js). */
internal val KNOWN_PLAYERS = listOf(
  "com.spotify.music",
  "com.google.android.apps.youtube.music",
  "com.apple.android.music",
  "deezer.android.app",
  "com.amazon.mp3",
  "au.com.shiftyjelly.pocketcasts",
  "com.soundcloud.android",
  "com.aspiro.tidal",
  "com.qobuz.music",
  "com.maxmpz.audioplayer",
  "fm.player",
)

private val PLAYLIST_ACTION = Regex("playlist|radio|mix|station|next_list|skip_list", RegexOption.IGNORE_CASE)

/**
 * Now-playing bridge over the active media sessions. Allowed because CrewMap's NotificationListener holds
 * Notification Access. Track info only goes to the JS context on this device; nothing is logged or persisted except
 * the current cover in the app cache (privacy rule).
 */
internal class MediaBridge(private val ctx: Context) {
  private val main = Handler(Looper.getMainLooper())
  private val io = Executors.newSingleThreadExecutor()
  private val msm = ctx.getSystemService(Context.MEDIA_SESSION_SERVICE) as MediaSessionManager
  private val listener = ComponentName(ctx, NavStatusListener::class.java)
  private var current: MediaController? = null
  private var lastKey: String? = null
  private var artKey: String? = null
  private var artUri: String? = null
  private var running = false

  private val sessionsChanged = MediaSessionManager.OnActiveSessionsChangedListener { pick(it ?: emptyList()) }
  private val cb = object : MediaController.Callback() {
    override fun onPlaybackStateChanged(state: PlaybackState?) = publish()
    override fun onMetadataChanged(metadata: MediaMetadata?) = publish()
    override fun onSessionDestroyed() = refresh()
  }

  fun hasAccess(): Boolean =
    androidx.core.app.NotificationManagerCompat.getEnabledListenerPackages(ctx).contains(ctx.packageName)

  private fun isSelfPackage(pkg: String?): Boolean =
    pkg == null || pkg == ctx.packageName || pkg.startsWith("app.crewmap")

  private fun sessions(): List<MediaController> =
    if (!hasAccess()) emptyList()
    else runCatching { msm.getActiveSessions(listener) }.getOrDefault(emptyList()).filter { !isSelfPackage(it.packageName) }

  fun start() = main.post { startNow() }

  fun stop() = main.post { stopNow() }

  private fun startNow() {
    if (running || !hasAccess()) return
    running = runCatching { msm.addOnActiveSessionsChangedListener(sessionsChanged, listener, main) }.isSuccess
    refresh()
  }

  /** Module destroyed (JS reload): also end the cover-art thread, which would otherwise leak one per reload. */
  fun shutdown() {
    stopNow()
    io.shutdown()
  }

  fun stopNow() {
    if (!running) return
    running = false
    runCatching { msm.removeOnActiveSessionsChangedListener(sessionsChanged) }
    current?.unregisterCallback(cb)
    current = null
    lastKey = null
  }

  fun refresh() = pick(sessions())

  private fun isActive(st: PlaybackState?): Boolean =
    st?.state == PlaybackState.STATE_PLAYING || st?.state == PlaybackState.STATE_BUFFERING

  /** The preferred app's session when it has one, else the playing/buffering one, else the most recent external session (never CrewMap). */
  private fun pick(list: List<MediaController>) {
    val clean = list.filter { !isSelfPackage(it.packageName) }
    val pref = preferred()
    val next = clean.firstOrNull { it.packageName == pref }
      ?: clean.firstOrNull { isActive(it.playbackState) }
      ?: clean.firstOrNull()
    if (next?.sessionToken != current?.sessionToken) {
      current?.unregisterCallback(cb)
      current = next
      next?.registerCallback(cb, main)
    }
    publish()
  }

  fun snapshot(): Map<String, Any?>? {
    val c = current ?: sessions().firstOrNull() ?: return null
    val md = c.metadata
    val st = c.playbackState
    val playing = st?.state == PlaybackState.STATE_PLAYING || st?.state == PlaybackState.STATE_BUFFERING
    val acts = st?.actions ?: 0L
    val title = md?.getString(MediaMetadata.METADATA_KEY_TITLE) ?: md?.getString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE)
    val artist = md?.getString(MediaMetadata.METADATA_KEY_ARTIST) ?: md?.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST)
    return mapOf(
      "pkg" to c.packageName,
      "app" to labelOf(c.packageName),
      "title" to title,
      "artist" to artist,
      "art" to art(c.packageName, title, artist, md),
      "playing" to playing,
      "canPrev" to (acts and PlaybackState.ACTION_SKIP_TO_PREVIOUS != 0L),
      "canNext" to (acts and PlaybackState.ACTION_SKIP_TO_NEXT != 0L),
      "canNextPlaylist" to (playlistAction(st) != null),
      "duration" to md?.getLong(MediaMetadata.METADATA_KEY_DURATION)?.takeIf { it > 0 },
    )
  }

  private fun publish() {
    if (!running) return
    val s = snapshot()
    val key = s?.let { "${it["pkg"]}|${it["title"]}|${it["artist"]}|${it["playing"]}|${it["canNext"]}|${it["canPrev"]}|${it["canNextPlaylist"]}|${it["duration"]}" }
    if (key == lastKey) return
    lastKey = key
    CrewmapBus.emit("onMedia", Bundle().apply {
      if (s == null) {
        putBoolean("none", true)
        return@apply
      }
      putBoolean("none", false)
      putString("pkg", s["pkg"] as String)
      putString("app", s["app"] as String?)
      putString("title", s["title"] as String?)
      putString("artist", s["artist"] as String?)
      putString("art", s["art"] as String?)
      putBoolean("playing", s["playing"] as Boolean)
      putBoolean("canPrev", s["canPrev"] as Boolean)
      putBoolean("canNext", s["canNext"] as Boolean)
      putBoolean("canNextPlaylist", s["canNextPlaylist"] as Boolean)
      (s["duration"] as? Long)?.let { putDouble("duration", it.toDouble()) }
    })
  }

  /** One cover file in the app cache, overwritten per track, downscaled to 160 px off the UI thread. */
  private fun art(pkg: String, title: String?, artist: String?, md: MediaMetadata?): String? {
    val key = "$pkg|$title|$artist"
    if (key == artKey) return artUri
    artKey = key
    val bmp = md?.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART) ?: md?.getBitmap(MediaMetadata.METADATA_KEY_ART)
    artUri = md?.getString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI)?.takeIf { it.startsWith("http") || it.startsWith("file") }
    if (bmp != null) {
      // Scale straight to 160 px here (a private copy of a large cover was a full-size ARGB copy on the UI thread);
      // the session owns `bmp`, so the small one is always a new bitmap we may recycle.
      val h = (160f * bmp.height / bmp.width.coerceAtLeast(1)).toInt().coerceAtLeast(1)
      val small = runCatching {
        Bitmap.createScaledBitmap(bmp, 160, h, true).let { if (it === bmp) bmp.copy(Bitmap.Config.ARGB_8888, false) else it }
      }.getOrNull() ?: return artUri
      // After shutdown() (JS reload) a late publish must not throw RejectedExecutionException on the main thread.
      runCatching { io.execute {
        val uri = runCatching {
          val f = File(ctx.cacheDir, "nowplaying-${key.hashCode().toUInt()}.jpg")
          ctx.cacheDir.listFiles { x -> x.name.startsWith("nowplaying-") && x != f }?.forEach { it.delete() }
          FileOutputStream(f).use { small.compress(Bitmap.CompressFormat.JPEG, 85, it) }
          "file://${f.absolutePath}"
        }.getOrNull()
        small.recycle()
        if (uri != null) {
          main.post {
            if (artKey == key && artUri != uri) {
              artUri = uri
              lastKey = null
              publish()
            }
          }
        }
      } }.onFailure { small.recycle() }
    }
    return artUri
  }

  private fun playlistAction(st: PlaybackState?): PlaybackState.CustomAction? =
    st?.customActions?.firstOrNull { PLAYLIST_ACTION.containsMatchIn(it.action) || PLAYLIST_ACTION.containsMatchIn(it.name ?: "") }

  /** Sends a targeted MEDIA_PLAY button event to wake & resume a dormant music player (e.g. Spotify) in the background. */
  private fun wakePlayer(pkg: String): Boolean {
    val down = android.view.KeyEvent(android.view.KeyEvent.ACTION_DOWN, android.view.KeyEvent.KEYCODE_MEDIA_PLAY)
    val up = android.view.KeyEvent(android.view.KeyEvent.ACTION_UP, android.view.KeyEvent.KEYCODE_MEDIA_PLAY)
    @Suppress("DEPRECATION")
    val receivers = runCatching {
      ctx.packageManager.queryBroadcastReceivers(Intent(Intent.ACTION_MEDIA_BUTTON).setPackage(pkg), 0)
    }.getOrDefault(emptyList())
    val ri = receivers.firstOrNull()?.activityInfo
    if (ri != null) {
      val comp = ComponentName(ri.packageName, ri.name)
      runCatching {
        ctx.sendBroadcast(Intent(Intent.ACTION_MEDIA_BUTTON).setComponent(comp).putExtra(Intent.EXTRA_KEY_EVENT, down))
        ctx.sendBroadcast(Intent(Intent.ACTION_MEDIA_BUTTON).setComponent(comp).putExtra(Intent.EXTRA_KEY_EVENT, up))
      }
      main.postDelayed({ refresh() }, 700L)
      return true
    }
    // Fallback: launch the player app cleanly if it has no MediaButtonReceiver.
    val launch = ctx.packageManager.getLaunchIntentForPackage(pkg)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) ?: return false
    return runCatching { ctx.startActivity(launch) }.isSuccess
  }

  /** Returns false when the session is gone or the action isn't exposed (never controls CrewMap itself). */
  fun control(action: String): Boolean {
    val pref = preferred()
    val list = sessions()
    // Match pick() priority: preferred app's session first, else playing/buffering, else most recent external session.
    val c = (if (pref != null) list.firstOrNull { !isSelfPackage(it.packageName) && it.packageName == pref } else null)
      ?: list.firstOrNull { !isSelfPackage(it.packageName) && isActive(it.playbackState) }
      ?: list.firstOrNull { !isSelfPackage(it.packageName) }
    if (c == null) {
      val wakePkg = pref ?: installed().firstOrNull()?.get("pkg")
      if ((action == "play" || action == "toggle") && wakePkg != null) return wakePlayer(wakePkg)
      return false
    }
    val t = c.transportControls
    val st = c.playbackState
    when (action) {
      "play" -> t.play()
      "pause" -> t.pause()
      "toggle" -> if (isActive(st)) t.pause() else t.play()
      "next" -> t.skipToNext()
      "previous" -> t.skipToPrevious()
      "nextPlaylist" -> {
        val a = playlistAction(st) ?: return false
        t.sendCustomAction(a, a.extras)
      }
      else -> return false
    }
    return true
  }

  // --- Installed players + preference ------------------------------------------------------------------------------

  private var installedCache: List<Map<String, String>>? = null
  private var installedCacheAt = 0L

  fun installed(): List<Map<String, String>> {
    val now = android.os.SystemClock.elapsedRealtime()
    installedCache?.let { if (now - installedCacheAt < 60_000L) return it }
    val pm = ctx.packageManager
    val pkgs = LinkedHashSet<String>()
    KNOWN_PLAYERS.filter { pm.getLaunchIntentForPackage(it) != null }.forEach { pkgs.add(it) }
    runCatching {
      @Suppress("DEPRECATION")
      pm.queryIntentServices(Intent("android.media.browse.MediaBrowserService"), 0)
        .mapNotNull { it.serviceInfo?.packageName }
        .filter { it != ctx.packageName && pm.getLaunchIntentForPackage(it) != null }
        .forEach { pkgs.add(it) }
    }
    val out = pkgs.map { mapOf("pkg" to it, "label" to (labelOf(it) ?: it)) }
    installedCache = out
    installedCacheAt = now
    return out
  }

  private fun labelOf(pkg: String): String? = runCatching {
    val pm = ctx.packageManager
    @Suppress("DEPRECATION")
    pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
  }.getOrNull()

  fun preferred(): String? = CrewmapBus.prefs(ctx).getString("mediaApp", null)

  fun setPreferred(pkg: String?) {
    CrewmapBus.prefs(ctx).edit().apply { if (pkg == null) remove("mediaApp") else putString("mediaApp", pkg) }.apply()
    refresh()
  }

  /** Preferred app, else the app of the most recent session, else the first installed player. */
  fun target(pkg: String?): String? = pkg ?: preferred() ?: current?.packageName ?: sessions().firstOrNull()?.packageName
    ?: installed().firstOrNull()?.get("pkg")

  // --- In-app playlist / library / queue browsing -------------------------------------------------------------------

  private fun controllerFor(pkg: String?): MediaController? {
    val list = sessions()
    if (pkg != null) list.firstOrNull { it.packageName == pkg }?.let { return it }
    return current ?: list.firstOrNull()
  }

  /**
   * Returns browsable playlists/folders (via Android MediaBrowserService when exposed by the player) plus the active
   * session's Up Next queue items so CrewMap renders an integrated in-app player & playlist scroller.
   */
  fun browse(pkg: String?, parentId: String?, done: (List<Map<String, Any?>>) -> Unit) = main.post {
    val p = target(pkg) ?: return@post done(emptyList())
    val out = ArrayList<Map<String, Any?>>()
    if (parentId == null) {
      val ctrl = controllerFor(p)
      ctrl?.queue?.take(30)?.forEach { q ->
        val d = q.description
        val title = d.title?.toString()?.trim()
        if (!title.isNullOrEmpty()) {
          out.add(
            mapOf(
              "id" to q.queueId.toString(),
              "title" to title,
              "subtitle" to d.subtitle?.toString(),
              "art" to d.iconUri?.toString()?.takeIf { it.startsWith("http") || it.startsWith("content") || it.startsWith("file") },
              "kind" to "queue",
              "browsable" to false,
            ),
          )
        }
      }
    }
    @Suppress("DEPRECATION")
    val svc = runCatching {
      ctx.packageManager.queryIntentServices(Intent("android.media.browse.MediaBrowserService").setPackage(p), 0).firstOrNull()?.serviceInfo
    }.getOrNull()
    if (svc == null) return@post done(out)

    var finished = false
    var browser: MediaBrowser? = null
    val finish = { items: List<Map<String, Any?>> ->
      if (!finished) {
        finished = true
        runCatching { browser?.disconnect() }
        done(items + out)
      }
    }
    // Tells "could not be read" from "has none" (platform/src/media/android.ts).
    val failed = listOf(mapOf<String, Any?>("id" to "", "title" to "", "kind" to "failed", "browsable" to false))
    val timeout = Runnable { finish(failed) }
    main.postDelayed(timeout, 1800L)

    val conn = object : MediaBrowser.ConnectionCallback() {
      override fun onConnected() {
        val b = browser ?: return finish(failed)
        val targetParent = parentId ?: runCatching { b.root }.getOrNull()
        if (targetParent.isNullOrEmpty()) return finish(emptyList())
        b.subscribe(
          targetParent,
          object : MediaBrowser.SubscriptionCallback() {
            override fun onChildrenLoaded(pid: String, children: MutableList<MediaBrowser.MediaItem>) {
              main.removeCallbacks(timeout)
              val mapped = children.take(40).mapNotNull { item ->
                val d = item.description
                val id = d.mediaId ?: return@mapNotNull null
                val title = d.title?.toString()?.trim() ?: return@mapNotNull null
                mapOf(
                  "id" to id,
                  "title" to title,
                  "subtitle" to d.subtitle?.toString(),
                  "art" to d.iconUri?.toString()?.takeIf { it.startsWith("http") || it.startsWith("content") || it.startsWith("file") },
                  "kind" to if (item.isBrowsable) "folder" else "media",
                  "browsable" to item.isBrowsable,
                )
              }
              finish(mapped)
            }

            override fun onError(pid: String) {
              main.removeCallbacks(timeout)
              finish(failed)
            }
          },
        )
      }

      override fun onConnectionFailed() {
        main.removeCallbacks(timeout)
        finish(failed)
      }

      override fun onConnectionSuspended() {
        main.removeCallbacks(timeout)
        finish(failed)
      }
    }
    browser = runCatching { MediaBrowser(ctx, ComponentName(svc.packageName, svc.name), conn, null) }.getOrNull()
    if (browser == null) {
      main.removeCallbacks(timeout)
      finish(failed)
    } else {
      runCatching { browser.connect() }.onFailure {
        main.removeCallbacks(timeout)
        finish(failed)
      }
    }
  }

  /** Plays a queue track, MediaBrowser playlist/track, search query, or opens the external player cleanly (never 50/50 split). */
  fun playItem(activity: Activity?, pkg: String?, kind: String, id: String): Boolean {
    val p = target(pkg) ?: return false
    if (kind == "open") {
      val launch = ctx.packageManager.getLaunchIntentForPackage(p)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) ?: return false
      return runCatching { (activity ?: ctx).startActivity(launch) }.isSuccess
    }
    if (kind == "uri") return playUri(activity, p, id)
    val ctrl = controllerFor(p)
    if (ctrl != null) {
      val tc = ctrl.transportControls
      when (kind) {
        "queue" -> {
          val qid = id.toLongOrNull() ?: return false
          tc.skipToQueueItem(qid)
          return true
        }
        "media" -> {
          tc.playFromMediaId(id, null)
          return true
        }
        "search" -> {
          tc.playFromSearch(id, Bundle())
          return true
        }
      }
    }
    // If the player session isn't started yet and the user tapped a playlist/mix, fire MEDIA_PLAY_FROM_SEARCH without leaving CrewMap if possible, else launch player.
    if (kind == "search") {
      val searchIntent = Intent("android.media.action.MEDIA_PLAY_FROM_SEARCH")
        .setPackage(p)
        .putExtra(android.app.SearchManager.QUERY, id)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (searchIntent.resolveActivity(ctx.packageManager) != null && runCatching { (activity ?: ctx).startActivity(searchIntent) }.isSuccess) {
        return true
      }
    }
    return false
  }

  /**
   * D148: an exact song (`spotify:track:<id>`, an https song link) in the player's app. A running session that takes
   * ACTION_PLAY_FROM_URI plays it without leaving CrewMap; else the link opens in that app (ACTION_VIEW, package set,
   * so it never lands in a browser). False = the app cannot take it (the caller falls back to search).
   */
  private fun playUri(activity: Activity?, p: String, uri: String): Boolean {
    val u = runCatching { android.net.Uri.parse(uri) }.getOrNull() ?: return false
    val scheme = u.scheme?.lowercase()
    if (scheme != "spotify" && scheme != "https") return false
    val ctrl = sessions().firstOrNull { it.packageName == p }
    if (ctrl != null && ((ctrl.playbackState?.actions ?: 0L) and PlaybackState.ACTION_PLAY_FROM_URI) != 0L) {
      if (runCatching { ctrl.transportControls.playFromUri(u, Bundle()) }.isSuccess) return true
    }
    val view = Intent(Intent.ACTION_VIEW, u).setPackage(p).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (view.resolveActivity(ctx.packageManager) == null) return false
    return runCatching { (activity ?: ctx).startActivity(view) }.isSuccess
  }

  /**
   * Crew music queue (D92): plays a song by search in the player's own app, no account or paid API. A running session
   * that supports ACTION_PLAY_FROM_SEARCH gets transportControls.playFromSearch (no activity start: works while
   * CrewMap is in the background); otherwise MEDIA_PLAY_FROM_SEARCH with the audio focus + title/artist extras starts
   * the app. Returns "session", "intent" or "none".
   */
  fun playSearch(activity: Activity?, pkg: String?, query: String, title: String?, artist: String?): String {
    val extras = Bundle().apply {
      putString(android.provider.MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/audio")
      if (!title.isNullOrBlank()) putString(android.provider.MediaStore.EXTRA_MEDIA_TITLE, title)
      if (!artist.isNullOrBlank()) putString(android.provider.MediaStore.EXTRA_MEDIA_ARTIST, artist)
      putString(android.app.SearchManager.QUERY, query)
    }
    val p = target(pkg)
    val ctrl = sessions().firstOrNull { it.packageName == p }
    if (ctrl != null && ((ctrl.playbackState?.actions ?: 0L) and PlaybackState.ACTION_PLAY_FROM_SEARCH) != 0L) {
      if (runCatching { ctrl.transportControls.playFromSearch(query, extras) }.isSuccess) return "session"
    }
    val intent = Intent(android.provider.MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH)
      .putExtras(extras)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (p != null) intent.setPackage(p)
    if (intent.resolveActivity(ctx.packageManager) == null) return "none"
    return if (runCatching { (activity ?: ctx).startActivity(intent) }.isSuccess) "intent" else "none"
  }

  // --- Split screen -------------------------------------------------------------------------------------------------

  /**
   * Opens the player in the adjacent multi-window pane (Android 7+). Resolves "split" when CrewMap ends up in
   * multi-window, "app" when the system opened it full screen instead (then the bubble is shown if permitted), "none"
   * when no player could be opened.
   */
  fun openSplit(activity: Activity?, pkg: String?, done: (String) -> Unit) = main.post { openSplitNow(activity, pkg, done) }

  private fun openSplitNow(activity: Activity?, pkg: String?, done: (String) -> Unit) {
    val p = target(pkg) ?: return done("none")
    val launch = ctx.packageManager.getLaunchIntentForPackage(p) ?: return done("none")
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT)
    val ok = runCatching { (activity ?: ctx).startActivity(launch) }.isSuccess
    if (!ok) return done("none")
    if (activity == null) return done("app")
    main.postDelayed({
      if (activity.isInMultiWindowMode) {
        done("split")
      } else {
        if (NavOverlay.canDraw(ctx)) NavOverlay.show(ctx)
        done("app")
      }
    }, 900)
  }

}
