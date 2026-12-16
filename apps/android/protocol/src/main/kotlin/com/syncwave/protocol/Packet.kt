package com.syncwave.protocol

import java.nio.ByteBuffer

/** Binary audio packet (big-endian), identical to packages/shared/src/packet.ts. */
object Wire {
    const val PACKET_TYPE_OPUS = 1
    const val HEADER_BYTES = 22
    const val MAX_OPUS_PAYLOAD_BYTES = 2000
    const val SAMPLE_RATE = 48_000
    const val CHANNELS = 2
    const val FRAME_MS = 20
    const val FRAME_SAMPLES = 960
    const val OPUS_BITRATE = 128_000
}

data class AudioPacketHeader(
    val type: Int = Wire.PACKET_TYPE_OPUS,
    val streamId: Long,
    val sequence: Long,
    val captureTime: Double,
    val sampleRate: Long = Wire.SAMPLE_RATE.toLong(),
    val channels: Int = Wire.CHANNELS,
)

object Packet {
    fun encode(h: AudioPacketHeader, payload: ByteArray): ByteArray {
        val b = ByteBuffer.allocate(Wire.HEADER_BYTES + payload.size) // ByteBuffer is big-endian by default
        b.put(h.type.toByte())
        b.putInt(h.streamId.toInt())
        b.putInt(h.sequence.toInt())
        b.putDouble(h.captureTime)
        b.putInt(h.sampleRate.toInt())
        b.put(h.channels.toByte())
        b.put(payload)
        return b.array()
    }

    /** Validates exactly like the relay; null means the relay would drop it. */
    fun decode(data: ByteArray): Pair<AudioPacketHeader, ByteArray>? {
        if (data.size <= Wire.HEADER_BYTES) return null
        if (data.size - Wire.HEADER_BYTES > Wire.MAX_OPUS_PAYLOAD_BYTES) return null
        val b = ByteBuffer.wrap(data)
        val h = AudioPacketHeader(
            type = b.get().toInt() and 0xFF,
            streamId = b.getInt().toLong() and 0xFFFFFFFFL,
            sequence = b.getInt().toLong() and 0xFFFFFFFFL,
            captureTime = b.getDouble(),
            sampleRate = b.getInt().toLong() and 0xFFFFFFFFL,
            channels = b.get().toInt() and 0xFF,
        )
        if (h.type != Wire.PACKET_TYPE_OPUS) return null
        if (!h.captureTime.isFinite()) return null
        if (h.channels !in 1..2) return null
        if (h.sampleRate !in 8_000..96_000) return null
        return h to data.copyOfRange(Wire.HEADER_BYTES, data.size)
    }
}
