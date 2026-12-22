#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$PWD; out=$PWD/target/fonts; apps=$PWD/target/font-apps; work=$(mktemp -d); mkdir -p "$out" "$apps"
delay=${DELAY_MS:-5} version=0.2.53-nightly.5
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, kernel $(uname -r), started $(date -u +%T)"
quiet() { local log; log=$(mktemp "$work/log.XXXXXX"); "$@" > "$log" 2>&1 || { tail -40 "$log"; echo "NO RESULT  $*"; exit 3; }; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
(cd "$work" && url=https://github.com/ardia-browser/ardia/releases/download/v$version && for part in "" -symbols; do curl -fsSL --retry 3 -O "$url/Ardia-$version-linux-x64$part.tar.xz"; done \
  && curl -fsSL --retry 3 -O "$url/Ardia-$version-linux-x64.tar.xz.sha256" && [ "$(cut -d' ' -f1 "Ardia-$version-linux-x64.tar.xz.sha256")" = "$(sha256sum "Ardia-$version-linux-x64.tar.xz" | cut -d' ' -f1)" ] \
  && mkdir nightly symbols && tar -xJf "Ardia-$version-linux-x64.tar.xz" -C nightly && tar -xJf "Ardia-$version-linux-x64-symbols.tar.xz" -C symbols) > "$work/nightly.log" 2>&1 & fetching=$!
quiet sudo apt-get update -qq
quiet sudo -E apt-get install -y -qq --no-install-recommends bpftrace dmsetup x11-utils xvfb gdb dbus gnome-keyring libsecret-1-0 libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri libegl1 fontconfig fonts-dejavu-core \
  fonts-noto-core fonts-noto-extra fonts-noto-ui-core fonts-noto-ui-extra fonts-noto-cjk fonts-noto-cjk-extra fonts-noto-color-emoji fonts-noto-mono \
  libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libxtst6 libxkbcommon-x11-0 libxcb-xkb1 libxcb-xinput0 libxinerama1 libxcursor1 libgbm1 libasound2t64 libgtk-3-0t64
wait "$fetching" || { cat "$work/nightly.log"; echo "NO RESULT  nightly.5 couldn't be fetched"; exit 3; }
bash "$here/../lost-work/make-app.sh" "$BASE" published "$AGENT_DOWNLOADS/$BASE_RUN/linux-ci-bins-x64" "$apps/main" > "$work/main.log" 2>&1 || { cat "$work/main.log"; echo "NO RESULT  the 1677fc5d08 app couldn't be made"; exit 3; }
cat "$work/main.log"; mv "$work/nightly/ardia" "$apps/nightly"
tar -I zstd -xf "$AGENT_DOWNLOADS/$BASE_RUN/linux-ci-bins-x64/linux-bins.tar.zst" -C "$work/symbols" libardia_app_host.so.debug
find "$work/symbols" -name '*.debug' | while read -r file; do
  id=$(readelf -n "$file" 2>/dev/null | sed -n 's/.*Build ID: //p' | awk 'NR == 1'); [ -z "$id" ] || sudo install -D -m 644 "$file" "/usr/lib/debug/.build-id/${id:0:2}/${id:2}.debug"
done
[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 0 ] || quiet sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
quiet sudo sysctl -w kernel.yama.ptrace_scope=0

sudo modprobe dm-delay 2>/dev/null || { quiet sudo -E apt-get install -y -qq "linux-modules-extra-$(uname -r)"; quiet sudo modprobe dm-delay; }
size=$(du -sm /usr/share/fonts | cut -f1); truncate -s "$((size * 13 / 10 + 200))M" "$work/fonts.img"
loop=$(sudo losetup --find --show "$work/fonts.img"); sectors=$(sudo blockdev --getsz "$loop")
quiet sudo dmsetup create slowfonts --table "0 $sectors delay $loop 0 0"
quiet sudo mkfs.ext4 -q -N 60000 /dev/mapper/slowfonts
sudo mkdir -p "$work/new"; sudo mount -o noatime /dev/mapper/slowfonts "$work/new"; sudo rmdir "$work/new/lost+found"; sudo cp -a /usr/share/fonts/. "$work/new/"; sudo umount "$work/new"
sudo mount -o noatime /dev/mapper/slowfonts /usr/share/fonts
quiet sudo fc-cache -f
sudo dmsetup suspend slowfonts; sudo dmsetup reload slowfonts --table "0 $sectors delay $loop 0 $delay"; sudo dmsetup resume slowfonts
probe=$(find /usr/share/fonts -name 'NotoSans-Regular.ttf' | awk 'NR == 1')
sudo python3 -I - "$probe" <<'PY'
import mmap, os, sys, time
file = os.open(sys.argv[1], os.O_RDONLY); os.posix_fadvise(file, 0, 0, os.POSIX_FADV_DONTNEED)
view = mmap.mmap(file, 0, prot=mmap.PROT_READ); start = time.monotonic(); view[0]; took = (time.monotonic() - start) * 1000
print(f"one page fault on the slow font disk takes {took:.1f} ms"); sys.exit(0 if took > 2 else 3)
PY
starts() {
  sleep 60 & local sleeper=$! log=$work/trace.log
  timeout -k 10 -s INT 15 sudo env BPFTRACE_MAX_STRLEN=160 bpftrace -q -B line "$1" "$sleeper" 1 > "$log" 2>&1 || true
  kill "$sleeper"; grep -q READY "$log" || { echo "NOTE  $(basename "$1") doesn't start here:"; grep -A1 ERROR "$log" | cut -c1-220 | awk 'NR <= 12'; return 1; }
}
bpftrace --version
export TRACE=$here/trace.bt
starts "$TRACE" || { TRACE=$here/trace-numbers.bt; starts "$TRACE" || { echo "NO RESULT  the kernel trace doesn't start"; exit 3; }; }
starts "$here/../lost-work/memory-trace.bt" && echo "the #13338 trace starts too" || true
echo "set up $(date -u +%T)"
status=0
XDG_DATA_HOME="$work/share" XDG_RUNTIME_DIR="$(mkdir -m 700 "$work/run"; mkdir "$work/share"; echo "$work/run")" \
  scripts/linux/keyring-session node "$here/font-wait.mjs" "$out" "$repo" "${ROUNDS:-3}" "$delay" "nightly.5=$apps/nightly" "1677fc5d08=$apps/main=index" || status=$?
echo "fonts exit $status, finished $(date -u +%T)"
for file in "$out"/stack-*-stack.txt; do [ -f "$file" ] && { echo "== $file"; grep -E '^(#|==)' "$file" | cut -c1-230 | awk 'NR <= 90'; }; done
for file in "$out"/[123]-*.trace "$out"/normal-*.trace; do [ -f "$file" ] && node "$here/split.mjs" "$file"; done | tee "$out/per-file.txt" || true
gzip -f "$out"/*.trace 2>/dev/null || true
