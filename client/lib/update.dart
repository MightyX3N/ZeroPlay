import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'native.dart';
import 'version.dart';

/// Keeps the app the same version as its server: the server carries the apps of its own release
/// (its Docker image has them), so a newer app always comes from the server the app plays on,
/// over the home network, and never ends up on a different version than the server.
class Updates extends ChangeNotifier {
  Updates._() {
    if (Native.on) _progress.setMethodCallHandler(_onProgress);
  }
  static final i = Updates._();
  static const _progress = MethodChannel('zeroplay/update');

  /// The server's version, when it is newer than this app.
  String? newer;
  String? _apk;

  /// The server's download page (Windows and Linux get their new version there).
  String? page;
  String? message;

  /// While downloading: bytes so far, the whole size (0 when the server didn't say) and speed.
  bool downloading = false;
  int done = 0, total = 0;
  double bytesPerSecond = 0;
  DateTime? _since;

  /// What the server said in /api/hello: its version and the app files it has.
  void fromServer(String url, Map hello) {
    final v = '${hello['version'] ?? ''}';
    final files = {
      for (final d in (hello['downloads'] as List? ?? const []))
        '${(d as Map)['file']}',
    };
    final newerNow = isNewer(v, appVersion) ? v : null;
    final apk = files.contains('ZeroPlay-android.apk')
        ? '$url/download/ZeroPlay-android.apk'
        : null;
    final pageNow = files.isEmpty ? null : '$url/download';
    if (newerNow == newer && apk == _apk && pageNow == page) return;
    newer = newerNow;
    _apk = apk;
    page = pageNow;
    notifyListeners();
  }

  bool get canInstall => Native.on && _apk != null && newer != null;

  /// 0..1 when the size is known.
  double? get fraction => total > 0 ? (done / total).clamp(0.0, 1.0) : null;

  /// "38 of 92 MB · 4.1 MB/s"
  String get progressText {
    String mb(int b) => (b / 1000000).toStringAsFixed(0);
    final size = total > 0 ? '${mb(done)} of ${mb(total)} MB' : '${mb(done)} MB';
    final speed = bytesPerSecond > 0
        ? ' · ${(bytesPerSecond / 1000000).toStringAsFixed(1)} MB/s'
        : '';
    return '$size$speed';
  }

  Future<dynamic> _onProgress(MethodCall call) async {
    if (call.method != 'progress') return;
    final a = call.arguments as List;
    done = (a[0] as num).toInt();
    total = (a[1] as num).toInt();
    final since = _since;
    if (since != null) {
      final s = DateTime.now().difference(since).inMilliseconds / 1000;
      if (s > 0) bytesPerSecond = done / s;
    }
    notifyListeners();
  }

  Future<void> install() async {
    if (_apk == null || downloading) return;
    downloading = true;
    done = 0;
    total = 0;
    bytesPerSecond = 0;
    _since = DateTime.now();
    message = 'Downloading ZeroPlay $newer from the server…';
    notifyListeners();
    final a = await Native.installApk(_apk!);
    downloading = false;
    message = switch (a) {
      'ok' => 'Android asks to install ZeroPlay $newer.',
      'allow' => 'Allow ZeroPlay to install apps, then choose Update again.',
      _ => 'The update did not download: $a',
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
