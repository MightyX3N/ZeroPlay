import 'package:web_socket_channel/web_socket_channel.dart';

import 'server.dart';

/// In a browser the page comes from the server itself, so the cookie signs the socket in.
WebSocketChannel openSocket(Uri uri, Map<String, String> headers) =>
    WebSocketChannel.connect(uri);

/// A browser cannot ask the network; the server is the one that served this page.
Future<List<ServerInfo>> findServers({
  Duration wait = const Duration(milliseconds: 1500),
}) async => [ServerInfo(name: 'ZeroPlay', url: Uri.base.origin)];

bool get isWeb => true;
