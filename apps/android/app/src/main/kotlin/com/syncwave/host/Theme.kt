package com.syncwave.host

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** SyncWave brand palette: deep indigo night, electric violet, aqua accent (matches the app icon). */
object SW {
    val Night = Color(0xFF0B0720)
    val NightTop = Color(0xFF1A0F55)
    val Card = Color(0xFF151033)
    val CardHi = Color(0xFF1E1747)
    val Outline = Color(0xFF3B3270)
    val Violet = Color(0xFF7C5CFF)
    val VioletDeep = Color(0xFF4B2BD6)
    val Aqua = Color(0xFF5CF2E0)
    val Text = Color(0xFFF3F0FF)
    val TextDim = Color(0xFFB3AADB)
    val Danger = Color(0xFFFF6B81)
    val Good = Color(0xFF5CF2A0)

    val Primary = Brush.linearGradient(listOf(Color(0xFF6D4CFF), Color(0xFF9B4DF5)))
    val Screen = Brush.verticalGradient(listOf(Color(0xFF1B1058), Night, Night))
}

private val Scheme = darkColorScheme(
    primary = SW.Violet, onPrimary = Color.White,
    secondary = SW.Aqua, onSecondary = Color(0xFF06201D),
    background = SW.Night, onBackground = SW.Text,
    surface = SW.Card, onSurface = SW.Text,
    surfaceVariant = SW.CardHi, onSurfaceVariant = SW.TextDim,
    outline = SW.Outline, error = SW.Danger,
)

@Composable
fun SyncWaveTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = Scheme, content = content)

/** The app mark on a gradient tile, same artwork as the launcher icon. */
@Composable
fun LogoTile(size: Dp = 52.dp) {
    Box(
        Modifier.size(size).clip(RoundedCornerShape(size * 0.28f))
            .background(Brush.linearGradient(listOf(Color(0xFF1A0F55), Color(0xFF4B2BD6), Color(0xFF8A3FF0)))),
        contentAlignment = Alignment.Center,
    ) {
        Image(painterResource(R.drawable.ic_launcher_foreground), contentDescription = "SyncWave", modifier = Modifier.size(size).scale(1.3f))
    }
}

@Composable
fun BrandHeader(subtitle: String) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 20.dp)) {
        LogoTile()
        Column(Modifier.padding(start = 14.dp)) {
            Text("SyncWave", color = SW.Text, fontSize = 26.sp, fontWeight = FontWeight.Bold)
            Text(subtitle, color = SW.TextDim, fontSize = 14.sp)
        }
    }
}

@Composable
fun SwCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(SW.Card)
            .border(1.dp, SW.Outline.copy(alpha = 0.55f), RoundedCornerShape(24.dp)).padding(20.dp),
        content = content,
    )
}

@Composable
fun SectionLabel(text: String) {
    Text(text.uppercase(), color = SW.Aqua, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.2.sp, modifier = Modifier.padding(bottom = 10.dp))
}

@Composable
fun SwField(
    value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier,
    keyboard: KeyboardOptions = KeyboardOptions.Default, visual: VisualTransformation = VisualTransformation.None,
    textStyle: TextStyle = TextStyle(fontSize = 16.sp), center: Boolean = false, placeholder: String? = null,
) {
    OutlinedTextField(
        value, onChange, modifier = modifier.fillMaxWidth(), singleLine = true, shape = RoundedCornerShape(16.dp),
        label = { Text(label) }, placeholder = placeholder?.let { { Text(it, color = SW.TextDim.copy(alpha = 0.5f)) } },
        keyboardOptions = keyboard, visualTransformation = visual,
        textStyle = textStyle.copy(color = SW.Text, textAlign = if (center) TextAlign.Center else TextAlign.Start),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = SW.Aqua, unfocusedBorderColor = SW.Outline,
            focusedLabelColor = SW.Aqua, unfocusedLabelColor = SW.TextDim, cursorColor = SW.Aqua,
            focusedContainerColor = SW.CardHi, unfocusedContainerColor = SW.CardHi.copy(alpha = 0.6f),
        ),
    )
}

@Composable
fun GradientButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val shape = RoundedCornerShape(18.dp)
    Box(
        modifier.fillMaxWidth().height(56.dp).clip(shape)
            .background(if (enabled) SW.Primary else Brush.linearGradient(listOf(SW.CardHi, SW.CardHi)))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (enabled) Color.White else SW.TextDim.copy(alpha = 0.6f), fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun OutlineButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = SW.Danger) {
    val shape = RoundedCornerShape(18.dp)
    Box(
        modifier.fillMaxWidth().height(54.dp).clip(shape).border(1.5.dp, color.copy(alpha = 0.7f), shape)
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Text(text, color = color, fontSize = 16.sp, fontWeight = FontWeight.SemiBold) }
}

