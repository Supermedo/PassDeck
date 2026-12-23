#!/usr/bin/env python3
"""Adds PassDeck, or one game that PassDeck starts, to a running Steam client.

add         the same request as SteamOS's own "Add to Steam" menu, confirmed in shortcuts.vdf
add-devkit  Valve's developer route, used only when the first one was not confirmed
add-game    a library entry of its own for one game; it runs `passdeck --play=<product id>`
list        the product ids that have such an entry, as JSON
art         puts the pictures of every such game in place again

Requests go through Steam's own pipe, like Valve's steam-runtime-steam-remote does. Running the
`steam` command instead could start a second Steam where Steam itself runs in a sandbox.
"""
import glob
import hashlib
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import time
from urllib.parse import quote, quote_plus

HOME = os.path.expanduser('~')
UNCONFIRMED = 3
# PassDeck 0.1's own cover, wide cover and banner, which an update may replace.
OUTDATED = {
    '653ddff78ea34e018b8046bacf6c824a48b8279395f0f7163aecb190957a7214',
    'c6378696702ef8d338e8ba65a1ecd572297209b239167ca4ee7397932857a90f',
    '7b923327e1c825eaa4bdda10cd8b3e82af9436cd44d3ceb396cf2dd77f606c8f',
}


def parse(data):
    """Reads Steam's binary VDF into nested dictionaries with lower-case keys."""
    pos = 0

    def text():
        nonlocal pos
        end = data.index(b'\0', pos)
        value = data[pos:end].decode('utf-8', 'replace')
        pos = end + 1
        return value

    def table():
        nonlocal pos
        out = {}
        while pos < len(data):
            kind = data[pos]
            pos += 1
            if kind == 8:
                break
            key = text().lower()
            if kind == 0:
                out[key] = table()
            elif kind == 1:
                out[key] = text()
            elif kind == 2:
                out[key] = struct.unpack_from('<I', data, pos)[0]
                pos += 4
            else:
                raise ValueError(f'unknown field type {kind}')
        return out
    return table()


def entries(launcher):
    """[(config folder, app id, game)] for every library entry that starts our launcher.
    The game is '' for PassDeck itself."""
    found = []
    for config in glob.glob(f'{HOME}/.steam/steam/userdata/[1-9]*/config'):
        try:
            with open(f'{config}/shortcuts.vdf', 'rb') as file:
                rows = parse(file.read()).get('shortcuts', {}).values()
        except (OSError, ValueError, IndexError, struct.error):
            continue
        for row in rows:
            line = f"{row.get('exe', '')} {row.get('launchoptions', '')}" if isinstance(row, dict) else ''
            if launcher in line:
                game = re.search(r'--play=(\w+)', line)
                found.append((config, row.get('appid', 0), game[1] if game else ''))
    return found


def entries_of(launcher, game):
    return [(config, app_id) for config, app_id, other in entries(launcher) if other == game]


def send(line):
    """Hands one line to the running Steam. Never starts Steam."""
    try:
        pipe = os.open(f'{HOME}/.steam/steam.pipe', os.O_WRONLY | os.O_NONBLOCK | os.O_NOCTTY)
    except OSError:
        sys.exit('Problem: Steam is not running on the device. Start it, then run this again.')
    with os.fdopen(pipe, 'wb', 0) as file:
        file.write(f'{line}\n'.encode())


def sandbox():
    """(root folder that Steam sees, command that starts a program outside of it).
    Both are empty unless Steam itself runs as a Flatpak. Steam has several processes, and only
    some of them see the command."""
    roots = []
    for folder in glob.glob('/proc/[0-9]*'):
        try:
            with open(f'{folder}/comm') as file:
                if file.read() == 'steam\n' and os.path.exists(f'{folder}/root/.flatpak-info'):
                    roots.append(f'{folder}/root')
        except OSError:
            continue
    for root in roots:
        if os.path.exists(f'{root}/app/bin/hrun'): # Anatase; it also keeps the program tracked by Steam
            return root, ['hrun']
    if roots:
        sys.exit('Problem: Steam is a Flatpak here and has no way to start PassDeck outside its sandbox.')
    return '', []


def outdated(file):
    with open(file, 'rb') as picture:
        return hashlib.sha256(picture.read()).hexdigest() in OUTDATED


