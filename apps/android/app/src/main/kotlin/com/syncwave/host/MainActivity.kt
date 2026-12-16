package com.syncwave.host

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color as AColor
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.syncwave.protocol.JoinLink
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // draw behind the system bars (mandatory on Android 15) and keep their icons light on our dark UI
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(AColor.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(AColor.TRANSPARENT),
        )
        setContent { SyncWaveTheme { Screen() } }
    }

    @Composable
    private fun Screen() {
        var tab by remember { mutableStateOf(0) }
        Column(Modifier.fillMaxSize().background(SW.Screen)) {
            Box(Modifier.weight(1f).fillMaxWidth().windowInsetsPadding(WindowInsets.statusBars).imePadding()) {
                if (tab == 0) ListenScreen() else HostScreen()
            }
            NavigationBar(containerColor = SW.Card, tonalElevation = 0.dp) {
                val colors = NavigationBarItemDefaults.colors(
                    selectedIconColor = Color.White, selectedTextColor = SW.Aqua, indicatorColor = SW.Violet,
                    unselectedIconColor = SW.TextDim, unselectedTextColor = SW.TextDim,
                )
                NavigationBarItem(selected = tab == 0, onClick = { tab = 0 }, colors = colors, label = { Text("Listen") },
                    icon = { Icon(painterResource(R.drawable.ic_nav_listen), null, Modifier.size(24.dp)) })
                NavigationBarItem(selected = tab == 1, onClick = { tab = 1 }, colors = colors, label = { Text("Host") },
                    icon = { Icon(painterResource(R.drawable.ic_nav_host), null, Modifier.size(24.dp)) })
            }
        }
    }

    /** Join a room hosted from the web, a laptop, an iPhone or another Android phone, and keep it playing in the background. */
    @Composable
    private fun ListenScreen() {
        val prefs = getSharedPreferences("syncwave", Context.MODE_PRIVATE)
        val ui by ListenState.ui.collectAsState()
        val server = BuildConfig.DEFAULT_RELAY_URL
        var code by remember { mutableStateOf("") }
        var pin by remember { mutableStateOf("") }
        var name by remember { mutableStateOf(prefs.getString("name", android.os.Build.MODEL ?: "Android") ?: "Android") }
        var needsPin by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf("") }
        var busy by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { /* the service runs either way */ }

        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            BrandHeader(if (ui.active) "Connected to a room" else "Every speaker. One moment.")
            if (ui.active) {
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
                SwCard {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { WaveOrb(active = ui.playing && !ui.localMuted) }
                    Text("ROOM", color = SW.TextDim, fontSize = 12.sp, letterSpacing = 2.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 12.dp))
                    RoomCode(ui.roomCode)
                    Box(Modifier.fillMaxWidth().padding(top = 14.dp), contentAlignment = Alignment.Center) { StatusPill(status, ui.playing && !ui.localMuted) }
                }
                SwCard {
                    SectionLabel("This phone")
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("Pause on this phone", color = SW.Text, fontSize = 16.sp, modifier = Modifier.weight(1f))
                        Switch(checked = ui.localMuted, colors = swSwitchColors(), onCheckedChange = {
                            startService(Intent(this@MainActivity, ListenService::class.java).setAction(ListenService.ACTION_TOGGLE))
                        })
                    }
                    Row(Modifier.fillMaxWidth().padding(top = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Timing nudge", color = SW.Text, fontSize = 16.sp, modifier = Modifier.weight(1f))
                        Text("${ui.offsetMs.toInt()} ms", color = SW.Aqua, fontWeight = FontWeight.SemiBold)
                    }
                    // the slider only reports the final value to the service-owned client through the shared state holder
                    var nudge by remember(ui.offsetMs) { mutableStateOf(ui.offsetMs.toFloat()) }
                    Slider(value = nudge, onValueChange = { nudge = it }, onValueChangeFinished = { ListenNudge.request(nudge.toDouble()) }, valueRange = -500f..500f, colors = swSliderColors())
                    Text("Move it if this speaker (a Bluetooth one, say) is a little early or late. The host can also calibrate it automatically.", color = SW.TextDim, fontSize = 13.sp)
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Stat("Round trip", "${ui.rttMs.toInt()} ms", Modifier.weight(1f))
                    Stat("Sync error", "${"%.1f".format(ui.syncErrMs)} ms", Modifier.weight(1f))
                }
                OutlineButton("Leave room", { startService(Intent(this@MainActivity, ListenService::class.java).setAction(ListenService.ACTION_STOP)) })
                Text("Sound keeps playing with the screen off or the app in the background. If your phone stops it, turn off battery optimisation for SyncWave.", color = SW.TextDim, fontSize = 13.sp)
            } else {
                SwCard {
                    SectionLabel("Join a room")
                    SwField(code, { code = it.uppercase() }, "Room code or link", keyboard = CodeKeyboard, center = true,
                        textStyle = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, letterSpacing = 3.sp))
                    if (needsPin) SwField(pin, { pin = it }, "Room PIN", visual = PasswordVisualTransformation(), modifier = Modifier.padding(top = 12.dp))
                    SwField(name, { name = it }, "Your device name", modifier = Modifier.padding(top = 12.dp))
                    GradientButton(if (busy) "Joining…" else "Join & turn on sound", enabled = !busy && code.isNotBlank(), modifier = Modifier.padding(top = 20.dp), onClick = {
                        error = ""
                        val parsed = JoinLink.parse(code)
                        if (parsed == null) { error = "Enter the 5-character room code (or paste the room link)."; return@GradientButton }
                        busy = true
                        scope.launch {
                            ListenClient.findRoom(parsed, server).onSuccess { (base, room) ->
                                needsPin = room.hasPin
                                if (room.hasPin && pin.isEmpty()) {
                                    error = "This room is protected. Enter its PIN."
                                } else {
                                    prefs.edit().putString("name", name).apply()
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
                    })
                }
                val last = ui.fatal
                if (last != null) Notice(last)
                if (error.isNotEmpty()) Notice(error)
            }
        }
    }

    @Composable
    private fun HostScreen() {
        val server = BuildConfig.DEFAULT_RELAY_URL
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

        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            BrandHeader("Host from this phone")
            val rm = room
            if (rm == null) {
                SwCard {
                    SectionLabel("New room")
                    Text("Create a room, then share this phone's audio to every phone that joins.", color = SW.TextDim, fontSize = 14.sp)
                    GradientButton("Create a room", modifier = Modifier.padding(top = 20.dp), onClick = {
                        error = ""
                        scope.launch {
                            runCatching { RelayHost.createRoom(server) }
                                .onSuccess { room = it }
                                .onFailure { error = "Could not create a room: ${it.message}" }
                        }
                    })
                }
            } else {
                SwCard {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { WaveOrb(active = sharing) }
                    Text("ROOM CODE", color = SW.TextDim, fontSize = 12.sp, letterSpacing = 2.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 12.dp))
                    RoomCode(rm.code)
                    Text("Open SyncWave on another phone and enter this code.", color = SW.TextDim, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
                    Box(Modifier.fillMaxWidth().padding(top = 14.dp), contentAlignment = Alignment.Center) { StatusPill(if (sharing) "Sharing this phone's audio" else "Ready to share", sharing) }
                }
                if (!sharing) {
                    GradientButton("Share this phone's audio", onClick = {
                        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                            projection.launch((getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager).createScreenCaptureIntent())
                        } else micPermission.launch(Manifest.permission.RECORD_AUDIO)
                    })
                } else {
                    OutlineButton("Stop sharing", {
                        startService(Intent(this@MainActivity, CaptureService::class.java).setAction(CaptureService.ACTION_STOP))
                        sharing = false
                    })
                    Text("Apps that block capture (Netflix, Spotify…) will be silent.", color = SW.TextDim, fontSize = 13.sp)
                }
            }
            if (error.isNotEmpty()) Notice(error)
        }
    }
}
