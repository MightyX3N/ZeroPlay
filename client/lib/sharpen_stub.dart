import 'package:flutter/widgets.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

/// Only browsers draw the sharpened picture this way (see sharpen_web.dart).
Widget sharpened(RTCVideoRenderer renderer, Widget video) => video;
