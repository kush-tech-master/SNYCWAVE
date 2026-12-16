package com.syncwave.host

import android.media.MediaCodec
import android.media.MediaFormat
import com.syncwave.protocol.Wire

/** Raw 20 ms Opus packets from the platform encoder (Android 10+), the format web listeners decode. */
class OpusEncoder {
    private val codec: MediaCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
    private val info = MediaCodec.BufferInfo()

    init {
        val f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, Wire.SAMPLE_RATE, Wire.CHANNELS)
        f.setInteger(MediaFormat.KEY_BIT_RATE, Wire.OPUS_BITRATE)
        codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()
    }

    /** @param pcm one frame: 960 stereo samples as interleaved little-endian 16-bit (3840 bytes). */
    fun encode(pcm: ByteArray, ptsUs: Long): List<ByteArray> {
        val inIdx = codec.dequeueInputBuffer(10_000)
        if (inIdx >= 0) {
            codec.getInputBuffer(inIdx)!!.apply { clear(); put(pcm) }
            codec.queueInputBuffer(inIdx, 0, pcm.size, ptsUs, 0)
        }
        val out = ArrayList<ByteArray>()
        while (true) {
            val idx = codec.dequeueOutputBuffer(info, 0)
            when {
                idx >= 0 -> {
                    val isConfig = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                    if (!isConfig && info.size > 0) {
                        val b = codec.getOutputBuffer(idx)!!
                        b.position(info.offset)
                        b.limit(info.offset + info.size)
                        out.add(ByteArray(info.size).also { b.get(it) })
                    }
                    codec.releaseOutputBuffer(idx, false)
                }
                idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> continue
                else -> break
            }
        }
        return out
    }

    fun release() {
        runCatching { codec.stop() }
        codec.release()
    }
}
