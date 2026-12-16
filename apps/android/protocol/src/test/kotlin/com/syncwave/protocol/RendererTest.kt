package com.syncwave.protocol

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The same scenarios as apps/ios/SyncWaveKit/Sources/listener-check (which run and pass on macOS). */
class RendererTest {
    private val sr = 48000.0

    /** s(t) = 0.6·sin(2π·500·t/1000), t = capture time in ms. */
    private fun signal(tMs: Double) = (0.6 * sin(2 * PI * 500 * tMs / 1000)).toFloat()

    private fun feed(r: SyncRenderer, from: Double, seconds: Double, skip: Set<Int> = emptySet()) {
        for (n in 0 until (seconds * 50).toInt()) {
            if (n in skip) continue
            val start = from + n * 20.0
            val l = FloatArray(960) { signal(start + it * 1000 / sr) }
            r.push(start, l, l.copyOf(), sr)
        }
    }

    private class Run(val out: FloatArray, val heard: DoubleArray)

    private fun render(r: SyncRenderer, heardFrom: Double, ms: Double, speed: Double = 1.0): Run {
        val block = 480
        val n = (ms / 10).toInt()
        val out = FloatArray(n * block)
        val heard = DoubleArray(n * block)
        val l = FloatArray(block)
        val rr = FloatArray(block)
        var t = heardFrom
        for (b in 0 until n) {
            r.render(t, block, sr, l, rr)
            for (i in 0 until block) {
                out[b * block + i] = l[i]
                heard[b * block + i] = t + i * 1000 / sr * speed
            }
            t += 10 * speed
        }
        return Run(out, heard)
    }

    @Test
    fun steadyPlaybackReproducesTheCaptureTimeline() {
        val r = SyncRenderer().apply { delayMs = 600.0 }
        feed(r, 10_000.0, 5.0)
        val run = render(r, 10_600.0, 2000.0)
        var worst = 0f
        for (i in 2000 until run.out.size) worst = maxOf(worst, abs(run.out[i] - signal(run.heard[i] - 600)))
        assertTrue(worst < 0.01f, "worst error $worst")
        assertEquals(0, r.stats().jumps)
    }

    @Test
    fun offsetShiftsPlayback() {
        val r = SyncRenderer().apply { delayMs = 600.0; offsetMs = 25.0 }
        feed(r, 10_000.0, 5.0)
        val run = render(r, 10_625.0, 1000.0)
        var worst = 0f
        for (i in 2000 until run.out.size) worst = maxOf(worst, abs(run.out[i] - signal(run.heard[i] - 625)))
        assertTrue(worst < 0.01f, "worst error $worst")
    }

    @Test
    fun lostPacketsBecomeSilenceAndNeighboursStayIntact() {
        val r = SyncRenderer()
        feed(r, 10_000.0, 4.0, skip = setOf(50, 51, 52))
        val run = render(r, 10_600.0, 2000.0)
        var holeMax = 0f
        for (i in run.out.indices) {
            val cap = run.heard[i] - 600
            if (cap > 11_002 && cap < 11_058) holeMax = maxOf(holeMax, abs(run.out[i]))
            if ((cap > 10_900 && cap < 10_995) || (cap > 11_070 && cap < 11_200)) {
                assertTrue(abs(run.out[i] - signal(cap)) < 0.02f, "audio next to the hole was altered at $cap")
            }
        }
        assertTrue(holeMax < 0.001f, "hole not silent: $holeMax")
    }

    @Test
    fun clockSkewIsAbsorbedBySlewingWithoutJumps() {
        val r = SyncRenderer()
        feed(r, 10_000.0, 40.0)
        render(r, 10_600.0, 300.0)
        render(r, 10_900.0, 20_000.0, speed = 1.002)
        val s = r.stats()
        assertTrue(abs(s.syncErrMs) < 8, "residual ${s.syncErrMs}")
        assertEquals(0, s.jumps)
        assertTrue(abs(s.rate - 1) <= 0.004 + 1e-9)
    }

    @Test
    fun aLargeStepIsFixedByOneJump() {
        val r = SyncRenderer()
        feed(r, 10_000.0, 20.0)
        render(r, 10_600.0, 500.0)
        render(r, 11_220.0, 1500.0)
        assertTrue(r.stats().jumps >= 1)
        val run = render(r, 12_720.0, 500.0)
        var worst = 0f
        for (i in 1000 until run.out.size) worst = maxOf(worst, abs(run.out[i] - signal(run.heard[i] - 600)))
        assertTrue(worst < 0.02f, "worst $worst")
    }

    @Test
    fun chirpIsPlacedOnItsExactHeardTime() {
        val r = SyncRenderer()
        val chirp = Chirp.make(sr)
        r.scheduleChirp(5_025.0, chirp, sr)
        val run = render(r, 5_000.0, 300.0)
        val start = 1200
        var worst = 0f
        for (k in chirp.indices) worst = maxOf(worst, abs(run.out[start + k] - chirp[k] * 0.9f))
        assertTrue(worst < 1e-5f && run.out[start - 1] == 0f, "worst $worst")
        assertEquals(5760, chirp.size)
    }

    @Test
    fun joinLinksAreParsed() {
        assertEquals("K7M2Q", JoinLink.parse("k7m2q")?.code)
        assertNull(JoinLink.parse("k7m2q")?.server)
        assertEquals("https://relay.example.com", JoinLink.parse("https://relay.example.com/room/k7m2q")?.server)
        assertEquals("http://192.168.1.20:3000", JoinLink.parse("http://192.168.1.20:3000/room/K7M2Q?x=1")?.server)
        assertNull(JoinLink.parse("hello"))
        assertNull(JoinLink.parse("https://x.com/nothing"))
    }
}
