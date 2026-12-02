import 'dart:math' as math;
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import 'device.dart';
import 'look.dart';
import 'server.dart';

/// Something that can be focused with the arrows and chosen with OK / A /
/// Enter, or tapped and clicked. Uses Flutter's own focus and traversal.
class Press extends StatefulWidget {
  const Press({
    super.key,
    required this.builder,
    this.onTap,
    this.onLongPress,
    this.focusNode,
    this.autofocus = false,
    this.label,
  });
  final Widget Function(BuildContext context, bool focused) builder;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;
  final FocusNode? focusNode;
  final bool autofocus;
  final String? label;

  @override
  State<Press> createState() => _PressState();
}

class _PressState extends State<Press> {
  bool _focused = false;
  bool _hover = false;
  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    label: widget.label,
    child: InkWell(
      focusNode: widget.focusNode,
      autofocus: widget.autofocus,
      onTap: widget.onTap,
      onLongPress: widget.onLongPress,
      onFocusChange: (f) => setState(() => _focused = f),
      onHover: (h) => setState(() => _hover = h),
      focusColor: Colors.transparent,
      hoverColor: Colors.transparent,
      highlightColor: Colors.transparent,
      splashColor: Colors.transparent,
      canRequestFocus: widget.onTap != null,
      mouseCursor: widget.onTap == null ? SystemMouseCursors.basic : SystemMouseCursors.click,
      child: widget.builder(context, _focused || _hover),
    ),
  );
}

/// The pill buttons at the bottom right of the screens.
class Pill extends StatelessWidget {
  const Pill(this.text, {super.key, this.onTap, this.primary = false, this.width, this.focusNode, this.autofocus = false, this.height = 64, this.fontSize});
  final String text;
  final VoidCallback? onTap;
  final bool primary;
  final double? width;
  final double height;
  final double? fontSize;
  final FocusNode? focusNode;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Press(
      onTap: onTap,
      focusNode: focusNode,
      autofocus: autofocus,
      builder: (c, f) => AnimatedContainer(
        duration: const Duration(milliseconds: 120),
        height: ui(height),
        width: width == null ? null : ui(width!),
        padding: EdgeInsets.symmetric(horizontal: width == null ? ui(36) : 0),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(999),
          // Solid colours: a see-through button would show its own focus ring through it.
          color: primary ? Colors.white : (f ? const Color(0xFF3B4048) : const Color(0xFF24272D)),
          boxShadow: f
              ? [BoxShadow(color: primary ? ui.ring : Colors.white, spreadRadius: ui(primary ? 5 : 3))]
              : primary
              ? [BoxShadow(color: ui.ringSoft, spreadRadius: ui(4))]
              : null,
        ),
        child: Text(
          text,
          style: ui.t(fontSize ?? (primary ? 24 : 22), w: FontWeight.w600, c: primary ? Look.ground : Colors.white),
          maxLines: 1,
        ),
      ),
    );
  }
}

/// "LB / RB Switch tabs" and other button hints.
class KeyHint extends StatelessWidget {
  const KeyHint(this.keys, this.text, {super.key, this.size = 20});
  final List<String> keys;
  final String text;
  final double size;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final parts = <Widget>[];
    for (var i = 0; i < keys.length; i++) {
      if (i > 0) parts.add(Text('/', style: ui.t(size, c: Look.soft)));
      parts.add(Container(
        padding: EdgeInsets.symmetric(horizontal: ui(8), vertical: ui(2)),
        decoration: BoxDecoration(color: const Color(0x2EFFFFFF), borderRadius: BorderRadius.circular(ui(6))),
        child: Text(keys[i], style: ui.t(size * 0.75, w: FontWeight.w700)),
      ));
    }
    return Row(mainAxisSize: MainAxisSize.min, children: [
      for (final p in parts) Padding(padding: EdgeInsets.only(right: ui(10)), child: p),
      Text(text, style: ui.t(size, c: Look.soft)),
    ]);
  }
}

