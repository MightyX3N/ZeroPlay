import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../look.dart';
import '../pads.dart';
import '../server.dart';
import '../video.dart';
import '../widgets.dart';
import 'pads_setup.dart';

/// The game, full screen. The Xbox / PS / Home button (or Back on a remote)
/// opens the quick settings over it and pauses the game (the Xbox guide).
class PlayScreen extends StatefulWidget {
  const PlayScreen({super.key, required this.console, this.title, this.home = false});
  final String console;
  final String? title;

  /// Opened with "Xbox Home": go to the console's home screen once connected.
  final bool home;
  @override
  State<PlayScreen> createState() => _PlayScreenState();
}

class _PlayScreenState extends State<PlayScreen> {
  bool _panel = false;
  String _page = 'main';
  bool _started = false;
  bool _wasLive = false;
  final _first = FocusNode();

  /// "Hold View + Menu for the menu", for the first seconds of the picture.
  bool _hint = false;
  bool _hinted = false;

  void _shown() {
    if (_hinted || !Video.i.showing) return;
    _hinted = true;
    setState(() => _hint = true);
    Timer(const Duration(seconds: 6), () {
      if (mounted) setState(() => _hint = false);
    });
  }

  /// The menu buttons as printed on the controller in use.
  String get _menuButtons {
    final kind = Pads.i.pads.isEmpty ? 'xbox' : Pads.i.pads.values.first.kind;
    return '${inputName('back', kind).$1} + ${inputName('start', kind).$1}';
  }

  @override
  void initState() {
    super.initState();
    Pads.i.onMenu = _openPanel;
    Server.i.addListener(_changed);
    Video.i.addListener(_shown);
    _changed();
  }

  @override
  void dispose() {
    Server.i.removeListener(_changed);
    Video.i.removeListener(_shown);
    Pads.i.onMenu = null;
    Video.i.stop();
    super.dispose();
  }

  void _changed() {
    final st = Server.i.streamState;
    if (st == 'live' && !_started) {
      _started = true;
      _wasLive = true;
      Video.i.start();
      if (widget.home) {
        // Xbox button twice: the guide, then Home.
        Timer(const Duration(seconds: 2), () => Server.i.send({'t': 'guide'}));
        Timer(const Duration(milliseconds: 2700), () => Server.i.send({'t': 'guide'}));
      }
    }
    if (st == 'idle' && (_wasLive || Server.i.error != null)) {
      final why = Server.i.error;
      if (mounted) {
        Navigator.of(context).maybePop();
        if (why != null) toast(context, why);
      }
    }
    if (mounted) setState(() {});
  }

  /// Another page of the menu. Its own first choice gets the focus: the rows are reused between
  /// pages, and the focused one would otherwise stay focused as whatever row takes its place.
  void _go(String page) {
    setState(() => _page = page);
    WidgetsBinding.instance.addPostFrameCallback((_) => _first.requestFocus());
  }

  void _openPanel() {
    if (_panel) return;
    Pads.i.releaseAll();
    Pads.i.playing = false;
    if (Server.i.me?.xboxHome != false) Server.i.send({'t': 'guide'}); // pauses most games
    setState(() {
      _panel = true;
      _page = 'main';
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => _first.requestFocus());
  }

  void _resume({bool closeGuide = true}) {
    if (closeGuide && Server.i.me?.xboxHome != false) Server.i.send({'t': 'guide'});
    setState(() => _panel = false);
    Pads.i.playing = true;
  }

  void _leave() {
    if (Server.i.me?.xboxHome != false && _panel) Server.i.send({'t': 'guide'});
    Server.i.send({'t': 'stop'});
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final s = Server.i;
    final st = s.streamState;
    final title = s.stream['title'] as String? ?? widget.title ?? s.console(widget.console)?.name ?? 'Xbox';
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (popped, _) {
        if (popped) return;
        if (!_started || st != 'live') {
          _leave();
        } else if (_panel) {
          if (_page != 'main') {
            _go('main');
          } else {
            _resume();
          }
        } else {
          _openPanel();
        }
      },
      // The game screen itself holds focus while the video plays, so keys reach the app's
      // shortcuts (Escape opens the menu) even with nothing on the screen to select.
      child: Focus(
        autofocus: true,
        child: Scaffold(
        backgroundColor: Colors.black,
        body: ListenableBuilder(
          listenable: Video.i,
          builder: (context, _) => Stack(children: [
            if (_started) Positioned.fill(child: Center(child: AspectRatio(aspectRatio: 16 / 9, child: Video.i.view()))),
            if (!Video.i.showing) Positioned.fill(child: _waiting(ui, st, title)),
            if (_hint && !_panel)
              Positioned(
                left: 0,
                right: 0,
                top: ui(28),
                child: Center(
                  child: Container(
                    padding: EdgeInsets.symmetric(horizontal: ui(22), vertical: ui(12)),
                    decoration: BoxDecoration(color: const Color(0xCC07090D), borderRadius: BorderRadius.circular(999)),
                    child: Text('Hold $_menuButtons for the menu', style: ui.t(18)),
                  ),
                ),
              ),
            if (_panel) ...[
              Positioned(
                left: ui(32),
                top: ui(28),
                child: Container(
                  padding: EdgeInsets.symmetric(horizontal: ui(18), vertical: ui(10)),
                  decoration: BoxDecoration(color: const Color(0xB307090D), borderRadius: BorderRadius.circular(999)),
                  child: Row(children: [
                    Container(width: ui(9), height: ui(9), decoration: BoxDecoration(shape: BoxShape.circle, color: ui.accent)),
                    SizedBox(width: ui(10)),
                    Text([title, if (Video.i.delay != null) '${Video.i.delay} ms', if (Video.i.fps != null) '${Video.i.fps} fps'].join(' · '), style: ui.t(16)),
                  ]),
                ),
              ),
              Positioned(right: 0, top: 0, bottom: 0, width: ui(470), child: _panelView(ui)),
            ],
          ]),
        ),
      ),
      ),
    );
  }

