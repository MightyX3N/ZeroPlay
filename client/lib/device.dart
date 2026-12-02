import 'dart:async';

import 'package:battery_plus/battery_plus.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'connect.dart';
import 'device_web_stub.dart' if (dart.library.js_interop) 'device_web.dart';

/// An app on this Android device (for the Apps tab and "On this device" games).
class LocalApp {
  LocalApp(this.package, this.name, this.game, this.icon, this.banner);
  final String package;
  final String name;
  final bool game;
  final Uint8List? icon;

  /// The wide TV banner, when the app has one.
  final Uint8List? banner;
}

/// This device: battery, network, clock, and (on Android) its apps.
class Device extends ChangeNotifier {
  Device._();
  static final i = Device._();
  static const _ch = MethodChannel('zeroplay/android');
  static bool get android =>
      !isWeb && defaultTargetPlatform == TargetPlatform.android;

  /// null when the device has no battery (or does not say).
  int? battery;
  bool charging = false;

  /// wifi, ethernet, mobile, or none.
  String network = 'unknown';
  DateTime now = DateTime.now();
  List<LocalApp> apps = const [];
  Timer? _clock, _batteryTimer;

  Future<void> start() async {
    _clock = Timer.periodic(const Duration(seconds: 15), (_) {
      final n = DateTime.now();
      if (n.minute != now.minute) {
        now = n;
        notifyListeners();
      }
    });
    if (kIsWeb) {
      Future<void> read() async {
        final b = await webBattery();
        battery = b?.$1;
        charging = b?.$2 ?? false;
        network = await webNetwork() ?? 'unknown';
        notifyListeners();
      }

      await read();
      _batteryTimer = Timer.periodic(
        const Duration(seconds: 30),
        (_) => read(),
      );
      return;
    }
    // The battery and network plugins talk to system services (on Linux over the system message
    // bus) from streams of their own; without those services their errors would surface there,
    // outside any try. The zone catches them: no service means no icon, nothing more.
    runZonedGuarded(() async {
      try {
        final b = Battery();
        Future<void> read() async {
          try {
            final level = await b.batteryLevel;
            final state = await b.batteryState;
            // Desktops and TV boxes report "unknown" or a fixed 100 with no battery.
            final has = state != BatteryState.unknown && !(await _noBattery());
            battery = has ? level : null;
            charging =
                state == BatteryState.charging || state == BatteryState.full;
            notifyListeners();
          } catch (_) {}
        }

        await read();
        b.onBatteryStateChanged.listen((_) => read(), onError: (_) {});
        _batteryTimer = Timer.periodic(
          const Duration(minutes: 1),
          (_) => read(),
        );
      } catch (_) {}
    }, (_, _) {});
    runZonedGuarded(() async {
      try {
        final c = Connectivity();
        void set(List<ConnectivityResult> r) {
          network = r.contains(ConnectivityResult.ethernet)
              ? 'ethernet'
              : r.contains(ConnectivityResult.wifi)
              ? 'wifi'
              : r.contains(ConnectivityResult.mobile)
              ? 'mobile'
              : r.contains(ConnectivityResult.none)
              ? 'none'
              : 'unknown';
          notifyListeners();
        }

        set(await c.checkConnectivity());
        c.onConnectivityChanged.listen(set, onError: (_) {});
      } catch (_) {}
    }, (_, _) {});
    await loadApps();
  }

  /// Android TV boxes say "charging, 100%" without having a battery.
  Future<bool> _noBattery() async {
    if (!android) return false;
    try {
      return await _ch.invokeMethod<bool>('noBattery') ?? false;
    } catch (_) {
      return false;
    }
  }

  Future<void> loadApps() async {
    if (!android) return;
    try {
      final list = await _ch.invokeListMethod<Map>('apps') ?? const [];
      apps = [
        for (final a in list)
          LocalApp(
            '${a['package']}',
            '${a['name']}',
            a['game'] == true,
            a['icon'] as Uint8List?,
            a['banner'] as Uint8List?,
          ),
      ]..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
      notifyListeners();
    } catch (_) {}
  }

  Future<void> open(LocalApp a) async {
    try {
      await _ch.invokeMethod('open', a.package);
    } catch (_) {}
  }

  Future<void> appInfo(LocalApp a) async {
    try {
      await _ch.invokeMethod('appInfo', a.package);
    } catch (_) {}
  }

  /// Whether ZeroPlay is the home screen, and asking Android to make it one.
  Future<bool> isHome() async {
    if (!android) return false;
    try {
      return await _ch.invokeMethod<bool>('isHome') ?? false;
    } catch (_) {
      return false;
    }
  }

  Future<void> chooseHome() async {
    try {
      await _ch.invokeMethod('chooseHome');
    } catch (_) {}
  }

  String get clock =>
      '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';

  @override
  void dispose() {
    _clock?.cancel();
    _batteryTimer?.cancel();
    super.dispose();
  }
}
