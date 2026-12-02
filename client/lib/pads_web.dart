import 'dart:async';
import 'dart:js_interop';

import 'package:web/web.dart' as web;

/// What a browser controller did, for Pads.
abstract class WebPadSink {
  void webConnected(String id, String name, int? vendor);
  void webGone(String id);
  void webButton(String id, String input, double value);
  void webAxis(String id, String axis, double value);
}

/// Browsers: the Gamepad API read directly, every frame, as the old web page did. Nothing waits
/// for the browser's "gamepadconnected" event: a controller that was already in use before the
/// page loaded is read like any other.
///
/// Controllers in the standard layout (most) are named by position, as on the other platforms;
/// others report their buttons as "k:button-N" for the setups to bind.
class WebPads {
  WebPads(this.sink);
  final WebPadSink sink;
  final _seen = <String, List<double>>{};
  final _axes = <String, List<double>>{};

  static const _standard = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'back', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right', 'home', 'touchpad'];
  static const _axisNames = ['lx', 'ly', 'rx', 'ry'];

  void start() {
    void frame(JSNumber _) {
      _poll();
      web.window.requestAnimationFrame(frame.toJS);
    }

    web.window.requestAnimationFrame(frame.toJS);
    // Frames stop while the tab is hidden; a slow timer keeps "let go" from being missed.
    Timer.periodic(const Duration(milliseconds: 250), (_) {
      if (web.document.hidden) _poll();
    });
  }

  void _poll() {
    final list = web.window.navigator.getGamepads().toDart;
    final now = <String>{};
    for (final g in list) {
      if (g == null || !g.connected) continue;
      final id = '${g.index}';
      now.add(id);
      final standard = g.mapping == 'standard';
      if (!_seen.containsKey(id)) {
        _seen[id] = [];
        _axes[id] = [];
        sink.webConnected(id, _name(g.id), _vendor(g.id));
      }
      final buttons = g.buttons.toDart;
      final last = _seen[id]!;
      while (last.length < buttons.length) {
        last.add(0);
      }
      for (var i = 0; i < buttons.length; i++) {
        final v = buttons[i].value.toDouble();
        if (v == last[i]) continue;
        last[i] = v;
        sink.webButton(id, standard && i < _standard.length ? _standard[i] : 'k:button-$i', v);
      }
      final axes = g.axes.toDart;
      final lastAxes = _axes[id]!;
      while (lastAxes.length < axes.length) {
        lastAxes.add(0);
      }
      for (var i = 0; i < axes.length; i++) {
        final v = axes[i].toDartDouble;
        if (v == lastAxes[i]) continue;
        lastAxes[i] = v;
        if (i < 4) {
          // Up is negative in the Gamepad API; the app (like the gamepads package) has up positive.
          sink.webAxis(id, _axisNames[i], i.isOdd ? -v : v);
        }
      }
    }
    for (final id in _seen.keys.where((k) => !now.contains(k)).toList()) {
      _seen.remove(id);
      _axes.remove(id);
      sink.webGone(id);
    }
  }

  /// "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)" → the name part.
  static String _name(String id) {
    final cut = id.indexOf(' (');
    return cut > 0 ? id.substring(0, cut) : id;
  }

  static int? _vendor(String id) {
    final m = RegExp(r'Vendor: ([0-9a-fA-F]{4})').firstMatch(id) ?? RegExp(r'^([0-9a-fA-F]{4})-').firstMatch(id);
    return m == null ? null : int.tryParse(m.group(1)!, radix: 16);
  }
}
