/// What a browser controller did, for Pads (only browsers have one; see pads_web.dart).
abstract class WebPadSink {
  void webConnected(String id, String name, int? vendor);
  void webGone(String id);
  void webButton(String id, String input, double value);
  void webAxis(String id, String axis, double value);
}

class WebPads {
  WebPads(this.sink);
  final WebPadSink sink;
  void start() {}
}
