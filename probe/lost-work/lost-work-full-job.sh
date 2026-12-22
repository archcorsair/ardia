#!/usr/bin/env bash
set -uo pipefail
out=$PWD/target/lost-work; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$out" "$apps"
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
engine=$AGENT_DOWNLOADS/$ENGINE_RUN/engine-dev-linux-x64
[[ "$(cat "$engine/engine-key")" == "$ENGINE_KEY"* ]] || { echo "NO RESULT  the engine's key is $(cat "$engine/engine-key"), not $ENGINE_KEY"; exit 3; }
quiet() { "$@" > "$out/setup.log" 2>&1 || { tail -30 "$out/setup.log"; echo "NO RESULT  $*"; exit 3; }; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
quiet sudo apt-get update -qq
quiet sudo -E apt-get install -y -qq --no-install-recommends xvfb xauth dbus gnome-keyring libsecret-1-0 libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri libegl1 fonts-dejavu-core libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libxtst6 libxkbcommon0 libxkbcommon-x11-0 libxcb-xkb1 libxcb-xinput0 libxinerama1 libxcursor1 libgbm1 libasound2t64 libgtk-3-0t64
[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 0 ] || quiet sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
bash "$here/make-app.sh" "$BEFORE" published "$AGENT_DOWNLOADS/$BEFORE_RUN/linux-ci-bins-x64" "$apps/before" || exit 3
bash "$here/make-app.sh" "$FIX" "$engine" build "$apps/with-fix" || exit 3
echo "apps ready $(date -u +%T)"; worst=0
for one in "before lost before" "with-fix kept with the fix"; do
  read -r folder expect label <<< "$one"
  code=0; bash "$here/run.sh" "$apps/$folder" "$out/$folder" --expect "$expect" --label "$label" || code=$?
  echo "LOST-WORK TEST, $label: exit $code, $(date -u +%T)"; [ "$code" = 0 ] || worst=$code
done
tar -C "$apps" -I 'zstd -T0 -3' -cf "$out/app-with-fix.tar.zst" with-fix; (cd "$out" && sha256sum app-with-fix.tar.zst | tee app-with-fix.tar.zst.sha256)
echo "finished, worst exit $worst, $(date -u +%T)"; exit "$worst"
