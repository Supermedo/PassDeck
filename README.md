# PassDeck

Game Pass, the games you own and the Xbox store for SteamOS Gaming Mode: stream from the cloud or
install PC games, in one controller-first app. You never need Desktop Mode, not even to install it.

PassDeck is unofficial. It is not made or approved by Microsoft, Xbox or Valve. You need your
own Game Pass subscription.

**Status: 0.6. Used on one real Steam Deck, running Anatase, and one ROG Ally, running Bazzite; not yet tried on SteamOS.** See [What was tested](#what-was-tested).

![PassDeck's Home tab, with popular Game Pass games](docs/screenshots/home.jpg)

| | |
| --- | --- |
| ![A game's page, with trailers and photos](docs/screenshots/game.jpg) | ![A trailer over the whole screen](docs/screenshots/trailer.jpg) |
| A game's page | Trailers and photos |
| ![Game Pass by category](docs/screenshots/game-pass.jpg) | ![The store, with today's prices](docs/screenshots/store.jpg) |
| Game Pass by category | Store |

## Install

You need a Windows PC and the Deck on the same home network.

1. On the Deck, in Gaming Mode: **Steam button > Settings > System** and turn on **Developer Mode**.
2. On the PC: choose **Code > Download ZIP** on this page, unpack it and double-click **Install PassDeck.cmd**.
3. On the Deck: **Settings > Developer > Pair new host**. Press Enter on the PC, then approve the
   request on the Deck within 30 seconds.
4. When it is done, open **Library > Non-Steam > PassDeck**.

That is needed only once. From then on PassDeck [updates itself](#updates). Coming from a version before 0.5?
Those cannot do that yet, so download the ZIP once more and run the same file again. Close PassDeck on the
Deck first. This also replaces PassDeck's own artwork in Steam, but never a picture you chose yourself.

**No "Pair new host", or not SteamOS (Bazzite, for example)?** If SSH is on, the installer offers to use
the password of the device's own user instead. You type it into Windows' own SSH program, once.
PassDeck does not see or store it.

**Steam as a Flatpak?** That works on Anatase, whose Steam can start programs outside its sandbox. On other
systems the installer stops and says so.

Good to know about the pairing:

- It is SteamOS's own developer pairing. Approving it also turns on the Deck's SSH server, which
  **stays on**, even if you turn Developer Mode off. PCs you have paired can connect, and so can anyone
  on your network who knows the Deck's password, if you have set one.
- There seems to be no switch for that in Gaming Mode. To turn it off, run
  `sudo systemctl disable --now sshd` in a terminal on the Deck. That one step needs Desktop Mode and a
  Deck password.
- The installer removes this PC's key from the Deck when it finishes. If it stops halfway, the key
  stays so that you can continue. Run it again to finish and remove the key.

Options, for a PowerShell window in this folder:

| Command | What it does |
| --- | --- |
| `installer\Install-PassDeck.ps1 -Deck 192.168.1.20` | Use this address instead of looking for the Deck |
| `installer\Install-PassDeck.ps1 -Deck 192.168.1.20 -User me` | Not SteamOS: sign in as this user, with its password |
| `installer\Install-PassDeck.ps1 -KeepAccess` | Stay paired, for quick updates |
| `installer\Install-PassDeck.ps1 -Remove` | Uninstall. Installed games stay |

If PowerShell says that scripts are disabled, use `& '.\Install PassDeck.cmd' -Remove` instead; it
takes the same options.

## Updates

PassDeck looks for a new version on this page's [releases](https://github.com/Supermedo/PassDeck/releases) a few times
a day, downloads it while you are not playing, and starts it the next time you open PassDeck. A green
**Update** button at the top starts it right away. Your settings, sign-ins and games stay as they are.

- **Settings > PassDeck** shows your version, looks for a new one when you ask, and has a switch for
  **Automatic updates**. With the switch off, PassDeck downloads nothing until you press Update.
- A download that does not match GitHub's checksum is thrown away.
- If a new version does not start on your device, PassDeck goes back to the one before it by itself and waits
  for the next.
- Now and then an update also brings a new Electron or download engine, which takes longer.
- **Bazzite:** versions 0.5.0 and 0.6.0 do not update themselves there. Run the installer once more to get a newer one;
  from then on it works as described.

GitHub sees your network address when PassDeck asks, as with any website. PassDeck sends nothing about you or
your device.

## Use

| Tab | Holds |
| --- | --- |
| Home | What you played, what is popular, and shortcuts to the rest |
| My games | Installed, owned, downloading, and the games you added to Steam |
| Game Pass | Everything in Game Pass for your region |
| Store | Deals, best sellers and free games, with prices for your region |
| Search | Game Pass, your games and the store together |

![The Search tab, with all categories](docs/screenshots/search.jpg)

**A game's page** shows its trailers and photos under the buttons. Press A to open one over the whole screen,
left and right (or LB and RB) for the next one, A to pause a trailer, B to close. They come from Microsoft's
store; not every game has a trailer.

**Cloud games** work straight away. Pick a game, press A and sign in on Microsoft's page.

**Installed games** need four steps once, under **My games > Finish setting up downloads**: the
download engine, a browser for signing in, your Microsoft account, and the game runtime (about
375 MB). This sign-in is separate from the cloud one.

If games suddenly cannot be installed any more, Microsoft may want you to sign in again. PassDeck then says so. You can
also do it yourself: **Settings > Sign in again**, with the same account.

In Gaming Mode, installed games send their picture **straight to the screen**, as Steam's own games do. If one stays
black or looks wrong, turn off **Settings > Direct picture for installed games** and start it again.

**Downloads** show their progress on the game's page, on its cover and at the top of every page. They run
while PassDeck is open. Closing it stops them, and they go on by themselves the next time you open it,
unless you paused them.

**Owned games** use the same sign-in as installed games. Games that only run on a console are listed too,
and marked.

**Original Xbox games**, such as Morrowind, have PC versions that the usual download engine cannot start. Press
**Install** on such a game, or turn on **Settings > Original Xbox games**, and PassDeck gets a
[changed engine](engine-original/) that can, 31 MB. It takes the place of the usual one until you turn it off
again. You still need the game in Game Pass or your own copy, and the internet each time you start it. This is
new, and only Morrowind has been tried so far. Its saves stay on the device: syncing them with an Xbox has not been
tried, so PassDeck turns that off for these games.

**Buying** happens on Microsoft's own store page, which PassDeck opens for the game you picked. PassDeck
never sees your payment details.

**Add to Steam**, on a game's page, gives that game its own place in your Steam library, with its artwork.
Steam looks for new artwork only when it starts, so covers show after the next restart of the device. The
entry starts the installed copy if there is one, otherwise the stream, and leaving the game brings you back
to Steam. To take it out again, use the gear button on its page in Steam.

**Categories** such as Shooter, Racing or Role-playing are rows of pictures on Home, Game Pass and Store, and
fill the Search page until you type. They are Microsoft's own, and a game can be in several. In the store, a
category shows what is on sale, sells best and is free there. My games has them too once a list is longer
than 8 games.

**Leaving a game** works the same way everywhere: hold View (two overlapping squares) and Menu (three lines)
together for a second. They are the two small buttons above the sticks of a Steam Deck, and in the middle of
an Xbox controller. A menu offers the game again, the Steam keyboard, and the way out to PassDeck, or to
Steam if you started the game there. An installed game is ended at once, so save in the game first. Touching
the screen during a stream shows a button for the same menu.

**The Steam keyboard** opens by itself for every text field in PassDeck, on the store and sign-in pages, and
when a cloud game asks for text. In the browser that opens for the downloads sign-in, hold View + Menu to
open it again. In an installed game, that opens PassDeck's menu, which offers it too.

| Where | Button | Does |
| --- | --- | --- |
| PassDeck | A / B | Select / back |
| PassDeck | X / Y | Play or install / search |
| PassDeck | LB, RB | Switch tabs |
| Game page | Down | Read more about the game |
| Any game | Hold View + Menu | Menu: back to the game, keyboard, exit |
| Xbox pages | Right stick, RT | Move and click a mouse pointer |
| Store and sign-in pages | Left stick, A, B, Y | Move, click, back, keyboard |
| Store and sign-in pages | Right stick | Scroll |
| Store and sign-in pages | Hold View + Menu | Back to PassDeck |

What it does for you:

- The cloud and PC versions of a game are one tile, with one main button that picks the best way to play.
- You can stream a game while it downloads. Downloads drop to 1 MB/s during a stream, and your own
  limit comes back afterwards.
- A new game goes to the drive where it fits.
- Games whose anti-cheat blocks Linux are marked before you download them.
- You are told when the cloud and PC versions may not share saves.

## Limits

- An installed game is not paused while PassDeck's menu is open, and some games also react to the buttons
  you press there.
- **Many PC games will not run.** Support for Game Pass PC games on Linux is new. The engine does the
  work, and PassDeck cannot fix a game it does not support.
- Games with strict anti-cheat usually do not run when installed. Many can be streamed.
- **Original Xbox games may not work when installed.** They need the changed engine, and one can still have wrong
  pictures, stop, or not start at all. Many can be streamed.
- Microsoft can change its pages or services at any time and break either half.
- Streaming needs a Game Pass plan and region that include cloud play. For many games you own, Microsoft
  asks for a plan as well.
- The store page is in your region's language, whatever the rest of PassDeck uses.
- Only Microsoft's and Xbox's pages open inside PassDeck. A payment method that needs another site, such as
  PayPal or a bank's check, may not work there.
- Prices come from the store's public lists. The one on Microsoft's page counts.

## What was tested

On a real Steam Deck running Anatase: installing PassDeck 0.1 to 0.5.0, and with 0.1 streaming and playing
installed games. What is new in 0.3 and 0.4 has not been confirmed there yet.

On a real ROG Ally running Bazzite: installing PassDeck 0.4 to 0.5.0, moving around in PassDeck with the Ally's
own controller (needs 0.4.1), and the Steam keyboard opening by itself on Microsoft's sign-in page (needs
0.4.2). In cloud games there is no vibration when Steam shows several controllers, as it does on the Ally.
With the engine for original Xbox games, Morrowind ran there and could be played. BLiNX and Grabbed by the
Ghoulies were installed there, but not started yet.

On a PC, with Fedora Linux in WSL:

- The app with real game, price and store data, driven by a simulated controller; the data itself for three regions.
- The real Xbox, store and Microsoft pages while signed out, up to the sign-in after pressing Buy.
- Installing, progress, pausing, going on after a restart, playing, save warnings, uninstalling and owned
  games, against a stand-in engine (`dev/fake-engine.js`).
- Leaving installed games with a virtual Xbox controller, from the library and from a Steam entry. The menu
  over a stream on Xbox's real page, with a stand-in video and simulated buttons.
- Two virtual controllers at once, as Steam shows them on the ROG Ally: in PassDeck, on Xbox's page while
  signed out, and leaving an installed game.
- What PassDeck asks of Steam for the keyboard, also on Microsoft's real sign-in page and with another window
  in place of the browser for the downloads sign-in, against a stand-in Steam.
- Adding games to Steam, against a stand-in Steam, and starting them from there: streamed and installed,
  while PassDeck is closed, idle or already streaming.
- Updates, against a stand-in GitHub: found and installed by itself and by hand, with a new download engine,
  damaged downloads, a version that crashes or hangs, and losing power at every step.
- Turning original Xbox games on and off, with both real engines, a stand-in GitHub, and an engine that does not run.
- The installer: pairing with Valve's own service code, install, update, fallback and uninstall, with SSH
  and Steam as stand-ins.

Not tested: an update on a real device, turning on original Xbox games on a real device, pairing with a real SteamOS device, a completed purchase, the list of owned games with a real
account, and progress of a real download.

## Develop

```
node --test
```

This needs Node 22 or newer. There are no packages to install.

A new version: raise `version` in `app/package.json`, describe it in `CHANGELOG.md`, commit, push, and run
`node dev/release.js --publish`. Every PassDeck from 0.5 on gets it from there, so try it on a device first.

| Folder | Holds |
| --- | --- |
| `app/` | The Electron app. `lib/route.js` decides what the main button does; `lib/steam.py` talks to Steam; `lib/update.js` gets new versions |
| `installer/` | The Windows script, and `deck/` with what runs on the Deck. `deck/passdeck.sh` starts PassDeck and puts updates in place |
| `engine-original/` | The source of the engine for original Xbox games: what is changed, and how to build it. `app/lib/originals.js` gets it |
| `dev/` | A stand-in download engine for working without an account, `art.js`, which draws the icon and Steam artwork, and `release.js` |

## Built on

- [Nexus Launcher](https://github.com/domsvoboda/nexus-launcher) (MIT): sign-in, downloads and running PC games
- [Xodus](https://github.com/xodus-gaming/xodus) (GPL-3.0): the project that makes Game Pass PC games work on Linux
- [Electron](https://github.com/electron/electron) (MIT)
- [Are We Anti-Cheat Yet](https://github.com/AreWeAntiCheatYet/AreWeAntiCheatYet) (MIT): anti-cheat status

Nexus Launcher and Electron are downloaded during installation from their own release pages, at fixed
versions with checked checksums. They are not part of this folder. The engine for original Xbox games is built from
Nexus Launcher and [Nexus Backend](https://github.com/domsvoboda/nexus-backend) (GPL-3.0) with the changes in
`engine-original/`; its [release](https://github.com/Supermedo/PassDeck/releases/tag/engine-0.6.4-1) holds the program and its complete source.

## License

PassDeck's own code is under the [MIT license](LICENSE). In `engine-original/`, the changes to Nexus Backend are under
[GPL-3.0](https://github.com/domsvoboda/nexus-backend/blob/main/LICENSE), like the program they belong to. The game pictures in the screenshots belong to their
publishers and are only there to show the app.
