BUDGET=${BUDGET:-6000}
out=$PWD/$OUT; logs=$out/logs; mkdir -p "$logs"
times=$out/times.txt; results=$out/results.txt; : > "$times"; : > "$results"
at() { date +%H:%M:%S; }
left() { echo $((BUDGET - SECONDS)); }
note() { echo "RESULT $1: $2" | tee -a "$results"; }
hanging() {
  local log=$1 name
  sed -nE 's/^test (.*) has been running for over 60 seconds$/\1/p' "$log" | sort -u | while read -r name; do
    grep -qE "^test $name \.\.\. (ok|FAILED|ignored)" "$log" || echo "HANGING: $name"
  done
}
step() {
  local name=$1 limit=$2 log=$logs/$1.log from status=0 room; shift 2
  room=$(left); [ "$room" -lt "$limit" ] && limit=$room
  if [ "$limit" -lt 45 ]; then note "$name" "NOT RUN, no time left"; echo "$name - - not run" >> "$times"; return 125; fi
  from=$SECONDS; echo "=== $(at) START $name (limit $limit s)"
  scripts/agent/deadline --timeout "$limit" -- "$@" > "$log" 2>&1 || status=$?
  echo "$name $(date -d "@$(($(date +%s) - SECONDS + from))" +%H:%M:%S) $(at) $((SECONDS - from))s" >> "$times"
  case $status in
    0) note "$name" passed ;;
    124) note "$name" "OUT OF TIME after $limit s"; hanging "$log" | tee -a "$results" ;;
    *) note "$name" "failed ($status)" ;;
  esac
  echo "=== $(at) END $name, $((SECONDS - from)) s"
  return $status
}
summary() {
  trap - EXIT
  echo "=== $(at) SUMMARY after $SECONDS s"; column -t "$times" 2>/dev/null || cat "$times"; cat "$results"
  if grep -qvE ': passed$' "$results"; then echo "VERDICT SOMETHING FAILED OR DID NOT RUN (the job still ends green so that the results come back)"; else echo "VERDICT all passed"; fi
  ls -R "$out" | head -80
  exit 0
}
trap summary EXIT
failed_in() { grep -E '^test .* \.\.\. FAILED' "$1" | sed -E 's/^test (.*::)?([a-z0-9_]+) \.\.\. FAILED.*/\2/' | sort; }
counts() { grep -hE '^test result' "$@" | awk '{ passed += $4; failed += $6; ignored += $8 } END { printf "COUNT %d passed, %d failed, %d ignored\n", passed, failed, ignored }'; }
ran_ok() {
  local log=$1 name; shift
  for name in "$@"; do
    if grep -qE "^test (.*::)?$name \.\.\. ok" "$log"; then note "ran: $name" passed; else note "ran: $name" "failed (no pass in the log)"; fi
  done
}
prove() {
  local crate=$1 filter=$2 part=$3 because=$4 with=$5 log=$logs/without-$3.log status=0 name; shift 5
  git apply "$KIT/undo/$part.patch" || { note "without $part" "failed (the patch doesn't apply)"; return; }
  step "run-without-$part" 480 cargo test --locked -p "$crate" --lib "$filter" > /tmp/quiet 2>&1; local code=$?
  git apply -R "$KIT/undo/$part.patch"
  sed -i "/^RESULT run-without-$part: /d" "$results"
  mv "$logs/run-without-$part.log" "$log" 2>/dev/null
  if [ $code = 124 ] || [ $code = 125 ]; then note "without $part" "NOT PROVEN, out of time"; hanging "$log" | tee -a "$results"; return; fi
  if ! grep -qE '^test result' "$log"; then grep -E -A6 '^error' "$log" | head -40; note "without $part" "failed (the tests didn't run)"; return; fi
  if [ "$(failed_in "$log")" = "$(printf '%s\n' "$@" | sort)" ]; then echo "$part: exactly these fail without it: $*"; else echo "$part: other tests fail than expected:"; failed_in "$log"; status=1; fi
  for name in "$@"; do
    grep -qE "^test (.*::)?$name \.\.\. ok" "$with" || { echo "  $name has no pass with the fix"; status=1; }
    grep -A5 "::$name' .*panicked" "$log" | grep -v '^test ' | head -5
  done
  grep -qE "$because" "$log" || { echo "$part: not the expected reason '$because'"; status=1; }
  if [ $status = 0 ]; then note "without $part" passed; else note "without $part" "failed (not proven)"; fi
}
desktop() {
  v=0.2.53-nightly.5 sum=d2c8eefbc9131598909d1318bd2109e6b4a82da1e8ddb9c327402af12863b66c
  w=$HOME/pe; film=$HOME/film; mkdir -p "$w/before" "$film"
  step packages 900 sudo apt-get install -y -q xvfb x11-utils xauth ffmpeg xdotool gnome-keyring at-spi2-core dbus-bin python3-gi gir1.2-atspi-2.0 libpam-modules-bin mesa-vulkan-drivers || tail -20 "$logs/packages.log"
  step nightly 900 bash -c "curl -fsSL -o '$w/a.tar.xz' 'https://github.com/ardia-browser/ardia/releases/download/v$v/Ardia-$v-linux-x64.tar.xz' && echo '$sum  $w/a.tar.xz' | sha256sum -c && tar -xJf '$w/a.tar.xz' -C '$w/before' --strip-components=1"
  cp -a scripts "$film/"; cp "$KIT/a11y_tree.py" "$KIT/announcements.py" "$film/scripts/linux/"
  python3 "$KIT/drivers.py" "$KIT" "$film/scripts"
  login=$(openssl rand -hex 16); echo "::add-mask::$login"
  printf '%s:%s\n' "$(id -un)" "$login" | sudo chpasswd
}
look() {
  local script=$1 side=$2
  if [ ! -d "$w/$side" ]; then note "$script $side" "NOT RUN, there is no app"; return; fi
  ARDIA_LOGIN_PASSWORD=$login step "$script-$side" 480 node "$film/scripts/$script.mjs" "$w/$side" "$out/$script/$side" "$side"
  if grep -q "$login" "$logs/$script-$side.log"; then : > "$logs/$script-$side.log"; note "$script $side log" "failed (it held the login password)"; else cat "$logs/$script-$side.log"; fi
}
