import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:gamepads/gamepads.dart';

import 'device.dart';
import 'pad_nav.dart';
import 'pads_web_stub.dart' if (dart.library.js_interop) 'pads_web.dart';
import 'server.dart';

/// The Xbox button bits the server takes.
class Btn {
  static const nexus = 2, menu = 4, view = 8, a = 16, b = 32, x = 64, y = 128;
  static const up = 256, down = 512, left = 1024, right = 2048, lb = 4096, rb = 8192, ls = 16384, rs = 32768;
}

/// What a control can do on the Xbox (the combo picker's buttons).
const xboxOutputs = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', 'Up', 'Down', 'Left', 'Right', 'Xbox', 'Nothing'];
const _outBits = {
  'A': Btn.a, 'B': Btn.b, 'X': Btn.x, 'Y': Btn.y, 'LB': Btn.lb, 'RB': Btn.rb, 'View': Btn.view, 'Menu': Btn.menu,
  'LS': Btn.ls, 'RS': Btn.rs, 'Up': Btn.up, 'Down': Btn.down, 'Left': Btn.left, 'Right': Btn.right, 'Xbox': Btn.nexus,
};

/// Controls by position (a PlayStation Cross and an Xbox A are both "a").
const basicInputs = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt-full', 'rt-full', 'back', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right'];
const _defaults = {
  'a': ['A'], 'b': ['B'], 'x': ['X'], 'y': ['Y'], 'lb': ['LB'], 'rb': ['RB'], 'back': ['View'], 'start': ['Menu'],
  'ls': ['LS'], 'rs': ['RS'], 'up': ['Up'], 'down': ['Down'], 'left': ['Left'], 'right': ['Right'], 'touchpad': ['View'],
};
const _normal = {
  GamepadButton.a: 'a', GamepadButton.b: 'b', GamepadButton.x: 'x', GamepadButton.y: 'y',
  GamepadButton.leftBumper: 'lb', GamepadButton.rightBumper: 'rb', GamepadButton.back: 'back', GamepadButton.start: 'start',
  GamepadButton.home: 'home', GamepadButton.leftStick: 'ls', GamepadButton.rightStick: 'rs',
  GamepadButton.dpadUp: 'up', GamepadButton.dpadDown: 'down', GamepadButton.dpadLeft: 'left', GamepadButton.dpadRight: 'right',
  GamepadButton.touchpad: 'touchpad',
};

/// Which kind of controller, from its name and maker.
String padKind(String name, int? vendor) {
  final n = name.toLowerCase();
  if (n.contains('edge')) return 'dual-sense-edge';
  if (n.contains('dualsense') || (vendor == 0x054c && n.contains('wireless controller'))) return 'dual-sense';
  if (n.contains('dualshock') || vendor == 0x054c) return 'dual-shock4';
  if (n.contains('steam') || vendor == 0x28de) return 'steam';
  if (n.contains('pro controller') || vendor == 0x057e) return 'switch-pro';
  if (n.contains('xbox') || vendor == 0x045e) return 'xbox';
  return 'other';
}

const kindNames = {
  'dual-sense-edge': 'DualSense Edge', 'dual-sense': 'DualSense', 'dual-shock4': 'DualShock 4', 'steam': 'Steam Controller',
  'switch-pro': 'Switch Pro Controller', 'xbox': 'Xbox controller', 'other': 'Controller',
};

