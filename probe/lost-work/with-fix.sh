#!/usr/bin/env bash
set -uo pipefail
out=target/lost-work; mkdir -p "$out"; here=probe/lost-work
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
bash probe/held-reclaim-3.sh > "$out/allocator.txt" 2>&1; allocator=$?
echo "== F9's allocator test, exit $allocator"; cat "$out/allocator.txt"
bash "$here/make-app.sh" "$FIX" "$AGENT_DOWNLOADS/$ENGINE_RUN/engine-dev-linux-x64" build "$PWD/target/with-fix" || { echo "with-fix exit 3"; exit 3; }
echo "app ready $(date -u +%T)"
bash "$here/run.sh" "$PWD/target/with-fix" "$out/with-fix" --expect kept --label "with fix"; echo "with-fix exit $?"
tar -C target -I 'zstd -T0 -6' -cf "$out/app-with-fix.tar.zst" with-fix
sha256sum "$out/app-with-fix.tar.zst"; echo "finished $(date -u +%T)"
