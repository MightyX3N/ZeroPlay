import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'device.dart';
import 'device_web_stub.dart' if (dart.library.js_interop) 'device_web.dart';
import 'pads.dart';
import 'server.dart';
import 'sharpen_stub.dart' if (dart.library.js_interop) 'sharpen_web.dart';

/// The picture and sound.
///
/// - Android: ZeroPlay's own player. Whole frames come over a WebSocket and go
///   straight into the device's hardware decoder (MediaCodec, low-latency
///   mode), drawn on a SurfaceView of its own: no WebRTC layer in between.
/// - Browsers and desktop: WebRTC, which plays well there.
class Video extends ChangeNotifier {
  Video._();
  static final i = Video._();

  static const _native = MethodChannel('zeroplay/video');
  bool get native => Device.android;

  final renderer = RTCVideoRenderer();
  RTCPeerConnection? _pc;
  StreamSubscription? _events;
  bool _ready = false;
  String? error;
  bool showing = false;

  /// Delay to the server and back in milliseconds (WebRTC), or how long a
  /// frame takes from arriving to being shown (Android player).
  int? delay;
  int? fps;
  Timer? _stats;

  /// "Sharpen picture" (AMD FidelityFX Super Resolution 1), kept on this device.
  bool sharpen = false;

  /// This device's own quality (Settings > Stream > Device quality): what the server sends to
  /// this device, on top of what the console sends the server. Kept on this device.
  String quality = 'high';

  /// Android's decoders need the server's low-delay encoding (the app, and Chrome on Android).
  bool get lowDelay => native || (kIsWeb && webAndroid());

  Future<void> load() async {
    final p = await SharedPreferences.getInstance();
    sharpen = p.getBool('video.sharpen') ?? false;
    quality = p.getString('video.quality') ?? 'high';
    if (!kIsWeb && !native && ui.ImageFilter.isShaderFilterSupported) {
      try {
        _easu = await ui.FragmentProgram.fromAsset('shaders/easu.frag');
        _rcas = await ui.FragmentProgram.fromAsset('shaders/rcas.frag');
      } catch (_) {}
    }
  }

  // Windows and Linux: FSR as image filters over the video (shaders/).
  ui.FragmentProgram? _easu;
  ui.FragmentProgram? _rcas;

  Future<void> setSharpen(bool v) async {
    sharpen = v;
    (await SharedPreferences.getInstance()).setBool('video.sharpen', v);
    if (native) await _native.invokeMethod('sharpen', v).catchError((_) {});
    notifyListeners();
  }

  /// Applies at once: the server switches this device's stream over without reconnecting.
  Future<void> setQuality(String q) async {
    quality = q;
    (await SharedPreferences.getInstance()).setString('video.quality', q);
    Server.i.send({'t': 'deviceQuality', 'quality': q});
    notifyListeners();
  }

  Future<void> _init() async {
    if (_ready) return;
    _ready = true;
    _events = Server.i.events.listen((m) async {
      switch (m['t']) {
        case 'answer':
          try {
            await _pc?.setRemoteDescription(RTCSessionDescription('${m['sdp']}', 'answer'));
          } catch (e) {
            error = 'Could not start the video: $e';
            notifyListeners();
          }
        case 'rumble':
          Pads.i.rumble(m);
      }
    });
    if (native) {
      _native.setMethodCallHandler((call) async {
        final a = call.arguments as Map?;
        switch (call.method) {
          case 'shown':
            showing = true;
            notifyListeners();
          case 'frame':
            Server.i.send({'t': 'frame', 'native': true, 'ts': a?['ts'], 'arrived': a?['arrived'], 'shown': a?['shown']});
          case 'stats':
            fps = (a?['fps'] as num?)?.toInt();
            delay = (a?['ms'] as num?)?.toInt();
            notifyListeners();
          case 'needKey':
            Server.i.send({'t': 'keyframe'});
          case 'error':
            error = '${a?['text']}';
            notifyListeners();
        }
        return null;
      });
    } else {
      await renderer.initialize();
      void shown() {
        if (showing) return;
        showing = true;
        notifyListeners();
      }

      renderer.onFirstFrameRendered = shown;
      renderer.addListener(() {
        if (renderer.srcObject != null && renderer.value.width > 0) shown();
      });
    }
  }

