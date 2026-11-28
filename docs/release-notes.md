Fixes to the new design.

**Download**
- **Windows:** `ZeroPlay-windows-x64.zip`. Unpack it and open `ZeroPlay.exe`. Windows may warn that the program is not signed: choose *More info*, then *Run anyway*.
- **Linux:** `ZeroPlay-linux-x64.tar.gz`. Unpack it and run `./zeroplay`. It opens in an app window of Chrome, Chromium, Edge or Brave.

**Changed**
- **Moving around** with a controller, a remote or the arrow keys is now done by a ready-made navigation library (js-spatial-navigation), not ZeroPlay's own code.
- **Covers** are square and shown whole, not cut off.
- **Addons** and **Look and themes** are normal sections inside Settings. Moving onto a section opens it, so only one is ever marked.
- **Own accent colour** uses ZeroPlay's own colour chooser, which works with a controller.
- **Round buttons on Home:** the name slides out beside the chosen one, and only one is highlighted at a time.
- **Played times** only show for games started through ZeroPlay; the console's own time was wrong.
- Games that are only listed for cloud play (not on one of the console's drives) are left out.
- The Microsoft sign-out moved from About to the Xbox Remote Play addon.
- The text about locked games in the Library is gone.
- Highlights are no longer cut off by the edge of a list.

**Not yet**
- Games you own that are not installed.
- Everything listed as not working yet in 0.2.0.
