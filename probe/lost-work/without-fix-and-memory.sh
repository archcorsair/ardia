#!/usr/bin/env bash
set -uo pipefail
out=target/lost-work; mkdir -p "$out"; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$apps"
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
bash probe/held-reclaim-3.sh > "$out/allocator.txt" 2>&1; echo "== F9's allocator test, exit $?"; cat "$out/allocator.txt"
bash "$here/make-app.sh" "$BASE" published "$AGENT_DOWNLOADS/$BASE_RUN/linux-ci-bins-x64" "$apps/without-fix" || { echo "without-fix exit 3"; exit 3; }
tar -xzOf "$AGENT_DOWNLOADS/$FIX_ARTIFACT/artifact.tgz" ./app-with-fix.tar.zst | tar -I zstd -xf - -C "$apps"
[ -d "$apps/with-fix" ] || { echo "NO RESULT  the app with the fix isn't there"; exit 3; }
bash "$here/run.sh" "$apps/without-fix" "$out/without-fix" --expect lost --label 1677fc5d08; echo "without-fix exit $?"
echo "memory starts $(date -u +%T)"

node "$here/memory-cost.mjs" --without "$apps/without-fix" --with "$apps/with-fix" --out "$out/memory"; echo "memory exit $?"
EXTRA_PACKAGES="sway xwayland grim" SCRIPT=graphics-run.mjs bash "$here/run.sh" "$apps/without-fix" "$out/graphics-trial" --minutes 2; echo "graphics trial exit $?"
echo "finished $(date -u +%T)"
