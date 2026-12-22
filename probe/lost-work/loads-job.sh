#!/usr/bin/env bash
set -uo pipefail
out=$PWD/target/loads; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$out" "$apps"
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
quiet() { "$@" > "$out/setup.log" 2>&1 || { tail -30 "$out/setup.log"; echo "NO RESULT  $*"; exit 3; }; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
quiet sudo apt-get update -qq
quiet sudo -E apt-get install -y -qq --no-install-recommends gdb xvfb xauth dbus gnome-keyring libsecret-1-0 libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri libegl1 fonts-dejavu-core libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libxtst6 libxkbcommon0 libxkbcommon-x11-0 libxcb-xkb1 libxcb-xinput0 libxinerama1 libxcursor1 libgbm1 libasound2t64 libgtk-3-0t64
quiet sudo sysctl -w kernel.yama.ptrace_scope=0
bash "$here/make-app.sh" "$BASE" published "$AGENT_DOWNLOADS/$BASE_RUN/linux-ci-bins-x64" "$apps/without" || exit 3
tar -xzOf "$AGENT_DOWNLOADS/$FIX_ARTIFACT/artifact.tgz" ./app-with-fix.tar.zst | tar -I zstd -xf - -C "$apps"; [ -d "$apps/with-fix" ] || { echo "NO RESULT  the app with the fix isn't there"; exit 3; }
echo "apps ready $(date -u +%T)"; status=0
tar -C "$apps" -I "zstd -T0 -3" -cf "$out/apps.tar.zst" without with-fix; (cd "$out" && sha256sum apps.tar.zst | tee apps.tar.zst.sha256)
node "$here/loads.mjs" --out "$out" --loads "${LOADS:-7}" --minutes 9 --together "${TOGETHER:-7}" --beside "${BESIDE:-no}" "with the fix=$apps/with-fix" "1677fc5d08=$apps/without" || status=$?
echo "loads exit $status, finished $(date -u +%T)"; exit "$status"
