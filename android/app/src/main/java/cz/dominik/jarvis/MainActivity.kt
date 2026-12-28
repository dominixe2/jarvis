package cz.dominik.jarvis

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val Night = Color(0xFF080B0E)
private val Panel = Color(0xFF11171C)
private val Cyan = Color(0xFF9DEBFF)
private val Muted = Color(0xFF7F929B)

data class ChatLine(val text: String, val fromUser: Boolean, val time: Long = System.currentTimeMillis())

class MainActivity : ComponentActivity(), TextToSpeech.OnInitListener {
    private var tts: TextToSpeech? = null
    private var recognizer: SpeechRecognizer? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(8, 11, 14)
        window.navigationBarColor = android.graphics.Color.rgb(8, 11, 14)
        tts = TextToSpeech(this, this)
        setContent {
            JarvisApp(
                onSpeak = { speak(it) },
                onListen = { result, error -> listen(result, error) },
                onStopListening = { recognizer?.cancel() }
            )
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            tts?.language = Locale.forLanguageTag("cs-CZ")
            tts?.setSpeechRate(1.0f)
        }
    }

    private fun speak(text: String) {
        tts?.language = Locale.forLanguageTag("cs-CZ")
        tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "jarvis-${System.currentTimeMillis()}")
    }

    private fun listen(onResult: (String) -> Unit, onError: () -> Unit) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 410)
            onError()
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { onError(); return }
        runCatching {
            recognizer?.destroy()
            recognizer = SpeechRecognizer.createSpeechRecognizer(this)
            recognizer?.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onError(error: Int) { onError() }
                override fun onResults(results: Bundle?) {
                    val spoken = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                    if (spoken.isNullOrBlank()) onError() else onResult(spoken)
                }
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "cs-CZ")
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "cs-CZ")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            }
            recognizer?.startListening(intent)
        }.onFailure { onError() }
    }

    override fun onDestroy() {
        recognizer?.destroy()
        tts?.stop()
        tts?.shutdown()
        super.onDestroy()
    }
}

