import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:path_drawing/path_drawing.dart';

/// The colours from the mockups. The accent is the profile's own colour.
class Look {
  static const ground = Color(0xFF07090D);
  static const panel = Color(0xFF11151C);
  static const text = Color(0xFFF3F5F8);
  static const soft = Color(0xFFDFE5EC);
  static const muted = Color(0xFF9AA6B2);
  static const dim = Color(0xFF8F9AA7);
  static const chip = Color(0x1FFFFFFF); // rgba(255,255,255,0.12)
  static const chipLight = Color(0x14FFFFFF); // 0.08
  static const focus = Color(0x24FFFFFF); // 0.14

  /// The colours offered in setup and Settings.
  static const colors = <(String, String)>[
    ('Green', '#34d399'),
    ('Blue', '#60a5fa'),
    ('Purple', '#a78bfa'),
    ('Pink', '#f472b6'),
    ('Red', '#f87171'),
    ('Orange', '#fb923c'),
    ('Yellow', '#facc15'),
    ('White', '#e5e7eb'),
  ];

  static Color parse(String? hex) {
    final h = (hex ?? '').replaceFirst('#', '');
    final v = int.tryParse(h, radix: 16);
    return v == null || h.length != 6 ? const Color(0xFF34D399) : Color(0xFF000000 | v);
  }

  static String colorName(String hex) =>
      colors.where((c) => c.$2 == hex.toLowerCase()).firstOrNull?.$1 ?? 'Your colour';
}

/// Everything is drawn at the mockups' size (a 1280×720 screen) times `u`,
/// worked out from the real screen, so a TV, a handheld, a phone and a desktop
/// window all get the same layout at their own size.
class Ui {
  const Ui(this.u, this.size, this.accent);
  final double u;
  final Size size;
  final Color accent;

  static Ui of(BuildContext c) {
    final s = MediaQuery.sizeOf(c);
    final u = math.min(s.width / 1280, s.height / 720).clamp(0.4, 3.0);
    return Ui(u, s, Accent.of(c));
  }

  double call(num v) => v * u;
  Color get ring => accent.withValues(alpha: 0.55);
  Color get ringSoft => accent.withValues(alpha: 0.28);

  TextStyle t(double size, {FontWeight w = FontWeight.w500, Color c = Look.text, double? h}) =>
      TextStyle(fontFamily: 'Inter', fontSize: size * u, fontWeight: w, color: c, height: h);
}

/// The profile's colour, for everything below it.
class Accent extends InheritedWidget {
  const Accent({super.key, required this.color, required super.child});
  final Color color;
  static Color of(BuildContext c) =>
      c.dependOnInheritedWidgetOfExactType<Accent>()?.color ?? const Color(0xFF34D399);
  @override
  bool updateShouldNotify(Accent old) => old.color != color;
}

/// The stroke icons from the mockups (24×24, drawn from their SVG paths).
enum ZIcon {
  console('M8.2 2.5h4.6a1.2 1.2 0 0 1 1.2 1.2v12.6a1.2 1.2 0 0 1-1.2 1.2h-4.6a1.2 1.2 0 0 1-1.2-1.2v-12.6a1.2 1.2 0 0 1 1.2-1.2zM14 13h4.5a2.5 2.5 0 0 1 2.4 1.9l.6 2.6a1.6 1.6 0 0 1-2.7 1.5L17.6 18h-3.6'),
  games('M6 11h4M8 9v4M15.5 10.5h.01M17.5 12.5h.01M17.3 6H6.7a4 4 0 0 0-4 3.6l-.6 6a2.6 2.6 0 0 0 4.6 1.9L8.5 16h7l1.8 1.5a2.6 2.6 0 0 0 4.6-1.9l-.6-6A4 4 0 0 0 17.3 6z'),
  apps('M5.5 3.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM15.5 3.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM5.5 13.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM15.5 13.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2z'),
  search('M17 10.5a6.5 6.5 0 1 1-13 0a6.5 6.5 0 1 1 13 0zM20 20l-4.8-4.8'),
  wifi('M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.6 16a5 5 0 0 1 6.8 0M12 19.3h.01'),
  ethernet('M6 5h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM8 17v3h8v-3M8 9v3M11 9v3M14 9v3M17 9v3'),
  sliders('M4 7h10M18 7h2M4 17h4M12 17h8M18 7a2 2 0 1 1-4 0a2 2 0 1 1 4 0zM12 17a2 2 0 1 1-4 0a2 2 0 1 1 4 0z'),
  play('M8 5l11 7-11 7z'),
  monitor('M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM8 21h8'),
  home('M4 11l8-7 8 7v9H4z'),
  guide('M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0zM8.5 8.5l7 7M15.5 8.5l-7 7'),
  leave('M10 4H5v16h5M14 8l4 4-4 4M18 12H9'),
  lock('M7 11h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zM8 11V8a4 4 0 0 1 8 0v3'),
  plus('M12 5v14M5 12h14'),
  check('M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0zM8 12.5l2.7 2.7L16 9.8'),
  back('M15 5l-7 7 7 7'),
  power('M12 3v9M7 6.3a8 8 0 1 0 10 0'),
  refresh('M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6'),
  gear('M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z');

