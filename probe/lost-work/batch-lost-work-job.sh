#!/usr/bin/env bash
set -euo pipefail
out=$PWD/target/lost-work; here=probe/lost-work; apps=$PWD/target/apps; mkdir -p "$out" "$apps"
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, started $(date -u +%T)"
tar -xzOf "$AGENT_DOWNLOADS/$APPS_ARTIFACT/artifact.tgz" ./apps.tar.zst > "$out/apps.tar.zst"
[ "$(sha256sum "$out/apps.tar.zst" | cut -d' ' -f1)" = "$APPS_SHA256" ] || { echo "NO RESULT  the apps aren't the ones from the restart job"; exit 3; }
tar -I zstd -xf "$out/apps.tar.zst" -C "$apps"; rm "${out:?}/apps.tar.zst"; worst=0
for one in "before lost before" "with-fix kept with the fix"; do
  read -r folder expect label <<< "$one"
  code=0; bash "$here/run.sh" "$apps/$folder" "$out/$folder" --expect "$expect" --label "$label" || code=$?
  echo "LOST-WORK TEST, $label: exit $code, $(date -u +%T)"; [ $code = 0 ] || worst=$code
done
echo "finished, worst exit $worst"; exit "$worst"
