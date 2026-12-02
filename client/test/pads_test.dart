import 'package:flutter_test/flutter_test.dart';
import 'package:zeroplay/look.dart';
import 'package:zeroplay/pads.dart';

void main() {
  test('controls do their own job until a setup changes them', () {
    final s = Setup({});
    expect(s.binding('a'), ['A']);
    expect(s.binding('back'), ['View']);
    expect(s.binding('k:KEYCODE_BUTTON_1'), ['Nothing']);
    expect(s.holds('a'), isTrue);
  });

  test('a combo is several Xbox buttons for one control', () {
    final s = Setup({
      'buttons': {'k:paddle': ['LB', 'RB']},
      'hold': {'k:paddle': false},
    });
    expect(s.binding('k:paddle'), ['LB', 'RB']);
    expect(s.holds('k:paddle'), isFalse);
  });

  test('controllers are recognised by name and maker', () {
    expect(padKind('DualSense Edge Wireless Controller', 0x054c), 'dual-sense-edge');
    expect(padKind('Wireless Controller', 0x054c), 'dual-sense');
    expect(padKind('Xbox Wireless Controller', 0x045e), 'xbox');
    expect(padKind('Steam Controller', 0x28de), 'steam');
  });

  test('buttons are named as they are printed on each controller', () {
    expect(inputName('a', 'dual-sense').$1, 'Cross');
    expect(inputName('lb', 'dual-sense').$1, 'L1');
    expect(inputName('a', 'switch-pro').$1, 'B');
    expect(inputName('back', 'dual-sense').$1, 'Create');
  });

  test('colours are read from #rrggbb', () {
    expect(Look.parse('#34d399').toARGB32(), 0xFF34D399);
    expect(Look.parse('nonsense').toARGB32(), 0xFF34D399);
    expect(Look.colorName('#60A5FA'), 'Blue');
  });
}
