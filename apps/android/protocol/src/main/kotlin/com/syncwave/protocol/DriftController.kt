package com.syncwave.protocol

import kotlin.math.abs

/**
 * Port of packages/shared/src/drift.ts: small errors are slewed with at most ±0.4 % rate, sustained errors over
 * 40 ms jump straight to the ideal position.
 */
class DriftController(
    private val jumpMs: Double = 40.0,
    private val maxRate: Double = 0.004,
    private val deadZoneMs: Double = 3.0,
    private val gainPerMs: Double = 0.0004,
    private val alpha: Double = 0.1,
    private val bigNeeded: Int = 3,
) {
    data class Result(val jump: Boolean, val rate: Double, val errMs: Double)

    private var ema = 0.0
    private var hasEma = false
    private var bigCount = 0

    fun update(errMs: Double): Result {
        if (abs(errMs) > jumpMs) {
            bigCount++
            if (bigCount >= bigNeeded) {
                reset()
                return Result(true, 1.0, 0.0)
            }
        } else {
            bigCount = 0
        }
        val clamped = errMs.coerceIn(-jumpMs, jumpMs)
        ema = if (hasEma) ema + alpha * (clamped - ema) else clamped
        hasEma = true
        if (abs(ema) < deadZoneMs) return Result(false, 1.0, ema)
        val adj = (ema * gainPerMs).coerceIn(-maxRate, maxRate)
        return Result(false, 1.0 + adj, ema)
    }

    fun reset() {
        ema = 0.0
        hasEma = false
        bigCount = 0
    }
}
