import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'connect.dart';

/// The Android side (MainActivity): who gets the controllers, and installing an update.
class Native {
  static const _ch = MethodChannel('zeroplay/android');
  static bool get on =>
      !isWeb && defaultTargetPlatform == TargetPlatform.android;

  /// During a game controllers go to the console only; otherwise they move around the app too.
  static Future<void> playing(bool v) async {
    if (on) await _ch.invokeMethod('playing', v);
  }

  /// Downloads and installs a new ZeroPlay: 'ok', 'allow' (allow installing first) or an error.
  static Future<String> installApk(String url) async => on
      ? (await _ch.invokeMethod<String>('installApk', url) ?? 'failed')
      : 'not Android';
}
