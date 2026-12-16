package com.syncwave.host

import android.content.SharedPreferences
import com.syncwave.protocol.Chirp
import com.syncwave.protocol.ClockEstimator
import com.syncwave.protocol.JoinLink
import com.syncwave.protocol.Packet
import com.syncwave.protocol.RoomCode
import com.syncwave.protocol.SyncRenderer
import com.syncwave.protocol.Wire
import java.util.concurrent.TimeUnit
import kotlin.math.min
import kotlin.math.pow
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject

data class RoomInfo(val code: String, val hasPin: Boolean, val requireApproval: Boolean, val adminOnline: Boolean, val streaming: Boolean)

/** What the UI shows; also published by [ListenState]. */
data class ListenUi(
    val active: Boolean = false,
    val conn: String = "connecting", // connecting | open | reconnecting | ended
    val joined: Boolean = false,
    val pending: Boolean = false,
    val fatal: String? = null,
    val roomCode: String = "",
    val delayMs: Double = 600.0,
    val streamActive: Boolean = false,
    val streamId: Long = 0,
    val adminOnline: Boolean = false,
    val hostMuted: Boolean = false,
    val volume: Double = 1.0,
    val offsetMs: Double = 0.0,
    val localMuted: Boolean = false,
    val rttMs: Double = 0.0,
    val playing: Boolean = false,
    val syncErrMs: Double = 0.0,
    val bufferMs: Double = 0.0,
)

/** Process-wide state shared by the foreground service (writer) and the UI (reader). */
object ListenState {
    val ui = MutableStateFlow(ListenUi())
}

/** The UI asks the service-owned client to change the timing nudge through this channel. */
object ListenNudge {
    val flow = kotlinx.coroutines.flow.MutableSharedFlow<Double>(extraBufferCapacity = 8)
    fun request(ms: Double) { flow.tryEmit(ms) }
}

private val FATAL = setOf("not_found", "bad_pin", "bad_key", "room_full", "kicked", "rate_limited")

/**
 * A listener (device) connection to a SyncWave relay: join → clock sync → Opus → [SyncRenderer], plus reports, remote
 * config (mute / volume / offset / channel), calibration beeps and automatic reconnect. Same protocol as
 * apps/web/src/lib/room-client.ts, so it plays rooms hosted from the web, a laptop, an iPhone or another Android.
 */
