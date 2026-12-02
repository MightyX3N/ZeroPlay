import 'dart:async';

import 'package:flutter/widgets.dart';

import 'main.dart' show navigator;

/// Back: B on a controller, Escape on a keyboard, Back on a remote.
class BackIntent extends Intent {
  const BackIntent();
}

class BackAction extends Action<BackIntent> {
  @override
  Object? invoke(BackIntent intent) {
    navigator.currentState?.maybePop();
    return null;
  }
}

/// LB / RB: the previous or next tab, on screens that have tabs.
class TabStepIntent extends Intent {
  const TabStepIntent(this.by);
  final int by;
}

/// A controller in the menus on Windows, Linux and in browsers, where nothing turns controller
/// buttons into keys (Android does that itself, in MainActivity). Each press does what the same
/// key does: the D-pad and left stick move the focus, A activates, B goes back, LB / RB switch
/// tabs. Held directions repeat as a held arrow key does.
class PadNav {
  PadNav._();
  static final i = PadNav._();

  Timer? _repeat;
  TraversalDirection? _held;
  TraversalDirection? _stick;

  BuildContext? get _focused => FocusManager.instance.primaryFocus?.context;

  /// While a screen waits for "press a control" the press is the answer, not a menu move.
  bool paused = false;

  void press(String input) {
    if (paused) return;
    switch (input) {
      case 'up':
        _direction(TraversalDirection.up, true);
      case 'down':
        _direction(TraversalDirection.down, true);
      case 'left':
        _direction(TraversalDirection.left, true);
      case 'right':
        _direction(TraversalDirection.right, true);
      case 'a':
        final c = _focused;
        if (c != null) Actions.maybeInvoke(c, const ActivateIntent());
      case 'b':
        final c = _focused;
        if (c != null) {
          Actions.maybeInvoke(c, const BackIntent());
        } else {
          navigator.currentState?.maybePop();
        }
      case 'lb':
      case 'rb':
        final c = _focused;
        if (c != null) Actions.maybeInvoke(c, TabStepIntent(input == 'lb' ? -1 : 1));
    }
  }

  void release(String input) {
    const dirs = {'up': TraversalDirection.up, 'down': TraversalDirection.down, 'left': TraversalDirection.left, 'right': TraversalDirection.right};
    if (dirs[input] == _held) _direction(null, true);
  }

  /// The left stick past halfway counts as the D-pad (up is positive, as the gamepads package
  /// reports it on every platform).
  void stick(double x, double y) {
    final TraversalDirection? d = x <= -0.5
        ? TraversalDirection.left
        : x >= 0.5
        ? TraversalDirection.right
        : y >= 0.5
        ? TraversalDirection.up
        : y <= -0.5
        ? TraversalDirection.down
        : null;
    if (d == _stick) return;
    _stick = d;
    _direction(d, false);
  }

  void _direction(TraversalDirection? d, bool dpad) {
    _repeat?.cancel();
    _held = dpad ? d : _held;
    if (d == null) return;
    _move(d);
    _repeat = Timer(const Duration(milliseconds: 450), () {
      _repeat = Timer.periodic(const Duration(milliseconds: 120), (_) => _move(d));
    });
  }

  void _move(TraversalDirection d) {
    final f = FocusManager.instance.primaryFocus;
    if (f == null || f == FocusManager.instance.rootScope) {
      FocusManager.instance.rootScope.nextFocus();
      return;
    }
    f.focusInDirection(d);
  }

  /// A game started: the controller belongs to the console.
  void stop() {
    _repeat?.cancel();
    _held = null;
    _stick = null;
  }
}
