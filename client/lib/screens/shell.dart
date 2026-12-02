import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../device.dart';
import '../look.dart';
import '../pad_nav.dart';
import '../server.dart';
import '../widgets.dart';
import 'play.dart';
import 'settings.dart';

enum Tab { console, games, apps, search }

/// The four tabs, LB / RB between them.
class Shell extends StatefulWidget {
  const Shell({super.key});
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  Tab _tab = Tab.console;
  String? _console;
  final _tabNodes = {
    for (final t in Tab.values) t: FocusNode(debugLabel: 'tab ${t.name}'),
  };

  bool _openedGames = false;

  List<Tab> get _tabs => [
    Tab.console,
    Tab.games,
    if (Device.android) Tab.apps,
    Tab.search,
  ];

  Console? get console {
    final all = Server.i.consoles;
    return all.where((c) => c.id == _console).firstOrNull ??
        all.where((c) => c.streaming).firstOrNull ??
        all.where((c) => c.on).firstOrNull ??
        all.firstOrNull;
  }

  @override
  void initState() {
    super.initState();
    // A profile that may not open Xbox Home starts on its games: that is all it can play.
    final me = Server.i.me;
    if (me != null && !me.xboxHome) {
      _tab = Tab.games;
      _openedGames = true;
    }
  }

