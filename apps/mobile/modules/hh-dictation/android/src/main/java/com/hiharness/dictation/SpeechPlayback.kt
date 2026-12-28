package com.hiharness.dictation

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import java.util.Locale

private class SpeechData(private val audio: ByteArray) : MediaDataSource() {
  override fun getSize() = audio.size.toLong()
  override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
    if (position < 0 || position >= audio.size) return -1
    val start = position.toInt()
    val length = minOf(size, audio.size - start)
    audio.copyInto(buffer, offset, start, start + length)
    return length
  }
  override fun close() = Unit
}

internal class SpeechPlayback(
  val id: String,
  private val context: Context,
  private val done: (Boolean) -> Unit
) {
  private val main = Handler(Looper.getMainLooper())
  private val manager = context.getSystemService(AudioManager::class.java)
  private val focus = AudioManager.OnAudioFocusChangeListener { change ->
    if (change < 0) main.post { stop() }
  }
  private val attributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
  private val startupTimeout = Runnable { stop() }
  private var closed = false
  private var player: MediaPlayer? = null
  private var engine: TextToSpeech? = null

  @Suppress("DEPRECATION")
  private fun ready(): Boolean {
    if (manager.requestAudioFocus(focus, AudioManager.STREAM_MUSIC,
        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
      stop()
      return false
    }
    main.postDelayed(startupTimeout, 15000)
    return true
  }

  fun play(audio: String) {
    if (!ready()) return
    try {
      val clip = MediaPlayer()
      player = clip
      clip.setAudioAttributes(attributes)
      clip.setOnCompletionListener { stop(true) }
      clip.setOnErrorListener { _, _, _ -> stop(); true }
      clip.setOnPreparedListener {
        if (!closed) {
          main.removeCallbacks(startupTimeout)
          try {
            it.start()
          } catch (error: IllegalStateException) {
            stop()
          }
        }
      }
      clip.setDataSource(SpeechData(Base64.decode(audio, Base64.DEFAULT)))
      clip.prepareAsync()
    } catch (error: Exception) {
      stop()
    }
  }

  fun speak(text: String, language: String) {
    if (!ready()) return
    try {
      engine = TextToSpeech(context) { status ->
        main.post {
          if (closed) return@post
          val speech = engine
          if (speech == null || status != TextToSpeech.SUCCESS) return@post stop()
          val locale = Locale.forLanguageTag(language)
          val voice = speech.voices?.filter {
            !it.isNetworkConnectionRequired && it.locale.language == locale.language &&
              TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features
          }?.maxByOrNull { if (it.locale.country == locale.country) 1 else 0 }
          if (voice == null || speech.setVoice(voice) != TextToSpeech.SUCCESS) return@post stop()
          speech.setAudioAttributes(attributes)
          speech.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String) { main.removeCallbacks(startupTimeout) }
            override fun onDone(utteranceId: String) { main.post { stop(true) } }
            @Deprecated("Required by UtteranceProgressListener")
            override fun onError(utteranceId: String) { main.post { stop() } }
          })
          if (speech.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) stop()
        }
      }
    } catch (error: RuntimeException) {
      stop()
    }
  }

  @Suppress("DEPRECATION")
  fun stop(success: Boolean = false) {
    if (closed) return
    closed = true
    main.removeCallbacksAndMessages(null)
    player?.release()
    player = null
    engine?.stop()
    engine?.shutdown()
    engine = null
    manager.abandonAudioFocus(focus)
    done(success)
  }
}
