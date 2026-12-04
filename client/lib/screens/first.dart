import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:flutter/services.dart';

import '../connect.dart';
import '../look.dart';
import '../server.dart';
import '../update.dart';
import '../version.dart';
import '../widgets.dart';

/// A full screen with the mockups' frame: title top left, status top right, buttons bottom right.
class Frame extends StatelessWidget {
  const Frame({
    super.key,
    this.title,
    this.subtitle,
    required this.child,
    this.buttons = const [],
    this.hint,
    this.glow = false,
    this.status = true,
  });
  final String? title;
  final String? subtitle;
  final Widget child;
  final List<Widget> buttons;
  final Widget? hint;
  final bool glow;
  final bool status;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Scaffold(
      body: Stack(
        children: [
          if (glow)
            Positioned.fill(
              child: Center(
                child: OverflowBox(
                  maxWidth: double.infinity,
                  maxHeight: double.infinity,
                  child: Rings(diameter: ui(300), icon: false),
                ),
              ),
            ),
          Positioned.fill(child: child),
          if (title != null)
            Positioned(
              left: ui(60),
              top: ui(44),
              right: ui(420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title!, style: ui.t(36)),
                  if (subtitle != null)
                    Padding(
                      padding: EdgeInsets.only(top: ui(8)),
                      child: Text(subtitle!, style: ui.t(19, c: Look.muted)),
                    ),
                ],
              ),
            ),
          if (status)
            Positioned(right: ui(56), top: ui(50), child: const StatusIcons()),
          if (hint != null)
            Positioned(left: ui(60), bottom: ui(52), child: hint!),
          if (buttons.isNotEmpty)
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
      ),
    );
  }
}

class WaitScreen extends StatefulWidget {
  const WaitScreen({super.key});
  @override
  State<WaitScreen> createState() => _WaitScreenState();
}

class _WaitScreenState extends State<WaitScreen> {
  String? _problem;
  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _problem = null);
    try {
      if (Server.i.hello == null) await Server.i.loadHello();
    } catch (_) {
      if (mounted)
        setState(
          () => _problem =
              'Can’t reach ${Server.i.current?.url}. Is the server running?',
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final p = _problem ?? Server.i.problem;
    return Frame(
      glow: true,
      buttons: [
        if (!isWeb)
          Pill('Other server', onTap: () => Server.i.forget(Server.i.current!)),
        if (p != null)
          Pill(
            'Try again',
            primary: true,
            autofocus: true,
            width: 220,
            onTap: _load,
          ),
      ],
      child: Center(
        child: Text(
          p ?? 'Connecting…',
          style: ui.t(22, c: Look.soft),
          textAlign: TextAlign.center,
        ),
      ),
    );
  }
}

/// Finds ZeroPlay servers on the home network, or takes an address.
class FindScreen extends StatefulWidget {
  const FindScreen({super.key});
  @override
  State<FindScreen> createState() => _FindScreenState();
}

class _FindScreenState extends State<FindScreen> {
  List<ServerInfo> _found = const [];
  bool _looking = true;
  final _address = TextEditingController();
  final _field = FocusNode();
  String? _problem;

  @override
  void initState() {
    super.initState();
    _look();
  }

  Future<void> _look() async {
    setState(() => _looking = true);
    final f = await findServers();
    if (!mounted) return;
    setState(() {
      _found = [
        ...f,
        ...Server.i.saved.where((s) => !f.any((x) => x.url == s.url)),
      ];
      _looking = false;
    });
    // Nothing found: straight to typing the address.
    if (_found.isEmpty)
      WidgetsBinding.instance.addPostFrameCallback(
        (_) => _field.requestFocus(),
      );
  }

