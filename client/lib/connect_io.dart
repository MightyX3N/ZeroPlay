import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'server.dart';

WebSocketChannel openSocket(Uri uri, Map<String, String> headers) =>
    IOWebSocketChannel.connect(uri, headers: headers);

/// Asks the home network "zeroplay?" on UDP 7377; servers answer with their name and web port.
Future<List<ServerInfo>> findServers({
  Duration wait = const Duration(milliseconds: 1500),
}) async {
  final found = <String, ServerInfo>{};
  RawDatagramSocket? s;
  try {
    s = await RawDatagramSocket.bind(InternetAddress.anyIPv4, 0);
    s.broadcastEnabled = true;
    final ask = utf8.encode('zeroplay?');
    s.send(ask, InternetAddress('255.255.255.255'), 7377);
    final done = Completer<void>();
    s.listen((e) {
      if (e != RawSocketEvent.read) return;
      final d = s!.receive();
      if (d == null) return;
      try {
        final j = jsonDecode(utf8.decode(d.data)) as Map;
        final url = 'http://${d.address.address}:${j['port']}';
        found[url] = ServerInfo(name: '${j['name'] ?? 'ZeroPlay'}', url: url);
      } catch (_) {}
    });
    Timer(wait, () => done.complete());
    await done.future;
  } catch (_) {
    // No network, or broadcasts not allowed: the list stays empty and an address can be typed.
  } finally {
    s?.close();
  }
  return found.values.toList();
}

bool get isWeb => false;
