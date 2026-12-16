package com.syncwave.protocol

/**
 * Understands what people paste into the "join" box: a bare code (`k7m2q`) or the link the web host shows
 * (`https://relay.example.com/room/K7M2Q`, `http://192.168.1.20:3000/room/K7M2Q`).
 */
object JoinLink {
    data class Parsed(val code: String, val server: String?)

    private val link = Regex("""^(https?)://([^/\s:]+)(?::(\d+))?(/[^\s?#]*)?""", RegexOption.IGNORE_CASE)

    fun parse(input: String): Parsed? {
        val text = input.trim()
        if (text.isEmpty()) return null
        val m = link.find(text)
        if (m != null) {
            val parts = (m.groupValues[4]).split('/').filter { it.isNotEmpty() }
            val i = parts.indexOfFirst { it == "room" || it == "r" || it == "join" }
            if (i < 0 || i + 1 >= parts.size) return null
            val code = RoomCode.normalize(parts[i + 1])
            if (!RoomCode.isValid(code)) return null
            val port = m.groupValues[3].let { if (it.isEmpty()) "" else ":$it" }
            return Parsed(code, "${m.groupValues[1].lowercase()}://${m.groupValues[2]}$port")
        }
        val code = RoomCode.normalize(text)
        return if (RoomCode.isValid(code)) Parsed(code, null) else null
    }
}