/// A control's name on this kind of controller, and where it is.
(String, String) inputName(String input, String kind) {
  final ps = kind.startsWith('dual');
  final sw = kind == 'switch-pro';
  if (ps) {
    const face = {'a': 'Cross', 'b': 'Circle', 'x': 'Square', 'y': 'Triangle'};
    if (face[input] != null) return (face[input]!, 'Face button, ${_pos[input]}');
  } else if (sw) {
    const face = {'a': 'B', 'b': 'A', 'x': 'Y', 'y': 'X'};
    if (face[input] != null) return (face[input]!, 'Face button, ${_pos[input]}');
  } else if (_pos[input] != null) {
    return (input.toUpperCase(), 'Face button, ${_pos[input]}');
  }
  if (input.startsWith('k:')) {
    // Extra buttons the platform reports without a standard name: back buttons,
    // paddles, Fn buttons. Numbered in the order they were first pressed.
    final n = Pads.i.extraNumber(input);
    if (kind == 'dual-sense-edge') {
      const names = [('Left back button', 'Under the left grip'), ('Right back button', 'Under the right grip'), ('Left Fn button', 'Below the left stick'), ('Right Fn button', 'Below the right stick')];
      if (n < names.length) return names[n];
    }
    if (kind == 'xbox') {
      const names = [('Upper left paddle', 'Back of the controller'), ('Upper right paddle', 'Back of the controller'), ('Lower left paddle', 'Back of the controller'), ('Lower right paddle', 'Back of the controller')];
      if (n < names.length) return names[n];
    }
    if (kind == 'steam') {
      const names = [('L4', 'Back grip, upper left'), ('R4', 'Back grip, upper right'), ('L5', 'Back grip, lower left'), ('R5', 'Back grip, lower right')];
      if (n < names.length) return names[n];
    }
    return ('Extra button ${n + 1}', 'Reported as ${input.substring(2)}');
  }
  return switch (input) {
    'lb' => (ps ? 'L1' : sw ? 'L' : 'LB', ''),
    'rb' => (ps ? 'R1' : sw ? 'R' : 'RB', ''),
    'lt-full' => ('${ps ? 'L2' : sw ? 'ZL' : 'LT'} pulled fully', ''),
    'rt-full' => ('${ps ? 'R2' : sw ? 'ZR' : 'RT'} pulled fully', ''),
    'back' => (ps ? (kind == 'dual-shock4' ? 'Share' : 'Create') : sw ? 'Minus (−)' : 'View', ''),
    'start' => (ps ? 'Options' : sw ? 'Plus (+)' : 'Menu', ''),
    'ls' => ('Left stick click', ''),
    'rs' => ('Right stick click', ''),
    'up' => ('D-pad up', ''),
    'down' => ('D-pad down', ''),
    'left' => ('D-pad left', ''),
    'right' => ('D-pad right', ''),
    'touchpad' => ('Touchpad press', 'Pressing it down'),
    _ => (input, ''),
  };
}

const _pos = {'a': 'bottom', 'b': 'right', 'x': 'left', 'y': 'top'};

/// One controller setup ("Default", "Racing"...): what every control does.
class Setup {
  Setup(this.j);
  final Map j;
  Map get buttons => (j['buttons'] as Map?) ?? const {};
  List<String> binding(String input) {
    final b = buttons[input];
    if (b is List) return [for (final x in b) '$x'];
    return List.of(_defaults[input] ?? const ['Nothing']);
  }

  bool holds(String input) => (j['hold'] as Map?)?[input] != false;
  double get deadzone => ((j['deadzone'] as num?) ?? 8) / 100;
  bool get invertLeftY => j['invertLeftY'] == true;
  bool get invertRightY => j['invertRightY'] == true;
  bool get swapSticks => j['swapSticks'] == true;
  Map get touchpad => (j['touchpad'] as Map?) ?? const {'mode': 'off'};
  Map get gyro => (j['gyro'] as Map?) ?? const {'output': 'off'};
}

/// One controller on this device.
class Pad {
  Pad(this.id, this.name, this.local, this.vendor);
  final String id;
  String name;
  final int local;
  final int? vendor;
  String get kind => padKind(name, vendor);
  final pressed = <String>{};
  double lx = 0, ly = 0, rx = 0, ry = 0, lt = 0, rt = 0;

  /// What the device reports it has (only Android reports these; see Pads.refreshCaps).
  bool hasTouchpad = false;
  bool hasGyro = false;

  /// Buttons still held from the menu when the game came back: the game gets
  /// them only once they are let go.
  final hold = <String>{};

  /// Touchpad: where the finger is (0..1), and how it moved since the last frame.
  bool touching = false;
  double tx = 0.5, ty = 0.5, tdx = 0, tdy = 0;

  /// Gyro rates (rad/s) and whether it is switched on by a toggle.
  double gx = 0, gy = 0;
  bool gyroToggled = false;
  final tapsUntil = <String, int>{};
  GamepadController? controller;
}

/// Reads every controller and, while a game is on screen, sends each one to
/// the server as an Xbox controller, through the profile's setup.
class Pads extends ChangeNotifier implements WebPadSink {
  Pads._();
  static final i = Pads._();
  static const _android = MethodChannel('zeroplay/android');