/// The glowing rings behind the Console tab and setup (ZeroPlay's own visual).
class Rings extends StatelessWidget {
  const Rings({super.key, required this.diameter, this.icon = true, this.iconSize = 64});
  final double diameter;
  final bool icon;
  final double iconSize;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final d = diameter;
    return IgnorePointer(
      child: SizedBox(
        width: d * 1.75,
        height: d * 1.75,
        child: CustomPaint(
          painter: _RingsPainter(d, ui.accent, ui.ring, ui.ringSoft, ui(2), ui(1)),
          child: Center(child: icon ? Ico(ZIcon.console, size: ui(iconSize), stroke: 1.4) : null),
        ),
      ),
    );
  }
}

/// The glow and three rings, drawn as plain circles (the same on every renderer).
class _RingsPainter extends CustomPainter {
  _RingsPainter(this.d, this.accent, this.ring, this.soft, this.wide, this.thin);
  final double d;
  final Color accent, ring, soft;
  final double wide, thin;

  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero);
    final r = size.shortestSide / 2;
    // The glow: strongest in the middle (32%), 12% at 38% of the way out, gone at 68%. Drawn as
    // side-by-side bands (paths), which every renderer draws the same.
    double target(double t) => t <= 0.38 ? 0.32 - (0.20 * t / 0.38) : t >= 0.68 ? 0 : 0.12 * (0.68 - t) / 0.30;
    const steps = 48;
    for (var k = 0; k < steps; k++) {
      final inner = r * 0.68 * k / steps, outer = r * 0.68 * (k + 1) / steps;
      final path = Path()..fillType = PathFillType.evenOdd;
      if (k == 0) {
        path.addPolygon([
          for (var i = 0; i < 96; i++) c + Offset.fromDirection(i * 2 * math.pi / 96, outer),
        ], true);
      } else {
        path
          ..addOval(Rect.fromCircle(center: c, radius: outer))
          ..addOval(Rect.fromCircle(center: c, radius: inner));
      }
      canvas.drawPath(path, Paint()..color = accent.withValues(alpha: target((k + 0.5) / steps * 0.68)));
    }
    // Each ring is a filled band between two circles (a path), not an outlined circle: Windows
    // and Linux draw outlined circles with a newer method that can show them as squares.
    void line(double size, Color color, double w) => canvas.drawPath(
          Path()
            ..fillType = PathFillType.evenOdd
            ..addOval(Rect.fromCircle(center: c, radius: size / 2))
            ..addOval(Rect.fromCircle(center: c, radius: size / 2 - w)),
          Paint()
            ..color = color
            ..isAntiAlias = true,
        );
    line(d, ring, wide);
    line(d * 0.68, soft, thin);
    line(d * 0.39, soft, thin);
  }

  @override
  bool shouldRepaint(_RingsPainter o) =>
      o.d != d || o.accent != accent || o.ring != ring || o.soft != soft || o.wide != wide || o.thin != thin;
}

/// A profile's round picture: its colour and first letter.
class Avatar extends StatelessWidget {
  const Avatar(this.name, this.color, {super.key, required this.size, this.ring = false, this.dim = false});
  final String name;
  final String color;
  final double size;
  final bool ring;
  final bool dim;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Semantics(
      label: 'Profile $name',
      image: true,
      child: Container(
        width: size,
        height: size,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: Look.parse(color).withValues(alpha: dim ? 0.75 : 1),
          boxShadow: ring
              ? [BoxShadow(color: Look.ground, spreadRadius: ui(6)), BoxShadow(color: Colors.white, spreadRadius: ui(10))]
              : null,
        ),
        child: Text(
          name.isEmpty ? '?' : name.characters.first.toUpperCase(),
          style: TextStyle(fontFamily: 'Inter', fontSize: size * 0.43, fontWeight: FontWeight.w700, color: Look.ground),
        ),
      ),
    );
  }
}

