package app.crewmap.platform

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle

/**
 * Default-network callback for the dead-zone outbox (D106/D108): emits `onNetwork` on available / lost / capability
 * changes, so a flush starts the moment the network validates (1-bar recovery) instead of waiting for a polled state.
 * No location flag: this callback never reads Wi-Fi names. Registered only while JS listens (`start` / `stop`).
 */
internal class NetWatch(ctx: Context, private val emit: (Bundle) -> Unit) {
  private val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  private var cb: ConnectivityManager.NetworkCallback? = null
  /** Last emitted (internet, validated, transport, signal band): RSSI and bandwidth churn must not wake JS. */
  private var last: String? = null

  @Synchronized
  fun start(): Boolean {
    if (cb != null) return true
    val c = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        send(describe("available", cm.getNetworkCapabilities(network)))
      }

      override fun onLost(network: Network) {
        // A handover may already have a new default network: report it rather than a blanket "offline".
        val next = cm.activeNetwork?.takeIf { it != network }?.let { cm.getNetworkCapabilities(it) }
        send(describe(if (next == null) "lost" else "caps", next))
      }

      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        send(describe("caps", caps))
      }
    }
    return runCatching { cm.registerDefaultNetworkCallback(c) }.onSuccess { cb = c }.isSuccess
  }

  @Synchronized
  fun stop() {
    cb?.let { runCatching { cm.unregisterNetworkCallback(it) } }
    cb = null
    last = null
  }

  @Synchronized
  private fun send(b: Bundle) {
    // Dedup on connectivity/transport state only (not signal dBm, which oscillates on 1-bar cellular and wakes JS).
    val key = "${b.getString("kind") == "lost"}|${b.getBoolean("internet")}|${b.getBoolean("validated")}|${b.getString("transport")}"
    if (key == last) return
    last = key
    emit(b)
  }

  fun current(): Bundle = describe("current", cm.activeNetwork?.let { cm.getNetworkCapabilities(it) })

  private fun describe(kind: String, caps: NetworkCapabilities?): Bundle = Bundle().apply {
    putString("kind", kind)
    putBoolean("internet", caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true)
    putBoolean("validated", caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true)
    putString("transport", transport(caps))
    // RSSI-like strength (dBm for Wi-Fi/cellular), Integer.MIN_VALUE when the network does not report it.
    val signal = if (caps != null && Build.VERSION.SDK_INT >= 29) caps.signalStrength else Int.MIN_VALUE
    if (signal != Int.MIN_VALUE) putInt("signal", signal)
    putDouble("t", System.currentTimeMillis().toDouble())
  }

  private fun transport(caps: NetworkCapabilities?): String = when {
    caps == null -> "none"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
    else -> "other"
  }
}
