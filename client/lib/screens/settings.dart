import 'dart:async';

import 'package:url_launcher/url_launcher.dart';
import 'package:flutter/material.dart';

import '../connect.dart';
import '../device.dart';
import '../look.dart';
import '../server.dart';
import '../update.dart';
import '../version.dart';
import '../video.dart';
import '../widgets.dart';
import 'first.dart';
import 'pads_setup.dart';

/// Settings: categories on the left, the chosen one on the right.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key, this.start = 'Profile'});
  final String start;
  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  late String _cat = widget.start;
  Map? _devices;
  StreamSubscription? _sub;

  List<String> get _cats {
    final admin = Server.i.me?.admin == true;
    return [
      'Profile',
      'Colour',
      'Consoles',
      'Controllers',
      'Stream',
      if (admin) 'Picture source',
      if (admin) 'Profiles',
      if (!isWeb) 'Server',
      if (Device.android) 'Home screen',
      'About',
    ];
  }

  @override
  void initState() {
    super.initState();
    _sub = Server.i.events.listen((m) {
      if (m['t'] == 'devices') setState(() => _devices = m);
      if (m['t'] == 'error' && mounted) toast(context, '${m['text']}');
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Scaffold(
      body: ListenableBuilder(
        listenable: Listenable.merge([Server.i, Video.i, Updates.i, Device.i]),
        builder: (context, _) => Stack(children: [
          Positioned(left: ui(60), top: ui(44), child: Text('Settings', style: ui.t(34))),
          Positioned(right: ui(56), top: ui(48), child: const StatusIcons()),
          Positioned(
            left: ui(48),
            top: ui(120),
            bottom: ui(100),
            width: ui(300),
            child: FocusTraversalGroup(
              child: ListView(children: [
                for (final c in _cats)
                  Padding(
                    padding: EdgeInsets.only(bottom: ui(2)),
                    child: Press(
                      label: c,
                      autofocus: c == _cat,
                      onTap: () => setState(() => _cat = c),
                      builder: (ctx, f) => Container(
                        padding: EdgeInsets.symmetric(horizontal: ui(18), vertical: ui(13)),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(ui(12)),
                          color: c == _cat ? Colors.white : (f ? Look.focus : Colors.transparent),
                          border: f && c != _cat ? Border.all(color: Colors.white, width: ui(2)) : null,
                          boxShadow: f && c == _cat ? [BoxShadow(color: ui.ring, spreadRadius: ui(3))] : null,
                        ),
                        child: Text(c, style: ui.t(20, w: c == _cat ? FontWeight.w600 : FontWeight.w500, c: c == _cat ? Look.ground : const Color(0xFFCFD6DF))),
                      ),
                    ),
                  ),
              ]),
            ),
          ),
          Positioned(
            left: ui(420),
            right: ui(60),
            top: ui(126),
            bottom: ui(100),
            child: FocusTraversalGroup(child: ListView(children: _page(ui))),
          ),
          Positioned(left: ui(60), bottom: ui(40), child: const KeyHint(['B'], 'Back', size: 18)),
        ]),
      ),
    );
  }

  Widget _gap(Ui ui, [double h = 10]) => SizedBox(height: ui(h));

  List<Widget> _page(Ui ui) {
    final s = Server.i;
    final me = s.me!;
    final admin = me.admin;
    final st = s.settings;
    switch (_cat) {
      case 'Profile':
        return [
          const Label('Your profile'),
          _gap(ui, 14),
          Row(children: [Avatar(me.name, me.color, size: ui(72)), SizedBox(width: ui(20)), Text(me.name, style: ui.t(28)), if (admin) Text('  ·  Admin', style: ui.t(20, c: Look.muted))]),
          _gap(ui, 18),
          Row2(title: 'Name', value: me.name, onTap: () async {
            final name = await askText(context, 'Your name', me.name);
            if (name != null) s.send({'t': 'me', 'name': name});
          }),
          Row2(title: me.pin ? 'Change PIN' : 'Add a PIN', sub: me.pin ? 'Asked when you pick your profile' : 'Anyone at home can play as you without one', onTap: () async {
            final pin = await askPin(context, 'New PIN (4 to 8 digits)');
            if (pin != null && pin.isNotEmpty) s.send({'t': 'me', 'pin': pin});
          }),
          if (me.pin) Row2(title: 'Remove PIN', onTap: () => s.send({'t': 'me', 'pin': ''})),
          Row2(title: 'Switch profile', sub: 'Back to “Who’s playing?”', onTap: () {
            Navigator.of(context).popUntil((r) => r.isFirst);
            s.switchProfile();
          }),
        ];
      case 'Colour':
        return [
          const Label('Your colour'),
          _gap(ui, 30),
          ColorPicker(value: me.color, autofocus: false, onPick: (c) => s.send({'t': 'me', 'color': c})),
          _gap(ui, 26),
          Center(child: Text('${Look.colorName(me.color)} · used for your profile picture and highlights', style: ui.t(18, c: Look.muted))),
        ];
      case 'Consoles':
        return [
          const Label('Consoles on the Microsoft account'),
          _gap(ui),
          for (final c in s.consoles) ...[
            Row2(
              title: c.name,
              sub: '${c.kind} · ${switch (c.power) { 'on' => 'On', 'standby' => 'Asleep', _ => 'Off' }}${c.remotePlay ? '' : ' · remote play is off on the console'}',
              icon: ZIcon.console,
              value: c.on ? 'Turn off' : 'Turn on',
              onTap: () {
                s.send({'t': c.on ? 'off' : 'wake', 'console': c.id});
                toast(context, c.on ? 'Turning ${c.name} off…' : 'Turning ${c.name} on…');
              },
            ),
          ],
          Row2(title: 'Look again', sub: 'Read the consoles and their games again', icon: ZIcon.refresh, onTap: () {
            s.send({'t': 'refresh', if (s.consoles.isNotEmpty) 'console': s.consoles.first.id});
            toast(context, 'Looking…');
          }),
          if (admin) ...[
            _gap(ui, 18),
            const Label('Microsoft account'),
            _gap(ui),
            Row2(title: 'Sign out of Xbox', sub: 'Everyone on this server stops playing through it', onTap: () => s.send({'t': 'signOut'})),
          ],
        ];
      case 'Controllers':
        return [const PadsList()];
      case 'Stream':
        final q = '${st['quality'] ?? 'high'}';
        return [
          const Label('Console quality'),
          _gap(ui),
          for (final (id, name, sub) in const [('high', '1080p High quality', 'Sharpest picture, uses more data'), ('standard', '1080p Standard', 'Steadier on a weaker connection'), ('low', '720p', 'For slow Wi-Fi or mobile data')])
            Row2(title: name, sub: sub, selected: q == id, big: true, onTap: admin ? () => s.send({'t': 'settings', 'quality': id}) : null),
          _gap(ui),
          Text(admin ? 'From the Xbox to the server, for everyone. A change takes effect the next time you connect.' : 'From the Xbox to the server. Only an admin can change it.', style: ui.t(17, c: Look.muted, h: 1.45)),
          _gap(ui, 22),
          const Label('Device quality'),
          _gap(ui),
          for (final (id, name, sub) in const [('high', '1080p High quality', 'Sharpest picture, uses more data'), ('standard', '1080p Standard', 'Steadier on a weaker connection'), ('low', '720p', 'For slow Wi-Fi or mobile data')])
            Row2(title: name, sub: sub, selected: Video.i.quality == id, big: true, onTap: () => Video.i.setQuality(id).then((_) => setState(() {}))),
          _gap(ui),
          Text('From the server to this device, saved on this device. A change applies right away. It can’t be higher than the console quality.', style: ui.t(17, c: Look.muted, h: 1.45)),
          _gap(ui, 22),
          const Label('Frame rate'),
          _gap(ui),
          Wrap(spacing: ui(12), children: [
            for (final f in const [60, 30]) Chip2('$f fps', on: (st['fps'] ?? 60) == f, onTap: admin ? () => s.send({'t': 'settings', 'fps': f}) : null),
          ]),
          _gap(ui, 6),
          Text('Used with a capture card. The Xbox’s own stream is always 60.', style: ui.t(16, c: Look.muted)),
          _gap(ui, 22),
          const Label('On this device'),
          _gap(ui),
          Row2(title: 'Sharpen picture', sub: 'AMD FidelityFX Super Resolution 1', value: Video.i.sharpen ? 'On' : 'Off', onTap: () => Video.i.setSharpen(!Video.i.sharpen)),
        ];
      case 'Picture source':
        final source = '${st['source'] ?? 'xbox'}';
        final cards = (_devices?['cards'] as List?) ?? const [];
        final sound = (_devices?['sound'] as List?) ?? const [];
        if (_devices == null) s.send({'t': 'devices'});
        return [
          const Label('Picture from'),
          _gap(ui),
          Row2(title: 'Xbox remote play', sub: 'The console’s own stream', selected: source == 'xbox', onTap: () => s.send({'t': 'settings', 'source': 'xbox'})),
          for (final c in cards)
            Row2(
              title: 'Capture card: ${c['name']}',
              sub: '${c['path']} · ${(c['modes'] as List).take(3).join(', ')}',
              selected: source == 'capture' && st['captureDevice'] == c['path'],
              onTap: () => s.send({'t': 'settings', 'source': 'capture', 'captureDevice': c['path']}),
            ),
          if (_devices != null && cards.isEmpty) Padding(padding: EdgeInsets.all(ui(18)), child: Text('No capture card found on the server.', style: ui.t(18, c: Look.muted))),
          if (st['captureNote'] != null) Padding(padding: EdgeInsets.all(ui(18)), child: Text('${st['captureNote']}', style: ui.t(17, c: Look.soft))),
          if (source == 'capture') ...[
            _gap(ui, 18),
            const Label('Sound from'),
            _gap(ui),
            Row2(title: 'The capture card', selected: st['captureAudio'] == null, onTap: () => s.send({'t': 'settings', 'captureAudio': null})),
            for (final a in sound)
              Row2(title: 'Sound card: ${a['name']}', sub: '${a['id']}', selected: st['captureAudio'] == a['id'], onTap: () => s.send({'t': 'settings', 'captureAudio': a['id']})),
          ],
          _gap(ui),
          Text('The controller still goes through Xbox remote play: the console has to be on and remote play switched on.', style: ui.t(16, c: Look.muted, h: 1.4)),
        ];
      case 'Profiles':
        return [
          const Label('Profiles on this server'),
          _gap(ui),
          for (final p in s.profiles)
            Row2(
              title: p.name,
              sub: [if (p.admin) 'Admin', p.xboxHome ? 'Can use Xbox Home' : 'Games only', if (p.pin) 'PIN', if (p.blocked.isNotEmpty) '${p.blocked.length} locked'].join(' · '),
              onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ProfileEditScreen(id: p.id))),
            ),
          Row2(title: 'Add profile', icon: ZIcon.plus, onTap: () async {
            final name = await askText(context, 'Name of the new profile', '');
            if (name != null && name.trim().isNotEmpty) {
              final used = s.profiles.map((p) => p.color).toSet();
              final color = Look.colors.map((c) => c.$2).firstWhere((c) => !used.contains(c), orElse: () => '#60a5fa');
              s.send({'t': 'addProfile', 'name': name, 'color': color});
            }
          }),
        ];
      case 'Server':
        return [
          const Label('This server'),
          _gap(ui),
          Row2(title: s.current?.name ?? 'ZeroPlay', sub: s.current?.url),
          _gap(ui, 18),
          const Label('Other servers'),
          _gap(ui),
          for (final o in s.saved.where((x) => x.url != s.current?.url))
            Row2(title: o.name, sub: o.url, onTap: () {
              Navigator.of(context).popUntil((r) => r.isFirst);
              s.choose(o);
              s.loadHello().catchError((_) {});
            }),
          Row2(title: 'Find or add a server', icon: ZIcon.plus, onTap: () {
            Navigator.of(context).popUntil((r) => r.isFirst);
            s.forget(s.current!);
          }),
        ];
      case 'Home screen':
        return [
          const Label('Home screen'),
          _gap(ui),
          FutureBuilder<bool>(
            future: Device.i.isHome(),
            builder: (c, snap) => Row2(
              title: 'Use ZeroPlay as the home screen',
              sub: snap.data == true ? 'ZeroPlay is the home screen now' : 'Android asks which app to use; you can change it back the same way',
              value: snap.data == true ? 'On' : 'Off',
              onTap: Device.i.chooseHome,
            ),
          ),
          _gap(ui),
          Text('As the home screen, ZeroPlay opens when the device starts and when Home is pressed. Your apps are in the Apps tab.', style: ui.t(16, c: Look.muted, h: 1.4)),
        ];
      default:
        final u = Updates.i;
        return [
          const Label('About'),
          _gap(ui),
          Row2(title: 'ZeroPlay', value: appVersion),
          Row2(title: 'Server', value: '${s.hello?['version'] ?? ''}'),
          if (u.newer != null)
            Row2(
              title: 'ZeroPlay ${u.newer} is on the server',
              sub: u.downloading ? 'Downloading · ${u.progressText}' : (u.message ?? (u.canInstall ? 'Install it now' : 'Get it from the server’s download page')),
              onTap: u.canInstall ? u.install : (u.page != null ? () => launchUrl(Uri.parse(u.page!), mode: LaunchMode.externalApplication) : null),
            ),
          _gap(ui),
          Text('Sharpen picture uses AMD FidelityFX Super Resolution 1 (MIT). The Xbox protocol is based on Greenlight and xbox-xcloud-player by UnknownSKL (MIT).', style: ui.t(15, c: Look.muted, h: 1.4)),
        ];
    }
  }
}

