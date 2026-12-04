package dk.zeroplay.app

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Drawable
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.input.InputManager
import android.net.Uri
import android.os.Build
import android.view.View
import android.os.Bundle
import android.os.Handler
import android.provider.Settings
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import org.flame_engine.gamepads_android.GamepadsCompatibleActivity
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * ZeroPlay's Android window. The TV remote and the arrow keys always go to Flutter, which moves
 * the focus with its own focus system. A controller goes to Flutter too while a page is open (so
 * its D-pad and A move around the same way), and only to the gamepads package while a game is
 * on screen, so every button reaches the console and none of them leaves the game.
 */
class MainActivity : FlutterActivity(), GamepadsCompatibleActivity {
    private var keyListener: ((KeyEvent) -> Boolean)? = null
    private var motionListener: ((MotionEvent) -> Boolean)? = null
    private val worker = Executors.newSingleThreadExecutor()

    /** True while the stream is on screen (set from Flutter). */
    @Volatile private var playing = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        fullScreen()
        noFocusFrame(window.decorView)
    }

    /** Android draws a coloured frame around whatever view has focus; the app shows its own
     *  focus, so the frame (seen around the whole app after a tap) is turned off. */
    private fun noFocusFrame(v: View) {
        if (Build.VERSION.SDK_INT >= 26) v.defaultFocusHighlightEnabled = false
        if (v is android.view.ViewGroup) for (i in 0 until v.childCount) noFocusFrame(v.getChildAt(i))
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) releaseHeld()
        if (hasFocus) {
            fullScreen()
            noFocusFrame(window.decorView)
        }
    }

    /** No status or navigation bar: the whole screen is ZeroPlay's (a swipe shows them for a moment). */
    private fun fullScreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    private var channel: MethodChannel? = null
    /** How far an update download has got, for the progress bar. */
    private var updates: MethodChannel? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        VideoPlugin.attach(flutterEngine.dartExecutor.binaryMessenger, flutterEngine.platformViewsController.registry)
        val ch = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "zeroplay/android")
        channel = ch
        updates = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "zeroplay/update")
        watchGyros()
        ch.setMethodCallHandler { call, result ->
            when (call.method) {
                "caps" -> result.success(caps())
                "playing" -> {
                    playing = call.arguments as Boolean
                    // A key pressed on a page (A on a game) is released during the game, where
                    // the app doesn't see it: release it for the app now.
                    releaseHeld()
                    if (playing) {
                        repeat.removeCallbacksAndMessages(null)
                        heldX = 0
                        heldY = 0
                    }
                    result.success(null)
                }
                "installApk" -> installApk(call.arguments as String, result)
                "isTv" -> result.success(packageManager.hasSystemFeature("android.software.leanback"))
                // A server given when opening the app: adb shell am start -n dk.zeroplay.app/.MainActivity --es server http://192.168.1.20:8080
                "launchServer" -> result.success(intent?.getStringExtra("server"))
                "apps" -> worker.execute {
                    val list = apps()
                    runOnUiThread { result.success(list) }
                }
                "open" -> {
                    val pkg = call.arguments as String
                    val i = packageManager.getLeanbackLaunchIntentForPackage(pkg) ?: packageManager.getLaunchIntentForPackage(pkg)
                    if (i != null) startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    result.success(i != null)
                }
                "appInfo" -> {
                    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + call.arguments as String)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    result.success(null)
                }
                "isHome" -> {
                    val home = packageManager.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), PackageManager.MATCH_DEFAULT_ONLY)
                    result.success(home?.activityInfo?.packageName == packageName)
                }
                "chooseHome" -> {
                    // Android's own choice of home app (the device asks; nothing changes without the person).
                    val i = Intent(Settings.ACTION_HOME_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try { startActivity(i) } catch (_: Exception) {
                        startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                    result.success(null)
                }
                "noBattery" -> {
                    val b = registerReceiver(null, android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                    result.success(b?.getBooleanExtra(android.os.BatteryManager.EXTRA_PRESENT, true) == false ||
                        packageManager.hasSystemFeature("android.software.leanback"))
                }
                else -> result.notImplemented()
            }
        }
    }

    /**
     * A real game controller: sticks (joystick axes) and controller buttons. TV remotes, their
     * "virtual-remote"/"virtual-search" devices and mice can say they are gamepads too, but have
     * no sticks; counting them made the real controller player 4, which games ignore.
     */
    private fun isController(d: InputDevice?): Boolean {
        if (d == null || d.isVirtual) return false
        val s = d.sources
        if (s and InputDevice.SOURCE_JOYSTICK != InputDevice.SOURCE_JOYSTICK) return false
        if (s and InputDevice.SOURCE_GAMEPAD != InputDevice.SOURCE_GAMEPAD) return false
        val sticks = d.getMotionRange(MotionEvent.AXIS_X, InputDevice.SOURCE_JOYSTICK) != null &&
            d.getMotionRange(MotionEvent.AXIS_Y, InputDevice.SOURCE_JOYSTICK) != null
        return sticks && d.hasKeys(KeyEvent.KEYCODE_BUTTON_A)[0]
    }

    /**
     * Home (which Android also makes of the Xbox button) while ZeroPlay is the home screen: during
     * a game it opens ZeroPlay's menu instead, so that button works as it does on the Xbox.
     * Android tells no app about Home otherwise, so this only works in home screen mode.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (playing && intent.hasCategory(Intent.CATEGORY_HOME)) {
            channel?.invokeMethod("home", null)
        }
    }

    /** The gamepads package lists and listens to these devices only. */
    override fun isGamepadsInputDevice(device: InputDevice): Boolean = isController(device)

    private fun fromController(source: Int, deviceId: Int): Boolean =
        isController(InputDevice.getDevice(deviceId))

    /** Keys that are down now (for the app's own view), by key code. */
    private val held = HashMap<Int, KeyEvent>()

    /**
     * When another screen takes over while a key is down (OK opening Android's settings, A
     * starting something), its release goes to that screen and the app believed the key was
     * still held: from then on the remote and controller did nothing until the screen was
     * tapped. So the app is told those keys were released when it loses the screen.
     */
    private fun releaseHeld() {
        val now = android.os.SystemClock.uptimeMillis()
        for (down in held.values.toList()) {
            super.dispatchKeyEvent(
                KeyEvent(down.downTime, now, KeyEvent.ACTION_UP, down.keyCode, 0, down.metaState,
                    down.deviceId, down.scanCode, down.flags or KeyEvent.FLAG_CANCELED, down.source),
            )
        }
        held.clear()
    }

    /** A key event for the app's own view, keeping track of what is held. */
    private fun toApp(e: KeyEvent): Boolean {
        when (e.action) {
            KeyEvent.ACTION_DOWN -> if (e.repeatCount == 0) held[e.keyCode] = e
            KeyEvent.ACTION_UP -> held.remove(e.keyCode)
        }
        return super.dispatchKeyEvent(e)
    }

    override fun dispatchKeyEvent(keyEvent: KeyEvent): Boolean {
        if (fromController(keyEvent.source, keyEvent.deviceId)) {
            // The gamepads package always hears it (so it knows what is held)...
            val heard = keyListener?.invoke(keyEvent) == true
            // ...and during a game it is the console's alone.
            if (playing && heard) return true
            // On a page or in the menu B is Back, the same Back the remote sends.
            if (!playing && keyEvent.keyCode == KeyEvent.KEYCODE_BUTTON_B) {
                return toApp(
                    KeyEvent(
                        keyEvent.downTime, keyEvent.eventTime, keyEvent.action, KeyEvent.KEYCODE_BACK,
                        keyEvent.repeatCount, keyEvent.metaState, keyEvent.deviceId, keyEvent.scanCode,
                        keyEvent.flags, InputDevice.SOURCE_KEYBOARD,
                    ),
                )
            }
        }
        return toApp(keyEvent)
    }

    override fun dispatchGenericMotionEvent(motionEvent: MotionEvent): Boolean {
        if (touchpad(motionEvent)) return true
        if (fromController(motionEvent.source, motionEvent.deviceId)) {
            // Android groups quick changes into one event; the gamepads package reads only the
            // newest values, so each grouped sample is handed over first, in order.
            for (at in 0 until motionEvent.historySize) {
                val sample = sampleAt(motionEvent, at)
                motionListener?.invoke(sample)
                sample.recycle()
            }
            val heard = motionListener?.invoke(motionEvent) == true
            if (playing && heard) return true
            // On a page or in the menu the D-pad and left stick are arrows, as Android itself
            // makes them (Flutter's view takes the motion, so Android doesn't).
            arrows(motionEvent)
        }
        return super.dispatchGenericMotionEvent(motionEvent)
    }

    /** One grouped (historical) sample of a controller event, as an event of its own. */
    private fun sampleAt(e: MotionEvent, at: Int): MotionEvent {
        val props = arrayOf(MotionEvent.PointerProperties().also { e.getPointerProperties(0, it) })
        val coords = arrayOf(MotionEvent.PointerCoords().also { e.getHistoricalPointerCoords(0, at, it) })
        return MotionEvent.obtain(
            e.downTime, e.getHistoricalEventTime(at), e.action, 1, props, coords,
            e.metaState, e.buttonState, e.xPrecision, e.yPrecision, e.deviceId, e.edgeFlags, e.source, e.flags,
        )
    }

    private val repeat = Handler(android.os.Looper.getMainLooper())
    private var heldX = 0
    private var heldY = 0
    private var heldDevice = 0
    private var heldSource = 0

    /** -1, 0 or 1 from the D-pad, else from the left stick past halfway; [at] is a batched
     *  earlier sample (Android groups quick changes into one event), or -1 for the latest. */
    private fun direction(e: MotionEvent, hat: Int, stick: Int, at: Int): Int {
        fun v(axis: Int) = if (at < 0) e.getAxisValue(axis) else e.getHistoricalAxisValue(axis, at)
        val h = v(hat)
        if (h <= -0.5f) return -1
        if (h >= 0.5f) return 1
        val s = v(stick)
        return if (s <= -0.5f) -1 else if (s >= 0.5f) 1 else 0
    }

    private fun arrows(e: MotionEvent) {
        if (e.actionMasked != MotionEvent.ACTION_MOVE) return
        heldDevice = e.deviceId
        heldSource = e.source
        // Every sample in order, so a quick press and release in one batch is still one press.
        for (at in 0 until e.historySize) step(e, at)
        step(e, -1)
        repeat.removeCallbacksAndMessages(null)
        if (heldX != 0 || heldY != 0) repeat.postDelayed(::again, 450)
    }

    private fun step(e: MotionEvent, at: Int) {
        val x = direction(e, MotionEvent.AXIS_HAT_X, MotionEvent.AXIS_X, at)
        val y = direction(e, MotionEvent.AXIS_HAT_Y, MotionEvent.AXIS_Y, at)
        if (x != heldX) {
            if (heldX != 0) arrow(keyFor(heldX, true), KeyEvent.ACTION_UP)
            heldX = x
            if (x != 0) arrow(keyFor(x, true), KeyEvent.ACTION_DOWN)
        }
        if (y != heldY) {
            if (heldY != 0) arrow(keyFor(heldY, false), KeyEvent.ACTION_UP)
            heldY = y
            if (y != 0) arrow(keyFor(y, false), KeyEvent.ACTION_DOWN)
        }
    }

    /** Held down: the arrow repeats, as a held remote button does. */
    private fun again() {
        if (playing || (heldX == 0 && heldY == 0)) return
        if (heldX != 0) arrow(keyFor(heldX, true), KeyEvent.ACTION_DOWN, repeat = 1)
        if (heldY != 0) arrow(keyFor(heldY, false), KeyEvent.ACTION_DOWN, repeat = 1)
        repeat.postDelayed(::again, 120)
    }

    private fun keyFor(d: Int, horizontal: Boolean) = when {
        horizontal && d < 0 -> KeyEvent.KEYCODE_DPAD_LEFT
        horizontal -> KeyEvent.KEYCODE_DPAD_RIGHT
        d < 0 -> KeyEvent.KEYCODE_DPAD_UP
        else -> KeyEvent.KEYCODE_DPAD_DOWN
    }

    private fun arrow(code: Int, action: Int, repeat: Int = 0) {
        val now = android.os.SystemClock.uptimeMillis()
        // Sent as the remote's arrows are, so Flutter's own focus moves (not the gamepads package).
        super.dispatchKeyEvent(KeyEvent(now, now, action, code, repeat, 0, heldDevice, 0, KeyEvent.FLAG_FALLBACK, InputDevice.SOURCE_DPAD))
    }

    /**
     * A PlayStation controller's touchpad is an input device of its own. Its finger position goes
     * to Flutter with the id of the controller it belongs to (same maker and model).
     */
    private fun touchpad(e: MotionEvent): Boolean {
        if (!e.isFromSource(InputDevice.SOURCE_TOUCHPAD)) return false
        val dev = InputDevice.getDevice(e.deviceId) ?: return false
        val owner = InputDevice.getDeviceIds().map { InputDevice.getDevice(it) }
            .firstOrNull { it != null && isController(it) && it.vendorId == dev.vendorId && it.productId == dev.productId } ?: return false
        val rx = dev.getMotionRange(MotionEvent.AXIS_X, InputDevice.SOURCE_TOUCHPAD)
        val ry = dev.getMotionRange(MotionEvent.AXIS_Y, InputDevice.SOURCE_TOUCHPAD)
        val x = if (rx != null) (e.x - rx.min) / rx.range else 0.5f
        val y = if (ry != null) (e.y - ry.min) / ry.range else 0.5f
        val down = e.actionMasked != MotionEvent.ACTION_UP && e.actionMasked != MotionEvent.ACTION_CANCEL
        channel?.invokeMethod("touch", mapOf("device" to owner.id, "x" to x.toDouble(), "y" to y.toDouble(), "down" to down))
        return playing
    }

    /**
     * What each controller really has, as Android reports it: a touchpad (an input device of its
     * own with the controller's maker and model) and a gyroscope (Android 12 and newer). The
     * controller setup shows its Touchpad and Gyro pages only for these.
     */
    private fun caps(): Map<String, Map<String, Boolean>> {
        val devices: List<InputDevice> = InputDevice.getDeviceIds().toList().mapNotNull { id -> InputDevice.getDevice(id) }
        return devices.filter { dev -> isController(dev) }.associate { d: InputDevice ->
            val touchpad = devices.any { o: InputDevice ->
                o.id != d.id && o.supportsSource(InputDevice.SOURCE_TOUCHPAD) &&
                    o.vendorId == d.vendorId && o.productId == d.productId
            } || d.supportsSource(InputDevice.SOURCE_TOUCHPAD)
            val gyro = Build.VERSION.SDK_INT >= 31 && d.sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE) != null
            d.id.toString() to mapOf("touchpad" to touchpad, "gyro" to gyro)
        }
    }

    private val gyros = HashMap<Int, SensorEventListener>()

    /** Controllers' gyros (Android 12 and newer), as turn rates for the controller setup. */
    private fun watchGyros() {
        if (Build.VERSION.SDK_INT < 31) return
        fun add(id: Int) {
            val d = InputDevice.getDevice(id) ?: return
            if (!isController(d) || gyros.containsKey(id)) return
            val sm = d.sensorManager
            val g = sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE) ?: return
            val l = object : SensorEventListener {
                override fun onSensorChanged(e: SensorEvent) {
                    channel?.invokeMethod("gyro", mapOf("device" to id, "x" to e.values[0].toDouble(), "y" to e.values[1].toDouble(), "z" to e.values[2].toDouble()))
                }
                override fun onAccuracyChanged(s: Sensor?, a: Int) {}
            }
            if (sm.registerListener(l, g, SensorManager.SENSOR_DELAY_GAME)) gyros[id] = l
        }
        InputDevice.getDeviceIds().forEach(::add)
        (getSystemService(INPUT_SERVICE) as InputManager).registerInputDeviceListener(object : InputManager.InputDeviceListener {
            override fun onInputDeviceAdded(id: Int) = add(id)
            override fun onInputDeviceRemoved(id: Int) { gyros.remove(id) }
            override fun onInputDeviceChanged(id: Int) = add(id)
        }, null)
    }

    private fun png(d: Drawable?, w: Int, h: Int): ByteArray? {
        if (d == null) return null
        return try {
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val c = Canvas(b)
            d.setBounds(0, 0, w, h)
            d.draw(c)
            val out = java.io.ByteArrayOutputStream()
            b.compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        } catch (_: Exception) { null }
    }

    /** Every app with a launcher (phone or TV) entry: name, whether Android calls it a game, icon, TV banner. */
    private fun apps(): List<Map<String, Any?>> {
        val pm = packageManager
        val seen = HashSet<String>()
        val out = ArrayList<Map<String, Any?>>()
        for (cat in listOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)) {
            for (r in pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(cat), 0)) {
                val pkg = r.activityInfo.packageName
                if (pkg == packageName || !seen.add(pkg)) continue
                val info = r.activityInfo.applicationInfo
                val game = (Build.VERSION.SDK_INT >= 26 && info.category == ApplicationInfo.CATEGORY_GAME) ||
                    (info.flags and ApplicationInfo.FLAG_IS_GAME) != 0
                out.add(mapOf(
                    "package" to pkg,
                    "name" to r.loadLabel(pm).toString(),
                    "game" to game,
                    "icon" to png(r.loadIcon(pm), 192, 192),
                    "banner" to png(info.loadBanner(pm), 320, 180),
                ))
            }
        }
        return out
    }

    override fun registerInputDeviceListener(listener: InputManager.InputDeviceListener, handler: Handler?) {
        (getSystemService(INPUT_SERVICE) as InputManager).registerInputDeviceListener(listener, null)
    }

    override fun registerKeyEventHandler(handler: (KeyEvent) -> Boolean) {
        keyListener = handler
    }

    override fun registerMotionEventHandler(handler: (MotionEvent) -> Boolean) {
        motionListener = handler
    }

    /**
     * Downloads a new ZeroPlay and hands it to Android's installer (Korie's way). Answers "ok",
     * "allow" (installing apps must be allowed first; that screen is open) or an error.
     */
    private fun installApk(url: String, result: MethodChannel.Result) {
        if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
            // Opened in ZeroPlay's own task (not a new one), so Android hands the remote back to
            // ZeroPlay when it closes: from a new task it didn't until the screen was touched.
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            result.success("allow")
            return
        }
        worker.execute {
            val answer = try {
                val pi = packageManager.packageInstaller
                val params = android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                val id = pi.createSession(params)
                pi.openSession(id).use { session ->
                    var conn = URL(url).openConnection() as HttpURLConnection
                    var hops = 0
                    while (conn.responseCode in 300..399 && hops++ < 5) {
                        val next = conn.getHeaderField("Location"); conn.disconnect()
                        conn = URL(URL(url), next).openConnection() as HttpURLConnection
                    }
                    if (conn.responseCode != 200) throw java.io.IOException("the download answered " + conn.responseCode)
                    val total = conn.contentLengthLong
                    conn.inputStream.use { input ->
                        session.openWrite("zeroplay.apk", 0, total.coerceAtLeast(-1)).use { out ->
                            // Copies in pieces, telling the app how far it has got (a few times a second).
                            val buf = ByteArray(1 shl 16)
                            var done = 0L
                            var told = 0L
                            while (true) {
                                val n = input.read(buf)
                                if (n < 0) break
                                out.write(buf, 0, n)
                                done += n
                                val now = android.os.SystemClock.elapsedRealtime()
                                if (now - told >= 200) {
                                    told = now
                                    val d = done
                                    runOnUiThread { updates?.invokeMethod("progress", listOf(d, total)) }
                                }
                            }
                            val d = done
                            runOnUiThread { updates?.invokeMethod("progress", listOf(d, total)) }
                            session.fsync(out)
                        }
                    }
                    val i = Intent(this, UpdateReceiver::class.java)
                    val flags = android.app.PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) android.app.PendingIntent.FLAG_MUTABLE else 0)
                    session.commit(android.app.PendingIntent.getBroadcast(this, 0, i, flags).intentSender)
                }
                "ok"
            } catch (e: Exception) { e.message ?: e.toString() }
            runOnUiThread { result.success(answer) }
        }
    }
}