  Widget _waiting(Ui ui, String st, String title) {
    final g = Server.i.console(widget.console)?.games.where((x) => x.name == widget.title).firstOrNull;
    final step = st == 'starting' ? '${Server.i.stream['step'] ?? 'Starting'}…' : (st == 'live' ? 'Connecting the picture…' : 'Starting…');
    return Stack(fit: StackFit.expand, children: [
      if (g?.hero != null) Opacity(opacity: 0.35, child: CachedNetworkImage(imageUrl: g!.hero!, fit: BoxFit.cover)),
      Container(color: const Color(0x8007090D)),
      Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(title, style: ui.t(34)),
          SizedBox(height: ui(14)),
          Text(Video.i.error ?? step, style: ui.t(20, c: Look.soft)),
          SizedBox(height: ui(30)),
          Pill('Cancel', width: 200, autofocus: true, onTap: _leave),
        ]),
      ),
    ]);
  }

  Widget _panelView(Ui ui) {
    final me = Server.i.me;
    final home = me?.xboxHome != false;
    Widget header(String title, {bool back = false}) => Padding(
      padding: EdgeInsets.only(bottom: ui(14)),
      child: Row(children: [
        if (back)
          Padding(
            padding: EdgeInsets.only(right: ui(10)),
            child: Press(label: 'Back', onTap: () => _go('main'), builder: (c, f) => Container(
              padding: EdgeInsets.all(ui(6)),
              decoration: BoxDecoration(shape: BoxShape.circle, color: f ? const Color(0x33FFFFFF) : Colors.transparent),
              child: Ico(ZIcon.back, size: ui(24)),
            )),
          ),
        Expanded(child: Text(title, style: ui.t(26))),
        const StatusIcons(size: 20),
      ]),
    );
    final quality = Video.i.quality;
    final qName = {'high': '1080p High quality', 'standard': '1080p Standard', 'low': '720p'}[quality] ?? quality;
    final pads = Pads.i.pads.values.toList();
    final List<Widget> rows = switch (_page) {
      'quality' => [
        header('Stream quality', back: true),
        for (final (id, name, sub) in const [('high', '1080p High quality', 'Sharpest picture, uses more data'), ('standard', '1080p Standard', 'Steadier on a weaker connection'), ('low', '720p', 'For slow Wi-Fi or mobile data')])
          Row2(title: name, sub: sub, selected: quality == id, focusNode: id == quality ? _first : null, onTap: () => Video.i.setQuality(id).then((_) => _go('quality'))),
        SizedBox(height: ui(10)),
        Row2(title: 'Sharpen picture', sub: 'AMD FidelityFX Super Resolution 1', value: Video.i.sharpen ? 'On' : 'Off', onTap: () => Video.i.setSharpen(!Video.i.sharpen)),
        SizedBox(height: ui(12)),
        Text('This device’s quality. It applies right away; the console quality is in Settings.', style: ui.t(15.5, c: Look.muted)),
      ],
      'pads' => [
        header('Controllers', back: true),
        for (final p in pads)
          Row2(title: p.name, sub: 'Player ${_slot(p) ?? '–'} · setup “${Pads.i.setupNameFor(p.kind, titleId: (Server.i.stream['titleId'] as num?)?.toInt())}”', focusNode: p == pads.first ? _first : null, onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => PadSetupScreen(pad: p)))),
        if (pads.isEmpty) Text('No controller connected.', style: ui.t(18, c: Look.muted)),
      ],
      _ => [
        header('Quick settings'),
        Row2(title: 'Back to game', icon: ZIcon.play, focusNode: _first, onTap: _resume),
        Row2(title: 'Stream quality', sub: '$qName${Video.i.sharpen ? ' · sharpened' : ''}', icon: ZIcon.monitor, onTap: () => _go('quality')),
        Row2(title: 'Controllers', sub: pads.isEmpty ? 'None connected' : '${pads.first.name} · Player ${_slot(pads.first) ?? 1}', icon: ZIcon.games, onTap: () => _go('pads')),
        if (home) Row2(title: 'Xbox Home', sub: 'Open the console’s own home screen', icon: ZIcon.home, onTap: () {
          Server.i.send({'t': 'guide'});
          _resume(closeGuide: false);
        }),
        if (home) Row2(title: 'Xbox guide', sub: 'Friends, achievements, parties', icon: ZIcon.guide, onTap: () => _resume(closeGuide: false)),
        Row2(title: 'Disconnect', sub: 'Leave the game running on the Xbox', icon: ZIcon.leave, onTap: _leave),
      ],
    };
    return Container(
      padding: EdgeInsets.fromLTRB(ui(26), ui(30), ui(26), ui(30)),
      color: const Color(0xEB0A0C11),
      child: FocusTraversalGroup(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Expanded(child: ListView(children: [for (final r in rows) Padding(padding: EdgeInsets.only(bottom: ui(6)), child: r)])),
          KeyHint(const ['B'], 'Back to game', size: 16),
        ]),
      ),
    );
  }

  int? _slot(Pad p) {
    for (final pl in Server.i.players) {
      if (pl['mine'] == true && pl['local'] == p.local) return ((pl['slot'] as num?)?.toInt() ?? 0) + 1;
    }
    return null;
  }
}
