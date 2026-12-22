#!/usr/bin/env bash
set -uo pipefail
out=target/lost-work; mkdir -p "$out"; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$apps"; worst=0
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
bash "$here/make-app.sh" "$BASE" published "$AGENT_DOWNLOADS/$BASE_RUN/linux-ci-bins-x64" "$apps/without-fix" || exit 3
tar -xzOf "$AGENT_DOWNLOADS/$FIX_ARTIFACT/artifact.tgz" ./app-with-fix.tar.zst | tar -I zstd -xf - -C "$apps"; [ -d "$apps/with-fix" ] || { echo "NO RESULT  the app with the fix isn't there"; exit 3; }
quiet() { "$@" > "$out/setup.log" 2>&1 || { tail -30 "$out/setup.log"; exit 3; }; }
quiet sudo apt-get update -qq; quiet sudo apt-get install -y -qq --no-install-recommends xvfb xauth dbus gnome-keyring libsecret-1-0 libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri libegl1 fonts-dejavu-core libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libxtst6 libxkbcommon0 libxkbcommon-x11-0 libxcb-xkb1 libxcb-xinput0 libxinerama1 libxcursor1 libgbm1 libasound2t64 libgtk-3-0t64
[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 0 ] || quiet sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
version=0.2.53-nightly.6 name=Ardia-0.2.53-nightly.6-linux-x64.tar.xz; released=$(mktemp -d)
for file in "$name" "$name.sha256"; do quiet curl -fsSL --retry 3 -o "$released/$file" "https://github.com/ardia-browser/ardia/releases/download/v$version/$file"; done
[ "$(cut -d' ' -f1 "$released/$name.sha256")" = "$(sha256sum "$released/$name" | cut -d' ' -f1)" ] || { echo "NO RESULT  $name doesn't match its published checksum"; exit 3; }
quiet tar -xJf "$released/$name" -C "$apps"; mv "$apps/ardia" "$apps/nightly"; echo "APP     nightly.6, the released package, version $(cat "$apps/nightly/lib/ardia/VERSION")"
node "$here/memory-cost.mjs" --without "$apps/nightly" --base "$apps/without-fix" --with "$apps/with-fix" --names "without=nightly.6,base=1677fc5d08,with=with the fix" --out "$out/memory" || worst=$?
echo "memory exit $worst, finished $(date -u +%T)"; exit "$worst"
