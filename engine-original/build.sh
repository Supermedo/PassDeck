#!/bin/bash
# Builds both changed programs on Linux. $1 is a folder with the two patched clones: nexus-backend and nexus-launcher.
# The launcher starts only the exact start program whose hash it was built with, so the order matters.
set -eu; here=$(dirname "$(realpath "$0")"); cd "$1"; mkdir -p out
export CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
(cd nexus-backend && cargo build --locked --release --no-default-features --features xodus-cli/msixvc2-stage -p xodus-cli)
install -m755 nexus-backend/target/release/xodus-cli out/xodus-cli-stage; strip --strip-unneeded out/xodus-cli-stage
PASSDECK_STAGE_CLI_SHA256=$(sha256sum out/xodus-cli-stage | cut -d' ' -f1); export PASSDECK_STAGE_CLI_SHA256
(cd nexus-launcher && cargo build --locked --release --features appimage --bin nexus)
strip --strip-unneeded -o out/nexus.new nexus-launcher/target/release/nexus
python3 "$here/older-glibc.py" out/nexus.new out/nexus; rm out/nexus.new; chmod 755 out/nexus
