import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../look.dart';
import '../pad_nav.dart';
import '../pads.dart';
import '../server.dart';
import '../widgets.dart';
import 'settings.dart';

int? _slotOf(Pad p) {
  for (final pl in Server.i.players) {
    if (pl['mine'] == true && pl['local'] == p.local)
      return ((pl['slot'] as num?)?.toInt() ?? 0) + 1;
  }
  return null;
}

/// The controllers on this device (Settings › Controllers).
class PadsList extends StatelessWidget {
  const PadsList({super.key});
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return ListenableBuilder(
      listenable: Pads.i,
      builder: (context, _) {
        final pads = Pads.i.pads.values.toList()
          ..sort((a, b) => a.local.compareTo(b.local));
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Label('Controllers'),
            SizedBox(height: ui(12)),
            for (final p in pads)
              Padding(
                padding: EdgeInsets.only(bottom: ui(12)),
                child: Press(
                  label: p.name,
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute(builder: (_) => PadSetupScreen(pad: p)),
                  ),
                  builder: (c, f) => Container(
                    padding: EdgeInsets.symmetric(
                      horizontal: ui(22),
                      vertical: ui(18),
                    ),
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(ui(16)),
                      color: f ? Look.focus : const Color(0x0DFFFFFF),
                      border: Border.all(
                        color: f ? Colors.white : Colors.transparent,
                        width: ui(2),
                      ),
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: ui(52),
                          height: ui(52),
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: ui.accent,
                          ),
                          child: Text(
                            'P${_slotOf(p) ?? p.local + 1}',
                            style: ui.t(20, w: FontWeight.w700, c: Look.ground),
                          ),
                        ),
                        SizedBox(width: ui(22)),
                        Ico(ZIcon.games, size: ui(34), stroke: 1.6),
                        SizedBox(width: ui(22)),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(p.name, style: ui.t(22)),
                              SizedBox(height: ui(4)),
                              Text(
                                '${kindNames[p.kind]} · Setup: ${Pads.i.setupNameFor(p.kind)}',
                                style: ui.t(16, c: Look.muted),
                              ),
                            ],
                          ),
                        ),
                        Text(
                          'Set up ›',
                          style: ui.t(17, c: const Color(0xFFCFD6DF)),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            if (pads.isEmpty)
              Text(
                'No controller connected. Turn one on or plug it in.',
                style: ui.t(18, c: Look.muted),
              ),
            SizedBox(height: ui(8)),
            Text(
              'Only real controllers are listed. Remotes, mice and keyboards are left out, so your controller is always Player 1 when it’s the first one.',
              style: ui.t(17, c: Look.muted, h: 1.4),
            ),
            if (Server.i.players.length > 1) ...[
              SizedBox(height: ui(16)),
              Align(
                alignment: Alignment.centerLeft,
                child: Pill(
                  'Swap players',
                  onTap: () => Server.i.send({'t': 'swap', 'a': 0, 'b': 1}),
                ),
              ),
            ],
          ],
        );
      },
    );
  }
}

/// Buttons, Touchpad, Gyro and Sticks for one controller; LB / RB between them.
class PadSetupScreen extends StatefulWidget {
  const PadSetupScreen({super.key, required this.pad});
  final Pad pad;
  @override
  State<PadSetupScreen> createState() => _PadSetupScreenState();
}

class _PadSetupScreenState extends State<PadSetupScreen> {
  String _section = 'Buttons';
  bool _finding = false;
  final _rows = <String, FocusNode>{};
  /// Touchpad and Gyro only for a controller that reports having them.
  List<String> get _sections => ['Buttons', if (pad.hasTouchpad) 'Touchpad', if (pad.hasGyro) 'Gyro', 'Sticks'];

  Pad get pad => widget.pad;
  int? get _title => (Server.i.stream['titleId'] as num?)?.toInt();
  String get _setupName => Pads.i.setupNameFor(pad.kind, titleId: _title);
  Setup get _setup => Setup((Pads.i.setups[_setupName] as Map?) ?? const {});

