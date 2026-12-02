package dk.zeroplay.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaCodec
import android.util.Log
import android.media.MediaCodecList
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.StandardMessageCodec
import io.flutter.plugin.platform.PlatformView
import io.flutter.plugin.platform.PlatformViewFactory
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit

/**
 * ZeroPlay's own player for Android.
 *
 * The server sends whole H.264 frames (Annex B) and Opus packets over a WebSocket. Each frame
 * goes straight into the device's hardware decoder (MediaCodec) in low-latency mode, and each
 * decoded picture is shown at once on a SurfaceView, which has a hardware layer of its own.
 * There is no jitter buffer: a frame is shown the moment it is decoded. With "Sharpen picture"
 * the pictures go through [Sharpen] (AMD FidelityFX Super Resolution 1) on the way.
 *
 * Messages: kind (1 video, 2 audio), flags (1 = key frame), RTP timestamp (4 bytes, big endian),
 * then the data.
 */
class Player(private val channel: MethodChannel) {
    private val main = Handler(Looper.getMainLooper())
    private val decodeThread = HandlerThread("zeroplay-video").apply { start() }
    private val decode = Handler(decodeThread.looper)
    private val audioThread = HandlerThread("zeroplay-audio").apply { start(); }
    private val audio = Handler(audioThread.looper)
    private val http = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).pingInterval(20, TimeUnit.SECONDS).build()

    private var socket: WebSocket? = null
    private var url: String? = null
    private var surface: Surface? = null
    private var viewSize = Pair(1920, 1080)
    var sharpen = false
        set(v) {
            field = v
            decode.post { resetVideo(); askKey() }
        }

    private var codec: MediaCodec? = null
    private var sharpener: Sharpen? = null
    private var waitingForKey = true
    /** The SPS the decoder was set up with: a key frame with another (the device picked another
     *  quality, so another picture size) sets the decoder up again. */
    private var configuredSps: ByteArray? = null
    private var shown = false
    private var generation = 0

    // Arrival times by presentation time, for the delay shown and the frame reports.
    private val arrived = HashMap<Long, Pair<Long, Int>>()
    private var framesThisSecond = 0
    private var delaySum = 0L
    private var delayCount = 0
    private var lastStats = SystemClock.elapsedRealtime()

    private var opus: MediaCodec? = null
    private var track: AudioTrack? = null

    fun setSurface(s: Surface?, w: Int, h: Int) {
        decode.post {
            surface = s
            if (w > 0 && h > 0) viewSize = Pair(w, h)
            resetVideo()
            if (s != null) askKey()
        }
    }

    fun start(u: String, sharp: Boolean) {
        stop()
        url = u
        sharpen = sharp
        val gen = ++generation
        socket = http.newWebSocket(Request.Builder().url(u).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (gen != generation) return
                val b = bytes.toByteArray()
                if (b.size < 6) return
                val ts = ((b[2].toLong() and 0xff) shl 24) or ((b[3].toLong() and 0xff) shl 16) or ((b[4].toLong() and 0xff) shl 8) or (b[5].toLong() and 0xff)
                val at = SystemClock.elapsedRealtime()
                if (b[0].toInt() == 1) {
                    val key = b[1].toInt() and 1 == 1
                    decode.post { video(b, key, ts, at) }
                } else if (b[0].toInt() == 2) {
                    audio.post { sound(b) }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (gen != generation) return
                Log.w("ZeroPlay", "picture connection failed, connecting again: $t")
                post("error", mapOf("text" to "The picture's connection dropped: ${t.message}"))
                // Try again in a moment, as long as this stream is still wanted.
                main.postDelayed({ if (gen == generation) url?.let { start(it, sharpen) } }, 1500)
            }
        })
    }

    fun stop() {
        generation++
        socket?.cancel()
        socket = null
        decode.post { resetVideo() }
        audio.post { resetAudio() }
        shown = false
    }

    private fun post(method: String, args: Any?) = main.post { channel.invokeMethod(method, args) }

    private fun askKey() = post("needKey", null)

    // ---------------------------------------------------------------- video

    private fun resetVideo() {
        try { codec?.stop() } catch (_: Exception) {}
        try { codec?.release() } catch (_: Exception) {}
        codec = null
        free.clear()
        pending.clear()
        sharpener?.release()
        sharpener = null
        waitingForKey = true
        arrived.clear()
        floorMs = Long.MAX_VALUE
    }

    /** SPS and PPS (with their start codes) from a key frame, for the decoder's setup. */
    private fun parameterSets(frame: ByteArray, from: Int): Pair<ByteArray?, ByteArray?> {
        var sps: ByteArray? = null
        var pps: ByteArray? = null
        val starts = ArrayList<Int>()
        var i = from
        while (i + 3 < frame.size) {
            if (frame[i].toInt() == 0 && frame[i + 1].toInt() == 0 && frame[i + 2].toInt() == 0 && frame[i + 3].toInt() == 1) {
                starts.add(i); i += 4
            } else i++
        }
        for ((n, s) in starts.withIndex()) {
            val end = if (n + 1 < starts.size) starts[n + 1] else frame.size
            when (frame[s + 4].toInt() and 0x1f) {
                7 -> sps = frame.copyOfRange(s, end)
                8 -> pps = frame.copyOfRange(s, end)
            }
        }
        return Pair(sps, pps)
    }

    private fun configure(frame: ByteArray): Boolean {
        val out = surface ?: return false
        val (sps, pps) = parameterSets(frame, 6)
        if (sps == null || pps == null) return false
        configuredSps = sps
        val (name, lowLatency) = pickDecoder()
        fun format(vendorKeys: Boolean) = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, 1920, 1080).apply {
            setByteBuffer("csd-0", ByteBuffer.wrap(sps))
            setByteBuffer("csd-1", ByteBuffer.wrap(pps))
            if (Build.VERSION.SDK_INT >= 30 && lowLatency) setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
            // Real time, and as fast as it can: frames are decoded the moment they arrive.
            setInteger(MediaFormat.KEY_PRIORITY, 0)
            setInteger(MediaFormat.KEY_OPERATING_RATE, Short.MAX_VALUE.toInt())
            if (vendorKeys) vendorLowLatency(this, name)
        }
        val c = MediaCodec.createByCodecName(name)
        Log.i("ZeroPlay", "decoder $name, low-latency mode ${if (lowLatency) "supported" else "not offered"}")
        val target = if (sharpen) {
            try {
                val s = Sharpen(out, viewSize.first, viewSize.second)
                sharpener = s
                s.input
            } catch (_: Exception) {
                out
            }
        } else out
        val callback = object : MediaCodec.Callback() {
            override fun onInputBufferAvailable(codec: MediaCodec, index: Int) { free.add(index); feed() }
            override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
                // Shown now: there is no waiting for a "right time".
                codec.releaseOutputBuffer(index, true)
                shownFrame(info.presentationTimeUs)
            }
            override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) {
                post("error", mapOf("text" to "The decoder stopped: ${e.diagnosticInfo}"))
                decode.post { resetVideo(); askKey() }
            }
            override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
                val w = if (format.containsKey("crop-right")) format.getInteger("crop-right") + 1 else format.getInteger(MediaFormat.KEY_WIDTH)
                val h = if (format.containsKey("crop-bottom")) format.getInteger("crop-bottom") + 1 else format.getInteger(MediaFormat.KEY_HEIGHT)
                sharpener?.inputSize(w, h)
            }
        }
        c.setCallback(callback, decode)
        try {
            c.configure(format(true), target, null, 0)
        } catch (e: Exception) {
            // A decoder that refuses the vendor options is set up without them.
            Log.w("ZeroPlay", "decoder refused the vendor low-latency options: $e")
            c.reset()
            c.setCallback(callback, decode)
            c.configure(format(false), target, null, 0)
        }
        c.start()
        codec = c
        return true
    }

    /**
     * The H.264 decoder to use, as Moonlight picks one: a hardware decoder that offers Android's
     * low-latency mode if there is one (on some devices the first decoder doesn't, and a later
     * one does), else the first hardware decoder, else whatever there is.
     */
    private fun pickDecoder(): Pair<String, Boolean> {
        val avc = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter { info ->
            !info.isEncoder && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_VIDEO_AVC, ignoreCase = true) }
        }
        fun hardware(i: MediaCodecInfo) = if (Build.VERSION.SDK_INT >= 29) i.isHardwareAccelerated
            else !i.name.lowercase().let { it.startsWith("omx.google.") || it.startsWith("c2.android.") }
        fun lowLatency(i: MediaCodecInfo) = Build.VERSION.SDK_INT >= 30 && try {
            i.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency)
        } catch (_: Exception) { false }
        val pick = avc.firstOrNull { hardware(it) && lowLatency(it) }
            ?: avc.firstOrNull { hardware(it) }
            ?: avc.firstOrNull()
        val name = pick?.name ?: MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC).let { val n = it.name; it.release(); n }
        return Pair(name, pick != null && lowLatency(pick))
    }

    /**
     * The chip makers' own low-latency switches, which many decoders need because they don't
     * offer Android's (the keys Moonlight sets, by the decoder's maker). A decoder ignores keys
     * that aren't its own.
     */
    private fun vendorLowLatency(f: MediaFormat, decoder: String) {
        val n = decoder.lowercase()
        when {
            n.startsWith("omx.qcom") || n.startsWith("c2.qti") ->
                f.setInteger("vendor.qti-ext-dec-low-latency.enable", 1)
            n.startsWith("omx.hisi") || n.startsWith("c2.hisi") -> {
                f.setInteger("vendor.hisi-ext-low-latency-video-dec.video-scene-for-low-latency-req", 1)
                f.setInteger("vendor.hisi-ext-low-latency-video-dec.video-scene-for-low-latency-rdy", -1)
            }
            n.startsWith("omx.exynos") || n.startsWith("c2.exynos") ->
                f.setInteger("vendor.rtc-ext-dec-low-latency.enable", 1)
            n.startsWith("omx.amlogic") || n.startsWith("c2.amlogic") -> {
                f.setInteger("vendor.low-latency.enable", 1)
                f.setInteger("vdec-lowlatency", 1)
            }
            else -> f.setInteger("vendor.low-latency.enable", 1)
        }
    }

    private val free = ArrayDeque<Int>()
    private val pending = ArrayDeque<Triple<ByteArray, Long, Boolean>>()

    private fun video(b: ByteArray, key: Boolean, ts: Long, at: Long) {
        if (codec != null && key) {
            val sps = parameterSets(b, 6).first
            if (sps != null && !sps.contentEquals(configuredSps)) {
                Log.i("ZeroPlay", "new picture settings: setting the decoder up again")
                resetVideo()
            }
        }
        if (codec == null) {
            if (!key) { askKey(); return }
            free.clear(); pending.clear()
            if (!configure(b)) return
        }
        if (waitingForKey && !key) return
        waitingForKey = false
        val pts = ts * 1_000_000L / 90_000L
        arrived[pts] = Pair(at, ts.toInt())
        if (arrived.size > 120) arrived.remove(arrived.keys.first())
        pending.add(Triple(b, pts, key))
        // A decoder that is behind never catches up with frames queued behind it: start over
        // from the next key frame instead.
        if (pending.size > 4) {
            pending.clear()
            waitingForKey = true
            askKey()
            return
        }
        feed()
    }

    private fun feed() {
        val c = codec ?: return
        while (free.isNotEmpty() && pending.isNotEmpty()) {
            val index = free.removeFirst()
            val (b, pts, key) = pending.removeFirst()
            try {
                val buf = c.getInputBuffer(index) ?: continue
                buf.clear()
                buf.put(b, 6, b.size - 6)
                c.queueInputBuffer(index, 0, b.size - 6, pts, if (key) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
            } catch (e: Exception) {
                resetVideo(); askKey(); return
            }
        }
    }

    /** The shortest time from a frame arriving to it being shown since the decoder was set up:
     *  what this device needs (it manages that right after catching up). */
    private var floorMs = Long.MAX_VALUE
    private var catchUpUntil = 0L

    /**
     * Frames that arrive faster than this device decodes them wait in line, and every frame after
     * them is shown that much later; the delay never goes away by itself. When frames are shown
     * clearly later than this device's own shortest time, the waiting frames are skipped and
     * decoding starts again from a fresh key frame (the server sends one on request).
     */
    private fun keepUp(ms: Long, now: Long) {
        floorMs = minOf(floorMs, ms)
        if (ms > floorMs + 150 && now >= catchUpUntil) {
            Log.i("ZeroPlay", "picture ${ms - floorMs} ms behind: skipping to the next key frame")
            catchUpUntil = now + 1000
            pending.clear()
            waitingForKey = true
            askKey()
        }
    }

    private fun shownFrame(pts: Long) {
        val now = SystemClock.elapsedRealtime()
        if (!shown) { shown = true; post("shown", null) }
        val a = arrived.remove(pts)
        framesThisSecond++
        if (a != null) {
            val ms = now - a.first
            keepUp(ms, now)
            delaySum += ms; delayCount++
            post("frame", mapOf("ts" to (a.second.toLong() and 0xffffffffL), "arrived" to ms.toDouble(), "shown" to 0.0))
        }
        if (now - lastStats >= 1000) {
            post("stats", mapOf("fps" to framesThisSecond, "ms" to if (delayCount > 0) (delaySum / delayCount).toInt() else 0))
            framesThisSecond = 0; delaySum = 0; delayCount = 0; lastStats = now
        }
    }

    // ---------------------------------------------------------------- sound

    private fun resetAudio() {
        try { opus?.stop() } catch (_: Exception) {}
        try { opus?.release() } catch (_: Exception) {}
        opus = null
        try { track?.stop() } catch (_: Exception) {}
        track?.release()
        track = null
    }

    private fun startAudio() {
        // OpusHead: version 1, 2 channels, pre-skip 312, 48 kHz, gain 0, mapping 0.
        val head = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("OpusHead".toByteArray()); put(1); put(2); putShort(312); putInt(48000); putShort(0); put(0)
            flip()
        }
        fun ns(v: Long) = ByteBuffer.allocate(8).order(ByteOrder.nativeOrder()).putLong(v).apply { flip() }
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, 48000, 2).apply {
            setByteBuffer("csd-0", head)
            setByteBuffer("csd-1", ns(312L * 1_000_000_000L / 48000L))
            setByteBuffer("csd-2", ns(80_000_000L))
        }
        val c = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        c.configure(format, null, null, 0)
        c.start()
        opus = c
        val min = AudioTrack.getMinBufferSize(48000, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT)
        val builder = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(min * 2)
            .setTransferMode(AudioTrack.MODE_STREAM)
        if (Build.VERSION.SDK_INT >= 26) builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
        track = builder.build().also { it.play() }
    }

    private val pcm = ByteArray(48000)

    private fun sound(b: ByteArray) {
        try {
            if (opus == null) startAudio()
            val c = opus ?: return
            val i = c.dequeueInputBuffer(2000)
            if (i >= 0) {
                val buf = c.getInputBuffer(i)!!
                buf.clear(); buf.put(b, 6, b.size - 6)
                c.queueInputBuffer(i, 0, b.size - 6, 0, 0)
            }
            val info = MediaCodec.BufferInfo()
            while (true) {
                val o = c.dequeueOutputBuffer(info, 0)
                if (o < 0) break
                val out = c.getOutputBuffer(o)!!
                val n = info.size.coerceAtMost(pcm.size)
                out.get(pcm, 0, n)
                c.releaseOutputBuffer(o, false)
                // Never let sound fall behind the picture: what can't be played now is dropped.
                track?.write(pcm, 0, n, AudioTrack.WRITE_NON_BLOCKING)
            }
        } catch (_: Exception) {
            resetAudio()
        }
    }
}