/// Typing a line of text (with the device's own keyboard).
Future<String?> askText(BuildContext context, String title, String value) {
  final c = TextEditingController(text: value);
  return showSheet<String>(
    context: context,
    barrierColor: const Color(0xE607090D),
    pageBuilder: (ctx, a, b) {
      final ui = Ui.of(ctx);
      return Material(
        // Lets clicks beside the pop-up reach the background, which closes it.
        type: MaterialType.transparency,
        child: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(title, style: ui.t(30)),
            SizedBox(height: ui(22)),
            SizedBox(
              width: ui(560),
              child: TextField(
                controller: c,
                autofocus: true,
                textAlign: TextAlign.center,
                style: ui.t(26),
                onSubmitted: (v) => Navigator.pop(ctx, v),
                decoration: InputDecoration(
                  filled: true,
                  fillColor: Look.chipLight,
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide.none),
                  focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: Colors.white, width: ui(2))),
                ),
              ),
            ),
            SizedBox(height: ui(24)),
            Row(mainAxisSize: MainAxisSize.min, children: [
              Pill('Cancel', width: 180, onTap: () => Navigator.pop(ctx)),
              SizedBox(width: ui(16)),
              Pill('Save', primary: true, width: 180, onTap: () => Navigator.pop(ctx, c.text)),
            ]),
          ]),
        ),
      );
    },
  );
}

