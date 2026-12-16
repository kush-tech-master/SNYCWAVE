package com.syncwave.protocol

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

object Chirp {
    /** Hann-windowed linear chirp, identical to makeChirp() in packages/shared/src/dsp.ts (the calibration signal). */
    fun make(sampleRate: Double, f0: Double = 1500.0, f1: Double = 7000.0, ms: Double = 120.0): FloatArray {
        val n = (sampleRate * ms / 1000).roundToInt()
        val t = n / sampleRate
        val k = (f1 - f0) / t
        return FloatArray(n) { i ->
            val x = i / sampleRate
            val w = 0.5 - 0.5 * cos(2 * PI * i / (n - 1))
            (sin(2 * PI * (f0 * x + 0.5 * k * x * x)) * w).toFloat()
        }
    }
}