  final pads = <String, Pad>{};
  final _extras = <String>[];
  final _normalizer = GamepadNormalizer();
  Timer? _tick;
  final _last = <int, String>{};

  /// Called when the Xbox / PS / Home button is pressed during a game: opens ZeroPlay's menu.
  VoidCallback? onMenu;
  Timer? _menuHold;

  /// For controller setup: the last control pressed ("Find by pressing").
  final pressedNow = ValueNotifier<String?>(null);

  bool _playing = false;
  bool get playing => _playing;
  set playing(bool v) {
    if (_playing == v) return;
    _playing = v;
    PadNav.i.stop();
    if (Device.android) _android.invokeMethod('playing', v).catchError((_) {});
    _last.clear();
    for (final p in pads.values) {
      p.hold
        ..clear()
        ..addAll(p.pressed);
    }
    if (!v) {
      for (final p in pads.values) {
        Server.i.send({'t': 'padGone', 'local': p.local});
      }
    }
  }

  int extraNumber(String input) {
    final i = _extras.indexOf(input);
    return i < 0 ? _extras.length : i;
  }

  // ---------------------------------------------------------------- the setups

  Map get data => Server.i.myPads;
  Map get setups => (data['setups'] as Map?) ?? const {};
  List<String> get setupNames => setups.isEmpty ? ['Default'] : [for (final k in setups.keys) '$k'];

  /// The setup used for this controller now (the game's own, if it has one).
  String setupNameFor(String kind, {int? titleId}) {
    final game = titleId == null ? null : (data['byGame'] as Map?)?['$titleId'] as Map?;
    final n = game?[kind] ?? (data['byKind'] as Map?)?[kind];
    return n is String && setups.containsKey(n) ? n : (setups.keys.isEmpty ? 'Default' : '${setups.keys.first}');
  }

  Setup setupFor(Pad p) {
    final title = Server.i.stream['titleId'];
    final name = setupNameFor(p.kind, titleId: title is num ? title.toInt() : null);
    return Setup((setups[name] as Map?) ?? const {});
  }

  /// Saves a change to the setups (kept on the server, with the profile).
  void save(Map Function(Map data) change) {
    final copy = _deepCopy(data) as Map;
    copy['setups'] ??= {'Default': {}};
    final next = change(copy);
    Server.i.send({'t': 'pads', 'data': next});
    // Shown at once; the server's state confirms it.
    final st = Map.of(Server.i.state);
    st['me'] = Map.of(st['me'] as Map? ?? {})..['pads'] = next;
    Server.i.state = st;
    Server.i.notifyListeners();
  }

  static Object? _deepCopy(Object? v) => v is Map
      ? {for (final e in v.entries) '${e.key}': _deepCopy(e.value)}
      : v is List
      ? [for (final x in v) _deepCopy(x)]
      : v;

  // ---------------------------------------------------------------- reading

  Future<void> start() async {
    if (kIsWeb) {
      // Browsers: the Gamepad API read directly (pads_web.dart).
      WebPads(this).start();
      _tick = Timer.periodic(const Duration(milliseconds: 16), (_) => _flush());
      return;
    }
    try {
      for (final c in await Gamepads.list()) {
        _add(c.id, c.name, null, c);
      }
    } catch (_) {}
    Gamepads.events.listen(_raw);
    // Controllers turned on or plugged in later, and taken away.
    Gamepads.connectionEvents.listen((e) {
      if (e.type == GamepadConnectionEventType.connected) {
        _add(e.gamepadId, e.name, null);
      } else {
        final p = pads.remove(e.gamepadId);
        if (p != null && playing) Server.i.send({'t': 'padGone', 'local': p.local});
        notifyListeners();
      }
    });
    if (Device.android) {
      _android.setMethodCallHandler((call) async {
        final a = call.arguments as Map?;
        switch (call.method) {
          case 'gyro':
            final p = _byDevice(a?['device']);
            if (p != null) {
              p.gx = (a?['x'] as num).toDouble();
              p.gy = (a?['y'] as num).toDouble();
            }
          case 'home':
            // Home (the Xbox button on Android) while ZeroPlay is the home screen, in a game.
            if (playing) onMenu?.call();
          case 'touch':
            final p = _byDevice(a?['device']);
            if (p != null) {
              final down = a?['down'] == true;
              final x = (a?['x'] as num).toDouble(), y = (a?['y'] as num).toDouble();
              if (down && p.touching) {
                p.tdx += x - p.tx;
                p.tdy += y - p.ty;
              }
              p.touching = down;
              p.tx = x;
              p.ty = y;
            }
        }
        return null;
      });
    }
    _tick = Timer.periodic(const Duration(milliseconds: 16), (_) => _flush());
  }