  Future<void> start() async {
    await _init();
    await stop();
    error = null;
    showing = false;
    Pads.i.playing = true;
    if (native) {
      final url = Server.i.mediaUrl(quality);
      if (url != null) await _native.invokeMethod('start', {'url': url, 'sharpen': sharpen}).catchError((e) {
        error = '$e';
        return null;
      });
      notifyListeners();
      return;
    }
    final pc = await createPeerConnection({'sdpSemantics': 'unified-plan'});
    _pc = pc;
    pc.onTrack = (e) {
      if (e.streams.isNotEmpty) {
        renderer.srcObject = e.streams.first;
        notifyListeners();
      }
    };
    pc.onConnectionState = (s) {
      if (s == RTCPeerConnectionState.RTCPeerConnectionStateFailed) {
        error = 'The video connection failed.';
        notifyListeners();
      }
    };
    await pc.addTransceiver(kind: RTCRtpMediaType.RTCRtpMediaTypeVideo, init: RTCRtpTransceiverInit(direction: TransceiverDirection.RecvOnly));
    await pc.addTransceiver(kind: RTCRtpMediaType.RTCRtpMediaTypeAudio, init: RTCRtpTransceiverInit(direction: TransceiverDirection.RecvOnly));
    final gathered = Completer<void>();
    pc.onIceGatheringState = (s) {
      if (s == RTCIceGatheringState.RTCIceGatheringStateComplete && !gathered.isCompleted) gathered.complete();
    };
    final offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await gathered.future.timeout(const Duration(seconds: 2), onTimeout: () {});
    if (_pc != pc) return;
    final local = await pc.getLocalDescription();
    Server.i.send({'t': 'offer', 'sdp': local?.sdp ?? offer.sdp, 'quality': quality, 'lowDelay': lowDelay});
    _stats?.cancel();
    _stats = Timer.periodic(const Duration(seconds: 2), (_) => _measure());
  }

  Future<void> _measure() async {
    final pc = _pc;
    if (pc == null) return;
    try {
      for (final r in await pc.getStats()) {
        final v = r.values;
        if (r.type == 'candidate-pair' && v['state'] == 'succeeded' && v['nominated'] != false && v['currentRoundTripTime'] is num) {
          delay = ((v['currentRoundTripTime'] as num) * 1000).round();
        }
        if (r.type == 'inbound-rtp' && v['kind'] == 'video' && v['framesPerSecond'] is num) {
          fps = (v['framesPerSecond'] as num).round();
        }
      }
      notifyListeners();
    } catch (_) {}
  }

  Future<void> stop() async {
    Pads.i.playing = false;
    _stats?.cancel();
    _stats = null;
    delay = null;
    fps = null;
    showing = false;
    if (native) {
      await _native.invokeMethod('stop').catchError((_) => null);
      return;
    }
    final pc = _pc;
    _pc = null;
    renderer.srcObject = null;
    if (pc != null) Server.i.send({'t': 'hangup'});
    await pc?.close();
  }

  /// The picture, filling its box (letterboxed at 16:9).
  Widget view() {
    if (!native) {
      return ValueListenableBuilder<RTCVideoValue>(
        valueListenable: renderer,
        builder: (context, v, _) {
          Widget video = RTCVideoView(renderer, objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitContain);
          if (sharpen && v.width > 0 && v.height > 0) video = _sharpened(video, v.width, v.height);
          return Center(child: AspectRatio(aspectRatio: v.aspectRatio > 0 ? v.aspectRatio : 16 / 9, child: video));
        },
      );
    }
    // Hybrid composition: the SurfaceView keeps its own hardware layer, so
    // the picture is not copied through Flutter.
    return PlatformViewLink(
      viewType: 'zeroplay/video',
      surfaceFactory: (context, controller) => AndroidViewSurface(
        controller: controller as AndroidViewController,
        gestureRecognizers: const <Factory<OneSequenceGestureRecognizer>>{},
        hitTestBehavior: PlatformViewHitTestBehavior.transparent,
      ),
      onCreatePlatformView: (params) => PlatformViewsService.initExpensiveAndroidView(
        id: params.id,
        viewType: 'zeroplay/video',
        layoutDirection: TextDirection.ltr,
        creationParamsCodec: const StandardMessageCodec(),
      )
        ..addOnPlatformViewCreatedListener(params.onPlatformViewCreated)
        ..create(),
    );
  }

  /// "Sharpen picture" off Android: WebGL2 in browsers, shaders on Windows and Linux.
  Widget _sharpened(Widget video, double w, double h) {
    if (kIsWeb) return sharpened(renderer, video);
    final easu = _easu, rcas = _rcas;
    if (easu == null || rcas == null) return video;
    final up = easu.fragmentShader()
      ..setFloat(2, w)
      ..setFloat(3, h);
    final sharp = rcas.fragmentShader()..setFloat(2, math.pow(2, -0.2).toDouble());
    return ImageFiltered(
      imageFilter: ui.ImageFilter.compose(outer: ui.ImageFilter.shader(sharp), inner: ui.ImageFilter.shader(up)),
      child: video,
    );
  }

  @override
  void dispose() {
    _events?.cancel();
    if (!native) renderer.dispose();
    super.dispose();
  }
}
