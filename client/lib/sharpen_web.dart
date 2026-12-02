import 'dart:js_interop';

import 'package:dart_webrtc/dart_webrtc.dart' show MediaStreamWeb;
import 'package:flutter/widgets.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:web/web.dart' as web;

@JS('zpSharpen.start')
external JSFunction? _start(web.HTMLCanvasElement canvas, web.MediaStream stream);

/// Browsers: the picture sharpened on a WebGL2 canvas (web/sharpen.js), laid over the video.
Widget sharpened(RTCVideoRenderer renderer, Widget video) {
  final stream = renderer.srcObject;
  if (stream is! MediaStreamWeb) return video;
  return Stack(fit: StackFit.expand, children: [
    video,
    _Canvas(stream.jsStream, key: ValueKey(stream.id)),
  ]);
}

class _Canvas extends StatefulWidget {
  const _Canvas(this.stream, {super.key});
  final web.MediaStream stream;

  @override
  State<_Canvas> createState() => _CanvasState();
}

class _CanvasState extends State<_Canvas> {
  JSFunction? _stop;

  @override
  Widget build(BuildContext context) => IgnorePointer(
        child: HtmlElementView.fromTagName(
          tagName: 'canvas',
          isVisible: true,
          onElementCreated: (e) {
            final canvas = e as web.HTMLCanvasElement;
            canvas.style
              ..width = '100%'
              ..height = '100%'
              ..display = 'block';
            canvas.id = 'zp-sharpen';
            try {
              _stop = _start(canvas, widget.stream);
            } catch (_) {}
          },
        ),
      );

  @override
  void dispose() {
    _stop?.callAsFunction();
    super.dispose();
  }
}
