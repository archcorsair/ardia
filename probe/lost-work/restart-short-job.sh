#!/usr/bin/env bash
set -uo pipefail
out=$PWD/target/restart; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$out" "$apps"
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
quiet() { "$@" > "$out/setup.log" 2>&1 || { tail -30 "$out/setup.log"; echo "NO RESULT  $*"; exit 3; }; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
quiet sudo apt-get update -qq
quiet sudo -E apt-get install -y -qq --no-install-recommends gdb xvfb xauth dbus gnome-keyring libsecret-1-0 libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri libegl1 fonts-dejavu-core libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libxtst6 libxkbcommon0 libxkbcommon-x11-0 libxcb-xkb1 libxcb-xinput0 libxinerama1 libxcursor1 libgbm1 libasound2t64 libgtk-3-0t64
quiet sudo sysctl -w kernel.yama.ptrace_scope=0
sleep 60 & sleeper=$!; gdb -q -batch -nx -p "$sleeper" -ex "bt 5" > "$out/gdb-check.txt" 2>&1; grep -q "^#0" "$out/gdb-check.txt" && echo "gdb can read a stack" || { echo "NOTE  gdb can't read a stack here:"; tail -5 "$out/gdb-check.txt"; }; kill "$sleeper"
bins=$AGENT_DOWNLOADS/$BEFORE_RUN/linux-ci-bins-x64
bash "$here/make-app.sh" "$BEFORE" published "$bins" "$apps/before" || exit 3
OTHER_ENGINE=$ENGINE_KEY bash "$here/make-app.sh" "$BEFORE" "$AGENT_DOWNLOADS/$ENGINE_RUN/engine-dev-linux-x64" "$bins" "$apps/new-engine" || exit 3
echo "apps ready $(date -u +%T); both use the same CI app from ${BEFORE:0:10}, only the engine differs"
work=$(mktemp -d); mkdir -m 700 "$work/run" "$work/share"; status=0
XDG_DATA_HOME=$work/share XDG_RUNTIME_DIR=$work/run scripts/linux/keyring-session node "$here/restart.mjs" --out "$out" --how "${HOW:-quit,stay}" "published engine=$apps/before" "new engine=$apps/new-engine" || status=$?
echo "restart exit $status, finished $(date -u +%T)"; exit "$status"
