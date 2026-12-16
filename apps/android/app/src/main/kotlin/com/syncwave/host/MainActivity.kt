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
            Text("SyncWave Host", style = MaterialTheme.typography.headlineMedium)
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
