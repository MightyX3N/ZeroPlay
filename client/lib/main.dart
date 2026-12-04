import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'connect.dart';
import 'device.dart';
import 'look.dart';
import 'pad_nav.dart';
import 'pads.dart';
import 'screens/first.dart';
import 'screens/shell.dart';
import 'server.dart';
import 'version.dart';
import 'video.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Like a handheld console: always landscape on phones and handhelds.
  await SystemChrome.setPreferredOrientations([DeviceOrientation.landscapeLeft, DeviceOrientation.landscapeRight]);
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
  await Server.start();
  await Video.i.load();
  Device.i.start();
  Pads.i.start();
  final s = Server.i;
  if (Device.android) {
    try {
      final given = await const MethodChannel('zeroplay/android').invokeMethod<String>('launchServer');
      if (given != null && given.isNotEmpty) await s.choose(await Server.probe(given));
    } catch (_) {}
  }
  if (s.token != null) s.connect();
  s.loadHello().catchError((_) {});
  runApp(const ZeroPlay());
}

class ZeroPlay extends StatelessWidget {
  const ZeroPlay({super.key});

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Server.i,
      builder: (context, _) {
        final color = Look.parse(Server.i.me?.color ?? Server.i.pickedColor);
        return Accent(
          color: color,
          child: MaterialApp(
            title: 'ZeroPlay',
            debugShowCheckedModeBanner: false,
            theme: ThemeData(
              brightness: Brightness.dark,
              scaffoldBackgroundColor: Look.ground,
              fontFamily: 'Inter',
              colorScheme: ColorScheme.dark(primary: color, surface: Look.ground),
              focusColor: Colors.transparent,
            ),
            // B on a controller and Escape on a keyboard go back, like Back on a remote.
            // Flutter's own Escape (dismiss, which only closes pop-ups) is taken out first: two
            // entries for one key both stay in the map, and the first one won, so Escape did
            // nothing on a page (in a game it never opened the menu).
            shortcuts: {
              for (final e in WidgetsApp.defaultShortcuts.entries)
                if (!(e.key is SingleActivator && _own.contains((e.key as SingleActivator).trigger))) e.key: e.value,
              // In browsers Flutter's arrow keys scroll the page instead of moving between
              // buttons: here they move, as on every other device.
              const SingleActivator(LogicalKeyboardKey.arrowUp): const DirectionalFocusIntent(TraversalDirection.up),
              const SingleActivator(LogicalKeyboardKey.arrowDown): const DirectionalFocusIntent(TraversalDirection.down),
              const SingleActivator(LogicalKeyboardKey.arrowLeft): const DirectionalFocusIntent(TraversalDirection.left),
              const SingleActivator(LogicalKeyboardKey.arrowRight): const DirectionalFocusIntent(TraversalDirection.right),
              const SingleActivator(LogicalKeyboardKey.gameButtonA, includeRepeats: false): const ActivateIntent(),
              const SingleActivator(LogicalKeyboardKey.gameButtonB, includeRepeats: false): const BackIntent(),
              const SingleActivator(LogicalKeyboardKey.escape, includeRepeats: false): const BackIntent(),
            },
            actions: {
              ...WidgetsApp.defaultActions,
              BackIntent: BackAction(),
            },
            // On Android a text field kept the arrows for its cursor, so the remote could never
            // leave it (Connect beside the address field was out of reach). There the arrows move
            // between buttons, text fields included: the on-screen keyboard does the typing.
            builder: (context, child) => kIsWeb || defaultTargetPlatform != TargetPlatform.android
                ? child!
                : Shortcuts(
                    shortcuts: const {
                      SingleActivator(LogicalKeyboardKey.arrowUp): DirectionalFocusIntent(TraversalDirection.up, ignoreTextFields: false),
                      SingleActivator(LogicalKeyboardKey.arrowDown): DirectionalFocusIntent(TraversalDirection.down, ignoreTextFields: false),
                      SingleActivator(LogicalKeyboardKey.arrowLeft): DirectionalFocusIntent(TraversalDirection.left, ignoreTextFields: false),
                      SingleActivator(LogicalKeyboardKey.arrowRight): DirectionalFocusIntent(TraversalDirection.right, ignoreTextFields: false),
                    },
                    child: child!,
                  ),
            navigatorKey: navigator,
            home: const Root(),
          ),
        );
      },
    );
  }
}

final navigator = GlobalKey<NavigatorState>();

/// Keys whose Flutter default is replaced in the app's shortcuts.
final _own = [
  LogicalKeyboardKey.escape,
  LogicalKeyboardKey.gameButtonA,
  LogicalKeyboardKey.gameButtonB,
  LogicalKeyboardKey.arrowUp,
  LogicalKeyboardKey.arrowDown,
  LogicalKeyboardKey.arrowLeft,
  LogicalKeyboardKey.arrowRight,
];

/// Which screen: find a server, set it up, pick a profile, sign in to Xbox, or the app.
class Root extends StatelessWidget {
  const Root({super.key});
  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Server.i,
      builder: (context, _) {
        final s = Server.i;
        if (s.current == null) return const FindScreen();
        // The app and the server must be the same version: a mismatch can break streaming in
        // ways that don't show. (The browser version comes from the server, so it always matches.)
        final serverVersion = '${s.hello?['version'] ?? ''}';
        if (!isWeb && serverVersion.isNotEmpty && serverVersion != appVersion) {
          return VersionScreen(server: serverVersion);
        }
        if (s.token == null) {
          if (s.hello == null) return const WaitScreen();
          if (s.needsSetup) return const SetupScreen();
          return const ProfilesScreen();
        }
        if (s.me == null) return const WaitScreen();
        if (!s.xboxSignedIn) return const XboxSignInScreen();
        return const Shell();
      },
    );
  }
}
