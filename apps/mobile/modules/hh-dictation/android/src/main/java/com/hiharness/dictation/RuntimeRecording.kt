package com.hiharness.dictation

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioRouting
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.util.Base64
import kotlin.math.log10

internal interface CaptureSession {
  val id: String
  val isListening: Boolean
  fun start(allowOnline: Boolean)
  fun finish()
  fun interrupt()
  fun cancel()
  fun fail(reason: String)
}

internal fun pcmLevel(samples: ShortArray, count: Int): Float {
  if (count == 0) return 0f
  var energy = 0.0
  for (i in 0 until count) {
    val sample = samples[i] / 32768.0
    energy += sample * sample
  }
  return ((10 * log10((energy / count).coerceAtLeast(1e-12)) + 56) / 46).toFloat().coerceIn(0f, 1f)
}

internal fun pcmBytes(samples: ShortArray, count: Int): ByteArray {
  val bytes = ByteArray(count * 2)
  for (i in 0 until count) {
    bytes[2 * i] = samples[i].toByte()
    bytes[2 * i + 1] = (samples[i].toInt() shr 8).toByte()
  }
  return bytes
}

// Only the recording thread reads AudioRecord. The main thread stops it and
// waits for a terminal event after all previously read samples are delivered.
internal class RuntimeRecording(
  override val id: String,
  private val rate: Int,
  private val emit: (Map<String, Any>) -> Unit
) : CaptureSession {
  private val main = Handler(Looper.getMainLooper())
  private var recorder: AudioRecord? = null
  private var closed = false
  @Volatile private var stopping = false
  override val isListening get() = recorder != null && !stopping
  private val timeout = Runnable { fail("timeout") }
  private var route: Int? = null
  private val routing = AudioRouting.OnRoutingChangedListener { input ->
    val next = input.routedDevice?.id
    if (route != null && next != route) interrupt()
    route = next
  }

  override fun start(allowOnline: Boolean) {
    if (closed || recorder != null) return
    if (rate != 16000 && rate != 24000) return fail("unsupported")
    val channel = AudioFormat.CHANNEL_IN_MONO
    val format = AudioFormat.ENCODING_PCM_16BIT
    try {
      val min = AudioRecord.getMinBufferSize(rate, channel, format)
      if (min <= 0) return fail("noInput")
      val mic = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, channel, format, maxOf(min, rate))
      recorder = mic
      check(mic.state == AudioRecord.STATE_INITIALIZED && mic.sampleRate == rate)
      mic.startRecording()
      check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      route = mic.routedDevice?.id
      mic.addOnRoutingChangedListener(routing, main)
      emit(mapOf("id" to id, "kind" to "started", "text" to ""))
      main.postDelayed(timeout, 295000)
      Thread({ record(mic) }, "hh-dictation").start()
    } catch (error: RuntimeException) {
      recorder?.release()
      recorder = null
      fail(if (error is SecurityException) "micDenied" else "noInput")
    }
  }

  private fun record(mic: AudioRecord) {
    val samples = ShortArray(rate / 5)
    var used = 0
    fun flush() {
      if (used == 0) return
      val audio = Base64.encodeToString(pcmBytes(samples, used), Base64.NO_WRAP)
      main.post { if (!closed) emit(mapOf("id" to id, "kind" to "audio", "audio" to audio)) }
      used = 0
    }
    try {
      while (!stopping) {
        val n = mic.read(samples, used, minOf(rate / 20, samples.size - used))
        if (n <= 0) break
        used += n
        val level = pcmLevel(samples, used)
        main.post { if (isListening) emit(mapOf("id" to id, "kind" to "level", "level" to level)) }
        if (used == samples.size) flush()
      }
      flush()
    } catch (error: IllegalStateException) {
      main.post { fail("interrupted") }
    } finally {
      main.post {
        main.removeCallbacks(timeout)
        mic.release()
        recorder = null
        if (!closed) {
          if (stopping) {
            closed = true
            emit(mapOf("id" to id, "kind" to "recorded"))
          } else fail("interrupted")
        }
      }
    }
  }

  override fun finish() {
    if (!isListening) return
    stopping = true
    main.removeCallbacks(timeout)
    try {
      recorder?.removeOnRoutingChangedListener(routing)
      recorder?.stop()
    } catch (error: IllegalStateException) {
      fail("interrupted")
    }
  }

  override fun interrupt() { if (isListening) fail("interrupted") }
  override fun cancel() {
    closed = true
    finish()
  }
  override fun fail(reason: String) {
    if (closed) return
    cancel()
    emit(mapOf("id" to id, "kind" to "error", "text" to "", "reason" to reason))
  }
}