  /// Asks Android what each controller has (touchpad, gyro). Other platforms report neither.
  Future<void> refreshCaps() async {
    if (!Device.android) return;
    try {
      final caps = await _android.invokeMapMethod<String, Object?>('caps') ?? const {};
      var changed = false;
      for (final p in pads.values) {
        final c = caps[p.id] as Map?;
        final t = c?['touchpad'] == true, g = c?['gyro'] == true;
        if (t != p.hasTouchpad || g != p.hasGyro) {
          p.hasTouchpad = t;
          p.hasGyro = g;
          changed = true;
        }
      }
      if (changed) notifyListeners();
    } catch (_) {}
  }

  Pad? _byDevice(Object? id) => pads['$id'] ?? (pads.length == 1 ? pads.values.first : null);

  Pad _add(String id, String name, int? vendor, [GamepadController? c]) {
    final used = pads.values.map((p) => p.local).toSet();
    var local = 0;
    while (used.contains(local)) {
      local++;
    }
    final p = pads.putIfAbsent(id, () => Pad(id, name, local, vendor))..name = name;
    if (c != null) p.controller = c;
    notifyListeners();
    refreshCaps();
    return p;
  }

  // ---------------------------------------------------------------- browsers

  @override
  void webConnected(String id, String name, int? vendor) => _add(id, name, vendor);

  @override
  void webGone(String id) {
    final p = pads.remove(id);
    if (p != null && playing) Server.i.send({'t': 'padGone', 'local': p.local});
    notifyListeners();
  }

  @override
  void webButton(String id, String input, double value) {
    final p = pads[id];
    if (p == null) return;
    if (input == 'lt' || input == 'rt') {
      final v = value.clamp(0.0, 1.0);
      if (input == 'lt') {
        p.lt = v;
      } else {
        p.rt = v;
      }
      _button(p, '$input-full', v > 0.95);
      return;
    }
    if (input.startsWith('k:') && !_extras.contains(input)) _extras.add(input);
    _button(p, input, value > 0.5);
  }

  @override
  void webAxis(String id, String axis, double value) {
    final p = pads[id];
    if (p == null) return;
    switch (axis) {
      case 'lx':
        p.lx = value;
      case 'ly':
        p.ly = value;
      case 'rx':
        p.rx = value;
      case 'ry':
        p.ry = value;
    }
    if (_menus && (axis == 'lx' || axis == 'ly')) PadNav.i.stick(p.lx, p.ly);
  }

  void _raw(GamepadEvent e) {
    final p = pads[e.gamepadId] ?? _add(e.gamepadId, 'Controller', e.vendorId);
    final normal = _normalizer.normalize(e);
    if (normal.isEmpty) {
      if (e.type == KeyType.button) {
        final input = 'k:${e.key}';
        if (!_extras.contains(input)) _extras.add(input);
        _button(p, input, e.value > 0.5);
      }
      return;
    }
    for (final n in normal) {
      final b = n.button;
      if (b == GamepadButton.leftTrigger) {
        p.lt = n.value.clamp(0, 1);
        _button(p, 'lt-full', p.lt > 0.95);
      } else if (b == GamepadButton.rightTrigger) {
        p.rt = n.value.clamp(0, 1);
        _button(p, 'rt-full', p.rt > 0.95);
      } else if (b != null) {
        final input = _normal[b];
        if (input != null) _button(p, input, n.value > 0.5);
      } else {
        switch (n.axis) {
          case GamepadAxis.leftStickX:
            p.lx = n.value;
            if (_menus) PadNav.i.stick(p.lx, p.ly);
          case GamepadAxis.leftStickY:
            p.ly = n.value;
            if (_menus) PadNav.i.stick(p.lx, p.ly);
          case GamepadAxis.rightStickX:
            p.rx = n.value;
          case GamepadAxis.rightStickY:
            p.ry = n.value;
          case GamepadAxis.leftTrigger:
            p.lt = n.value.clamp(0, 1);
            _button(p, 'lt-full', p.lt > 0.95);
          case GamepadAxis.rightTrigger:
            p.rt = n.value.clamp(0, 1);
            _button(p, 'rt-full', p.rt > 0.95);
          default:
        }
      }
    }
  }