@Composable
private fun JarvisApp(
    onSpeak: (String) -> Unit,
    onListen: ((String) -> Unit, () -> Unit) -> Unit,
    onStopListening: () -> Unit
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val prefs = remember { context.getSharedPreferences("jarvis", 0) }
    val gson = remember { Gson() }
    val historyType = remember { object : TypeToken<MutableList<ChatLine>>() {}.type }
    var messages by remember {
        mutableStateOf(
            runCatching {
                gson.fromJson<MutableList<ChatLine>>(prefs.getString("history", "[]"), historyType) ?: mutableListOf()
            }.getOrDefault(mutableListOf())
        )
    }
    var input by remember { mutableStateOf("") }
    var listening by remember { mutableStateOf(false) }
    var settings by remember { mutableStateOf(false) }
    var voiceEnabled by remember { mutableStateOf(prefs.getBoolean("voice", true)) }
    var reducedMotion by remember { mutableStateOf(prefs.getBoolean("reduced", false)) }
    var status by remember { mutableStateOf("PŘIPRAVEN") }

    fun persist() {
        prefs.edit().putString("history", gson.toJson(messages.takeLast(100))).apply()
    }

    fun answerFor(text: String): String {
        val q = text.lowercase(Locale("cs", "CZ"))
        return when {
            q.contains("ahoj") || q.contains("čau") -> "Zdravím. Jsem JARVIS. Co pro tebe mohu udělat?"
            q.contains("jak se máš") -> "Systémy běží stabilně. Jsem připraven."
            q.contains("čas") -> "Aktuální čas je " + SimpleDateFormat("HH:mm", Locale("cs", "CZ")).format(Date()) + "."
            q.contains("datum") || q.contains("dnes") -> "Dnes je " + SimpleDateFormat("EEEE d. MMMM yyyy", Locale("cs", "CZ")).format(Date()) + "."
            q.contains("kdo jsi") -> "Jsem JARVIS, tvůj digitální společník. Zatím pracuji v lokálním režimu."
            q.contains("pomoc") -> "Mohu komunikovat, odpovídat na jednoduché otázky a říct čas nebo datum. Hlasové služby zajišťuje Android."
            else -> "Rozumím: \"$text\". Jsem zatím v offline základním režimu. Pro skutečné AI odpovědi bude později potřeba připojit AI službu."
        }
    }

    fun send(text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        messages = (messages + ChatLine(clean, true)).takeLast(100)
        val reply = answerFor(clean)
        messages = (messages + ChatLine(reply, false)).takeLast(100)
        persist()
        input = ""
        if (voiceEnabled) {
            status = "MLUVÍM"
            onSpeak(reply)
            status = "PŘIPRAVEN"
        }
    }

    MaterialTheme(colorScheme = darkColorScheme(
        background = Night, surface = Panel, primary = Cyan, onPrimary = Night,
        onBackground = Color(0xFFEAF7FA), onSurface = Color(0xFFEAF7FA)
    )) {
        Surface(Modifier.fillMaxSize(), color = Night) {
            Column(
                Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 14.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("J A R V I S", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold, letterSpacing = 4.sp)
                        Text("LIVING PHONE  /  v0.1", color = Muted, fontSize = 10.sp, letterSpacing = 2.sp)
                    }
                    IconButton(onClick = { settings = !settings }) {
                        Icon(Icons.Default.Settings, contentDescription = "Nastavení", tint = Cyan)
                    }
                }
                Spacer(Modifier.height(8.dp))
                if (settings) {
                    SettingsPanel(
                        voiceEnabled,
                        { voiceEnabled = it; prefs.edit().putBoolean("voice", it).apply() },
                        reducedMotion,
                        { reducedMotion = it; prefs.edit().putBoolean("reduced", it).apply() },
                        {
                            messages = mutableListOf()
                            persist()
                        }
                    )
                    Spacer(Modifier.height(12.dp))
                    TextButton(onClick = { settings = false }) { Text("ZPĚT") }
                } else {
                    Box(Modifier.weight(0.9f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            AvatarFace(listening, reducedMotion)
                            Spacer(Modifier.height(20.dp))
                            Text(status, color = if (listening) Cyan else Muted, fontSize = 11.sp, letterSpacing = 3.sp)
                            Text("Jsem tady.", color = Color.White.copy(alpha = 0.88f), fontSize = 18.sp, fontWeight = FontWeight.Light)
                        }
                    }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("KOMUNIKACE", color = Muted, fontSize = 10.sp, letterSpacing = 2.sp)
                        Spacer(Modifier.weight(1f))
                        Text("${messages.size} ZPRÁV", color = Muted, fontSize = 10.sp)
                    }
                    Spacer(Modifier.height(8.dp))
                    LazyColumn(
                        modifier = Modifier.weight(0.8f).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Panel).padding(12.dp),
                        reverseLayout = true
                    ) {
                        items(messages.asReversed()) { line ->
                            Column(
                                Modifier.fillMaxWidth().padding(vertical = 5.dp),
                                horizontalAlignment = if (line.fromUser) Alignment.End else Alignment.Start
                            ) {
                                Text(if (line.fromUser) "TY" else "JARVIS", color = if (line.fromUser) Muted else Cyan, fontSize = 9.sp, letterSpacing = 2.sp)
                                Text(line.text, color = Color(0xFFE5F0F3), fontSize = 14.sp)
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Panel).padding(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BasicTextField(
                            value = input,
                            onValueChange = { input = it },
                            modifier = Modifier.weight(1f).padding(horizontal = 10.dp, vertical = 12.dp),
                            textStyle = androidx.compose.ui.text.TextStyle(color = Color.White, fontSize = 14.sp),
                            cursorBrush = Brush.verticalGradient(listOf(Cyan, Cyan)),
                            decorationBox = { inner ->
                                if (input.isEmpty()) Text("Napiš JARVISovi…", color = Muted, fontSize = 14.sp)
                                inner()
                            }
                        )
                        IconButton(onClick = {
                            if (!listening) {
                                listening = true
                                status = "NASLOUCHÁM"
                                onListen(
                                    { result -> listening = false; status = "PŘIPRAVEN"; send(result) },
                                    { listening = false; status = "HLAS NEDOSTUPNÝ" }
                                )
                            } else {
                                onStopListening()
                                listening = false
                                status = "PŘIPRAVEN"
                            }
                        }) {
                            Icon(Icons.Default.Mic, contentDescription = "Mluvit", tint = if (listening) Cyan else Muted)
                        }
                        IconButton(onClick = { send(input) }) {
                            Icon(Icons.Default.Send, contentDescription = "Odeslat", tint = Cyan)
                        }
                    }
                    Text("HLASOVÉ ROZPOZNÁVÁNÍ ZAJIŠŤUJE ANDROID", color = Muted, fontSize = 9.sp, letterSpacing = 1.sp, modifier = Modifier.padding(top = 8.dp))
                }
            }
        }
    }
}

