# The engine for original Xbox games

Microsoft offers PC versions of some original Xbox games. They come with Microsoft's own emulator, in a package that the
usual download engine can download but not start. The engine from this folder can also start them. PassDeck installs it
when you turn it on under **Settings > Original Xbox games**.

It needs a game you own or have in Game Pass: Microsoft gives out the licence, with your own sign-in, at every start.
The programs of the game are unpacked only while it runs, and deleted afterwards.

## What is changed

| File | Is for | License |
| --- | --- | --- |
| `nexus-backend.patch` | [Nexus Backend](https://github.com/domsvoboda/nexus-backend) 0.2.24, commit `405f8db` | [GPL-3.0](https://github.com/domsvoboda/nexus-backend/blob/main/LICENSE) |
| `nexus-launcher.patch` | [Nexus Launcher](https://github.com/domsvoboda/nexus-launcher), tag `native-v0.6.4` | [MIT](https://github.com/domsvoboda/nexus-launcher/blob/main/LICENSE) |

- The backend opens the programs of such a package with the account's licence, and accepts games that keep data in a
  folder called `/Z/`.
- The launcher installs these games with the changed backend and starts the emulator directly, without its Windows menu.
- A small library, in `native/gameinput` of the launcher patch, does what the emulator needs and Wine does not do yet:
  gamepads through GameInput v3, sound and picture of the start film, reserving space for files, and interrupting busy
  threads (`QueueUserAPC2` with special user APCs). It goes only into the Windows folder of these games.

Every other game is started the same way as before.

## Build

On Linux with Rust, a C compiler and OpenSSL's headers:

```
git clone https://github.com/domsvoboda/nexus-backend && git -C nexus-backend checkout 405f8db && git -C nexus-backend am < nexus-backend.patch
git clone -b native-v0.6.4 https://github.com/domsvoboda/nexus-launcher && git -C nexus-launcher am < nexus-launcher.patch
./build.sh .
```

The `-source` file of an [engine release](https://github.com/Supermedo/PassDeck/releases) holds both patched programs and
the source of every library in them, so it also builds without a network. The launcher only accepts the backend it was
built with, so always replace both together. `older-glibc.py` lets the launcher run on systems with a glibc older than 2.43.
The library is in the patch ready-built; `native/gameinput/build.sh` builds it again with llvm-mingw or mingw-w64.
