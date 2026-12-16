package com.syncwave.host

import android.media.MediaCodec
import android.media.MediaFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Decodes raw 20 ms Opus packets (the format every SyncWave host sends) with the platform decoder (Android 10+).
 * Output is matched back to its capture time by presentation timestamp, so codec pipeline latency never shifts timing.
 */
class OpusDecoder(
    private val channels: Int,
    private val sampleRate: Int,
    private val onPcm: (captureMs: Double, left: FloatArray, right: FloatArray) -> Unit,
) {
    private val codec: MediaCodec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
    private val info = MediaCodec.BufferInfo()
    private val captureByPts = HashMap<Long, Double>()
    private var counter = 0L
    private var outChannels = channels

    init {
        val f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, sampleRate, channels)
        f.setByteBuffer("csd-0", opusHead())
        f.setByteBuffer("csd-1", nanos(0L))          // pre-skip: live streams start mid-flow, nothing to trim
        f.setByteBuffer("csd-2", nanos(80_000_000L)) // seek pre-roll
        codec.configure(f, null, null, 0)
        codec.start()
    }

    private fun opusHead(): ByteBuffer {
        val b = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
        b.put("OpusHead".toByteArray(Charsets.US_ASCII))
        b.put(1)                          // version
        b.put(channels.toByte())
        b.putShort(0)                     // pre-skip
        b.putInt(sampleRate)
        b.putShort(0)                     // output gain
        b.put(0)                          // mapping family 0 (mono / stereo)
        b.rewind()
        return b
    }

    private fun nanos(v: Long): ByteBuffer {
        val b = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
        b.putLong(v)
        b.rewind()
        return b
    }

    fun decode(payload: ByteArray, captureMs: Double) {
        val idx = codec.dequeueInputBuffer(5_000)
        if (idx < 0) return // codec is behind: drop this packet, the renderer turns the hole into silence
        val pts = counter++ * 20_000L
        captureByPts[pts] = captureMs
        if (captureByPts.size > 400) captureByPts.keys.minOrNull()?.let { captureByPts.remove(it) }
        codec.getInputBuffer(idx)!!.apply { clear(); put(payload) }
        codec.queueInputBuffer(idx, 0, payload.size, pts, 0)
        drain(5_000)
    }

    private fun drain(firstTimeoutUs: Long) {
        var timeout = firstTimeoutUs
        while (true) {
            val i = codec.dequeueOutputBuffer(info, timeout)
            timeout = 0
            when {
                i >= 0 -> {
                    val captureMs = captureByPts.remove(info.presentationTimeUs)
                    if (captureMs != null && info.size > 0) {
                        val buf = codec.getOutputBuffer(i)!!
                        buf.position(info.offset)
                        buf.limit(info.offset + info.size)
                        val s = buf.order(ByteOrder.nativeOrder()).asShortBuffer()
                        val frames = s.remaining() / outChannels
                        val l = FloatArray(frames)
                        val r = FloatArray(frames)
                        for (n in 0 until frames) {
                            l[n] = s.get() / 32768f
                            r[n] = if (outChannels > 1) s.get() / 32768f else l[n]
                        }
                        onPcm(captureMs, l, r)
                    }
                    codec.releaseOutputBuffer(i, false)
                }
                i == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> outChannels = codec.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                else -> return
            }
        }
    }

    fun release() {
        runCatching { codec.stop() }
        codec.release()
    }
}