  const ZIcon(this.d);
  final String d;
}

class Ico extends StatelessWidget {
  const Ico(this.icon, {super.key, this.size = 24, this.color = Colors.white, this.stroke = 1.8, this.label});
  final ZIcon icon;
  final double size;
  final Color color;
  final double stroke;
  final String? label;

  static final _paths = <ZIcon, Path>{};

  @override
  Widget build(BuildContext context) {
    final p = _paths[icon] ??= parseSvgPathData(icon.d);
    final w = CustomPaint(size: Size.square(size), painter: _IcoPainter(p, color, stroke));
    return label == null ? ExcludeSemantics(child: w) : Semantics(label: label, image: true, child: w);
  }
}

class _IcoPainter extends CustomPainter {
  _IcoPainter(this.path, this.color, this.stroke);
  final Path path;
  final Color color;
  final double stroke;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 24);
    canvas.drawPath(
      path,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = stroke
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round
        ..color = color,
    );
  }

  @override
  bool shouldRepaint(_IcoPainter o) => o.path != path || o.color != color || o.stroke != stroke;
}

/// The battery from the mockups: outline, fill by level, the charging bolt in the accent colour.
class BatteryIcon extends StatelessWidget {
  const BatteryIcon({super.key, required this.level, required this.charging, required this.height});
  final int level;
  final bool charging;
  final double height;
  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Battery $level%${charging ? ', charging' : ''}',
    image: true,
    child: CustomPaint(
      size: Size(height * 34 / 26, height),
      painter: _BatteryPainter(level, charging, Accent.of(context)),
    ),
  );
}

class _BatteryPainter extends CustomPainter {
  _BatteryPainter(this.level, this.charging, this.accent);
  final int level;
  final bool charging;
  final Color accent;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 32, size.height / 24);
    final line = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.8
      ..color = Colors.white;
    canvas.drawRRect(RRect.fromLTRBR(2, 6, 26, 18, const Radius.circular(2.5)), line);
    canvas.drawLine(const Offset(28, 10), const Offset(28, 14), line..strokeCap = StrokeCap.round);
    final fill = Paint()..color = level <= 15 && !charging ? const Color(0xFFF87171) : Colors.white;
    canvas.drawRRect(RRect.fromLTRBR(4.5, 8.5, 4.5 + 19 * (level.clamp(0, 100) / 100), 15.5, const Radius.circular(1)), fill);
    if (charging) {
      canvas.drawPath(
        Path()
          ..moveTo(17, 4)
          ..lineTo(13, 13)
          ..lineTo(18, 13)
          ..lineTo(15, 21),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2
          ..strokeJoin = StrokeJoin.round
          ..color = accent,
      );
    }
  }

  @override
  bool shouldRepaint(_BatteryPainter o) => o.level != level || o.charging != charging || o.accent != accent;
}