  /// Menus listen to controllers here, except on Android (MainActivity turns controller buttons
  /// into the remote's keys there).
  bool get _menus => !playing && !Device.android;

  void _button(Pad p, String input, bool down) {
    final was = p.pressed.contains(input);
    if (down == was) return;
    if (_menus) down ? PadNav.i.press(input) : PadNav.i.release(input);
    if (down) {
      p.pressed.add(input);
      pressedNow.value = input;
      if (input == 'home' && playing) {
        onMenu?.call();
        return;
      }
      // View + Menu held together also opens the menu: Windows keeps the Xbox button for itself
      // (its controller interface doesn't report it), and some systems open their own overlay.
      if (playing && (input == 'back' || input == 'start') && p.pressed.contains('back') && p.pressed.contains('start')) {
        _menuHold?.cancel();
        _menuHold = Timer(const Duration(milliseconds: 700), () {
          if (playing && p.pressed.contains('back') && p.pressed.contains('start')) onMenu?.call();
        });
      }
      final g = setupFor(p).gyro;
      if (g['when'] == 'toggle' && g['input'] == input) p.gyroToggled = !p.gyroToggled;
      if (!setupFor(p).holds(input)) p.tapsUntil[input] = DateTime.now().millisecondsSinceEpoch + 100;
    } else {
      p.pressed.remove(input);
      p.hold.remove(input);
    }
    _flush();
  }

  String get firstName => pads.values.isEmpty ? '' : pads.values.first.name;

  // ---------------------------------------------------------------- mapping

  static double _dz(double v, double dz) {
    if (v.abs() < dz) return 0;
    return (v.sign * (v.abs() - dz) / (1 - dz)).clamp(-1, 1);
  }