/// An admin changing a profile: permissions and locked games.
class ProfileEditScreen extends StatelessWidget {
  const ProfileEditScreen({super.key, required this.id});
  final String id;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Scaffold(
      body: ListenableBuilder(
        listenable: Server.i,
        builder: (context, _) {
          final s = Server.i;
          final p = s.profiles.where((x) => x.id == id).firstOrNull;
          if (p == null) return const SizedBox();
          void change(Map c) => s.send({'t': 'profile', 'id': id, 'changes': c});
          final games = {for (final c in s.consoles) for (final g in c.games) g.id: g}.values.toList();
          return Stack(children: [
            Positioned(left: ui(60), top: ui(44), child: Row(children: [Avatar(p.name, p.color, size: ui(52)), SizedBox(width: ui(18)), Text(p.name, style: ui.t(34))])),
            Positioned(right: ui(56), top: ui(48), child: const StatusIcons()),
            Positioned(
              left: ui(60),
              right: ui(60),
              top: ui(130),
              bottom: ui(100),
              child: FocusTraversalGroup(
                child: ListView(children: [
                  Row2(title: 'Admin', sub: 'Can change settings and profiles', value: p.admin ? 'Yes' : 'No', autofocus: true, onTap: () => change({'admin': !p.admin})),
                  Row2(title: 'Xbox Home', sub: 'Can open the console’s own home screen, not only start games', value: p.xboxHome ? 'Yes' : 'No', onTap: () => change({'xboxHome': !p.xboxHome})),
                  if (p.pin) Row2(title: 'Remove PIN', onTap: () => change({'pin': ''})),
                  if (p.id != s.me?.id) Row2(title: 'Remove profile', onTap: () {
                    s.send({'t': 'removeProfile', 'id': id});
                    Navigator.pop(context);
                  }),
                  SizedBox(height: ui(20)),
                  const Label('Locked games'),
                  SizedBox(height: ui(10)),
                  for (final g in games)
                    Row2(
                      title: g.name,
                      value: p.blocked.contains(g.id) ? 'Locked' : 'Allowed',
                      onTap: () => change({'blocked': p.blocked.contains(g.id) ? (p.blocked..remove(g.id)) : [...p.blocked, g.id]}),
                    ),
                ]),
              ),
            ),
            Positioned(left: ui(60), bottom: ui(40), child: const KeyHint(['B'], 'Back', size: 18)),
          ]);
        },
      ),
    );
  }
}