/// Network, battery, clock — the right side of the top bar.
class StatusIcons extends StatelessWidget {
  const StatusIcons({super.key, this.size = 26, this.profile = false, this.onQuick});
  final double size;
  final bool profile;
  final VoidCallback? onQuick;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return ListenableBuilder(
      listenable: Listenable.merge([Device.i, Server.i]),
      builder: (c, _) {
        final d = Device.i;
        final me = Server.i.me;
        final s = ui(size);
        return Row(mainAxisSize: MainAxisSize.min, children: [
          if (d.network == 'wifi') Ico(ZIcon.wifi, size: s, stroke: 1.9, label: 'Wi-Fi'),
          if (d.network == 'ethernet') Ico(ZIcon.ethernet, size: s, label: 'Ethernet'),
          if (d.battery != null) ...[SizedBox(width: ui(28)), BatteryIcon(level: d.battery!, charging: d.charging, height: s)],
          SizedBox(width: ui(28)),
          Text(d.clock, style: ui.t(size)),
          if (profile && me != null) ...[SizedBox(width: ui(28)), Avatar(me.name, me.color, size: ui(size * 1.46))],
          if (onQuick != null) ...[
            SizedBox(width: ui(20)),
            Press(
              onTap: onQuick,
              label: 'Settings',
              builder: (c, f) => Container(
                padding: EdgeInsets.all(ui(6)),
                decoration: BoxDecoration(shape: BoxShape.circle, color: f ? const Color(0xFF3B4048) : Colors.transparent, border: f ? Border.all(color: Colors.white, width: ui(2)) : null),
                child: Ico(ZIcon.sliders, size: ui(size * 1.08)),
              ),
            ),
          ],
        ]);
      },
    );
  }
}

/// A game's wide art, with a lock badge when the profile may not start it.
class GameTile extends StatelessWidget {
  const GameTile({super.key, required this.game, required this.width, required this.height, this.onTap, this.focusNode, this.autofocus = false, this.onFocus});
  final Game game;
  final double width;
  final double height;
  final VoidCallback? onTap;
  final FocusNode? focusNode;
  final bool autofocus;
  final VoidCallback? onFocus;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Focus(
      canRequestFocus: false,
      skipTraversal: true,
      onFocusChange: (f) {
        if (f) onFocus?.call();
      },
      child: Press(
        onTap: onTap,
        focusNode: focusNode,
        autofocus: autofocus,
        label: game.name,
        builder: (c, f) => AnimatedScale(
          scale: f ? 1.06 : 1,
          duration: const Duration(milliseconds: 120),
          child: Container(
            width: width,
            height: height,
            clipBehavior: Clip.antiAlias,
            decoration: BoxDecoration(
              color: const Color(0xFF1A1F27),
              borderRadius: BorderRadius.circular(ui(14)),
              boxShadow: f
                  ? [BoxShadow(color: Colors.black54, blurRadius: ui(40), offset: Offset(0, ui(12))), BoxShadow(color: Colors.white, spreadRadius: ui(4))]
                  : null,
            ),
            child: Stack(fit: StackFit.expand, children: [
              if (game.tile != null)
                CachedNetworkImage(imageUrl: game.tile!, fit: BoxFit.cover, fadeInDuration: const Duration(milliseconds: 120), errorWidget: (c, u, e) => _name(ui))
              else
                _name(ui),
              if (game.locked)
                Positioned(
                  right: ui(8),
                  top: ui(8),
                  child: Container(
                    width: ui(30),
                    height: ui(30),
                    alignment: Alignment.center,
                    decoration: const BoxDecoration(shape: BoxShape.circle, color: Color(0xA6000000)),
                    child: Ico(ZIcon.lock, size: ui(16), stroke: 2.2, label: 'Locked'),
                  ),
                ),
            ]),
          ),
        ),
      ),
    );
  }

  Widget _name(Ui ui) => Center(
    child: Padding(
      padding: EdgeInsets.all(ui(12)),
      child: Text(game.name, textAlign: TextAlign.center, style: ui.t(18, w: FontWeight.w600)),
    ),
  );
}