/** The picture's own SurfaceView, placed by Flutter (hybrid composition). */
class VideoView(context: Context, private val player: Player) : PlatformView, SurfaceHolder.Callback {
    private val view = SurfaceView(context).apply { holder.addCallback(this@VideoView) }
    override fun getView(): View = view
    override fun dispose() = player.setSurface(null, 0, 0)
    override fun surfaceCreated(holder: SurfaceHolder) {}
    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = player.setSurface(holder.surface, width, height)
    override fun surfaceDestroyed(holder: SurfaceHolder) = player.setSurface(null, 0, 0)
}

class VideoFactory(private val player: Player) : PlatformViewFactory(StandardMessageCodec.INSTANCE) {
    override fun create(context: Context, viewId: Int, args: Any?): PlatformView = VideoView(context, player)
}

/** Wires the player to Flutter: the "zeroplay/video" view and channel. */
object VideoPlugin {
    fun attach(messenger: BinaryMessenger, registry: io.flutter.plugin.platform.PlatformViewRegistry) {
        val channel = MethodChannel(messenger, "zeroplay/video")
        val player = Player(channel)
        registry.registerViewFactory("zeroplay/video", VideoFactory(player))
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "start" -> {
                    val a = call.arguments as Map<*, *>
                    player.start(a["url"] as String, a["sharpen"] == true)
                    result.success(null)
                }
                "stop" -> { player.stop(); result.success(null) }
                "sharpen" -> { player.sharpen = call.arguments == true; result.success(null) }
                else -> result.notImplemented()
            }
        }
    }
}
