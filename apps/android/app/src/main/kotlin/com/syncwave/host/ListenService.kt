package com.syncwave.host

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.net.wifi.WifiManager
import android.os.IBinder
import android.os.PowerManager
import android.os.Process
import com.syncwave.protocol.SyncRenderer
import com.syncwave.protocol.Wire
import java.util.UUID
import kotlin.math.max
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Plays a room on this phone and keeps playing with the screen off or the app in the background:
 * a foreground service (type mediaPlayback) with a partial wake lock and a Wi-Fi lock, audio focus handling and a
 * media-style notification with Pause / Leave buttons.
 *
 * Timing: the render thread asks [SyncRenderer] for the audio that will be *heard* at the time the next written frame
 * leaves the speaker. That time comes from AudioTrack.getTimestamp() (frame position ↔ monotonic time), falling back to
 * an estimate from the playback head. Bluetooth speakers add latency Android may not report: use the nudge slider or
 * the host's automatic calibration.
 *
 * NOT COMPILED IN THIS REPOSITORY'S CI: it needs the Android SDK and a device. The timing logic it relies on
 * (SyncRenderer, DriftController, JoinLink, Chirp) lives in :protocol and is covered by RendererTest.
 */
class ListenService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val renderer = SyncRenderer()
    private var client: ListenClient? = null
    private var track: AudioTrack? = null
    private var thread: Thread? = null
    @Volatile private var running = false
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private var focus: AudioFocusRequest? = null

    @Volatile private var hostMuted = false
    @Volatile private var volume = 1.0f
    @Volatile private var localMuted = false
    @Volatile private var focusMuted = false
    @Volatile private var ducked = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { stopSelf(); return START_NOT_STICKY }
            ACTION_TOGGLE -> {
                localMuted = !localMuted
                ListenState.ui.value = ListenState.ui.value.copy(localMuted = localMuted)
                postNotification()
                return START_NOT_STICKY
            }
        }
        val i = intent ?: return START_NOT_STICKY
        if (running) return START_NOT_STICKY
        createChannel()
        val code = i.getStringExtra(EXTRA_CODE) ?: ""
        // must be called promptly after startForegroundService()
        startForeground(NOTIF_ID, buildNotification(code, "Joining…"), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        running = true
        acquireLocks()
        requestFocus()

        val prefs = getSharedPreferences("syncwave", Context.MODE_PRIVATE)
        val c = ListenClient(
            base = i.getStringExtra(EXTRA_SERVER)!!,
            code = code,
            pin = i.getStringExtra(EXTRA_PIN),
            deviceId = deviceId(prefs),
            name = i.getStringExtra(EXTRA_NAME) ?: android.os.Build.MODEL ?: "Android",
            prefs = prefs,
            renderer = renderer,
            onSelf = { muted, vol -> hostMuted = muted; volume = vol.toFloat() },
        )
        client = c
        c.start()
        startPlayback(c)

        scope.launch { ListenNudge.flow.collect { client?.setOffset(it) } }

        // keep the notification text current and end the service when the room is gone for good
        scope.launch {
            ListenState.ui.map { s -> Triple(s.fatal, statusText(s), s.localMuted) }.distinctUntilChanged().collect { (fatal, _, _) ->
                if (fatal != null) stopSelf() else postNotification()
            }
        }
        return START_NOT_STICKY
    }

    // ----------------------------------------------------------------- audio

    private fun startPlayback(c: ListenClient) {
        val sr = Wire.SAMPLE_RATE
        val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
        val fmt = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(sr).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build()
        val minBytes = AudioTrack.getMinBufferSize(sr, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
        val bytes = max(minBytes * 2, sr / 1000 * 120 * 8) // ≥ 120 ms: steady under CPU or Wi-Fi hiccups
        val t = AudioTrack.Builder().setAudioAttributes(attrs).setAudioFormat(fmt).setBufferSizeInBytes(bytes)
            .setTransferMode(AudioTrack.MODE_STREAM).setPerformanceMode(AudioTrack.PERFORMANCE_MODE_NONE).build()
        track = t
        t.play()
        thread = Thread({ playLoop(t, c, sr) }, "syncwave-render").also { it.start() }
    }

    private fun playLoop(t: AudioTrack, c: ListenClient, sr: Int) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        val block = 480 // 10 ms
        val l = FloatArray(block)
        val r = FloatArray(block)
        val out = FloatArray(block * 2)
        val ts = AudioTimestamp()
        var tsFrame = 0L
        var tsNanos = 0L
        var haveTs = false
        var written = 0L
        var gain = 1f
        while (running) {
            if (t.getTimestamp(ts)) { tsFrame = ts.framePosition; tsNanos = ts.nanoTime; haveTs = true }
            val heardLocalMs = if (haveTs) {
                tsNanos / 1e6 + (written - tsFrame) * 1000.0 / sr
            } else {
                // no timestamp yet: estimate from the playback head plus a typical pipeline latency
                val head = t.playbackHeadPosition.toLong() and 0xFFFFFFFFL
                System.nanoTime() / 1e6 + (written - head) * 1000.0 / sr + 40.0
            }
            renderer.render(heardLocalMs + c.clockOffset, block, sr.toDouble(), l, r)

            val target = if (hostMuted || localMuted || focusMuted) 0f else volume * (if (ducked) 0.3f else 1f)
            for (n in 0 until block) {
                val g = gain + (target - gain) * (n + 1) / block // click-free ramp across the block
                out[2 * n] = l[n] * g
                out[2 * n + 1] = r[n] * g
            }
            gain = target
            val w = t.write(out, 0, out.size, AudioTrack.WRITE_BLOCKING)
            if (w < 0) break
            written += w / 2
        }
    }

    private fun requestFocus() {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setOnAudioFocusChangeListener { change ->
                when (change) {
                    AudioManager.AUDIOFOCUS_GAIN -> { focusMuted = false; ducked = false }
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> ducked = true
                    // a call or another player took over: stay silent; the timeline keeps running so we resume in sync
                    AudioManager.AUDIOFOCUS_LOSS, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> focusMuted = true
                }
            }.build()
        focus = req
        am.requestAudioFocus(req)
    }

    private fun acquireLocks() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "syncwave:listen").apply { setReferenceCounted(false); acquire() }
        val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        @Suppress("DEPRECATION")
        wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "syncwave:listen").apply { setReferenceCounted(false); acquire() }
    }

    // ----------------------------------------------------------- notification

    private fun createChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Listening", NotificationManager.IMPORTANCE_LOW))
    }

    private fun statusText(s: ListenUi) = when {
        s.fatal != null -> s.fatal
        s.conn == "reconnecting" -> "Reconnecting…"
        !s.joined -> "Connecting…"
        s.pending -> "Waiting for the host to let you in…"
        s.localMuted -> "Paused on this phone"
        !s.streamActive -> if (s.adminOnline) "Waiting for the host to start sharing" else "Waiting for the host"
        s.playing -> "Playing in sync"
        else -> "Buffering…"
    }

    private fun buildNotification(code: String, text: String): Notification {
        fun pi(action: String, req: Int) = PendingIntent.getService(
            this, req, Intent(this, ListenService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val muted = localMuted
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("SyncWave · room $code")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .addAction(
                Notification.Action.Builder(
                    Icon.createWithResource(this, if (muted) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause),
                    if (muted) "Resume" else "Pause", pi(ACTION_TOGGLE, 1),
                ).build(),
            )
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel), "Leave", pi(ACTION_STOP, 2)).build())
            .setStyle(Notification.MediaStyle().setShowActionsInCompactView(0, 1))
            .build()
    }

    private fun postNotification() {
        val s = ListenState.ui.value
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, buildNotification(s.roomCode, statusText(s) ?: ""))
    }

    private fun deviceId(prefs: android.content.SharedPreferences): String =
        prefs.getString("deviceId", null) ?: UUID.randomUUID().toString().also { prefs.edit().putString("deviceId", it).apply() }

    override fun onDestroy() {
        running = false
        scope.cancel()
        client?.stop()
        client = null
        runCatching { thread?.join(500) }
        runCatching { track?.stop() }
        track?.release()
        track = null
        focus?.let { (getSystemService(Context.AUDIO_SERVICE) as AudioManager).abandonAudioFocusRequest(it) }
        wake?.takeIf { it.isHeld }?.release()
        wifi?.takeIf { it.isHeld }?.release()
        ListenState.ui.value = ListenState.ui.value.copy(active = false, playing = false, joined = false)
        super.onDestroy()
    }

    companion object {
        const val ACTION_STOP = "com.syncwave.host.LISTEN_STOP"
        const val ACTION_TOGGLE = "com.syncwave.host.LISTEN_TOGGLE"
        const val EXTRA_SERVER = "server"
        const val EXTRA_CODE = "code"
        const val EXTRA_PIN = "pin"
        const val EXTRA_NAME = "name"
        private const val CHANNEL = "listen"
        private const val NOTIF_ID = 2
    }
}