class ListenClient(
    private val base: String,
    code: String,
    private val pin: String?,
    private val deviceId: String,
    private val name: String,
    private val prefs: SharedPreferences,
    val renderer: SyncRenderer,
    /** Called when the host changes this device's mute / volume. */
    private val onSelf: (muted: Boolean, volume: Double) -> Unit,
) {
    private val code = RoomCode.normalize(code)
    private val clock = ClockEstimator()
    private val http = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS).build()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val chirp = Chirp.make(Wire.SAMPLE_RATE.toDouble())
    private var socket: WebSocket? = null
    private var wsUrl = base.trimEnd('/').replaceFirst("http", "ws") + "/ws"
    private var generation = 0
    private var attempt = 0
    @Volatile private var ended = false
    private var decoder: OpusDecoder? = null
    private var decoderKey = ""
    private var pingJob: Job? = null

    private fun nowMs() = System.nanoTime() / 1_000_000.0

    /** server - local monotonic clock, in ms. */
    val clockOffset: Double get() = offsetCache
    @Volatile private var offsetCache = 0.0
    @Volatile private var rttCache = 0.0
    val localClockMs: Double get() = nowMs()

    private fun ui(f: (ListenUi) -> ListenUi) = ListenState.ui.update(f)

    fun start() {
        ended = false
        ui { ListenUi(active = true, roomCode = this.code, localMuted = it.localMuted) }
        connect()
        scope.launch { while (isActive) { delay(1_000); tick() } }
    }

    fun stop() {
        ended = true
        generation++
        pingJob?.cancel()
        socket?.close(1000, "bye")
        scope.cancel()
        runCatching { decoder?.release() }
        decoder = null
        renderer.resync()
        http.dispatcher.executorService.shutdown()
        ui { it.copy(conn = "ended", joined = false, playing = false) }
    }

    fun setOffset(ms: Double) {
        val v = ms.coerceIn(-1000.0, 1000.0).let { Math.round(it).toDouble() }
        renderer.offsetMs = v
        ui { it.copy(offsetMs = v) }
        prefs.edit().putFloat(OFFSET_KEY, v.toFloat()).apply()
        send(JSONObject().put("t", "setSelf").put("offsetMs", v))
    }

    // ---------------------------------------------------------------- socket

    private fun connect() {
        val gen = ++generation
        ui { it.copy(conn = if (attempt == 0) "connecting" else "reconnecting") }
        socket = http.newWebSocket(Request.Builder().url(wsUrl).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (gen != generation) return
                val join = JSONObject().put("t", "join").put("code", code).put("deviceId", deviceId)
                    .put("name", name).put("role", "listener")
                if (!pin.isNullOrEmpty()) join.put("pin", pin)
                webSocket.send(join.toString())
                pingJob?.cancel()
                pingJob = scope.launch {
                    repeat(10) { send(JSONObject().put("t", "ping").put("c", nowMs())); delay(120) }
                    while (isActive) { send(JSONObject().put("t", "ping").put("c", nowMs())); delay(2_000) }
                }
            }
            override fun onMessage(webSocket: WebSocket, text: String) { if (gen == generation) handle(text) }
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) { if (gen == generation) audio(bytes.toByteArray()) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { if (gen == generation) closed() }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { if (gen == generation) closed() }
        })
    }

    private fun closed() {
        pingJob?.cancel()
        ui { it.copy(joined = false) }
        if (ended || ListenState.ui.value.fatal != null) return
        val delayMs = (min(8_000.0, 500 * 2.0.pow(attempt)) + Random.nextDouble(300.0)).toLong()
        attempt++
        ui { it.copy(conn = "reconnecting") }
        scope.launch { delay(delayMs); if (!ended) connect() }
    }

    private fun send(j: JSONObject) { socket?.send(j.toString()) }

    // ---------------------------------------------------------------- inbound

    private fun handle(text: String) {
        val j = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (j.optString("t")) {
            "pong" -> {
                // ClockEstimator is not thread-safe and the audio thread reads the offset: publish immutable copies
                synchronized(clock) {
                    clock.addSample(j.getDouble("c"), j.getDouble("s"), nowMs())
                    offsetCache = clock.offset
                    rttCache = clock.rtt
                }
                ui { it.copy(rttMs = Math.round(rttCache).toDouble()) }
            }
            "joined" -> {
                attempt = 0
                val you = j.getJSONObject("you")
                var offset = you.optDouble("offsetMs", 0.0)
                // the speaker's latency belongs to this device: reuse the last nudge unless the host set one
                val saved = prefs.getFloat(OFFSET_KEY, 0f).toDouble()
                if (saved != 0.0 && offset == 0.0) { offset = saved; send(JSONObject().put("t", "setSelf").put("offsetMs", saved)) }
                val room = j.getJSONObject("room")
                applyRoom(room)
                renderer.offsetMs = offset
                renderer.channel = SyncRenderer.Channel.of(you.optString("channel", "stereo"))
                val muted = you.optBoolean("muted", false)
                val volume = you.optDouble("volume", 1.0)
                onSelf(muted, volume)
                ui { it.copy(joined = true, pending = false, conn = "open", offsetMs = offset, hostMuted = muted, volume = volume) }
            }
            "pending" -> ui { it.copy(pending = true, joined = false) }
            "room" -> {
                val prev = ListenState.ui.value
                val room = j.getJSONObject("room")
                applyRoom(room)
                val st = room.optJSONObject("stream")
                val id = (st?.optLong("streamId", 0) ?: 0L)
                if (prev.streamId != id || prev.streamActive != (st?.optBoolean("active", false) ?: false)) resetDecoder()
            }
            "config" -> {
                val c = j.getJSONObject("config")
                renderer.offsetMs = c.optDouble("offsetMs", 0.0)
                renderer.channel = SyncRenderer.Channel.of(c.optString("channel", "stereo"))
                val muted = c.optBoolean("muted", false)
                val volume = c.optDouble("volume", 1.0)
                onSelf(muted, volume)
                ui { it.copy(offsetMs = renderer.offsetMs, hostMuted = muted, volume = volume) }
            }
            "kicked" -> fatal("The host removed this device from the room.")
            "closed" -> fatal(
                when (j.optString("reason")) {
                    "ended" -> "The host ended the room."
                    "admin_left" -> "The host left and did not come back, so the room was closed."
                    else -> "The room was idle and has been closed."
                },
            )
            "error" -> {
                val c = j.optString("code")
                val node = j.optString("nodeUrl")
                if (c == "wrong_node" && node.isNotEmpty()) {
                    wsUrl = node.replaceFirst("http", "ws").trimEnd('/').let { if (it.endsWith("/ws")) it else "$it/ws" }
                    return
                }
                if (c in FATAL) fatal(j.optString("message", "Could not join the room."))
            }
            "beep" -> renderer.scheduleChirp(j.getDouble("playAt"), chirp, Wire.SAMPLE_RATE.toDouble())
        }
    }

    private fun applyRoom(room: JSONObject) {
        val delay = room.optDouble("delayMs", 600.0)
        renderer.delayMs = delay
        val st = room.optJSONObject("stream")
        ui {
            it.copy(
                delayMs = delay,
                streamActive = st?.optBoolean("active", false) ?: false,
                streamId = st?.optLong("streamId", 0) ?: 0,
                adminOnline = room.optBoolean("adminOnline", false),
            )
        }
    }

    private fun fatal(message: String) {
        ui { it.copy(fatal = message, conn = "ended", joined = false, playing = false) }
        renderer.resync()
        socket?.close(1000, "fatal")
    }

    private fun resetDecoder() {
        runCatching { decoder?.release() }
        decoder = null
        decoderKey = ""
        renderer.resync()
    }

    private fun audio(data: ByteArray) {
        if (ListenState.ui.value.hostMuted) return
        val (h, payload) = Packet.decode(data) ?: return
        val key = "${h.streamId}:${h.sampleRate}:${h.channels}"
        if (key != decoderKey || decoder == null) {
            runCatching { decoder?.release() }
            decoderKey = key
            decoder = runCatching {
                OpusDecoder(h.channels, h.sampleRate.toInt()) { cap, l, r -> renderer.push(cap, l, r, h.sampleRate.toDouble()) }
            }.getOrNull()
            renderer.resync()
        }
        val d = decoder ?: return
        runCatching { d.decode(payload, h.captureTime) }.onFailure { resetDecoder() }
    }

    // ------------------------------------------------------------------ stats

    private fun tick() {
        val s = renderer.stats()
        val cur = ListenState.ui.value
        ui { it.copy(playing = s.playing, syncErrMs = s.syncErrMs, bufferMs = s.bufferMs) }
        if (cur.joined) {
            send(
                JSONObject().put("t", "report")
                    .put("state", if (s.playing) "playing" else if (cur.streamActive) "buffering" else "idle")
                    .put("rttMs", Math.round(rttCache).toDouble())
                    .put("syncErrMs", Math.round(s.syncErrMs * 10) / 10.0),
            )
        }
    }

    companion object {
        private const val OFFSET_KEY = "offsetMs"

        /** Finds the relay that hosts [parsed]'s room: the link's origin, the same host on :4000, then the typed address. */
        suspend fun findRoom(parsed: JoinLink.Parsed, typedServer: String): Result<Pair<String, RoomInfo>> = withContext(Dispatchers.IO) {
            val candidates = ArrayList<String>()
            // an https link is the public website (the relay is the app's built-in address); only a LAN http link is a relay itself
            parsed.server?.takeIf { it.startsWith("http://") }?.let { s ->
                candidates.add(s)
                Regex("^(https?://[^/:]+)(:\\d+)?$").find(s)?.let { m -> if (m.groupValues[2] != ":4000") candidates.add(m.groupValues[1] + ":4000") }
            }
            typedServer.trim().takeIf { it.startsWith("http") && it.length > 8 }?.let { candidates.add(it.trimEnd('/')) }
            if (candidates.isEmpty()) return@withContext Result.failure(IllegalStateException("Enter the relay address, e.g. https://syncwave.example.com"))
            var notFound = false
            val client = OkHttpClient.Builder().callTimeout(6, TimeUnit.SECONDS).build()
            for (c in candidates) {
                try {
                    client.newCall(Request.Builder().url("$c/api/rooms/${parsed.code}").build()).execute().use { res ->
                        if (res.code == 404) { notFound = true; return@use }
                        if (res.isSuccessful) {
                            val j = JSONObject(res.body!!.string())
                            return@withContext Result.success(
                                c to RoomInfo(parsed.code, j.optBoolean("hasPin"), j.optBoolean("requireApproval"), j.optBoolean("adminOnline"), j.optBoolean("streaming")),
                            )
                        }
                    }
                } catch (_: Exception) {
                    continue
                }
            }
            Result.failure(
                IllegalStateException(
                    if (notFound) "No room with that code. Check the code and the relay address." else "Could not reach the relay. Check the address and your connection.",
                ),
            )
        }
    }
}
