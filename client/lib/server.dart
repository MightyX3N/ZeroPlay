import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'connect.dart';
import 'update.dart';

/// One ZeroPlay server (the Docker one at home, or another added by address).
class ServerInfo {
  const ServerInfo({required this.name, required this.url});
  final String name;

  /// `http://192.168.1.20:8080` (no slash at the end).
  final String url;

  Map<String, Object?> toJson() => {'name': name, 'url': url};
  static ServerInfo fromJson(Map j) =>
      ServerInfo(name: '${j['name'] ?? 'ZeroPlay'}', url: '${j['url']}');
}

String? _str(Object? v) => v is String && v.isNotEmpty ? v : null;

/// A picture's address: the server's own pictures come as a path on it.
String? _url(Object? v) {
  final s = _str(v);
  if (s == null || !s.startsWith('/')) return s;
  return '${Server.i.current?.url ?? ''}$s';
}

/// A game installed on a console.
class Game {
  Game(this.j, this.console);
  final Map j;
  final Console console;
  String get id => '${j['id']}';
  int get titleId => (j['titleId'] as num?)?.toInt() ?? 0;
  String get name => '${j['name'] ?? ''}';
  String? get tile => _url(j['tile']) ?? _url(j['hero']) ?? _url(j['cover']);
  String? get cover => _url(j['cover']) ?? _url(j['tile']);
  String? get hero => _url(j['hero']) ?? _url(j['tile']);
  String? get lastPlayed => _str(j['lastPlayed']);
  bool get locked => j['locked'] == true;
}

class Console {
  Console(this.j);
  final Map j;
  String get id => '${j['id']}';
  String get name => '${j['name'] ?? 'Xbox'}';
  String get kind => '${j['kind'] ?? 'Xbox'}';

  /// on, standby or off.
  String get power => '${j['power'] ?? 'off'}';
  bool get on => power == 'on';
  bool get remotePlay => j['remotePlay'] == true;
  bool get streaming => j['streaming'] == true;
  String? get running => _str(j['running']);
  String? get gamesError => _str(j['gamesError']);
  late final List<Game> games = [
    for (final g in (j['games'] as List? ?? const [])) Game(g as Map, this),
  ];
}

class Profile {
  Profile(this.j);
  final Map j;
  String get id => '${j['id']}';
  String get name => '${j['name'] ?? ''}';
  String get color => '${j['color'] ?? '#34d399'}';
  bool get pin => j['pin'] == true || j['hasPin'] == true;
  bool get admin => j['admin'] == true;
  bool get xboxHome => j['xboxHome'] != false;
  List<String> get blocked => [for (final b in (j['blocked'] as List? ?? const [])) '$b'];
}

/// The connection to the server: profiles, sign-in, and the live state.
class Server extends ChangeNotifier {
  Server._(this._p);
  static Server? _i;
  static Server get i => _i!;
  final SharedPreferences _p;

  static Future<Server> start() async {
    final s = Server._(await SharedPreferences.getInstance());
    _i = s;
    final cached = s._p.getString('state.${s.current?.url}');
    if (cached != null) {
      try {
        s.state = jsonDecode(cached) as Map;
      } catch (_) {}
    }
    return s;
  }

  // ---------------------------------------------------------------- servers

  List<ServerInfo> get saved => [
    for (final j in (jsonDecode(_p.getString('servers') ?? '[]') as List))
      ServerInfo.fromJson(j as Map),
  ];

  ServerInfo? get current {
    if (isWeb) return ServerInfo(name: 'ZeroPlay', url: Uri.base.origin);
    final u = _p.getString('server.current');
    return saved.where((s) => s.url == u).firstOrNull;
  }

  Future<void> choose(ServerInfo s) async {
    final list = saved.where((x) => x.url != s.url).toList()..insert(0, s);
    await _p.setString('servers', jsonEncode([for (final x in list) x.toJson()]));
    await _p.setString('server.current', s.url);
    disconnect();
    hello = null;
    state = const {};
    notifyListeners();
  }

  Future<void> forget(ServerInfo s) async {
    final list = saved.where((x) => x.url != s.url).toList();
    await _p.setString('servers', jsonEncode([for (final x in list) x.toJson()]));
    await _p.remove('token.${s.url}');
    if (_p.getString('server.current') == s.url) await _p.remove('server.current');
    disconnect();
    notifyListeners();
  }

  /// Turns what someone typed ("192.168.1.20", "nas.local:8080", "https://zp.example.com")
  /// into a server, after checking it answers.
  static Future<ServerInfo> probe(String typed) async {
    var t = typed.trim();
    if (t.isEmpty) throw 'Type the server’s address.';
    if (!t.contains('://')) t = 'http://$t';
    var uri = Uri.parse(t);
    if (!uri.hasPort && uri.scheme == 'http') uri = uri.replace(port: 8080);
    final url = uri.replace(path: '').toString().replaceAll(RegExp(r'/+$'), '');
    try {
      final r = await http.get(Uri.parse('$url/api/hello')).timeout(const Duration(seconds: 6));
      final j = jsonDecode(r.body) as Map;
      if (j['name'] == null) throw 'x';
      return ServerInfo(name: '${j['name']}', url: url);
    } catch (_) {
      throw 'No ZeroPlay server answers at $url.';
    }
  }

