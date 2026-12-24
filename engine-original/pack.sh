#!/bin/bash
# Makes the two files of an engine release from a folder that build.sh has built in:  pack.sh <folder> <version>
#   passdeck-engine-<version>.tar.gz         what PassDeck downloads
#   passdeck-engine-<version>-source.tar.xz  everything it was built from, with the source of all libraries
# The same input always gives the same files. PassDeck checks the first one: put its hash and size in app/lib/originals.js.
set -eu; here=$(dirname "$(realpath "$0")"); cd "$1"; version=$2
name=passdeck-engine-$version; work=$(mktemp -d "$PWD/pack.XXXXXX"); trap 'rm -rf "$work"' EXIT
same=(--sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 --mode=u=rwX,go=rX)

engine=$work/engine; licences=$engine/usr/share/licenses
install -Dm755 -t "$engine/usr/bin" out/nexus out/xodus-cli-stage
install -Dm644 -t "$licences/nexus" nexus-launcher/{LICENSE,assets/icons/LICENSE-lucide.txt,assets/audio/achievement-unlocked.txt}
install -Dm644 -t "$licences/xodus-cli-stage" nexus-backend/LICENSE
echo "The source of both programs: https://github.com/Supermedo/PassDeck/releases/tag/engine-$version" >"$licences/SOURCE.txt"
echo "$version" >"$engine/version"
tar "${same[@]}" -C "$engine" -cf - version usr | gzip -9n >"$name.tar.gz"

source=$work/$name-source; mkdir -p "$source/.cargo"
for part in nexus-backend nexus-launcher; do
  mkdir "$source/$part"; git -C "$part" ls-files -z | tar -C "$part" --null -T - -cf - | tar -C "$source/$part" -xf -
done
cp "$here"/{README.md,build.sh,pack.sh,older-glibc.py,*.patch} "$source/"
(cd "$source" && cargo vendor --locked --versioned-dirs --manifest-path nexus-backend/Cargo.toml -s nexus-launcher/Cargo.toml vendor >.cargo/config.toml)
tar "${same[@]}" -C "$work" -cf - "$name-source" | xz -T4 -6 >"$name-source.tar.xz"
sha256sum "$name.tar.gz" "$name-source.tar.xz"; stat -c '%s %n' "$name.tar.gz" "$name-source.tar.xz"
