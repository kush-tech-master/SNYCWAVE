package com.syncwave.protocol

import kotlin.math.abs

/** Identical to packages/shared/src/capture-clock.ts: running frame count, re-anchored only on real drift. */
class CaptureClock(
    private val frameMs: Double = 20.0,
    private val thresholdMs: Double = 15.0,
    private val windowFrames: Int = 100,
    private val firstWindowFrames: Int = 25,
) {
    private var anchor: Double? = null
    private var count = 0
    private val lags = ArrayList<Double>()
    private var checked = false
    var realignments = 0
        private set

    /** @param arrivalServerMs server-clock time when the just-completed frame was delivered. */
    fun next(arrivalServerMs: Double): Double {
        var a = anchor ?: (arrivalServerMs - frameMs).also { anchor = it; count = 0 }
        val expected = a + count * frameMs
        lags.add(arrivalServerMs - frameMs - expected)
        if (lags.size >= (if (checked) windowFrames else firstWindowFrames)) {
            checked = true
            val minLag = lags.min()
            lags.clear()
            if (abs(minLag) > thresholdMs) {
                a += minLag
                anchor = a
                realignments++
            }
        }
        val ts = a + count * frameMs
        count++
        return ts
    }

    fun reset() {
        anchor = null
        count = 0
        lags.clear()
        checked = false
    }
}
