package com.syncwave.protocol

/** NTP-style estimator, identical to packages/shared/src/clock.ts (median offset of the lowest-RTT samples). */
class ClockEstimator(private val maxSamples: Int = 30, private val best: Int = 5) {
    private data class Sample(val rtt: Double, val offset: Double)

    private val samples = ArrayList<Sample>()

    fun addSample(sent: Double, serverTime: Double, received: Double) {
        val rtt = received - sent
        if (!rtt.isFinite() || rtt < 0 || !serverTime.isFinite()) return
        samples.add(Sample(rtt, serverTime - (sent + received) / 2))
        if (samples.size > maxSamples) samples.removeAt(0)
    }

    val ready: Boolean get() = samples.size >= 3

    private fun bestSamples(): List<Sample> = samples.sortedBy { it.rtt }.take(best)

    /** server - client, in ms. */
    val offset: Double
        get() {
            if (samples.isEmpty()) return 0.0
            val o = bestSamples().map { it.offset }.sorted()
            val mid = o.size / 2
            return if (o.size % 2 == 1) o[mid] else (o[mid - 1] + o[mid]) / 2
        }

    val rtt: Double
        get() {
            if (samples.isEmpty()) return 0.0
            val r = bestSamples().map { it.rtt }.sorted()
            return r[r.size / 2]
        }

    fun toServer(clientMs: Double) = clientMs + offset
    fun reset() = samples.clear()
}