  @override
  void initState() {
    super.initState();
    Pads.i.pressedNow.addListener(_pressed);
  }

  @override
  void dispose() {
    PadNav.i.paused = false;
    Pads.i.pressedNow.removeListener(_pressed);
    for (final n in _rows.values) {
      n.dispose();
    }
    super.dispose();
  }

  void _pressed() {
    final input = Pads.i.pressedNow.value;
    if (!_finding || input == null || input == 'home') return;
    setState(() => _finding = false);
    // Let the press that answered finish before the menus listen again.
    Future.delayed(const Duration(milliseconds: 300), () => PadNav.i.paused = _finding);
    WidgetsBinding.instance.addPostFrameCallback(
      (_) => _rows[input]?.requestFocus(),
    );
  }

  void _step(int d) => setState(
    () => _section =
        _sections[(_sections.indexOf(_section) + d).clamp(
          0,
          _sections.length - 1,
        )],
  );

  /// Changes the setup this controller uses now.
  void _edit(void Function(Map setup) change) {
    final name = _setupName;
    Pads.i.save((data) {
      final setups = (data['setups'] as Map)..putIfAbsent(name, () => {});
      change(setups[name] as Map);
      return data;
    });
  }

  List<String> get _inputs {
    final k = pad.kind;
    return [
      ...basicInputs,
      if (k.startsWith('dual') || k == 'steam') 'touchpad',
      ...pad.pressed.where((i) => i.startsWith('k:')),
      ..._knownExtras,
    ].toSet().toList();
  }