  void _go(Tab t) {
    if (!_tabs.contains(t)) return;
    // The new tab's own first item (the first game, Connect, the first app) takes the focus:
    // with nothing focused, its autofocus applies.
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => _tab = t);
  }

  void pickConsole(String id) => setState(() => _console = id);

  void _step(int d) {
    final i = _tabs.indexOf(_tab);
    _go(_tabs[(i + d).clamp(0, _tabs.length - 1)]);
  }

  /// Starts a game (or the console's own screen) and opens the stream.
  Future<void> play(Console c, Game? g) async {
    if (g != null && g.locked) {
      toast(context, '${g.name} is locked for your profile.');
      return;
    }
    if (!c.remotePlay) {
      toast(
        context,
        'Remote play is off on ${c.name}. Turn it on in the console’s settings under Devices & connections › Remote features.',
      );
      return;
    }
    Server.i.send({'t': 'start', 'console': c.id, if (g != null) 'game': g.id});
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => PlayScreen(console: c.id, title: g?.name),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Actions(
      actions: {
        TabStepIntent: CallbackAction<TabStepIntent>(
          onInvoke: (i) => _step(i.by),
        ),
      },
      child: CallbackShortcuts(
        bindings: {
          const SingleActivator(
            LogicalKeyboardKey.gameButtonLeft1,
            includeRepeats: false,
          ): () =>
              _step(-1),
          const SingleActivator(
            LogicalKeyboardKey.gameButtonRight1,
            includeRepeats: false,
          ): () =>
              _step(1),
          const SingleActivator(
            LogicalKeyboardKey.pageUp,
            includeRepeats: false,
          ): () =>
              _step(-1),
          const SingleActivator(
            LogicalKeyboardKey.pageDown,
            includeRepeats: false,
          ): () =>
              _step(1),
        },
        child: PopScope(
          // Back on another tab goes to Console first.
          canPop: _tab == Tab.console,
          onPopInvokedWithResult: (popped, _) {
            if (!popped) _go(Tab.console);
          },
          child: Scaffold(
            body: ListenableBuilder(
              listenable: Listenable.merge([Server.i, Device.i]),
              builder: (context, _) {
                if (!_openedGames &&
                    Server.i.me != null &&
                    !Server.i.me!.xboxHome &&
                    _tab == Tab.console) {
                  _openedGames = true;
                  WidgetsBinding.instance.addPostFrameCallback(
                    (_) => _go(Tab.games),
                  );
                }
                return Stack(
                  children: [
                    if (_tab == Tab.console && console != null)
                      Positioned.fill(
                        child: Center(
                          child: OverflowBox(
                            maxWidth: double.infinity,
                            maxHeight: double.infinity,
                            child: Padding(
                              padding: EdgeInsets.only(top: ui(70)),
                              child: Rings(diameter: ui(440)),
                            ),
                          ),
                        ),
                      ),
                    Positioned.fill(
                      // A traversal group, not a scope: the arrows can still go up to the top bar.
                      child: FocusTraversalGroup(
                        key: ValueKey(_tab),
                        child: switch (_tab) {
                          Tab.console => ConsoleTab(shell: this),
                          Tab.games => GamesTab(shell: this),
                          Tab.apps => const AppsTab(),
                          Tab.search => SearchTab(shell: this),
                        },
                      ),
                    ),
                    Positioned(
                      left: ui(56),
                      right: ui(56),
                      top: ui(40),
                      child: _topBar(ui),
                    ),
                    if (Server.i.problem != null)
                      Positioned(
                        left: 0,
                        right: 0,
                        top: ui(110),
                        child: Center(
                          child: Text(
                            Server.i.problem!,
                            style: ui.t(18, c: const Color(0xFFFBBF24)),
                          ),
                        ),
                      ),
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
  }

  Widget _topBar(Ui ui) {
    final icons = {
      Tab.console: (ZIcon.console, 'Console'),
      Tab.games: (ZIcon.games, 'Games'),
      Tab.apps: (ZIcon.apps, 'Apps'),
      Tab.search: (ZIcon.search, 'Search'),
    };
    return FocusTraversalGroup(
      child: Row(
        children: [
          Container(
            padding: EdgeInsets.all(ui(6)),
            decoration: BoxDecoration(
              color: Look.chipLight,
              borderRadius: BorderRadius.circular(999),
            ),
            child: Row(
              children: [
                for (final t in _tabs)
                  Padding(
                    padding: EdgeInsets.only(
                      right: t == _tabs.last ? 0 : ui(6),
                    ),
                    child: Press(
                      focusNode: _tabNodes[t],
                      label: icons[t]!.$2,
                      onTap: () => _go(t),
                      builder: (c, f) => AnimatedContainer(
                        duration: const Duration(milliseconds: 120),
                        width: ui(48),
                        height: ui(48),
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: t == _tab
                              ? const Color(0x3DFFFFFF)
                              : Colors.transparent,
                          border: f
                              ? Border.all(color: Colors.white, width: ui(2))
                              : null,
                        ),
                        child: Ico(
                          icons[t]!.$1,
                          size: ui(t == Tab.apps || t == Tab.search ? 24 : 26),
                          color: t == _tab
                              ? Colors.white
                              : const Color(0xFFCFD6DF),
                          stroke: t == Tab.search ? 2 : 1.8,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          const Spacer(),
          StatusIcons(
            profile: true,
            onQuick: () => Navigator.of(
              context,
            ).push(MaterialPageRoute(builder: (_) => const SettingsScreen())),
          ),
        ],
      ),
    );
  }
}

/// Bottom-left hint and bottom-right buttons, the same on every tab.
class TabFrame extends StatelessWidget {
  const TabFrame({
    super.key,
    required this.child,
    this.buttons = const [],
    this.fade = false,
  });
  final Widget child;
  final List<Widget> buttons;

  /// A fade at the bottom so the hint and buttons stay readable over rows of pictures.
  final bool fade;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Stack(
      children: [
        Positioned.fill(child: child),
        if (fade)
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            height: ui(150),
            child: IgnorePointer(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [Look.ground.withValues(alpha: 0), Look.ground],
                    stops: const [0, 0.7],
                  ),
                ),
              ),
            ),
          ),
        Positioned(
          left: ui(60),
          bottom: ui(52),
          child: const KeyHint(['LB', 'RB'], 'Switch tabs'),
        ),
        Positioned(
          right: ui(56),
          bottom: ui(40),
          child: Row(
            children: [
              for (final b in buttons)
                Padding(
                  padding: EdgeInsets.only(left: ui(18)),
                  child: b,
                ),
            ],
          ),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------- Console

class ConsoleTab extends StatelessWidget {
  const ConsoleTab({super.key, required this.shell});
  final _ShellState shell;

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final all = Server.i.consoles;
    final c = shell.console;
    final me = Server.i.me;
    if (c == null) {
      return TabFrame(
        buttons: [
          Pill(
            'Look again',
            primary: true,
            width: 240,
            autofocus: true,
            onTap: () => Server.i.send({'t': 'refresh'}),
          ),
        ],
        child: Center(
          child: Text(
            'No consoles on this Microsoft account yet.',
            style: ui.t(22, c: Look.soft),
          ),
        ),
      );
    }
    final status = [
      c.kind,
      switch (c.power) {
        'on' => 'On',
        'standby' => 'Asleep',
        _ => 'Off',
      },
      if (c.streaming)
        'streaming'
      else if (c.running != null)
        'running ${c.running}'
      else if (c.on)
        'nobody playing',
    ].join(' · ');
    final canHome = me?.xboxHome != false;
    final buttons = <Widget>[
      if (canHome && c.power != 'off')
        Pill(
          'Xbox Home',
          onTap: () {
            Server.i.send({'t': 'start', 'console': c.id});
            Navigator.of(context).push(
              MaterialPageRoute(
                builder: (_) => PlayScreen(console: c.id, home: true),
              ),
            );
          },
        ),
      if (c.power == 'off' || c.power == 'standby' && !c.remotePlay)
        Pill(
          'Turn on',
          primary: true,
          width: 260,
          autofocus: true,
          onTap: () {
            Server.i.send({'t': 'wake', 'console': c.id});
            toast(context, 'Turning on ${c.name}…');
          },
        )
      else if (canHome)
        Pill(
          'Connect',
          primary: true,
          width: 260,
          autofocus: true,
          onTap: () => shell.play(c, null),
        )
      else
        Pill(
          'Games',
          primary: true,
          width: 260,
          autofocus: true,
          onTap: () => shell._go(Tab.games),
        ),
    ];
    return TabFrame(
      buttons: buttons,
      child: Stack(
        children: [
          Positioned(
            left: ui(60),
            top: ui(150),
            right: ui(60),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Connect to “${c.name}”', style: ui.t(40)),
                SizedBox(height: ui(12)),
                Row(
                  children: [
                    Container(
                      width: ui(10),
                      height: ui(10),
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: c.on ? ui.accent : const Color(0xFF6B7480),
                      ),
                    ),
                    SizedBox(width: ui(10)),
                    Flexible(
                      child: Text(
                        status,
                        style: ui.t(20, c: const Color(0xFFB8C1CC)),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
                if (all.length > 1) ...[
                  SizedBox(height: ui(26)),
                  FocusTraversalGroup(
                    child: Wrap(
                      spacing: ui(12),
                      runSpacing: ui(10),
                      children: [
                        for (final x in all)
                          Press(
                            label: x.name,
                            onTap: () => shell.pickConsole(x.id),
                            builder: (ctx, f) => Container(
                              height: ui(44),
                              padding: EdgeInsets.symmetric(horizontal: ui(20)),
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(999),
                                color: x.id == c.id
                                    ? Colors.white
                                    : (f
                                          ? const Color(0xFF3B4048)
                                          : const Color(0xFF1F2227)),
                                boxShadow: f
                                    ? [
                                        BoxShadow(
                                          color: x.id == c.id
                                              ? ui.ring
                                              : Colors.white,
                                          spreadRadius: ui(3),
                                        ),
                                      ]
                                    : null,
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Container(
                                    width: ui(9),
                                    height: ui(9),
                                    decoration: BoxDecoration(
                                      shape: BoxShape.circle,
                                      color: x.on
                                          ? ui.accent
                                          : const Color(0xFF6B7480),
                                    ),
                                  ),
                                  SizedBox(width: ui(10)),
                                  Text(
                                    x.name,
                                    style: ui.t(
                                      17,
                                      c: x.id == c.id ? Look.ground : Look.soft,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------- Games

class GamesTab extends StatefulWidget {
  const GamesTab({super.key, required this.shell});
  final _ShellState shell;
  @override
  State<GamesTab> createState() => _GamesTabState();
}

class _GamesTabState extends State<GamesTab> {
  String _source = 'xbox';
  Game? _focused;

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final c = widget.shell.console;
    final local = Device.i.apps.where((a) => a.game).toList();
    final sources = [
      ('xbox', 'Xbox'),
      if (Device.android) ('device', 'On this device'),
    ];
    final games = c?.games ?? const <Game>[];
    final recent = games.take(10).toList();
    final rest = games.length > 10 ? games.skip(10).toList() : const <Game>[];
    final tw = ui(280), th = ui(160);
    Widget row(List<Game> list, {bool first = false}) => SizedBox(
      height: th + ui(20),
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        clipBehavior: Clip.none,
        padding: EdgeInsets.symmetric(horizontal: ui(60), vertical: ui(10)),
        itemCount: list.length,
        separatorBuilder: (_, _) => SizedBox(width: ui(22)),
        itemBuilder: (_, i) => GameTile(
          game: list[i],
          width: tw,
          height: th,
          autofocus: first && i == 0,
          onFocus: () => setState(() => _focused = list[i]),
          onTap: () => widget.shell.play(c!, list[i]),
        ),
      ),
    );
    final focused = _focused ?? (recent.isEmpty ? null : recent.first);
    return TabFrame(
      fade: true,
      buttons: [
        if (_source == 'xbox' && focused != null && c != null)
          Pill(
            'Play',
            primary: true,
            width: 220,
            onTap: () => widget.shell.play(c, focused),
          ),
      ],
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(height: ui(136)),
          Padding(
            padding: EdgeInsets.symmetric(horizontal: ui(60)),
            child: FocusTraversalGroup(
              child: Row(
                children: [
                  for (final (id, name) in sources)
                    Padding(
                      padding: EdgeInsets.only(right: ui(34)),
                      child: Press(
                        label: name,
                        onTap: () => setState(() => _source = id),
                        builder: (ctx, f) => Container(
                          padding: EdgeInsets.only(bottom: ui(10)),
                          decoration: BoxDecoration(
                            border: Border(
                              bottom: BorderSide(
                                color: _source == id
                                    ? ui.accent
                                    : (f ? Colors.white54 : Colors.transparent),
                                width: ui(3),
                              ),
                            ),
                          ),
                          child: Text(
                            name,
                            style: ui.t(
                              22,
                              w: FontWeight.w600,
                              c: _source == id || f ? Colors.white : Look.dim,
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
          Expanded(
            child: _source == 'device'
                ? _local(ui, local)
                : c == null
                ? Center(
                    child: Text(
                      'No console yet.',
                      style: ui.t(20, c: Look.soft),
                    ),
                  )
                : games.isEmpty
                ? Center(
                    child: Text(
                      c.gamesError ??
                          (c.power == 'off'
                              ? 'Turn ${c.name} on to see its games.'
                              : 'Reading the games on ${c.name}…'),
                      style: ui.t(20, c: Look.soft),
                      textAlign: TextAlign.center,
                    ),
                  )
                : ListView(
                    padding: EdgeInsets.only(bottom: ui(130)),
                    children: [
                      SizedBox(height: ui(18)),
                      Padding(
                        padding: EdgeInsets.symmetric(horizontal: ui(60)),
                        child: Text(
                          'Recently played',
                          style: ui.t(22, c: Look.soft),
                        ),
                      ),
                      SizedBox(height: ui(8)),
                      FocusTraversalGroup(child: row(recent, first: true)),
                      Padding(
                        padding: EdgeInsets.fromLTRB(ui(60), ui(6), ui(60), 0),
                        child: focused == null
                            ? const SizedBox()
                            : Text.rich(
                                TextSpan(
                                  children: [
                                    TextSpan(
                                      text: focused.name,
                                      style: ui.t(18, w: FontWeight.w600),
                                    ),
                                    TextSpan(
                                      text: ' · starts on ${c.name}',
                                      style: ui.t(
                                        18,
                                        w: FontWeight.w400,
                                        c: Look.muted,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                      ),
                      if (rest.isNotEmpty) ...[
                        SizedBox(height: ui(26)),
                        Padding(
                          padding: EdgeInsets.symmetric(horizontal: ui(60)),
                          child: Text(
                            'All games · ${games.length}',
                            style: ui.t(22, c: Look.soft),
                          ),
                        ),
                        SizedBox(height: ui(8)),
                        FocusTraversalGroup(child: row(rest)),
                      ],
                    ],
                  ),
          ),
        ],
      ),
    );
  }

  Widget _local(Ui ui, List<LocalApp> list) {
    if (list.isEmpty)
      return Center(
        child: Text(
          'No games installed on this device.',
          style: ui.t(20, c: Look.soft),
        ),
      );
    return GridView.count(
      padding: EdgeInsets.fromLTRB(ui(60), ui(30), ui(60), ui(130)),
      crossAxisCount: ((ui.size.width - ui(120)) / ui(300)).floor().clamp(2, 8),
      childAspectRatio: 16 / 9,
      mainAxisSpacing: ui(22),
      crossAxisSpacing: ui(22),
      children: [
        for (final a in list)
          AppTile(app: a, wide: true, autofocus: a == list.first),
      ],
    );
  }
}

/// An app on this device: its TV banner (wide) or icon.
class AppTile extends StatelessWidget {
  const AppTile({
    super.key,
    required this.app,
    this.wide = false,
    this.autofocus = false,
  });
  final LocalApp app;
  final bool wide;
  final bool autofocus;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final pic = wide && app.banner != null ? app.banner : app.icon;
    return Press(
      label: app.name,
      autofocus: autofocus,
      onTap: () => Device.i.open(app),
      onLongPress: () => Device.i.appInfo(app),
      builder: (c, f) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Expanded(
            child: AnimatedScale(
              scale: f ? 1.05 : 1,
              duration: const Duration(milliseconds: 120),
              child: AspectRatio(
                aspectRatio: wide ? 16 / 9 : 1,
                child: Container(
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(
                    color: const Color(0xFF2A3442),
                    borderRadius: BorderRadius.circular(ui(wide ? 14 : 34)),
                    boxShadow: f
                        ? [BoxShadow(color: Colors.white, spreadRadius: ui(4))]
                        : null,
                  ),
                  child: pic == null
                      ? Center(
                          child: Text(
                            app.name.characters.first,
                            style: ui.t(56, w: FontWeight.w700),
                          ),
                        )
                      : Padding(
                          padding: EdgeInsets.all(
                            wide && app.banner != null ? 0 : ui(wide ? 30 : 18),
                          ),
                          child: Image.memory(
                            pic,
                            fit: wide && app.banner != null
                                ? BoxFit.cover
                                : BoxFit.contain,
                          ),
                        ),
                ),
              ),
            ),
          ),
          SizedBox(height: ui(12)),
          Text(
            app.name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: ui.t(18, c: f ? Colors.white : const Color(0xFFB8C1CC)),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------- Apps

class AppsTab extends StatelessWidget {
  const AppsTab({super.key});
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final apps = Device.i.apps.where((a) => !a.game).toList();
    final cols = ((ui.size.width - ui(120) + ui(26)) / ui(176)).floor().clamp(
      3,
      10,
    );
    return TabFrame(
      fade: true,
      buttons: [Pill('Refresh', onTap: Device.i.loadApps)],
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(height: ui(138)),
          Padding(
            padding: EdgeInsets.symmetric(horizontal: ui(60)),
            child: Text(
              'Apps on this device · ${apps.length}',
              style: ui.t(22, c: Look.soft),
            ),
          ),
          Expanded(
            child: GridView.count(
              padding: EdgeInsets.fromLTRB(ui(60), ui(30), ui(60), ui(130)),
              crossAxisCount: cols,
              mainAxisSpacing: ui(34),
              crossAxisSpacing: ui(26),
              childAspectRatio: 150 / 190,
              children: [
                for (final a in apps)
                  AppTile(app: a, autofocus: a == apps.first),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------- Search

class SearchTab extends StatefulWidget {
  const SearchTab({super.key, required this.shell});
  final _ShellState shell;
  @override
  State<SearchTab> createState() => _SearchTabState();
}

class _SearchTabState extends State<SearchTab> {
  final _text = TextEditingController();
  final _field = FocusNode(skipTraversal: true);

  void _type(String s) => setState(
    () => _text.text = s == '⌫'
        ? (_text.text.isEmpty
              ? ''
              : _text.text.substring(0, _text.text.length - 1))
        : _text.text + s,
  );

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final q = _text.text.trim().toLowerCase();
    final c = widget.shell.console;
    final xbox = q.isEmpty
        ? const <Game>[]
        : (c?.games ?? const <Game>[])
              .where((g) => g.name.toLowerCase().contains(q))
              .toList();
    final apps = q.isEmpty
        ? const <LocalApp>[]
        : Device.i.apps.where((a) => a.name.toLowerCase().contains(q)).toList();
    final localGames = apps.where((a) => a.game).toList(),
        localApps = apps.where((a) => !a.game).toList();
    Widget key(String k, {double? width, bool first = false}) => Padding(
      padding: EdgeInsets.all(ui(4)),
      child: Press(
        label: k == '⌫' ? 'Delete' : k,
        autofocus: first,
        onTap: () => _type(k),
        builder: (c, f) => Container(
          height: ui(52),
          width: width ?? ui(52),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: f ? Colors.white : const Color(0x1AFFFFFF),
            borderRadius: BorderRadius.circular(ui(12)),
          ),
          child: Text(
            k,
            style: ui.t(
              k == 'Space' ? 18 : 20,
              c: f ? Look.ground : Colors.white,
            ),
          ),
        ),
      ),
    );
    Widget section(String name, List<Widget> items, String none) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(height: ui(12)),
        Label(name),
        SizedBox(height: ui(14)),
        if (items.isEmpty)
          Text(none, style: ui.t(18, c: Look.dim))
        else
          ...items,
      ],
    );
    return TabFrame(
      buttons: const [],
      child: Stack(
        children: [
          Positioned(
            left: ui(60),
            top: ui(140),
            width: ui(600),
            child: Container(
              height: ui(64),
              padding: EdgeInsets.symmetric(horizontal: ui(24)),
              decoration: BoxDecoration(
                color: const Color(0x1AFFFFFF),
                borderRadius: BorderRadius.circular(999),
                boxShadow: [BoxShadow(color: ui.ring, spreadRadius: ui(3))],
              ),
              child: Row(
                children: [
                  Ico(
                    ZIcon.search,
                    size: ui(24),
                    color: const Color(0xFFCFD6DF),
                    stroke: 2,
                  ),
                  SizedBox(width: ui(14)),
                  Expanded(
                    child: TextField(
                      controller: _text,
                      focusNode: _field,
                      style: ui.t(24),
                      onChanged: (_) => setState(() {}),
                      decoration: InputDecoration(
                        border: InputBorder.none,
                        hintText: 'Games and apps',
                        hintStyle: ui.t(24, c: Look.dim),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          Positioned(
            left: ui(60),
            top: ui(234),
            child: FocusTraversalGroup(
              child: Column(
                children: [
                  for (final r in const ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'])
                    Row(
                      children: [
                        for (final ch in r.split('')) key(ch, first: ch == 'q'),
                      ],
                    ),
                  Row(
                    children: [
                      key('123', width: ui(70)),
                      key(' ', width: ui(300)),
                      key('⌫', width: ui(70)),
                    ],
                  ),
                ],
              ),
            ),
          ),
          Positioned(
            left: ui(730),
            right: ui(56),
            top: ui(130),
            bottom: ui(120),
            child: FocusTraversalGroup(
              child: ListView(
                children: [
                  section(
                    'Xbox',
                    [
                      for (final g in xbox.take(6))
                        Padding(
                          padding: EdgeInsets.only(bottom: ui(14)),
                          child: Row(
                            children: [
                              GameTile(
                                game: g,
                                width: ui(232),
                                height: ui(132),
                                onTap: () => widget.shell.play(c!, g),
                              ),
                              SizedBox(width: ui(16)),
                              Expanded(
                                child: Text(
                                  g.name,
                                  style: ui.t(20, w: FontWeight.w600),
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                    q.isEmpty
                        ? 'Type to search your games'
                        : 'No Xbox games match “$q”',
                  ),
                  if (Device.android) ...[
                    section('On this device', [
                      for (final a in localGames.take(6))
                        SizedBox(
                          height: ui(150),
                          child: AppTile(app: a),
                        ),
                    ], 'No games on this device match “$q”'),
                    section('Apps', [
                      for (final a in localApps.take(6))
                        SizedBox(
                          height: ui(150),
                          child: AppTile(app: a),
                        ),
                    ], 'No apps match “$q”'),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
