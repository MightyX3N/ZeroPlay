import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:web/web.dart' as web;

/// Browsers: what the browser really reports, never a guess.
///
/// - Network: the Network Information API's `type`, which browsers set only when they know it
///   (Chrome on Android, for example). Desktop browsers leave it out: then no icon is shown.
/// - Battery: the Battery API. A device without a battery reports exactly "charging, full,
///   charged in 0 s, never runs out" (that is what the specification says to report), so that
///   reading counts as no battery.
Future<String?> webNetwork() async {
  final c = web.window.navigator.getProperty<JSObject?>('connection'.toJS);
  if (c == null) return null;
  final t = c.getProperty<JSAny?>('type'.toJS);
  final type = t.isA<JSString>() ? (t as JSString).toDart : null;
  return switch (type) {
    'ethernet' => 'ethernet',
    'wifi' => 'wifi',
    'cellular' => 'mobile',
    'none' => 'none',
    _ => null,
  };
}

/// Whether the browser says it runs on Android (its decoders need a low-delay stream).
bool webAndroid() {
  final nav = web.window.navigator as JSObject;
  final data = nav.getProperty<JSObject?>('userAgentData'.toJS);
  if (data != null) {
    final platform = data.getProperty<JSAny?>('platform'.toJS);
    if (platform.isA<JSString>()) return (platform as JSString).toDart == 'Android';
  }
  return web.window.navigator.userAgent.contains('Android');
}

/// (level 0-100, charging), or null without a battery or the Battery API.
Future<(int, bool)?> webBattery() async {
  try {
    final nav = web.window.navigator as JSObject;
    if (!nav.has('getBattery')) return null;
    final b = await (nav.callMethod<JSPromise<JSObject>>('getBattery'.toJS)).toDart;
    final level = (b.getProperty<JSNumber>('level'.toJS)).toDartDouble;
    final charging = (b.getProperty<JSBoolean>('charging'.toJS)).toDart;
    final chargingTime = (b.getProperty<JSNumber>('chargingTime'.toJS)).toDartDouble;
    final dischargingTime = (b.getProperty<JSNumber>('dischargingTime'.toJS)).toDartDouble;
    if (charging && level >= 1 && chargingTime == 0 && dischargingTime.isInfinite) return null;
    return ((level * 100).round(), charging);
  } catch (_) {
    return null;
  }
}
