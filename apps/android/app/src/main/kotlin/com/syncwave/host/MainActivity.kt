package com.syncwave.host

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.runtime.collectAsState
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.text.input.PasswordVisualTransformation
import com.syncwave.protocol.JoinLink
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme { Screen() } }
    }

    @Composable
    private fun Screen() {
        var tab by remember { mutableStateOf(0) }
        Column(Modifier.fillMaxSize()) {
            TabRow(selectedTabIndex = tab) {
                Tab(selected = tab == 0, onClick = { tab = 0 }, text = { Text("Listen") })
                Tab(selected = tab == 1, onClick = { tab = 1 }, text = { Text("Host") })
            }
            if (tab == 0) ListenScreen() else HostScreen()
        }
    }

    /** Join a room hosted from the web, a laptop, an iPhone or another Android phone, and keep it playing in the background. */
    @Composable
    private fun ListenScreen() {
        val prefs = getSharedPreferences("syncwave", Context.MODE_PRIVATE)
        val ui by ListenState.ui.collectAsState()
        var server by remember { mutableStateOf(prefs.getString("server", "https://") ?: "https://") }
        var code by remember { mutableStateOf("") }
        var pin by remember { mutableStateOf("") }
        var name by remember { mutableStateOf(prefs.getString("name", android.os.Build.MODEL ?: "Android") ?: "Android") }
        var needsPin by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf("") }
        var busy by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { /* the service runs either way */ }

        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp)) {
            Text("SyncWave", style = MaterialTheme.typography.headlineMedium)
            if (ui.active) {
                Text(ui.roomCode, style = MaterialTheme.typography.displayMedium, modifier = Modifier.padding(top = 16.dp))
                val status = when {
                    ui.fatal != null -> ui.fatal!!
                    ui.conn == "reconnecting" -> "Reconnecting…"
                    !ui.joined -> "Connecting…"
                    ui.pending -> "Waiting for the host to let you in…"
                    ui.localMuted -> "Paused on this phone"
                    !ui.streamActive -> if (ui.adminOnline) "Waiting for the host to start sharing" else "Waiting for the host"
                    ui.playing -> "Playing in sync"
                    else -> "Buffering…"
                }
                Text(status, modifier = Modifier.padding(top = 8.dp))
                Row(Modifier.padding(top = 16.dp)) {
                    Text("Pause on this phone", modifier = Modifier.padding(end = 12.dp))
                    Switch(checked = ui.localMuted, onCheckedChange = {
                        startService(Intent(this@MainActivity, ListenService::class.java).setAction(ListenService.ACTION_TOGGLE))
                    })
                }
                Text("Timing nudge: ${ui.offsetMs.toInt()} ms", modifier = Modifier.padding(top = 16.dp))
                // the slider only reports the final value to the service-owned client through the shared state holder
                var nudge by remember(ui.offsetMs) { mutableStateOf(ui.offsetMs.toFloat()) }
                Slider(value = nudge, onValueChange = { nudge = it }, onValueChangeFinished = { ListenNudge.request(nudge.toDouble()) }, valueRange = -500f..500f)
                Text("Move it if this speaker (a Bluetooth one, say) is a little early or late. The host can also calibrate it automatically.", style = MaterialTheme.typography.bodySmall)
                Text("Round trip ${ui.rttMs.toInt()} ms · sync error ${"%.1f".format(ui.syncErrMs)} ms", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp))
                Button(onClick = { startService(Intent(this@MainActivity, ListenService::class.java).setAction(ListenService.ACTION_STOP)) }, modifier = Modifier.padding(top = 16.dp)) { Text("Leave room") }
                Text("Sound keeps playing with the screen off or the app in the background. If your phone stops it, turn off battery optimisation for SyncWave.", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp))
            } else {
                OutlinedTextField(code, { code = it }, label = { Text("Room code or link") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 16.dp))
                if (needsPin) OutlinedTextField(pin, { pin = it }, label = { Text("Room PIN") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                OutlinedTextField(name, { name = it }, label = { Text("Your device name") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                OutlinedTextField(server, { server = it }, label = { Text("Relay URL (not needed with a room link)") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                Button(enabled = !busy && code.isNotBlank(), onClick = {
                    error = ""
                    val parsed = JoinLink.parse(code)
                    if (parsed == null) { error = "Enter the 5-character room code (or paste the room link)."; return@Button }
                    busy = true
                    scope.launch {
                        ListenClient.findRoom(parsed, server).onSuccess { (base, room) ->
                            needsPin = room.hasPin
                            if (room.hasPin && pin.isEmpty()) {
                                error = "This room is protected. Enter its PIN."
                            } else {
                                prefs.edit().putString("server", base).putString("name", name).apply()
                                if (android.os.Build.VERSION.SDK_INT >= 33) notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
                                startForegroundService(
                                    Intent(this@MainActivity, ListenService::class.java)
                                        .putExtra(ListenService.EXTRA_SERVER, base)
                                        .putExtra(ListenService.EXTRA_CODE, parsed.code)
                                        .putExtra(ListenService.EXTRA_PIN, pin)
                                        .putExtra(ListenService.EXTRA_NAME, name),
                                )
                            }
                        }.onFailure { error = it.message ?: "Could not join." }
                        busy = false
                    }
                }, modifier = Modifier.padding(top = 16.dp)) { Text(if (busy) "Joining…" else "Join & turn on sound") }
                val last = ui.fatal
                if (last != null) Text(last, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 12.dp))
                if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 12.dp))
            }
        }
    }

    @Composable
    private fun HostScreen() {
        val prefs = getSharedPreferences("syncwave", Context.MODE_PRIVATE)
        var server by remember { mutableStateOf(prefs.getString("server", "https://") ?: "https://") }
        var room by remember { mutableStateOf<CreatedRoom?>(null) }
        var error by remember { mutableStateOf("") }
        var sharing by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()

        val projection = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
            val data = r.data
            val rm = room
            if (r.resultCode == RESULT_OK && data != null && rm != null) {
                startForegroundService(
                    Intent(this, CaptureService::class.java)
                        .putExtra(CaptureService.EXTRA_RESULT_CODE, r.resultCode)
                        .putExtra(CaptureService.EXTRA_PROJECTION_DATA, data)
                        .putExtra(CaptureService.EXTRA_SERVER, server)
                        .putExtra(CaptureService.EXTRA_CODE, rm.code)
                        .putExtra(CaptureService.EXTRA_KEY, rm.adminKey),
                )
                sharing = true
            }
        }
        val micPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) projection.launch((getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager).createScreenCaptureIntent())
            else error = "Audio capture needs the microphone permission (Android requires it for playback capture)."
        }

        Column(Modifier.fillMaxSize().padding(24.dp)) {
            Text("Host from this phone", style = MaterialTheme.typography.headlineMedium)
            OutlinedTextField(server, { server = it }, label = { Text("Relay URL") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 16.dp))
            val rm = room
            if (rm == null) {
                Button(onClick = {
                    error = ""
                    scope.launch {
                        runCatching { RelayHost.createRoom(server) }
                            .onSuccess { room = it; prefs.edit().putString("server", server).apply() }
                            .onFailure { error = "Could not create a room: ${it.message}" }
                    }
                }, modifier = Modifier.padding(top = 16.dp)) { Text("Create a room") }
            } else {
                Text(rm.code, style = MaterialTheme.typography.displayMedium, modifier = Modifier.padding(top = 16.dp))
                Text("Phones join at $server with this code.")
                if (!sharing) {
                    Button(onClick = {
                        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                            projection.launch((getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager).createScreenCaptureIntent())
                        } else micPermission.launch(Manifest.permission.RECORD_AUDIO)
                    }, modifier = Modifier.padding(top = 16.dp)) { Text("Share this phone's audio") }
                } else {
                    Button(onClick = {
                        startService(Intent(this@MainActivity, CaptureService::class.java).setAction(CaptureService.ACTION_STOP))
                        sharing = false
                    }, modifier = Modifier.padding(top = 16.dp)) { Text("Stop sharing") }
                    Text("Apps that block capture (Netflix, Spotify…) will be silent.")
                }
            }
            if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 12.dp))
        }
    }
}
