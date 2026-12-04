package app.crewmap.platform

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import kotlin.math.sqrt

/**
 * Linear acceleration magnitude for the driving motion pipeline (D108): `TYPE_LINEAR_ACCELERATION` (fused, gravity
 * removed) or, when the phone lacks it, `TYPE_ACCELEROMETER` minus a low-pass gravity estimate. Samples arrive on a
 * private HandlerThread with hardware batching (`maxReportLatency`) and cross the bridge as one `onImu` batch every
 * ~250 ms instead of one JS event per sample. Only runs between `start` and `stop` (JS starts it while driving).
 */
internal class ImuStream(private val ctx: Context, private val emit: (Bundle) -> Unit) : SensorEventListener {
  private val sm = ctx.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private var thread: HandlerThread? = null
  private var handler: Handler? = null
  private var raw = false
  private val gravity = FloatArray(3)
  private var gravitySeeded = false
  private val ts = ArrayList<Double>(64)
  private val ms = ArrayList<Double>(64)
  private var lastFlush = 0L

  fun source(): String? = when {
    sm.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION) != null -> "linear"
    sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null -> "accel"
    else -> null
  }

  @Synchronized
  fun start(hz: Double): Boolean {
    stop()
    val linear = sm.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)
    val sensor = linear ?: sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return false
    raw = linear == null
    gravitySeeded = false
    val t = HandlerThread("crewmap-imu").also { it.start() }
    val h = Handler(t.looper)
    thread = t
    handler = h
    lastFlush = SystemClock.elapsedRealtime()
    val periodUs = (1_000_000.0 / hz.coerceIn(1.0, 50.0)).toInt()
    val ok = sm.registerListener(this, sensor, periodUs, MAX_LATENCY_US, h)
    if (!ok) stop()
    return ok
  }

  @Synchronized
  fun stop() {
    runCatching { sm.unregisterListener(this) }
    thread?.quitSafely()
    thread = null
    handler = null
    ts.clear()
    ms.clear()
  }

  // Lock only around buffer mutations; emit() runs outside the lock so stop() never blocks on JS bridge.
  override fun onSensorChanged(e: SensorEvent) {
    if (handler == null) return
    var x = e.values[0]
    var y = e.values[1]
    var z = e.values[2]
    if (raw) {
      if (!gravitySeeded) {
        gravity[0] = x; gravity[1] = y; gravity[2] = z
        gravitySeeded = true
      }
      gravity[0] = ALPHA * gravity[0] + (1 - ALPHA) * x
      gravity[1] = ALPHA * gravity[1] + (1 - ALPHA) * y
      gravity[2] = ALPHA * gravity[2] + (1 - ALPHA) * z
      x -= gravity[0]; y -= gravity[1]; z -= gravity[2]
    }
    val now = SystemClock.elapsedRealtime()
    var flush: Bundle? = null
    synchronized(this) {
      if (handler == null) return
      val ageMs = (SystemClock.elapsedRealtimeNanos() - e.timestamp) / 1_000_000.0
      ts.add(System.currentTimeMillis() - ageMs)
      ms.add(sqrt((x * x + y * y + z * z).toDouble()))
      if (now - lastFlush >= FLUSH_MS || ts.size >= 64) {
        lastFlush = now
        flush = Bundle().apply {
          putDoubleArray("t", ts.toDoubleArray())
          putDoubleArray("m", ms.toDoubleArray())
          putString("src", if (raw) "accel" else "linear")
        }
        ts.clear()
        ms.clear()
      }
    }
    flush?.let(emit)
  }

  override fun onAccuracyChanged(s: Sensor?, accuracy: Int) = Unit

  private companion object {
    const val MAX_LATENCY_US = 200_000
    const val FLUSH_MS = 250L
    /** Low-pass weight for the gravity estimate (≈ 0.5 s time constant at 20 Hz). */
    const val ALPHA = 0.9f
  }
}