  List<String> get _knownExtras => [
    for (final k in (_setup.buttons.keys))
      if ('$k'.startsWith('k:')) '$k',
  ];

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
        },
        child: Scaffold(
          body: ListenableBuilder(
            listenable: Listenable.merge([Server.i, Pads.i]),
            builder: (context, _) {
              final title = _title;
              final gameName = title == null ? null : Server.i.stream['title'];
              final kindSetup = Pads.i.setupNameFor(pad.kind);
              final sub = gameName != null && kindSetup != _setupName
                  ? 'Setup “$kindSetup” for all games · $gameName uses its own: “$_setupName”'
                  : 'Setup “$_setupName” for all games${gameName != null ? ' · $gameName too' : ''}';
              return Stack(
                children: [
                  Positioned(
                    left: ui(60),
                    top: ui(40),
                    right: ui(400),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '${pad.name} · Player ${_slotOf(pad) ?? pad.local + 1}',
                          style: ui.t(32),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        SizedBox(height: ui(6)),
                        Press(
                          label: 'Setups',
                          onTap: _setups,
                          builder: (c, f) => Container(
                            padding: EdgeInsets.symmetric(
                              horizontal: ui(8),
                              vertical: ui(3),
                            ),
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(ui(8)),
                              color: f ? Look.focus : Colors.transparent,
                              border: f
                                  ? Border.all(
                                      color: Colors.white,
                                      width: ui(2),
                                    )
                                  : null,
                            ),
                            child: Text(
                              '$sub  ›',
                              style: ui.t(18, c: Look.muted),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  Positioned(
                    right: ui(56),
                    top: ui(46),
                    child: const StatusIcons(),
                  ),
                  Positioned(
                    left: ui(60),
                    top: ui(132),
                    child: FocusTraversalGroup(
                      child: Row(
                        children: [
                          for (final s in _sections)
                            Padding(
                              padding: EdgeInsets.only(right: ui(34)),
                              child: Press(
                                label: s,
                                onTap: () => setState(() => _section = s),
                                builder: (c, f) => Container(
                                  padding: EdgeInsets.only(bottom: ui(10)),
                                  decoration: BoxDecoration(
                                    border: Border(
                                      bottom: BorderSide(
                                        color: s == _section
                                            ? ui.accent
                                            : (f
                                                  ? Colors.white54
                                                  : Colors.transparent),
                                        width: ui(3),
                                      ),
                                    ),
                                  ),
                                  child: Text(
                                    s,
                                    style: ui.t(
                                      21,
                                      w: FontWeight.w600,
                                      c: s == _section || f
                                          ? Colors.white
                                          : Look.dim,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                  Positioned(
                    left: ui(48),
                    right: ui(48),
                    top: ui(188),
                    bottom: ui(116),
                    child: FocusTraversalGroup(child: _body(ui)),
                  ),
                  Positioned(
                    left: ui(60),
                    bottom: ui(50),
                    child: const KeyHint(
                      ['LB', 'RB'],
                      'Switch sections',
                      size: 18,
                    ),
                  ),
                  Positioned(
                    right: ui(56),
                    bottom: ui(40),
                    child: Row(
                      children: [
                        if (_section == 'Buttons')
                          Pill(
                            _finding ? 'Press a control…' : 'Find by pressing',
                            onTap: () => setState(() {
                              _finding = !_finding;
                              PadNav.i.paused = _finding;
                            }),
                          ),
                        SizedBox(width: ui(18)),
                        Pill(
                          'Done',
                          primary: true,
                          width: 200,
                          onTap: () => Navigator.pop(context),
                        ),
                      ],
                    ),
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }

  Widget _body(Ui ui) => switch (_section) {
    'Buttons' => _buttons(ui),
    'Touchpad' => _touchpad(ui),
    'Gyro' => _gyro(ui),
    _ => _sticks(ui),
  };

  Widget _buttons(Ui ui) {
    final s = _setup;
    final inputs = _inputs;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: EdgeInsets.only(left: ui(12)),
          child: Text(
            'Choose what each control does on the Xbox · Find by pressing jumps to the control you press',
            style: ui.t(17, c: Look.muted),
          ),
        ),
        SizedBox(height: ui(12)),
        Expanded(
          child: GridView.count(
            crossAxisCount: 3,
            mainAxisSpacing: ui(6),
            crossAxisSpacing: ui(20),
            childAspectRatio: ((ui.size.width - ui(96) - ui(40)) / 3) / ui(60),
            children: [
              for (final input in inputs)
                Builder(
                  builder: (context) {
                    final (name, where) = inputName(input, pad.kind);
                    final b = s.binding(input);
                    final combo = b.length > 1;
                    final down = pad.pressed.contains(input);
                    return Press(
                      focusNode: _rows.putIfAbsent(input, () => FocusNode()),
                      autofocus: input == inputs.first,
                      label: name,
                      onTap: () => _pick(input, name, where),
                      builder: (c, f) => Container(
                        padding: EdgeInsets.symmetric(
                          horizontal: ui(16),
                          vertical: ui(6),
                        ),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(ui(14)),
                          color: f
                              ? Look.focus
                              : (down
                                    ? ui.accent.withValues(alpha: 0.18)
                                    : Colors.transparent),
                          border: Border.all(
                            color: f ? Colors.white : Colors.transparent,
                            width: ui(2),
                          ),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  Text(
                                    name,
                                    style: ui.t(19),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                  if (where.isNotEmpty)
                                    Text(
                                      where,
                                      style: ui.t(14, c: Look.muted),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                ],
                              ),
                            ),
                            if (combo)
                              Padding(
                                padding: EdgeInsets.only(right: ui(6)),
                                child: Text(
                                  'COMBO',
                                  style: ui
                                      .t(12, w: FontWeight.w700, c: ui.accent)
                                      .copyWith(letterSpacing: 0.5),
                                ),
                              ),
                            Container(
                              padding: EdgeInsets.symmetric(
                                horizontal: ui(16),
                                vertical: ui(8),
                              ),
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(999),
                                color: Look.chip,
                              ),
                              child: Text(
                                b.join(' + '),
                                style: ui.t(17, w: FontWeight.w600),
                              ),
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
            ],
          ),
        ),
      ],
    );
  }

  Future<void> _pick(String input, String name, String where) async {
    final result = await showSheet<(List<String>, bool)>(
      context: context,
      barrierColor: const Color(0x99000000),
      pageBuilder: (c, a, b) => ComboPicker(
        title: name,
        where: where,
        value: _setup.binding(input),
        hold: _setup.holds(input),
      ),
    );
    if (result == null) return;
    _edit((s) {
      (s['buttons'] ??= {})[input] = result.$1.isEmpty
          ? ['Nothing']
          : result.$1;
      (s['hold'] ??= {})[input] = result.$2;
    });
  }

  Future<void> _setups() async {
    final names = Pads.i.setupNames;
    final title = _title;
    final pick = await showSheet<String>(
      context: context,
      barrierColor: const Color(0xE607090D),
      pageBuilder: (ctx, a, b) {
        final ui = Ui.of(ctx);
        return Material(
          // Lets clicks beside the pop-up reach the background, which closes it.
          type: MaterialType.transparency,
          child: Center(
            child: SizedBox(
              width: ui(620),
              child: FocusTraversalGroup(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text('Setups for ${kindNames[pad.kind]}', style: ui.t(28)),
                    SizedBox(height: ui(16)),
                    for (final n in names)
                      Row2(
                        title: n,
                        selected: n == _setupName,
                        autofocus: n == _setupName,
                        onTap: () => Navigator.pop(ctx, 'use:$n'),
                      ),
                    SizedBox(height: ui(10)),
                    Row2(
                      title: 'New setup',
                      sub: 'A copy of “$_setupName”',
                      icon: ZIcon.plus,
                      onTap: () => Navigator.pop(ctx, 'new'),
                    ),
                    Row2(
                      title: 'Rename “$_setupName”',
                      onTap: () => Navigator.pop(ctx, 'rename'),
                    ),
                    if (names.length > 1)
                      Row2(
                        title: 'Delete “$_setupName”',
                        onTap: () => Navigator.pop(ctx, 'delete'),
                      ),
                    if (title != null)
                      Text(
                        'Picking a setup while a game runs uses it for that game only.',
                        style: ui.t(16, c: Look.muted),
                      ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
    if (pick == null || !mounted) return;
    final current = _setupName;
    if (pick.startsWith('use:')) {
      final n = pick.substring(4);
      Pads.i.save((d) {
        if (title != null) {
          ((d['byGame'] ??= {})['$title'] ??= {})[pad.kind] = n;
        } else {
          (d['byKind'] ??= {})[pad.kind] = n;
        }
        return d;
      });
    } else if (pick == 'new' || pick == 'rename') {
      final name = await askText(
        context,
        pick == 'new' ? 'Name of the new setup' : 'New name',
        pick == 'new' ? '' : current,
      );
      if (name == null || name.trim().isEmpty) return;
      Pads.i.save((d) {
        final setups = d['setups'] as Map;
        final copy = Map.of((setups[current] as Map?) ?? {});
        if (pick == 'rename') {
          setups.remove(current);
          for (final m in [
            (d['byKind'] as Map?),
            ...(((d['byGame'] as Map?) ?? {}).values),
          ]) {
            m?.updateAll((k, v) => v == current ? name.trim() : v);
          }
        }
        setups[name.trim()] = copy;
        if (title != null) {
          ((d['byGame'] ??= {})['$title'] ??= {})[pad.kind] = name.trim();
        } else {
          (d['byKind'] ??= {})[pad.kind] = name.trim();
        }
        return d;
      });
    } else if (pick == 'delete') {
      Pads.i.save((d) {
        (d['setups'] as Map).remove(current);
        return d;
      });
    }
  }

  Widget _chips(
    Ui ui,
    String label,
    List<(String, String)> options,
    String value,
    void Function(String) set,
  ) => Padding(
    padding: EdgeInsets.only(bottom: ui(22)),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        SizedBox(
          width: ui(230),
          child: Text(label, style: ui.t(19)),
        ),
        Expanded(
          child: Wrap(
            spacing: ui(10),
            runSpacing: ui(10),
            children: [
              for (final (id, name) in options)
                Chip2(name, on: value == id, onTap: () => set(id)),
            ],
          ),
        ),
      ],
    ),
  );

  Widget _slider(
    Ui ui,
    String label,
    double value,
    double min,
    double max,
    String shown,
    void Function(double) set,
  ) => Padding(
    padding: EdgeInsets.only(bottom: ui(18)),
    child: Row(
      children: [
        SizedBox(
          width: ui(230),
          child: Text(label, style: ui.t(19)),
        ),
        Expanded(
          child: SliderTheme(
            data: SliderThemeData(
              activeTrackColor: ui.accent,
              inactiveTrackColor: const Color(0x24FFFFFF),
              thumbColor: Colors.white,
              overlayColor: Colors.white24,
              trackHeight: ui(6),
            ),
            child: Slider(
              value: value.clamp(min, max),
              min: min,
              max: max,
              onChanged: set,
            ),
          ),
        ),
        SizedBox(
          width: ui(80),
          child: Text(
            shown,
            textAlign: TextAlign.right,
            style: ui.t(18, c: Look.soft),
          ),
        ),
      ],
    ),
  );

  Widget _touchpad(Ui ui) {
    final t = _setup.touchpad;
    final mode = '${t['mode'] ?? 'off'}';
    void set(String k, Object v) =>
        _edit((s) => (s['touchpad'] ??= {'mode': 'off'})[k] = v);
    const help = {
      'off': 'The touchpad does nothing. Its press can still be set under Buttons.',
      'camera': 'The camera follows your finger like a laptop touchpad: swipe faster to turn faster.',
      'stick': 'Where your finger is, is where the stick is. The middle is the stick at rest.',
      'dpad': 'The top, bottom, left and right of the touchpad are the D-pad.',
      'four': 'The top, bottom, left and right of the touchpad are four buttons you choose.',
      'two': 'The left and right halves of the touchpad are two buttons you choose.',
    };
    final regions = mode == 'four'
        ? const [
            ('up', 'Top'),
            ('down', 'Bottom'),
            ('left', 'Left'),
            ('right', 'Right'),
          ]
        : mode == 'two'
        ? const [('left', 'Left half'), ('right', 'Right half')]
        : const <(String, String)>[];
    return ListView(
      padding: EdgeInsets.symmetric(horizontal: ui(12)),
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Column(
              children: [
                Container(
                  width: ui(330),
                  height: ui(170),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(ui(22)),
                    color: const Color(0x0FFFFFFF),
                    border: Border.all(
                      color: const Color(0x2EFFFFFF),
                      width: ui(2),
                    ),
                  ),
                  child: Stack(
                    children: [
                      if (pad.touching)
                        Positioned(
                          left: pad.tx * ui(330) - ui(17),
                          top: pad.ty * ui(170) - ui(17),
                          child: Container(
                            width: ui(34),
                            height: ui(34),
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: ui.ringSoft,
                              border: Border.all(
                                color: ui.accent,
                                width: ui(2),
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
                SizedBox(height: ui(14)),
                SizedBox(
                  width: ui(330),
                  child: Text(
                    help[mode] ?? '',
                    style: ui.t(16, c: Look.muted, h: 1.45),
                  ),
                ),
              ],
            ),
            SizedBox(width: ui(50)),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: ui(10),
                    runSpacing: ui(10),
                    children: [
                      for (final (id, name) in const [
                        ('off', 'Off'),
                        ('camera', 'Camera (swipe)'),
                        ('stick', 'Stick (position)'),
                        ('dpad', 'D-pad'),
                        ('four', '4 buttons'),
                        ('two', '2 buttons'),
                      ])
                        Chip2(
                          name,
                          on: mode == id,
                          onTap: () => set('mode', id),
                        ),
                    ],
                  ),
                  SizedBox(height: ui(24)),
                  if (mode == 'camera' || mode == 'stick') ...[
                    _chips(
                      ui,
                      'Moves',
                      const [('right', 'Right stick'), ('left', 'Left stick')],
                      '${t['stick'] ?? 'right'}',
                      (v) => set('stick', v),
                    ),
                    _slider(
                      ui,
                      'Sensitivity',
                      ((t['sensitivity'] as num?) ?? 1.4).toDouble(),
                      0.2,
                      3,
                      '${((t['sensitivity'] as num?) ?? 1.4).toStringAsFixed(1)}×',
                      (v) => set(
                        'sensitivity',
                        double.parse(v.toStringAsFixed(1)),
                      ),
                    ),
                    _slider(
                      ui,
                      'Game dead zone fix',
                      ((t['antiDeadzone'] as num?) ?? 0.18).toDouble(),
                      0,
                      0.6,
                      '${(((t['antiDeadzone'] as num?) ?? 0.18) * 100).round()}%',
                      (v) => set(
                        'antiDeadzone',
                        double.parse(v.toStringAsFixed(2)),
                      ),
                    ),
                  ],
                  if (mode == 'dpad' || mode == 'four' || mode == 'two')
                    Row2(
                      title: 'Only when pressed down',
                      sub: 'Touching alone does nothing',
                      value: t['click'] == true ? 'On' : 'Off',
                      onTap: () => set('click', t['click'] != true),
                    ),
                  for (final (id, name) in regions)
                    Row2(
                      title: name,
                      value: '${t[id] ?? 'Nothing'}',
                      onTap: () async {
                        final r = await showSheet<(List<String>, bool)>(
                          context: context,
                          barrierColor: const Color(0x99000000),
                          pageBuilder: (c, a, b) => ComboPicker(
                            title: 'Touchpad: $name',
                            where: '',
                            value: ['${t[id] ?? 'Nothing'}'],
                            hold: true,
                            single: true,
                          ),
                        );
                        if (r != null)
                          set(id, r.$1.isEmpty ? 'Nothing' : r.$1.first);
                      },
                    ),
                ],
              ),
            ),
          ],
        ),
      ],
    );
  }

  Widget _gyro(Ui ui) {
    final g = _setup.gyro;
    final out = '${g['output'] ?? 'off'}';
    final when = '${g['when'] ?? 'always'}';
    final input = '${g['input'] ?? 'lt-full'}';
    void set(String k, Object v) =>
        _edit((s) => (s['gyro'] ??= {'output': 'off'})[k] = v);
    final live = out != 'off' && (pad.gx.abs() > 0.02 || pad.gy.abs() > 0.02);
    return ListView(
      padding: EdgeInsets.symmetric(horizontal: ui(12)),
      children: [
        _chips(
          ui,
          'Gyro moves',
          const [
            ('off', 'Nothing (off)'),
            ('right', 'Right stick (aim)'),
            ('left', 'Left stick'),
          ],
          out,
          (v) => set('output', v),
        ),
        if (out != 'off') ...[
          _chips(
            ui,
            'When',
            const [
              ('always', 'Always'),
              ('while', 'While holding'),
              ('except', 'Except while holding'),
              ('toggle', 'Turn on/off with'),
            ],
            when,
            (v) => set('when', v),
          ),
          if (when != 'always')
            Padding(
              padding: EdgeInsets.only(bottom: ui(22)),
              child: Row(
                children: [
                  SizedBox(
                    width: ui(230),
                    child: Text(
                      when == 'toggle' ? 'Button' : 'Holding',
                      style: ui.t(19),
                    ),
                  ),
                  Chip2(
                    inputName(input, pad.kind).$1,
                    on: true,
                    onTap: () async {
                      final r = await showSheet<String>(
                        context: context,
                        barrierColor: const Color(0xE607090D),
                        pageBuilder: (ctx, a, b) =>
                            _InputPicker(pad: pad, inputs: _inputs),
                      );
                      if (r != null) set('input', r);
                    },
                  ),
                  SizedBox(width: ui(14)),
                  Expanded(
                    child: Text(
                      'Any button, e.g. aim while you pull L2',
                      style: ui.t(16, c: Look.muted),
                    ),
                  ),
                ],
              ),
            ),
          _slider(
            ui,
            'Sensitivity',
            ((g['sensitivity'] as num?) ?? 1.1).toDouble(),
            0.1,
            3,
            ((g['sensitivity'] as num?) ?? 1.1).toStringAsFixed(2),
            (v) => set('sensitivity', double.parse(v.toStringAsFixed(2))),
          ),
          _slider(
            ui,
            'Game dead zone fix',
            ((g['antiDeadzone'] as num?) ?? 0.12).toDouble(),
            0,
            0.4,
            '${(((g['antiDeadzone'] as num?) ?? 0.12) * 100).round()}%',
            (v) => set('antiDeadzone', double.parse(v.toStringAsFixed(2))),
          ),
          Row2(
            title: 'Invert left/right',
            value: g['invertX'] == true ? 'On' : 'Off',
            onTap: () => set('invertX', g['invertX'] != true),
          ),
          Row2(
            title: 'Invert up/down',
            value: g['invertY'] == true ? 'On' : 'Off',
            onTap: () => set('invertY', g['invertY'] != true),
          ),
          SizedBox(height: ui(10)),
          Row(
            children: [
              Container(
                padding: EdgeInsets.symmetric(
                  horizontal: ui(18),
                  vertical: ui(10),
                ),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(999),
                  color: Look.chipLight,
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: ui(9),
                      height: ui(9),
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: live ? ui.accent : const Color(0xFF6B7480),
                      ),
                    ),
                    SizedBox(width: ui(10)),
                    Text(
                      live ? 'Gyro is moving' : 'Gyro is still right now',
                      style: ui.t(17),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ],
    );
  }

  Widget _sticks(Ui ui) {
    final s = _setup;
    return ListView(
      padding: EdgeInsets.symmetric(horizontal: ui(12)),
      children: [
        _slider(
          ui,
          'Dead zone',
          s.deadzone,
          0,
          0.4,
          '${(s.deadzone * 100).round()}%',
          (v) => _edit((m) => m['deadzone'] = (v * 100).round()),
        ),
        Text(
          'How far a stick must move before it counts. Raise it if a worn stick drifts.',
          style: ui.t(16, c: Look.muted),
        ),
        SizedBox(height: ui(18)),
        Row2(
          title: 'Invert left stick up/down',
          value: s.invertLeftY ? 'On' : 'Off',
          onTap: () => _edit((m) => m['invertLeftY'] = !s.invertLeftY),
        ),
        Row2(
          title: 'Invert right stick up/down',
          value: s.invertRightY ? 'On' : 'Off',
          onTap: () => _edit((m) => m['invertRightY'] = !s.invertRightY),
        ),
        Row2(
          title: 'Swap left and right sticks',
          value: s.swapSticks ? 'On' : 'Off',
          onTap: () => _edit((m) => m['swapSticks'] = !s.swapSticks),
        ),
      ],
    );
  }
}

class _InputPicker extends StatelessWidget {
  const _InputPicker({required this.pad, required this.inputs});
  final Pad pad;
  final List<String> inputs;
  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    return Material(
      // Lets clicks beside the pop-up reach the background, which closes it.
      type: MaterialType.transparency,
      child: Center(
        child: SizedBox(
          width: ui(560),
          height: ui(560),
          child: Column(
            children: [
              Text('Which control?', style: ui.t(28)),
              SizedBox(height: ui(14)),
              Expanded(
                child: ListView(
                  children: [
                    for (final i in inputs)
                      Row2(
                        title: inputName(i, pad.kind).$1,
                        autofocus: i == inputs.first,
                        onTap: () => Navigator.pop(context, i),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// "What does it press on the Xbox?": one button, or several at once (a combo).
class ComboPicker extends StatefulWidget {
  const ComboPicker({
    super.key,
    required this.title,
    required this.where,
    required this.value,
    required this.hold,
    this.single = false,
  });
  final String title;
  final String where;
  final List<String> value;
  final bool hold;
  final bool single;
  @override
  State<ComboPicker> createState() => _ComboPickerState();
}

class _ComboPickerState extends State<ComboPicker> {
  late List<String> _on = widget.value.where((v) => v != 'Nothing').toList();
  late bool _hold = widget.hold;

  void _toggle(String k) => setState(() {
    if (k == 'Nothing') {
      _on = [];
    } else if (widget.single) {
      _on = [k];
    } else {
      _on.contains(k) ? _on.remove(k) : _on.add(k);
    }
  });

  @override
  Widget build(BuildContext context) {
    final ui = Ui.of(context);
    const keyLabel = {
      'Up': 'Up',
      'Down': 'Down',
      'Left': 'Left',
      'Right': 'Right',
    };
    final summary = _on.isEmpty
        ? 'Nothing'
        : _on.length == 1
        ? _on.first
        : '${_on.join(' + ')} together';
    return Material(
      // Lets clicks beside the pop-up reach the background, which closes it.
      type: MaterialType.transparency,
      child: Align(
        alignment: Alignment.centerRight,
        child: Container(
          width: ui(640),
          height: double.infinity,
          padding: EdgeInsets.all(ui(34)),
          color: Look.panel,
          child: FocusTraversalGroup(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  [
                    widget.title,
                    if (widget.where.isNotEmpty) widget.where,
                  ].join(' · ').toUpperCase(),
                  style: ui
                      .t(15, w: FontWeight.w600, c: Look.muted)
                      .copyWith(letterSpacing: 0.4 * ui.u),
                ),
                SizedBox(height: ui(6)),
                Text('What does it press on the Xbox?', style: ui.t(28)),
                SizedBox(height: ui(18)),
                Text(
                  widget.single ? 'Pick one button.' : 'Pick one button, or several to press them all at once. A game action that needs a button combination gets its own button.',
                  style: ui.t(17, c: const Color(0xFFB8C1CC), h: 1.45),
                ),
                SizedBox(height: ui(18)),
                GridView.count(
                  shrinkWrap: true,
                  crossAxisCount: 6,
                  mainAxisSpacing: ui(10),
                  crossAxisSpacing: ui(10),
                  childAspectRatio: ((ui(640) - ui(68) - ui(50)) / 6) / ui(54),
                  children: [
                    for (final k in xboxOutputs)
                      Press(
                        label: k,
                        autofocus: k == (_on.isEmpty ? 'A' : _on.first),
                        onTap: () => _toggle(k),
                        builder: (c, f) {
                          final on =
                              _on.contains(k) ||
                              (k == 'Nothing' && _on.isEmpty);
                          return Container(
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(ui(14)),
                              color: on
                                  ? Colors.white
                                  : (f
                                        ? const Color(0xFF3B4048)
                                        : const Color(0xFF1F232A)),
                              border: f
                                  ? Border.all(
                                      color: Colors.white,
                                      width: ui(3),
                                    )
                                  : null,
                              boxShadow: on
                                  ? [
                                      BoxShadow(
                                        color: ui.accent,
                                        spreadRadius: ui(f ? 5 : 3),
                                      ),
                                    ]
                                  : null,
                            ),
                            child: Text(
                              keyLabel[k] ?? k,
                              style: ui.t(
                                17,
                                w: FontWeight.w600,
                                c: on ? Look.ground : Look.soft,
                              ),
                            ),
                          );
                        },
                      ),
                  ],
                ),
                SizedBox(height: ui(18)),
                Container(
                  padding: EdgeInsets.symmetric(
                    horizontal: ui(18),
                    vertical: ui(16),
                  ),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(ui(16)),
                    color: const Color(0x0FFFFFFF),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Pressing it sends', style: ui.t(15, c: Look.muted)),
                      SizedBox(height: ui(6)),
                      Text(
                        summary,
                        style: ui.t(24, w: FontWeight.w600, c: ui.accent),
                      ),
                    ],
                  ),
                ),
                if (!widget.single) ...[
                  SizedBox(height: ui(14)),
                  Row2(
                    title: 'Hold them for as long as I hold the button',
                    value: _hold ? 'On' : 'Off',
                    onTap: () => setState(() => _hold = !_hold),
                  ),
                ],
                const Spacer(),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    Pill(
                      'Clear',
                      height: 60,
                      onTap: () => setState(() => _on = []),
                    ),
                    SizedBox(width: ui(16)),
                    Pill(
                      'Save',
                      primary: true,
                      width: 180,
                      height: 60,
                      onTap: () => Navigator.pop(context, (_on, _hold)),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
