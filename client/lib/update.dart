import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'native.dart';
import 'version.dart';

/// Keeps the app up to date by itself (as the Windows and Linux app does): asks GitHub for the
/// newest release; on Android a newer APK is downloaded and handed to Android's installer.
class Updates extends ChangeNotifier {
  Updates._();
  static final i = Updates._();
  static const latest =
      'https://api.github.com/repos/MightyX3N/ZeroPlay/releases/latest';

  /// The newer version, once one is found.
  String? newer;
  String? _apk;
  String? message;

  Future<void> check() async {
    try {
      final r = await http
          .get(
            Uri.parse(latest),
            headers: {'accept': 'application/vnd.github+json'},
          )
          .timeout(const Duration(seconds: 20));
      if (r.statusCode != 200) return;
      final j = jsonDecode(r.body) as Map;
      final v = '${j['tag_name'] ?? ''}'.replaceFirst('v', '');
      if (!isNewer(v, appVersion)) return;
      newer = v;
      _apk = [
        for (final a in (j['assets'] as List? ?? const []))
          if ('${(a as Map)['name']}'.endsWith('.apk'))
            '${a['browser_download_url']}',
      ].firstOrNull;
      notifyListeners();
    } catch (_) {}
  }

  bool get canInstall => Native.on && _apk != null;

  Future<void> install() async {
    if (_apk == null) return;
    message = 'Downloading ZeroPlay $newer…';
    notifyListeners();
    final a = await Native.installApk(_apk!);
    message = switch (a) {
      'ok' => 'Android asks to install ZeroPlay $newer.',
      'allow' => 'Allow ZeroPlay to install apps, then choose Install again.',
      _ => 'The update did not install: $a',
    };
    notifyListeners();
  }

  static bool isNewer(String a, String b) {
    List<int> p(String v) => [
      for (final x in v.split('.')) int.tryParse(x) ?? 0,
    ];
    final x = p(a), y = p(b);
    for (var i = 0; i < 3; i++) {
      final m = i < x.length ? x[i] : 0, n = i < y.length ? y[i] : 0;
      if (m != n) return m > n;
    }
    return false;
  }
}
