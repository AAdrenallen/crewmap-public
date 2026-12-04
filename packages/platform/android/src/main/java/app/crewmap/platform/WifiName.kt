package app.crewmap.platform

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The connected Wi-Fi name, read on demand for the D105 ghost heartbeat place match (D108). Needs location permission,
 * which CrewMap already holds; it never prompts (no permission → null). The name goes to JS in-process only, where
 * it is hashed with a per-device salt at once; it is never stored, logged or sent.
 */
internal object WifiName {
  private const val TIMEOUT_MS = 1500L

  fun read(ctx: Context, done: (String?) -> Unit) {
    if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
      done(null)
      return
    }
    if (Build.VERSION.SDK_INT < 31) {
      done(runCatching { legacy(ctx) }.getOrNull())
      return
    }
    // Android 12+: the active network's WifiInfo is redacted unless a callback asks for location info.
    val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    // Fast-path: if not on Wi-Fi, return immediately instead of waiting TIMEOUT_MS (1.5 s) on cellular.
    val activeCaps = cm.activeNetwork?.let { cm.getNetworkCapabilities(it) }
    if (activeCaps == null || !activeCaps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
      done(null)
      return
    }
    val main = Handler(Looper.getMainLooper())
    val finished = AtomicBoolean(false)
    lateinit var cb: ConnectivityManager.NetworkCallback
    val finish = { name: String? ->
      if (finished.compareAndSet(false, true)) {
        runCatching { cm.unregisterNetworkCallback(cb) }
        done(name)
      }
    }
    cb = object : ConnectivityManager.NetworkCallback(FLAG_INCLUDE_LOCATION_INFO) {
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        finish(clean((caps.transportInfo as? WifiInfo)?.ssid))
      }
    }
    val req = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
    if (runCatching { cm.registerNetworkCallback(req, cb, main) }.isFailure) {
      finished.set(true)
      done(null)
      return
    }
    // Not on Wi-Fi: no callback ever fires.
    main.postDelayed({ finish(null) }, TIMEOUT_MS)
  }

  @Suppress("DEPRECATION")
  private fun legacy(ctx: Context): String? {
    val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    return clean(wm.connectionInfo?.ssid)
  }

  private fun clean(raw: String?): String? {
    val s = raw?.trim()?.removeSurrounding("\"") ?: return null
    return if (s.isEmpty() || s == "<unknown ssid>") null else s
  }
}