/// A settings-style row: title, optional explanation, optional value or checkmark.
class Row2 extends StatelessWidget {
  const Row2({super.key, required this.title, this.sub, this.value, this.icon, this.selected = false, this.onTap, this.autofocus = false, this.focusNode, this.big = false});
  final String title;
  final String? sub;
  final String? value;
  final ZIcon? icon;
  final bool selected;
  final VoidCallback? onTap;
  final bool autofocus;
  final FocusNode? focusNode;
  final bool big;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Press(
      onTap: onTap,
      autofocus: autofocus,
      focusNode: focusNode,
      label: title,
      builder: (c, f) => Container(
        padding: EdgeInsets.symmetric(horizontal: ui(18), vertical: ui(big ? 16 : 13)),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(ui(14)),
          color: f || selected ? Look.focus : Colors.transparent,
          border: Border.all(color: f ? Colors.white : (selected ? const Color(0xB3FFFFFF) : Colors.transparent), width: ui(2)),
        ),
        child: Row(children: [
          if (icon != null) ...[Ico(icon!, size: ui(26)), SizedBox(width: ui(16))],
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Text(title, style: ui.t(big ? 20 : 19)),
              if (sub != null) Padding(padding: EdgeInsets.only(top: ui(3)), child: Text(sub!, style: ui.t(15.5, c: Look.muted))),
            ]),
          ),
          if (value != null) Padding(padding: EdgeInsets.only(left: ui(12)), child: Text(value!, style: ui.t(17, c: Look.soft))),
          if (selected) Padding(padding: EdgeInsets.only(left: ui(12)), child: Ico(ZIcon.check, size: ui(28), stroke: 2, label: 'Selected')),
        ]),
      ),
    );
  }
}

/// A small choice chip (segmented choices in Settings and controller setup).
class Chip2 extends StatelessWidget {
  const Chip2(this.text, {super.key, required this.on, this.onTap});
  final String text;
  final bool on;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Press(
      onTap: onTap,
      label: text,
      builder: (c, f) => Container(
        padding: EdgeInsets.symmetric(horizontal: ui(20), vertical: ui(10)),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(999),
          color: on ? Colors.white : (f ? const Color(0xFF3B4048) : const Color(0xFF1F2227)),
          boxShadow: f ? [BoxShadow(color: on ? ui.ring : Colors.white, spreadRadius: ui(3))] : null,
        ),
        child: Text(text, style: ui.t(17, w: on ? FontWeight.w600 : FontWeight.w500, c: on ? Look.ground : Look.soft)),
      ),
    );
  }
}

/// Section label in capitals ("STREAM QUALITY").
class Label extends StatelessWidget {
  const Label(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Text(text.toUpperCase(), style: ui.t(18, w: FontWeight.w600, c: Look.muted).copyWith(letterSpacing: 0.4 * ui.u));
  }
}

/// A message on top of everything for a few seconds.
void toast(BuildContext context, String text) {
  final ui = Ui.of(context);
  ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(
    content: Text(text, style: ui.t(18)),
    backgroundColor: Look.panel,
    behavior: SnackBarBehavior.floating,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(ui(14))),
  ));
}

/// Every pop-up in the app: it can always be left again, whatever is used. Click outside it,
/// press Close (top right), Escape, B on a controller, or Back on a remote.
Future<T?> showSheet<T>({
  required BuildContext context,
  Color barrierColor = const Color(0xE607090D),
  required Widget Function(BuildContext, Animation<double>, Animation<double>) pageBuilder,
}) => showGeneralDialog<T>(
  context: context,
  barrierColor: barrierColor,
  barrierDismissible: true,
  barrierLabel: 'Close',
  pageBuilder: (ctx, a, b) {
    final ui = Ui.of(ctx);
    return Stack(children: [
      Positioned.fill(child: pageBuilder(ctx, a, b)),
      Positioned(
        right: ui(56),
        top: ui(40),
        child: FocusTraversalOrder(
          order: const NumericFocusOrder(1e9),
          child: Pill('Close', onTap: () => Navigator.of(ctx).maybePop()),
        ),
      ),
    ]);
  },
);