@Composable
private fun AvatarFace(listening: Boolean, reducedMotion: Boolean) {
    val transition = rememberInfiniteTransition(label = "eyes")
    val blink by transition.animateFloat(
        initialValue = 1f,
        targetValue = 0.16f,
        animationSpec = infiniteRepeatable(
            animation = tween(if (reducedMotion) 5200 else 3000, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "blink"
    )
    val drift by transition.animateFloat(
        initialValue = -5f,
        targetValue = 5f,
        animationSpec = infiniteRepeatable(tween(if (reducedMotion) 5200 else 1900), RepeatMode.Reverse),
        label = "gaze"
    )
    Canvas(Modifier.fillMaxWidth().height(190.dp)) {
        val centerY = size.height / 2f
        val eyeWidth = size.width * 0.29f
        val eyeHeight = 58.dp.toPx() * blink
        val gap = 22.dp.toPx()
        val leftX = size.width / 2f - gap / 2f - eyeWidth / 2f
        val rightX = size.width / 2f + gap / 2f + eyeWidth / 2f
        val glow = if (listening) Color(0xFFB7F4FF) else Cyan
        listOf(leftX, rightX).forEach { x ->
            drawRoundRect(
                brush = Brush.verticalGradient(listOf(glow.copy(alpha = 0.22f), Color.Transparent)),
                topLeft = Offset(x - eyeWidth * 0.58f, centerY - eyeHeight * 0.85f),
                size = androidx.compose.ui.geometry.Size(eyeWidth * 1.16f, eyeHeight * 1.7f),
                cornerRadius = androidx.compose.ui.geometry.CornerRadius(eyeWidth)
            )
            drawRoundRect(
                color = glow,
                topLeft = Offset(x - eyeWidth / 2f + drift, centerY - eyeHeight / 2f),
                size = androidx.compose.ui.geometry.Size(eyeWidth, eyeHeight),
                cornerRadius = androidx.compose.ui.geometry.CornerRadius(eyeWidth / 2f)
            )
            drawLine(
                Color.White.copy(alpha = 0.55f),
                Offset(x - eyeWidth * 0.22f + drift, centerY - eyeHeight * 0.2f),
                Offset(x + eyeWidth * 0.12f + drift, centerY - eyeHeight * 0.2f),
                2.dp.toPx(),
                cap = StrokeCap.Round
            )
        }
    }
}

@Composable
private fun SettingsPanel(
    voice: Boolean,
    onVoice: (Boolean) -> Unit,
    reduced: Boolean,
    onReduced: (Boolean) -> Unit,
    onClear: () -> Unit
) {
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Panel).padding(18.dp)) {
        Text("NASTAVENÍ JARVISE", color = Cyan, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Hlasové odpovědi", Modifier.weight(1f), color = Color.White)
            Switch(checked = voice, onCheckedChange = onVoice)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Omezit animace", Modifier.weight(1f), color = Color.White)
            Switch(checked = reduced, onCheckedChange = onReduced)
        }
        Spacer(Modifier.height(18.dp))
        OutlinedButton(onClick = onClear, modifier = Modifier.fillMaxWidth()) {
            Icon(Icons.Default.Delete, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text("Smazat historii")
        }
        Spacer(Modifier.height(8.dp))
        Text("Mikrofon se aktivuje pouze po stisku tlačítka. Aplikace neposlouchá na pozadí.", color = Muted, fontSize = 12.sp)
    }
}
