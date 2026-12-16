package com.syncwave.protocol

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Plays timestamped PCM on the shared (server) timeline; the native counterpart of
 * apps/web/src/lib/audio/player.ts and a line-for-line mirror of SyncRenderer.swift.
 *
 * Decoded chunks are kept by *capture time*. The audio thread asks for [frames] samples that will be heard from
 * server time `heardServerMs`; the renderer reads the timeline at `heardServerMs - delayMs - offsetMs` with linear
 * interpolation. A rate change of at most ±0.4 % absorbs clock drift, a jump handles anything larger, and holes in
 * capture time (lost packets) become silence. Thread-safe: [push] runs on the network thread, [render] on the audio thread.
 */
class SyncRenderer {
    private class Chunk(val startMs: Double, val sampleRate: Double, val l: FloatArray, val r: FloatArray) {
        val frames get() = l.size
        val endMs get() = startMs + frames / sampleRate * 1000.0
    }

    enum class Channel { STEREO, LEFT, RIGHT, MONO;
        companion object { fun of(s: String) = entries.firstOrNull { it.name.equals(s, true) } ?: STEREO }
    }

    data class Stats(
        val playing: Boolean, val syncErrMs: Double, val bufferMs: Double,
        val jumps: Int, val lateDropped: Int, val rate: Double,
    )

    private val lock = Any()
    private val chunks = ArrayDeque<Chunk>()
    private var cursorMs: Double? = null
    private val drift = DriftController()
    private var accFrames = 0
    private var rate = 1.0
    private var lastErr = 0.0
    private var jumps = 0
    private var late = 0
    private var silentFrames = 1_000_000L
    private var newestEndMs = 0.0
    private class Chirp(val startMs: Double, val samples: FloatArray, val sampleRate: Double)
    private var chirp: Chirp? = null

    private var _delay = 600.0
    private var _offset = 0.0
    private var _channel = Channel.STEREO

    var delayMs: Double
        get() = synchronized(lock) { _delay }
        set(v) = synchronized(lock) { if (v != _delay) { _delay = v; resyncLocked() } }
    var offsetMs: Double
        get() = synchronized(lock) { _offset }
        set(v) = synchronized(lock) { if (v != _offset) { _offset = v; resyncLocked() } }
    var channel: Channel
        get() = synchronized(lock) { _channel }
        set(v) = synchronized(lock) { _channel = v }

    fun resync() = synchronized(lock) { resyncLocked() }

    private fun resyncLocked() {
        chunks.clear()
        cursorMs = null
        drift.reset()
        accFrames = 0
        rate = 1.0
        lastErr = 0.0
        newestEndMs = 0.0
    }

    /** Adds a decoded chunk captured at [captureMs] (server clock). */
    fun push(captureMs: Double, left: FloatArray, right: FloatArray, sampleRate: Double) {
        if (left.isEmpty() || left.size != right.size) return
        synchronized(lock) {
            val c = Chunk(captureMs, sampleRate, left, right)
            cursorMs?.let { if (c.endMs < it) { late++; return } }
            val last = chunks.lastOrNull()
            if (last != null && c.startMs < last.startMs) {
                val i = chunks.indexOfFirst { it.startMs > c.startMs }.let { if (it < 0) chunks.size else it }
                chunks.add(i, c)
            } else {
                chunks.addLast(c)
            }
            newestEndMs = max(newestEndMs, c.endMs)
        }
    }

    /** Schedules the calibration chirp at an absolute server (heard) time. Ignores delay, offset and volume. */
    fun scheduleChirp(atServerMs: Double, samples: FloatArray, sampleRate: Double) =
        synchronized(lock) { chirp = Chirp(atServerMs, samples, sampleRate) }

    /**
     * Fills [frames] samples into [left]/[right] (from index 0) that will be heard starting at [heardServerMs].
     * Returns true when real audio (not silence) was produced.
     */
    fun render(heardServerMs: Double, frames: Int, outRate: Double, left: FloatArray, right: FloatArray): Boolean =
        synchronized(lock) {
            java.util.Arrays.fill(left, 0, frames, 0f)
            java.util.Arrays.fill(right, 0, frames, 0f)
            var produced = false
            val frameMs = 1000.0 / outRate

            val ideal = heardServerMs - _delay - _offset
            if (cursorMs == null && chunks.isNotEmpty()) cursorMs = ideal
            var cursor = cursorMs
            if (cursor != null) {
                accFrames += frames
                if (accFrames >= (outRate * 0.02).toInt()) {
                    accFrames = 0
                    val v = drift.update(ideal - cursor)
                    if (v.jump) {
                        cursor = ideal
                        jumps++
                        lastErr = 0.0
                        rate = 1.0
                    } else {
                        rate = v.rate
                        lastErr = v.errMs
                    }
                }
                while (chunks.isNotEmpty() && chunks.first().endMs < cursor!! - 50) chunks.removeFirst()

                val step = frameMs * rate
                var ci = 0
                var pos = cursor!!
                for (i in 0 until frames) {
                    while (ci < chunks.size && chunks[ci].endMs <= pos) ci++
                    if (ci >= chunks.size) { pos += step; continue }
                    val c = chunks[ci]
                    if (pos < c.startMs) { pos += step; continue } // hole in capture time → silence
                    val f = (pos - c.startMs) * c.sampleRate / 1000.0
                    val i0 = minOf(f.toInt(), c.frames - 1)
                    val frac = (f - i0).toFloat()
                    var l0 = c.l[i0]
                    var r0 = c.r[i0]
                    var l1 = l0
                    var r1 = r0
                    if (i0 + 1 < c.frames) {
                        l1 = c.l[i0 + 1]; r1 = c.r[i0 + 1]
                    } else if (ci + 1 < chunks.size && abs(chunks[ci + 1].startMs - c.endMs) < 1) {
                        l1 = chunks[ci + 1].l[0]; r1 = chunks[ci + 1].r[0]
                    }
                    l0 += (l1 - l0) * frac
                    r0 += (r1 - r0) * frac
                    when (_channel) {
                        Channel.STEREO -> { left[i] = l0; right[i] = r0 }
                        Channel.LEFT -> { left[i] = l0; right[i] = l0 }
                        Channel.RIGHT -> { left[i] = r0; right[i] = r0 }
                        Channel.MONO -> { val m = (l0 + r0) * 0.5f; left[i] = m; right[i] = m }
                    }
                    pos += step
                    produced = true
                }
                cursorMs = pos
            }

            chirp?.let { ch ->
                val relMs = ch.startMs - heardServerMs
                val first = (relMs / frameMs).roundToInt()
                val total = ch.samples.size
                val lastFrame = first + (total * outRate / ch.sampleRate).toInt()
                if (lastFrame < 0) {
                    chirp = null
                } else if (first < frames) {
                    for (i in max(0, first) until frames) {
                        val k = ((i - first) * ch.sampleRate / outRate).toInt()
                        if (k >= total) { chirp = null; break }
                        val v = ch.samples[k] * 0.9f
                        left[i] += v; right[i] += v
                    }
                }
            }

            silentFrames = if (produced) 0 else silentFrames + frames
            produced
        }

    fun stats(outRate: Double = 48000.0): Stats = synchronized(lock) {
        Stats(
            playing = silentFrames / outRate < 0.5,
            syncErrMs = lastErr,
            bufferMs = cursorMs?.let { max(0.0, newestEndMs - it) } ?: 0.0,
            jumps = jumps, lateDropped = late, rate = rate,
        )
    }
}