  // ---------------------------------------------------------------- profiles and sign-in

  /// The colour picked in setup, before there is a profile.
  String pickedColor = '#34d399';
  void pickColor(String c) {
    pickedColor = c;
    notifyListeners();
  }

  /// What /api/hello said: whether setup is needed, and the profiles to pick from.
  Map? hello;
  bool get needsSetup => hello?['setup'] == true;
  List<Profile> get profilesToPick => [
    for (final p in (hello?['profiles'] as List? ?? const [])) Profile(p as Map),
  ];

  String? get token => current == null ? null : _p.getString('token.${current!.url}');

  Future<void> loadHello() async {
    final s = current;
    if (s == null) return;
    final r = await http.get(Uri.parse('${s.url}/api/hello')).timeout(const Duration(seconds: 8));
    hello = jsonDecode(r.body) as Map;
    Updates.i.fromServer(s.url, hello!);
    notifyListeners();
  }

  Future<void> _signedIn(http.Response r) async {
    final j = jsonDecode(r.body) as Map;
    if (j['token'] == null) throw '${j['error'] ?? 'That did not work.'}';
    await _p.setString('token.${current!.url}', '${j['token']}');
    connect();
  }

  Future<void> setup(String name, String color, String? pin) async {
    final r = await http.post(
      Uri.parse('${current!.url}/api/setup'),
      headers: {'content-type': 'application/json'},
      body: jsonEncode({'name': name, 'color': color, 'pin': pin}),
    );
    await _signedIn(r);
  }

  Future<void> login(String id, String? pin) async {
    final r = await http.post(
      Uri.parse('${current!.url}/api/login'),
      headers: {'content-type': 'application/json'},
      body: jsonEncode({'id': id, 'pin': pin}),
    );
    await _signedIn(r);
  }

  /// Back to "Who's playing?".
  Future<void> switchProfile() async {
    final t = token;
    disconnect();
    if (t != null) {
      try {
        await http.post(Uri.parse('${current!.url}/api/logout'), headers: {'authorization': 'Bearer $t'});
      } catch (_) {}
    }
    await _p.remove('token.${current!.url}');
    state = const {};
    await loadHello().catchError((_) {});
    notifyListeners();
  }

  // ---------------------------------------------------------------- live state

  /// The last state the server sent (kept on this device so screens show at once).
  Map state = const {};
  bool connected = false;
  String? problem;
  WebSocketChannel? _ws;
  Timer? _retry;
  final _events = StreamController<Map>.broadcast();

  /// Messages for this device only: answer, rumble, notice, error, devices.
  Stream<Map> get events => _events.stream;

  Profile? get me => state['me'] is Map ? Profile(state['me'] as Map) : null;
  Map get myPads => (state['me']?['pads'] as Map?) ?? const {};
  bool get xboxSignedIn => state['account']?['signedIn'] == true;
  Map? get xboxLogin => state['account']?['login'] as Map?;
  String? get xboxError => _str(state['account']?['error']);
  List<Console> get consoles => [for (final c in (state['consoles'] as List? ?? const [])) Console(c as Map)];
  Map get stream => (state['stream'] as Map?) ?? const {'state': 'idle'};
  String get streamState => '${stream['state'] ?? 'idle'}';
  String? get error => _str(state['error']);
  Map get settings => (state['settings'] as Map?) ?? const {};
  List<Profile> get profiles => [for (final p in (state['profiles'] as List? ?? const [])) Profile(p as Map)];
  List<Map> get players => [for (final p in (state['players'] as List? ?? const [])) p as Map];

  Console? console(String? id) => consoles.where((c) => c.id == id).firstOrNull;

  void connect() {
    final s = current, t = token;
    if (s == null || t == null) return;
    _retry?.cancel();
    _ws?.sink.close();
    final uri = Uri.parse(s.url.replaceFirst('http', 'ws')).replace(path: '/ws', queryParameters: {'token': t});
    final ws = openSocket(uri, const {});
    _ws = ws;
    ws.stream.listen(
      (data) {
        final m = jsonDecode('$data') as Map;
        if (m['t'] == 'state') {
          state = m;
          connected = true;
          problem = null;
          _p.setString('state.${s.url}', '$data');
          notifyListeners();
        } else if (m['t'] == 'signedOut') {
          switchProfile();
        } else {
          _events.add(m);
        }
      },
      onError: (_) {},
      onDone: () {
        if (_ws != ws) return;
        connected = false;
        problem = 'Lost the connection to the server. Trying again…';
        notifyListeners();
        _retry = Timer(const Duration(seconds: 2), connect);
      },
    );
  }

  void disconnect() {
    _retry?.cancel();
    final ws = _ws;
    _ws = null;
    ws?.sink.close();
    connected = false;
  }

  void send(Map m) {
    try {
      _ws?.sink.add(jsonEncode(m));
    } catch (_) {}
  }

  /// The media socket for the Android player, at this device's own quality.
  String? mediaUrl(String quality) {
    final s = current, t = token;
    if (s == null || t == null) return null;
    return Uri.parse(s.url.replaceFirst('http', 'ws')).replace(path: '/media', queryParameters: {'token': t, 'quality': quality}).toString();
  }
}