@Composable
fun Notice(text: String, color: Color = SW.Danger, modifier: Modifier = Modifier) {
    Text(
        text, color = color, fontSize = 14.sp,
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(color.copy(alpha = 0.12f))
            .border(1.dp, color.copy(alpha = 0.4f), RoundedCornerShape(14.dp)).padding(14.dp),
    )
}

@Composable
fun StatusPill(text: String, live: Boolean) {
    val c = if (live) SW.Good else SW.TextDim
    Row(
        Modifier.clip(CircleShape).background(c.copy(alpha = 0.14f)).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(c))
        Text(text, color = if (live) SW.Good else SW.Text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
fun Stat(label: String, value: String, modifier: Modifier = Modifier) {
    Column(
        modifier.clip(RoundedCornerShape(16.dp)).background(SW.CardHi).padding(14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(value, color = SW.Text, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text(label, color = SW.TextDim, fontSize = 12.sp, textAlign = TextAlign.Center)
    }
}

/** Big room code with a copy button. */
@Composable
fun RoomCode(code: String) {
    @Suppress("DEPRECATION")
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    var copied by androidx.compose.runtime.remember(code) { androidx.compose.runtime.mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(copied) {
        if (copied) { kotlinx.coroutines.delay(1800); copied = false }
    }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            code, color = SW.Text, fontSize = 52.sp, fontWeight = FontWeight.ExtraBold, fontFamily = FontFamily.Monospace,
            letterSpacing = 8.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
        )
        Text(
            if (copied) "Copied ✓" else "Copy code",
            color = if (copied) SW.Good else SW.Aqua, fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(top = 8.dp).clip(CircleShape).background(SW.CardHi)
                .clickable(role = Role.Button) {
                    clipboard.setText(androidx.compose.ui.text.AnnotatedString(code)); copied = true
                }
                .padding(horizontal = 18.dp, vertical = 9.dp),
        )
    }
}

/** Concentric waves from the logo; they ripple outwards while sound is playing. */
@Composable
fun WaveOrb(active: Boolean, modifier: Modifier = Modifier) {
    val t = rememberInfiniteTransition(label = "orb")
    val phase by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2400, easing = LinearEasing), RepeatMode.Restart), label = "phase")
    Canvas(modifier.size(150.dp)) {
        val c = Offset(size.width / 2, size.height / 2)
        val maxR = size.minDimension / 2
        for (i in 0 until 3) {
            val p = if (active) (phase + i / 3f) % 1f else (i + 1) / 4f
            val r = maxR * (0.32f + 0.68f * p)
            val a = if (active) (1f - p) * 0.75f else 0.22f
            drawCircle(SW.Aqua.copy(alpha = a), r, c, style = Stroke(width = 3.dp.toPx()))
        }
        drawCircle(Brush.radialGradient(listOf(SW.Violet, SW.VioletDeep), c, maxR * 0.34f), maxR * 0.34f, c)
        drawCircle(Color.White, maxR * 0.12f, c)
    }
}

@Composable
fun swSwitchColors() = SwitchDefaults.colors(
    checkedTrackColor = SW.Violet, checkedThumbColor = Color.White,
    uncheckedTrackColor = SW.CardHi, uncheckedThumbColor = SW.TextDim, uncheckedBorderColor = SW.Outline,
)

@Composable
fun swSliderColors() = SliderDefaults.colors(thumbColor = SW.Aqua, activeTrackColor = SW.Violet, inactiveTrackColor = SW.CardHi)

val CodeKeyboard = KeyboardOptions(capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Characters, keyboardType = KeyboardType.Ascii)

/** A QR code (black on white, with the quiet zone) for [content]. */
@Composable
fun QrImage(content: String, size: Dp = 180.dp) {
    val bitmap = androidx.compose.runtime.remember(content) {
        val m = com.google.zxing.qrcode.QRCodeWriter().encode(
            content, com.google.zxing.BarcodeFormat.QR_CODE, 0, 0, mapOf(com.google.zxing.EncodeHintType.MARGIN to 1),
        )
        val px = IntArray(m.width * m.height) { if (m.get(it % m.width, it / m.width)) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }
        android.graphics.Bitmap.createBitmap(px, m.width, m.height, android.graphics.Bitmap.Config.ARGB_8888).asImageBitmap()
    }
    Box(Modifier.clip(RoundedCornerShape(16.dp)).background(Color.White).padding(10.dp)) {
        Image(bitmap, "QR code to join this room", Modifier.size(size), filterQuality = androidx.compose.ui.graphics.FilterQuality.None)
    }
}

@Composable
fun GhostButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(18.dp)
    Box(
        modifier.fillMaxWidth().height(54.dp).clip(shape).border(1.5.dp, SW.Aqua.copy(alpha = 0.7f), shape)
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Text(text, color = SW.Aqua, fontSize = 16.sp, fontWeight = FontWeight.SemiBold) }
}
