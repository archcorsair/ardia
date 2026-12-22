#!/usr/bin/env bash
set -uo pipefail
out=target/lost-work; mkdir -p "$out"; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$apps"; worst=0
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
bash "$here/make-app.sh" "$BASE" published "$AGENT_DOWNLOADS/$BASE_RUN/linux-ci-bins-x64" "$apps/without-fix" || exit 3
tar -xzOf "$AGENT_DOWNLOADS/$FIX_ARTIFACT/artifact.tgz" ./app-with-fix.tar.zst | tar -I zstd -xf - -C "$apps"; [ -d "$apps/with-fix" ] || { echo "NO RESULT  the app with the fix isn't there"; exit 3; }
quiet() { "$@" > "$out/setup.log" 2>&1 || { tail -30 "$out/setup.log"; exit 3; }; }
quiet sudo apt-get update -qq; quiet sudo apt-get install -y -qq --no-install-recommends xvfb xauth dbus gnome-keyring libsecret-1-0 libxtst6 libxkbcommon-x11-0
[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 0 ] || quiet sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
node "$here/memory-cost.mjs" --without "$apps/without-fix" --with "$apps/with-fix" --out "$out/memory" || worst=$?
echo "memory exit $worst, finished $(date -u +%T)"; exit "$worst"