  Future<void> _add() async {
    setState(() => _problem = null);
    try {
      final s = await Server.probe(_address.text);
      await Server.i.choose(s);
      await Server.i.loadHello();
    } catch (e) {
      setState(() => _problem = '$e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Frame(
      title: 'Find your ZeroPlay server',
      subtitle: _looking
          ? 'Looking on your home network…'
          : (_found.isEmpty
                ? 'None found on this network. Type its address instead.'
                : 'Pick it, or type an address.'),
      buttons: [Pill('Look again', onTap: _look)],
      child: Padding(
        padding: EdgeInsets.fromLTRB(ui(60), ui(170), ui(60), ui(120)),
        child: ListView(
          children: [
            for (final s in _found)
              Padding(
                padding: EdgeInsets.only(bottom: ui(8)),
                child: Row2(
                  title: s.name,
                  sub: s.url,
                  icon: ZIcon.console,
                  autofocus: s == _found.first,
                  onTap: () async {
                    await Server.i.choose(s);
                    Server.i.loadHello().catchError((_) {});
                  },
                ),
              ),
            SizedBox(height: ui(18)),
            const Label('Address'),
            SizedBox(height: ui(10)),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _address,
                    focusNode: _field,
                    style: ui.t(22),
                    keyboardType: TextInputType.url,
                    onSubmitted: (_) => _add(),
                    decoration: InputDecoration(
                      hintText: 'For example 192.168.1.20:8080',
                      hintStyle: ui.t(22, c: Look.dim),
                      filled: true,
                      fillColor: Look.chipLight,
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(999),
                        borderSide: BorderSide.none,
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(999),
                        borderSide: BorderSide(
                          color: Colors.white,
                          width: ui(2),
                        ),
                      ),
                      contentPadding: EdgeInsets.symmetric(
                        horizontal: ui(24),
                        vertical: ui(18),
                      ),
                    ),
                  ),
                ),
                SizedBox(width: ui(16)),
                Pill('Connect', primary: true, width: 200, onTap: _add),
              ],
            ),
            if (_problem != null)
              Padding(
                padding: EdgeInsets.only(top: ui(12)),
                child: Text(
                  _problem!,
                  style: ui.t(18, c: const Color(0xFFF87171)),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// The colour swatches (setup step 2, and Settings › Colour).
class ColorPicker extends StatelessWidget {
  const ColorPicker({
    super.key,
    required this.value,
    required this.onPick,
    this.autofocus = true,
  });
  final String value;
  final ValueChanged<String> onPick;
  final bool autofocus;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Wrap(
      alignment: WrapAlignment.center,
      spacing: ui(34),
      runSpacing: ui(24),
      children: [
        for (final (name, hex) in Look.colors)
          Press(
            label: name,
            autofocus: autofocus && hex == value,
            onTap: () => onPick(hex),
            builder: (c, f) => AnimatedContainer(
              duration: const Duration(milliseconds: 120),
              width: ui(72),
              height: ui(72),
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: Look.parse(hex),
                boxShadow: hex == value || f
                    ? [
                        BoxShadow(color: Look.ground, spreadRadius: ui(5)),
                        BoxShadow(
                          color: f ? Colors.white : const Color(0xB3FFFFFF),
                          spreadRadius: ui(9),
                        ),
                      ]
                    : null,
              ),
            ),
          ),
      ],
    );
  }
}

/// First run: the admin's name, colour and PIN. Then the Microsoft sign-in.
class SetupScreen extends StatefulWidget {
  const SetupScreen({super.key});
  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  int _step = 1;
  final _name = TextEditingController();
  final _pin = TextEditingController();
  String? _problem;

  Future<void> _finish() async {
    setState(() => _problem = null);
    try {
      await Server.i.setup(
        _name.text,
        Server.i.pickedColor,
        _pin.text.isEmpty ? null : _pin.text,
      );
    } catch (e) {
      setState(() => _problem = '$e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final color = Server.i.pickedColor;
    Widget field(TextEditingController c, String hint, {bool pin = false}) =>
        SizedBox(
          width: ui(520),
          child: TextField(
            controller: c,
            autofocus: true,
            obscureText: pin,
            keyboardType: pin ? TextInputType.number : TextInputType.name,
            inputFormatters: pin
                ? [
                    FilteringTextInputFormatter.digitsOnly,
                    LengthLimitingTextInputFormatter(8),
                  ]
                : [LengthLimitingTextInputFormatter(24)],
            textAlign: TextAlign.center,
            style: ui.t(26),
            onSubmitted: (_) => _next(),
            decoration: InputDecoration(
              hintText: hint,
              hintStyle: ui.t(26, c: Look.dim),
              filled: true,
              fillColor: Look.chipLight,
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(999),
                borderSide: BorderSide.none,
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(999),
                borderSide: BorderSide(color: Colors.white, width: ui(2)),
              ),
              contentPadding: EdgeInsets.symmetric(vertical: ui(20)),
            ),
          ),
        );
    final (title, body) = switch (_step) {
      1 => ('What should we call you?', field(_name, 'Your name')),
      2 => (
        'Pick your colour',
        ColorPicker(value: color, onPick: Server.i.pickColor),
      ),
      _ => (
        'A PIN for your profile?',
        Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            field(_pin, '4 to 8 digits, or leave empty', pin: true),
            SizedBox(height: ui(16)),
            Text(
              'Without a PIN anyone at home can play as you. You are the admin: you can change settings and add profiles.',
              textAlign: TextAlign.center,
              style: ui.t(18, c: Look.muted),
            ),
          ],
        ),
      ),
    };
    return Frame(
      glow: _step == 2,
      status: false,
      buttons: [
        if (_step > 1)
          Pill('Back', width: 200, onTap: () => setState(() => _step--)),
        Pill(
          _step == 3 ? 'Done' : 'Continue',
          primary: true,
          width: 240,
          onTap: _next,
        ),
      ],
      child: Stack(
        children: [
          Positioned(
            left: ui(60),
            top: ui(44),
            child: Text(
              'Set up ZeroPlay · Step $_step of 4',
              style: ui.t(20, c: Look.muted),
            ),
          ),
          Positioned(
            left: 0,
            right: 0,
            top: ui(86),
            child: Text(title, textAlign: TextAlign.center, style: ui.t(36)),
          ),
          Positioned.fill(
            top: ui(160),
            bottom: ui(120),
            child: Center(child: FocusTraversalGroup(child: body)),
          ),
          if (_step == 2)
            Positioned(
              left: 0,
              right: 0,
              bottom: ui(130),
              child: Text.rich(
                TextSpan(
                  children: [
                    TextSpan(
                      text: Look.colorName(color),
                      style: ui.t(20, c: Look.soft),
                    ),
                    TextSpan(
                      text: ' · You can change it any time in Settings',
                      style: ui.t(20, c: Look.muted),
                    ),
                  ],
                ),
                textAlign: TextAlign.center,
              ),
            ),
          if (_problem != null)
            Positioned(
              left: ui(60),
              bottom: ui(130),
              child: Text(
                _problem!,
                style: ui.t(18, c: const Color(0xFFF87171)),
              ),
            ),
        ],
      ),
    );
  }

  void _next() {
    if (_step == 1 && _name.text.trim().isEmpty) {
      setState(() => _problem = 'Type a name first.');
      return;
    }
    _problem = null;
    if (_step < 3) {
      setState(() => _step++);
    } else {
      _finish();
    }
  }
}

/// "Who's playing?" — the profiles, as in the feedback-screen mockup.
class ProfilesScreen extends StatelessWidget {
  const ProfilesScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final profiles = Server.i.profilesToPick;
    return Frame(
      title: 'Who’s playing?',
      buttons: [
        if (!isWeb)
          Pill('Other server', onTap: () => Server.i.forget(Server.i.current!)),
      ],
      child: Align(
        alignment: const Alignment(0, -0.1),
        // As tall as a profile, so the row sits in the middle on every device.
        child: SizedBox(
          height: ui(270),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: EdgeInsets.symmetric(horizontal: ui(60)),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final p in profiles)
                  Padding(
                    padding: EdgeInsets.symmetric(horizontal: ui(35)),
                    child: Press(
                      label: p.name,
                      autofocus: p == profiles.first,
                      onTap: () => _pick(context, p),
                      builder: (c, f) => SizedBox(
                        width: ui(190),
                        child: Column(
                          children: [
                            SizedBox(
                              height: ui(170),
                              child: Center(
                                child: AnimatedContainer(
                                  duration: const Duration(milliseconds: 120),
                                  child: Avatar(
                                    p.name,
                                    p.color,
                                    size: ui(f ? 150 : 110),
                                    ring: f,
                                    dim: !f,
                                  ),
                                ),
                              ),
                            ),
                            SizedBox(height: ui(12)),
                            Text(
                              p.name,
                              style: ui.t(
                                f ? 24 : 20,
                                w: f ? FontWeight.w600 : FontWeight.w500,
                                c: f ? Colors.white : Look.soft,
                              ),
                            ),
                            SizedBox(height: ui(4)),
                            Text(
                              p.admin ? 'Admin' : (p.pin ? 'PIN' : ''),
                              style: ui.t(17, c: Look.muted),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _pick(BuildContext context, Profile p) async {
    String? pin;
    if (p.pin) {
      pin = await askPin(context, 'PIN for ${p.name}');
      if (pin == null) return;
    }
    try {
      await Server.i.login(p.id, pin);
    } catch (e) {
      if (context.mounted) toast(context, '$e');
    }
  }
}

/// A PIN, with a number pad that works with arrows and OK.
Future<String?> askPin(BuildContext context, String title) => showSheet<String>(
  context: context,
  barrierColor: const Color(0xE607090D),
  pageBuilder: (c, a, b) => _PinPad(title: title),
);

class _PinPad extends StatefulWidget {
  const _PinPad({required this.title});
  final String title;
  @override
  State<_PinPad> createState() => _PinPadState();
}

class _PinPadState extends State<_PinPad> {
  String _pin = '';
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    Widget key(String k, {VoidCallback? onTap, bool first = false}) => Padding(
      padding: EdgeInsets.all(ui(6)),
      child: Pill(
        k,
        width: 96,
        height: 72,
        autofocus: first,
        fontSize: 26,
        onTap:
            onTap ??
            () => setState(
              () =>
                  _pin = (_pin + k).substring(0, (_pin.length + 1).clamp(0, 8)),
            ),
      ),
    );
    return Material(
      // Lets clicks beside the pop-up reach the background, which closes it.
      type: MaterialType.transparency,
      child: KeyboardListener(
        focusNode: FocusNode(skipTraversal: true),
        onKeyEvent: (e) {
          final ch = e.character;
          if (e is KeyDownEvent &&
              ch != null &&
              RegExp(r'^\d$').hasMatch(ch) &&
              _pin.length < 8)
            setState(() => _pin += ch);
        },
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(widget.title, style: ui.t(30)),
              SizedBox(height: ui(18)),
              Text(
                _pin.isEmpty ? ' ' : '•' * _pin.length,
                style: ui
                    .t(40, w: FontWeight.w700)
                    .copyWith(letterSpacing: ui(10)),
              ),
              SizedBox(height: ui(18)),
              for (final row in const [
                ['1', '2', '3'],
                ['4', '5', '6'],
                ['7', '8', '9'],
              ])
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [for (final k in row) key(k, first: k == '1')],
                ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  key(
                    '⌫',
                    onTap: () => setState(
                      () => _pin = _pin.isEmpty
                          ? ''
                          : _pin.substring(0, _pin.length - 1),
                    ),
                  ),
                  key('0'),
                  Padding(
                    padding: EdgeInsets.all(ui(6)),
                    child: Pill(
                      'OK',
                      primary: true,
                      width: 96,
                      height: 72,
                      fontSize: 24,
                      onTap: () => Navigator.pop(context, _pin),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Step 4: the Microsoft account the consoles are on (admin only).
class XboxSignInScreen extends StatelessWidget {
  const XboxSignInScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final s = Server.i;
    final login = s.xboxLogin;
    final admin = s.me?.admin == true;
    return Frame(
      glow: true,
      buttons: [
        Pill('Switch profile', onTap: s.switchProfile),
        if (admin && login == null)
          Pill(
            'Sign in',
            primary: true,
            width: 240,
            autofocus: true,
            onTap: () => s.send({'t': 'signIn'}),
          ),
      ],
      child: Stack(
        children: [
          Positioned(
            left: ui(60),
            top: ui(44),
            child: Text(
              admin ? 'Set up ZeroPlay · Step 4 of 4' : 'ZeroPlay',
              style: ui.t(20, c: Look.muted),
            ),
          ),
          Positioned(
            left: 0,
            right: 0,
            top: ui(86),
            child: Text(
              'Sign in to Xbox',
              textAlign: TextAlign.center,
              style: ui.t(36),
            ),
          ),
          Positioned.fill(
            top: ui(170),
            bottom: ui(130),
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (!admin)
                    Text(
                      'The admin of this server has to sign in with the Microsoft account your Xbox uses.',
                      textAlign: TextAlign.center,
                      style: ui.t(22, c: Look.soft),
                    )
                  else if (login == null) ...[
                    Text(
                      'Sign in with the Microsoft account your Xbox uses.\nYou do it once; everyone on this server plays through it.',
                      textAlign: TextAlign.center,
                      style: ui.t(22, c: Look.soft, h: 1.5),
                    ),
                    if (s.xboxError != null)
                      Padding(
                        padding: EdgeInsets.only(top: ui(16)),
                        child: Text(
                          s.xboxError!,
                          textAlign: TextAlign.center,
                          style: ui.t(18, c: const Color(0xFFF87171)),
                        ),
                      ),
                  ] else
                    _SignInCode(
                      uri: '${login['uri']}',
                      code: '${login['code']}',
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The Microsoft code, usable from wherever you are: open the page here, copy the code, or scan
/// the QR code with a phone (the PlayStation Portal signs in the same way). The link carries the
/// code as ?otc=, which fills it in where Microsoft supports that and is ignored where not.
class _SignInCode extends StatefulWidget {
  const _SignInCode({required this.uri, required this.code});
  final String uri;
  final String code;
  @override
  State<_SignInCode> createState() => _SignInCodeState();
}

class _SignInCodeState extends State<_SignInCode> {
  bool _canOpen = false;
  bool _copied = false;

  Uri get _link =>
      Uri.parse(widget.uri).replace(queryParameters: {'otc': widget.code});

  @override
  void initState() {
    super.initState();
    // A TV without a browser can't open it; the button only shows where something can.
    canLaunchUrl(_link)
        .then((v) {
          if (mounted) setState(() => _canOpen = v);
        })
        .catchError((_) {});
  }

  String get _shown => widget.code.length == 8
      ? '${widget.code.substring(0, 4)}-${widget.code.substring(4)}'
      : widget.code;

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Row(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Container(
          padding: EdgeInsets.all(ui(14)),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(ui(18)),
          ),
          child: QrImageView(
            data: _link.toString(),
            size: ui(230),
            padding: EdgeInsets.zero,
            backgroundColor: Colors.white,
          ),
        ),
        SizedBox(width: ui(56)),
        Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Scan with your phone, or go to',
              style: ui.t(20, c: Look.soft),
            ),
            SizedBox(height: ui(6)),
            Text(
              widget.uri.replaceFirst('https://', ''),
              style: ui.t(30, w: FontWeight.w600, c: ui.accent),
            ),
            SizedBox(height: ui(18)),
            Text('and enter', style: ui.t(20, c: Look.soft)),
            SizedBox(height: ui(6)),
            SelectableText(
              _shown,
              style: ui
                  .t(48, w: FontWeight.w700)
                  .copyWith(letterSpacing: ui(4)),
            ),
            SizedBox(height: ui(22)),
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (_canOpen) ...[
                  Pill(
                    'Open sign-in page',
                    primary: true,
                    autofocus: true,
                    onTap: () =>
                        launchUrl(_link, mode: LaunchMode.externalApplication),
                  ),
                  SizedBox(width: ui(16)),
                ],
                Pill(
                  _copied ? 'Copied' : 'Copy code',
                  autofocus: !_canOpen,
                  onTap: () async {
                    await Clipboard.setData(ClipboardData(text: widget.code));
                    if (mounted) setState(() => _copied = true);
                  },
                ),
              ],
            ),
            SizedBox(height: ui(18)),
            Text(
              'This screen goes on by itself once you’re signed in.',
              style: ui.t(17, c: Look.muted),
            ),
          ],
        ),
      ],
    );
  }
}


/// The app and the server are different versions: what to update, and the button that does it.
class VersionScreen extends StatelessWidget {
  const VersionScreen({super.key, required this.server});
  final String server;

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    final appOlder = Updates.isNewer(server, appVersion);
    return ListenableBuilder(
      listenable: Updates.i,
      builder: (context, _) {
        final u = Updates.i;
        return Frame(
          title: 'Update needed',
          subtitle: 'This app is ZeroPlay $appVersion and the server is ZeroPlay $server.',
          buttons: [
            Pill('Other server', autofocus: !appOlder, onTap: () => Server.i.forget(Server.i.current!)),
            if (appOlder && u.canInstall)
              Pill(u.downloading ? 'Downloading…' : 'Update ZeroPlay', primary: true, autofocus: true, onTap: u.install)
            else if (appOlder && u.page != null)
              Pill('Get ZeroPlay $server', primary: true, autofocus: true, onTap: () => launchUrl(Uri.parse(u.page!), mode: LaunchMode.externalApplication)),
          ],
          child: Center(
            child: SizedBox(
              width: ui(820),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Text(
                  u.message ??
                      (appOlder
                          ? (u.page != null
                              ? 'Update this app to $server to play. It comes from your server.'
                              : 'Update this app to $server to play. This server has no app files: update the server to the newest ZeroPlay image.')
                          : 'Update the server to $appVersion to play: pull the image ghcr.io/mightyx3n/zeroplay:latest and restart the container.'),
                  textAlign: TextAlign.center,
                  style: ui.t(22, c: Look.soft, h: 1.5),
                ),
                if (u.downloading) ...[
                  SizedBox(height: ui(28)),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(ui(6)),
                    child: LinearProgressIndicator(
                      value: u.fraction,
                      minHeight: ui(12),
                      backgroundColor: Look.chip,
                      color: Look.text,
                    ),
                  ),
                  SizedBox(height: ui(14)),
                  Text(u.progressText, style: ui.t(20, c: Look.soft)),
                ],
              ]),
            ),
          ),
        );
      },
    );
  }
}
