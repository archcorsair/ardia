#!/usr/bin/env bash
set -uo pipefail
out=$PWD/target/restart; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$out" "$apps"
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
quiet() { "$@" > "$out/setup.log" 2>&1 || { tail -30 "$out/setup.log"; echo "NO RESULT  $*"; exit 3; }; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
quiet sudo apt-get update -qq
quiet sudo -E apt-get install -y -qq --no-install-recommends xvfb xauth dbus gnome-keyring libsecret-1-0 libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri libegl1 fonts-dejavu-core libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libxtst6 libxkbcommon0 libxkbcommon-x11-0 libxcb-xkb1 libxcb-xinput0 libxinerama1 libxcursor1 libgbm1 libasound2t64 libgtk-3-0t64
[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 0 ] || quiet sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
tar -xzOf "$AGENT_DOWNLOADS/$FIX_ARTIFACT/artifact.tgz" ./app-with-fix.tar.zst | tar -I zstd -xf - -C "$apps"; [ -d "$apps/with-fix" ] || { echo "NO RESULT  the app with the fix isn't there"; exit 3; }
version=0.2.53-nightly.6 name=Ardia-0.2.53-nightly.6-linux-x64.tar.xz; released=$(mktemp -d)
for file in "$name" "$name.sha256"; do quiet curl -fsSL --retry 3 -o "$released/$file" "https://github.com/ardia-browser/ardia/releases/download/v$version/$file"; done
[ "$(cut -d' ' -f1 "$released/$name.sha256")" = "$(sha256sum "$released/$name" | cut -d' ' -f1)" ] || { echo "NO RESULT  $name doesn't match its published checksum"; exit 3; }
quiet tar -xJf "$released/$name" -C "$apps"; mv "$apps/ardia" "$apps/nightly"
work=$(mktemp -d); mkdir -m 700 "$work/run" "$work/share"; status=0
XDG_DATA_HOME=$work/share XDG_RUNTIME_DIR=$work/run scripts/linux/keyring-session node "$here/restart.mjs" --out "$out" "nightly.6=$apps/nightly" "with the fix=$apps/with-fix" || status=$?
echo "restart exit $status, finished $(date -u +%T)"; exit "$status"
