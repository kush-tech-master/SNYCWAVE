package com.syncwave.host

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class SavedRoom(val id: String, val name: String, val code: String, val hasPin: Boolean)

/** Sign-in and saved rooms against the relay's account API (bearer tokens, `x-client: native`). */
object Account {
    private val http = OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS).build()
    private val json = "application/json".toMediaType()
    private lateinit var appContext: Context
    private val _name = MutableStateFlow<String?>(null)
    val name: StateFlow<String?> = _name

    private val prefs get() = appContext.getSharedPreferences("syncwave-account", Context.MODE_PRIVATE)
    private val base get() = BuildConfig.DEFAULT_RELAY_URL.trimEnd('/')

    fun init(context: Context) {
        appContext = context.applicationContext
        _name.value = if (prefs.getString("refresh", null) != null) prefs.getString("name", "") else null
    }

    private fun fail(body: String, code: Int): Nothing {
        val msg = runCatching { JSONObject(body).optString("error") }.getOrNull()
        throw IllegalStateException(if (msg.isNullOrEmpty()) "Relay returned HTTP $code" else msg)
    }

    private fun call(path: String, method: String, body: JSONObject?, token: String?): Pair<Int, String> {
        val b = Request.Builder().url(base + path).header("x-client", "native")
        if (token != null) b.header("authorization", "Bearer $token")
        val rb = if (method == "GET") null else (body ?: JSONObject()).toString().toRequestBody(json)
        b.method(method, rb)
        http.newCall(b.build()).execute().use { return it.code to (it.body?.string() ?: "") }
    }

    private fun store(j: JSONObject) {
        prefs.edit().putString("access", j.getString("accessToken")).putString("refresh", j.getString("refreshToken"))
            .putString("name", j.getJSONObject("user").optString("displayName")).apply()
        _name.value = prefs.getString("name", "")
    }

    suspend fun signIn(email: String, password: String, displayName: String?) = withContext(Dispatchers.IO) {
        val body = JSONObject().put("email", email.trim()).put("password", password)
        if (displayName != null) body.put("displayName", displayName.trim())
        val (code, text) = call(if (displayName != null) "/api/auth/register" else "/api/auth/login", "POST", body, null)
        if (code != 200) fail(text, code)
        store(JSONObject(text))
    }

    suspend fun signOut() = withContext(Dispatchers.IO) {
        prefs.getString("refresh", null)?.let { runCatching { call("/api/auth/logout", "POST", JSONObject().put("refreshToken", it), null) } }
        prefs.edit().clear().apply()
        _name.value = null
    }

    /** Authenticated call; refreshes the tokens once on 401. */
    private fun authed(path: String, method: String = "GET", body: JSONObject? = null): String {
        var (code, text) = call(path, method, body, prefs.getString("access", null))
        if (code == 401) {
            val rt = prefs.getString("refresh", null)
            if (rt != null) {
                val (rc, rtext) = call("/api/auth/refresh", "POST", JSONObject().put("refreshToken", rt), null)
                if (rc == 200) {
                    store(JSONObject(rtext))
                    call(path, method, body, prefs.getString("access", null)).let { code = it.first; text = it.second }
                }
            }
            if (code == 401) { prefs.edit().clear().apply(); _name.value = null; fail("{\"error\":\"Please sign in again.\"}", 401) }
        }
        if (code !in 200..299) fail(text, code)
        return text
    }

    suspend fun savedRooms(): List<SavedRoom> = withContext(Dispatchers.IO) {
        val arr = JSONObject(authed("/api/saved-rooms")).getJSONArray("rooms")
        (0 until arr.length()).map { arr.getJSONObject(it) }.map { SavedRoom(it.getString("id"), it.getString("name"), it.getString("code"), it.optBoolean("hasPin")) }
    }

    suspend fun createSaved(name: String, pin: String?) = withContext(Dispatchers.IO) {
        val b = JSONObject().put("name", name.trim())
        if (!pin.isNullOrBlank()) b.put("pin", pin)
        authed("/api/saved-rooms", "POST", b)
    }

    suspend fun deleteSaved(id: String) = withContext(Dispatchers.IO) { authed("/api/saved-rooms/$id", "DELETE") }

    suspend fun open(id: String): CreatedRoom = withContext(Dispatchers.IO) {
        val j = JSONObject(authed("/api/saved-rooms/$id/open", "POST"))
        CreatedRoom(j.getString("code"), j.getString("adminKey"))
    }
}
