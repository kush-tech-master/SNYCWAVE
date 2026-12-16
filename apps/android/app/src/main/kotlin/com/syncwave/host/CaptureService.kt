package com.syncwave.host

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import com.syncwave.protocol.AudioPacketHeader
import com.syncwave.protocol.CaptureClock
import com.syncwave.protocol.Packet
import com.syncwave.protocol.Wire
import java.security.SecureRandom
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Foreground service: captures the audio of other apps (AudioPlaybackCapture), encodes Opus and streams it.
 * Apps that opt out of capture (Netflix, Spotify, ...) produce silence: that is an Android restriction.
 *
 * NOT COMPILED IN THIS REPOSITORY'S CI: it needs the Android SDK and a device. The protocol pieces it uses
 * (packet, clock, capture clock) are covered by :protocol's VectorsTest against the shared golden vectors.
 */
class CaptureService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var projection: MediaProjection? = null
    private var host: RelayHost? = null
    private var job: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val i = intent ?: return START_NOT_STICKY
        startForegroundCompat()
        val data = i.getParcelableExtra<Intent>(EXTRA_PROJECTION_DATA) ?: return START_NOT_STICKY
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val proj = mpm.getMediaProjection(i.getIntExtra(EXTRA_RESULT_CODE, 0), data) ?: return START_NOT_STICKY
        // Android 14 requires a registered callback before capture starts
        proj.registerCallback(object : MediaProjection.Callback() { override fun onStop() { stopSelf() } }, Handler(Looper.getMainLooper()))
        projection = proj
        job = scope.launch { stream(proj, i.getStringExtra(EXTRA_SERVER)!!, i.getStringExtra(EXTRA_CODE)!!, i.getStringExtra(EXTRA_KEY)!!) }
        return START_NOT_STICKY
    }

    @SuppressLint("MissingPermission") // RECORD_AUDIO is requested by MainActivity before starting the service
    private suspend fun stream(proj: MediaProjection, server: String, code: String, key: String) {
        val relay = RelayHost(server, code, key, deviceId(), android.os.Build.MODEL ?: "Android") { stopSelf() }
        host = relay
        val config = AudioPlaybackCaptureConfiguration.Builder(proj)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(Wire.SAMPLE_RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()
        val frameBytes = Wire.FRAME_SAMPLES * Wire.CHANNELS * 2
        val record = AudioRecord.Builder().setAudioFormat(format).setAudioPlaybackCaptureConfig(config)
            .setBufferSizeInBytes(frameBytes * 8).build()
        val encoder = OpusEncoder()
        try {
            relay.connect()
            scope.launch { relay.keepClockSynced() }
            val streamId = SecureRandom().nextInt().toLong() and 0xFFFFFFFFL
            relay.announce(true, streamId)
            val clock = CaptureClock()
            val captureTimes = ArrayDeque<Double>()
            var sequence = 0L
            var frame = 0L
            val buf = ByteArray(frameBytes)
            record.startRecording()
            while (scope.coroutineContext[Job]?.isActive == true && job?.isActive == true) {
                var read = 0
                while (read < frameBytes) {
                    val n = record.read(buf, read, frameBytes - read)
                    if (n <= 0) return
                    read += n
                }
                captureTimes.addLast(clock.next(relay.serverNow()))
                for (p in encoder.encode(buf, frame++ * Wire.FRAME_MS * 1000L)) {
                    val ts = captureTimes.removeFirstOrNull() ?: relay.serverNow()
                    relay.send(Packet.encode(AudioPacketHeader(streamId = streamId, sequence = sequence++ and 0xFFFFFFFFL, captureTime = ts), p))
                }
            }
        } finally {
            runCatching { relay.announce(false, 0) }
            runCatching { record.stop() }
            record.release()
            encoder.release()
            relay.close()
        }
    }

    private fun deviceId(): String =
        getSharedPreferences("syncwave", MODE_PRIVATE).let { p ->
            p.getString("device", null) ?: java.util.UUID.randomUUID().toString().also { p.edit().putString("device", it).apply() }
        }

    private fun startForegroundCompat() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Sharing audio", NotificationManager.IMPORTANCE_LOW))
        val stop = android.app.PendingIntent.getService(
            this, 0, Intent(this, CaptureService::class.java).setAction(ACTION_STOP),
            android.app.PendingIntent.FLAG_IMMUTABLE,
        )
        val n: Notification = Notification.Builder(this, CHANNEL)
            .setContentTitle("SyncWave is sharing this phone's audio")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .setOngoing(true).build()
        startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
    }

    override fun onDestroy() {
        job?.cancel()
        scope.cancel()
        projection?.stop()
        super.onDestroy()
    }

    companion object {
        const val ACTION_STOP = "com.syncwave.host.STOP"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_PROJECTION_DATA = "projectionData"
        const val EXTRA_SERVER = "server"
        const val EXTRA_CODE = "code"
        const val EXTRA_KEY = "key"
        private const val CHANNEL = "sharing"
    }
}