  /// Turns one controller into an Xbox controller state through its setup.
  Map<String, Object> xboxState(Pad p) {
    final s = setupFor(p);
    var buttons = 0;
    var lt = p.lt, rt = p.rt;
    final now = DateTime.now().millisecondsSinceEpoch;
    final active = <String>{...p.pressed.where((i) => !p.hold.contains(i))};
    p.tapsUntil.removeWhere((k, until) => until < now);
    for (final input in [...active, ...p.tapsUntil.keys]) {
      if (input == 'home') continue;
      final tapped = p.tapsUntil.containsKey(input);
      if (!s.holds(input) && !tapped) continue;
      for (final out in s.binding(input)) {
        if (out == 'LT') {
          lt = 1;
        } else if (out == 'RT') {
          rt = 1;
        } else {
          buttons |= _outBits[out] ?? 0;
        }
      }
    }
    // A trigger moved to another job does not also pull its own trigger.
    if (!s.binding('lt-full').contains('Nothing') && !s.binding('lt-full').contains('LT') && s.buttons.containsKey('lt-full')) lt = 0;
    if (!s.binding('rt-full').contains('Nothing') && !s.binding('rt-full').contains('RT') && s.buttons.containsKey('rt-full')) rt = 0;

    var lx = _dz(p.lx, s.deadzone), ly = _dz(p.ly, s.deadzone), rx = _dz(p.rx, s.deadzone), ry = _dz(p.ry, s.deadzone);
    if (s.invertLeftY) ly = -ly;
    if (s.invertRightY) ry = -ry;
    if (s.swapSticks) {
      (lx, ly, rx, ry) = (rx, ry, lx, ly);
    }

    // Touchpad.
    final tp = s.touchpad;
    final mode = '${tp['mode'] ?? 'off'}';
    if (mode != 'off' && p.touching) {
      final sens = ((tp['sensitivity'] as num?) ?? 1.4).toDouble();
      final adz = ((tp['antiDeadzone'] as num?) ?? 0.18).toDouble();
      final toRight = tp['stick'] != 'left';
      double lift(double v) => v == 0 ? 0 : (v.sign * (adz + (1 - adz) * v.abs())).clamp(-1, 1);
      if (mode == 'camera' || mode == 'stick') {
        final (x, y) = mode == 'camera'
            ? (lift((p.tdx * 40 * sens).clamp(-1, 1)), lift((-p.tdy * 40 * sens).clamp(-1, 1)))
            : (lift(((p.tx - 0.5) * 2.4 * sens).clamp(-1, 1)), lift((-(p.ty - 0.5) * 2.4 * sens).clamp(-1, 1)));
        if (toRight) {
          rx = (rx + x).clamp(-1, 1);
          ry = (ry + y).clamp(-1, 1);
        } else {
          lx = (lx + x).clamp(-1, 1);
          ly = (ly + y).clamp(-1, 1);
        }
      } else if (tp['click'] != true || p.pressed.contains('touchpad')) {
        String? region;
        if (mode == 'two') {
          region = p.tx < 0.5 ? 'left' : 'right';
        } else {
          final dx = p.tx - 0.5, dy = p.ty - 0.5;
          region = dx.abs() > dy.abs() ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
        }
        final out = mode == 'dpad' ? {'left': 'Left', 'right': 'Right', 'up': 'Up', 'down': 'Down'}[region]! : '${tp[region] ?? 'Nothing'}';
        if (out == 'LT') {
          lt = 1;
        } else if (out == 'RT') {
          rt = 1;
        } else {
          buttons |= _outBits[out] ?? 0;
        }
      }
    }
    p.tdx = p.tdy = 0;

    // Gyro.
    final g = s.gyro;
    final gOut = '${g['output'] ?? 'off'}';
    if (gOut != 'off') {
      final when = '${g['when'] ?? 'always'}';
      final held = p.pressed.contains('${g['input'] ?? 'rs'}');
      final on = switch (when) {
        'while' => held,
        'except' => !held,
        'toggle' => p.gyroToggled,
        _ => true,
      };
      if (on) {
        final sens = ((g['sensitivity'] as num?) ?? 1.1).toDouble();
        final adz = ((g['antiDeadzone'] as num?) ?? 0.12).toDouble();
        double conv(double rate) {
          final v = (rate * sens / 3).clamp(-1.0, 1.0);
          return v.abs() < 0.01 ? 0 : (v.sign * (adz + (1 - adz) * v.abs())).clamp(-1.0, 1.0);
        }

        var x = conv(-p.gy), y = conv(p.gx);
        if (g['invertX'] == true) x = -x;
        if (g['invertY'] == true) y = -y;
        if (gOut == 'left') {
          lx = (lx + x).clamp(-1, 1);
          ly = (ly + y).clamp(-1, 1);
        } else {
          rx = (rx + x).clamp(-1, 1);
          ry = (ry + y).clamp(-1, 1);
        }
      }
    }

    double r(double v) => (v * 200).roundToDouble() / 200;
    return {'t': 'pad', 'local': p.local, 'b': buttons, 'lx': r(lx), 'ly': r(ly), 'rx': r(rx), 'ry': r(ry), 'lt': r(lt), 'rt': r(rt)};
  }

  void _flush() {
    if (!playing) return;
    for (final p in pads.values) {
      final m = xboxState(p);
      final key = m.toString();
      if (_last[p.local] == key) continue;
      _last[p.local] = key;
      Server.i.send(m);
    }
  }

  /// Every controller lets go of everything (the menu opened).
  void releaseAll() {
    for (final p in pads.values) {
      Server.i.send({'t': 'pad', 'local': p.local, 'b': 0, 'lx': 0, 'ly': 0, 'rx': 0, 'ry': 0, 'lt': 0, 'rt': 0});
    }
    _last.clear();
  }

  /// Rumble from the console for one of this device's controllers.
  void rumble(Map m) {
    final local = (m['local'] as num?)?.toInt() ?? 0;
    final c = pads.values.where((p) => p.local == local).firstOrNull?.controller;
    if (c == null) return;
    try {
      c.rumble(
        lowFrequency: math.max((m['left'] as num?)?.toDouble() ?? 0, (m['lt'] as num?)?.toDouble() ?? 0),
        highFrequency: math.max((m['right'] as num?)?.toDouble() ?? 0, (m['rt'] as num?)?.toDouble() ?? 0),
        duration: Duration(milliseconds: ((m['ms'] as num?)?.toInt() ?? 100).clamp(0, 5000)),
      );
    } catch (_) {}
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }
}