def add_art(found, art):
    """Library pictures. Steam names them after the entry's id; pictures the user chose stay.
    Steam looks for new ones only when it starts, so they show after its next restart."""
    for config, app_id in found:
        if not app_id:
            continue
        os.makedirs(f'{config}/grid', exist_ok=True)
        for name, suffix in (('portrait', 'p'), ('wide', ''), ('hero', '_hero'), ('logo', '_logo')):
            for picture in glob.glob(f'{art}/{name}.*'):
                present = glob.glob(f'{config}/grid/{app_id}{suffix}.*')
                if not all(outdated(file) for file in present):
                    continue
                for file in present:
                    os.remove(file)
                shutil.copyfile(picture, f'{config}/grid/{app_id}{suffix}{os.path.splitext(picture)[1]}')


def add(entry, launcher, art, game='', name='PassDeck'):
    found = entries_of(launcher, game)
    if found:
        add_art(found, art)
        print(f'  {name} is already in your Steam library')
        return 0
    root, prefix = sandbox()
    if prefix:
        with open(entry) as file:
            text = file.read().replace('\nExec=', f"\nExec={' '.join(prefix)} ", 1)
        data = os.path.dirname(os.path.dirname(launcher))
        entry = entry if entry.startswith(f'{data}/') else f'{data}/passdeck.desktop'
        with open(entry, 'w') as file:
            file.write(text)
        os.chmod(entry, 0o644)
    # Steam accepts the request only while this empty file, owned by the user, exists.
    marker = f'{root}/tmp/addnonsteamgamefile'
    os.close(os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600))
    os.utime(marker)
    send(f"'steam' 'steam://addnonsteamgame/{quote(entry, safe='')}'")
    for _ in range(80):
        time.sleep(0.25)
        found = entries_of(launcher, game)
        if found:
            add_art(found, art)
            print(f'  Steam added {name} to your library')
            return 0
    return UNCONFIRMED


def add_game(launcher, folder, game, title):
    """`folder` belongs to this game and already holds its pictures."""
    title = ' '.join(title.split()).replace('\\', '')
    entry = f'{folder}/{game}.desktop'
    with open(entry, 'w', encoding='utf-8') as file:
        file.write(f'[Desktop Entry]\nType=Application\nName={title}\nExec={launcher} --play={game}\nIcon={folder}/icon.png\nTerminal=false\nCategories=Game;\n')
    os.chmod(entry, 0o644)
    return add(entry, launcher, folder, game, title)


def art_of_games(launcher, folder):
    """`folder` holds a folder per game with its pictures. Prints how many games have a cover."""
    games = [entry for entry in entries(launcher) if entry[2]]
    for config, app_id, game in games:
        add_art([(config, app_id)], f'{folder}/{game}')
    covered = {game for config, app_id, game in games if app_id and glob.glob(f'{config}/grid/{app_id}p.*')}
    if games:
        print(f'  Pictures are in place for {len(covered)} of {len({game for _, _, game in games})} games in Steam')
    return 0


def list_games(launcher):
    print(json.dumps(sorted({game for _, _, game in entries(launcher) if game})))
    return 0


def add_devkit(launcher):
    """What Valve's SteamOS Devkit Client does for a developer's game."""
    folder = f'{HOME}/devkit-game'
    os.makedirs(f'{folder}/PassDeck', exist_ok=True)
    for name, value in (('argv', [*sandbox()[1], launcher]), ('settings', {'steam_play': '0', 'compat_tool': ''})):
        with open(f'{folder}/PassDeck-{name}.json', 'w') as file:
            json.dump(value, file)
    with open(f'{HOME}/.steam/steam.token') as file:
        token = file.read().strip()
    # In the home folder, because a sandboxed Steam has its own /tmp.
    with tempfile.TemporaryDirectory(prefix='.answer-', dir=folder) as answers:
        response = f'{answers}/registered'
        send(f'devkit-1 steam://devkit-1/{token}/create-shortcut?response={quote_plus(response)}&gameid=PassDeck')
        for _ in range(20):
            time.sleep(0.5)
            if os.path.exists(f'{response}.error'):
                with open(f'{response}.error') as file:
                    sys.exit(f'Problem: Steam refused: {file.read()}')
            if os.path.exists(response) and not os.path.exists(f'{response}.lock'):
                print('  Steam added PassDeck to your library')
                return 0
    return UNCONFIRMED


if __name__ == '__main__':
    command, *rest = sys.argv[1:]
    sys.exit({'add': add, 'add-devkit': add_devkit, 'add-game': add_game, 'list': list_games, 'art': art_of_games}[command](*rest))
