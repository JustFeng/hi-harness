package com.hiharness.dictation

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.SpeechRecognizer
import android.view.HapticFeedbackConstants
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import java.util.UUID
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HhDictationModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var active: CaptureSession? = null
  private var playback: SpeechPlayback? = null
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val settings get() = context.getSharedPreferences("hh.dictation", Context.MODE_PRIVATE)
  private val allowOnline get() = settings.getBoolean("allowOnline", false)

  override fun definition() = ModuleDefinition {
    Name("HhDictation")
    Events("onDictation")

    Function("allowsOnlineRecognition") { allowOnline }
    Function("setOnlineRecognition") { enabled: Boolean ->
      settings.edit().putBoolean("allowOnline", enabled).apply()
    }

    AsyncFunction("prepare") { id: String, locale: String ->
      cancel()
      val local = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
      val system = allowOnline && SpeechRecognizer.isRecognitionAvailable(context)
      if (!local && !system) {
        sendEvent("onDictation", mapOf("id" to id, "kind" to "error", "reason" to "unsupported", "text" to ""))
        return@AsyncFunction
      }
      val session = DictationSession(id, context, locale) { event ->
        if (active?.id == id) {
          if (event["kind"] == "error" || event["kind"] == "final") active = null
          sendEvent("onDictation", event)
        }
      }
      prepare(session) { session.prepare(local, system) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("prepareRecording") { id: String, rate: Int ->
      cancel()
      val session = RuntimeRecording(id, rate) { event ->
        if (active?.id == id) {
          if (event["kind"] == "error" || event["kind"] == "recorded") active = null
          sendEvent("onDictation", event)
        }
      }
      prepare(session) { sendEvent("onDictation", mapOf("id" to id, "kind" to "ready", "text" to "")) }
    }.runOnQueue(Queues.MAIN)

    Function("speechId") { UUID.randomUUID().toString() }
    AsyncFunction("speak") { id: String, text: String, locale: String, promise: Promise ->
      output(id, promise)?.speak(text, locale)
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("play") { id: String, audio: String, promise: Promise ->
      output(id, promise)?.play(audio)
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopPlayback") { id: String ->
      if (playback?.id == id) playback?.stop()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("start") { id: String ->
      val session = active?.takeIf { it.id == id } ?: return@AsyncFunction
      playback?.stop()
      if (appContext.currentActivity?.hasWindowFocus() != true) session.fail("interrupted")
      else session.start(allowOnline)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("enteredCancelTarget") { id: String ->
      val session = active
      if (session?.id == id && session.isListening) {
        appContext.currentActivity?.window?.decorView?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("finish") { id: String ->
      if (active?.id == id) active?.finish()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") { id: String ->
      if (active?.id == id) cancel()
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersBackground {
      active?.interrupt()
      playback?.stop()
    }
    OnActivityDestroys { close() }
    OnDestroy { main.post { close() } }
  }

  private fun prepare(session: CaptureSession, ready: () -> Unit) {
    active = session
    val permission = Manifest.permission.RECORD_AUDIO
    if (context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) {
      ready()
    } else {
      val manager = appContext.permissions ?: throw Exceptions.PermissionsModuleNotFound()
      manager.askForPermissions({ response ->
        main.post {
          if (active === session) {
            if (response[permission]?.status == PermissionsStatus.GRANTED) ready()
            else session.fail("micDenied")
          }
        }
      }, permission)
    }
  }

  private fun output(id: String, promise: Promise): SpeechPlayback? {
    if (active?.isListening == true) {
      promise.resolve(false)
      return null
    }
    playback?.stop()
    val next = SpeechPlayback(id, context) { ok ->
      if (playback?.id == id) playback = null
      promise.resolve(ok)
    }
    playback = next
    return next
  }

  private fun close() {
    cancel()
    playback?.stop()
  }

  private fun cancel() {
    active?.cancel()
    active = null
  }
}
