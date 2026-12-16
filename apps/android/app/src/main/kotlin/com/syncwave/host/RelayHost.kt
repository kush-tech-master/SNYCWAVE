package com.syncwave.host

import com.syncwave.protocol.ClockEstimator
import com.syncwave.protocol.RoomCode
import com.syncwave.protocol.Wire
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

data class CreatedRoom(val code: String, val adminKey: String)

/** Admin (host) connection to a SyncWave relay; same protocol as apps/web/src/lib/room-client.ts. */
class RelayHost(
    private val base: String,
    code: String,
    private val adminKey: String,
    private val deviceId: String,
    private val name: String,
    private val onClosed: (String) -> Unit,
) {
    private val code = RoomCode.normalize(code)
    private val clock = ClockEstimator()
    private val http = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS).build()
    private var socket: WebSocket? = null
    private val joined = CompletableDeferred<Unit>()
    @Volatile private var closed = false

    private fun nowMs() = System.currentTimeMillis().toDouble()

    /** Server time in ms (valid once [connect] returned). */
    fun serverNow(): Double = clock.toServer(nowMs())

    suspend fun connect() {
        val url = base.trimEnd('/').replaceFirst("http", "ws") + "/ws"
        socket = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) = handle(text)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = fail(t.message ?: "connection failed")
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = fail("closed ($code)")
        })
        send(JSONObject().put("t", "join").put("code", code).put("deviceId", deviceId).put("name", name).put("role", "admin").put("adminKey", adminKey))
        withTimeout(10_000) { joined.await() }
        // quick burst of pings so the offset is usable before the first packet is stamped
        repeat(10) { send(JSONObject().put("t", "ping").put("c", nowMs())); delay(120) }
        withTimeout(10_000) { while (!clock.ready) delay(50) }
    }

    /** Keeps the clock estimate fresh; call from a coroutine for the lifetime of the stream. */
    suspend fun keepClockSynced() {
        while (!closed) {
            send(JSONObject().put("t", "ping").put("c", nowMs()))
            delay(2_000)
        }
    }

    private fun handle(text: String) {
        val j = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (j.optString("t")) {
            "joined" -> joined.complete(Unit)
            "pong" -> clock.addSample(j.getDouble("c"), j.getDouble("s"), nowMs())
            "error" -> fail("${j.optString("code")}: ${j.optString("message")}")
            "closed", "kicked", "demoted" -> fail(j.optString("t"))
        }
    }

    private fun fail(reason: String) {
        if (!joined.isCompleted) joined.completeExceptionally(IllegalStateException(reason))
        if (!closed) onClosed(reason)
    }

    private fun send(json: JSONObject) {
        socket?.send(json.toString())
    }

    fun announce(active: Boolean, streamId: Long) = send(
        JSONObject().put("t", "stream").put("active", active).put("streamId", streamId)
            .put("sampleRate", Wire.SAMPLE_RATE).put("channels", Wire.CHANNELS),
    )

    fun send(packet: ByteArray) {
        socket?.send(packet.toByteString())
    }

    fun close() {
        closed = true
        socket?.close(1001, "bye")
        http.dispatcher.executorService.shutdown()
    }

    companion object {
        suspend fun createRoom(base: String): CreatedRoom = withContext(Dispatchers.IO) {
            val req = Request.Builder().url(base.trimEnd('/') + "/api/rooms")
                .post("{}".toRequestBody("application/json".toMediaType())).build()
            OkHttpClient().newCall(req).execute().use { res ->
                check(res.isSuccessful) { "Relay returned HTTP ${res.code}" }
                val j = JSONObject(res.body!!.string())
                CreatedRoom(j.getString("code"), j.getString("adminKey"))
            }
        }
    }
}
