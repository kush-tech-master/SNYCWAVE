package com.syncwave.protocol

object RoomCode {
    const val ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
    const val LENGTH = 5
    fun normalize(s: String): String = s.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }
    fun isValid(code: String): Boolean = code.length == LENGTH && code.all { it in ALPHABET }
}
