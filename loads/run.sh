set -uo pipefail
out=$PWD/target/loads; apps=$PWD/target/apps; mkdir -p "$out" "$apps"
echo "machine $(nproc) cores, $(lscpu | sed -n 's/^Model name: *//p'), started $(date -u +%T)"
quiet() { "$@" > "$out/setup.log" 2>&1 || { tail -30 "$out/setup.log"; echo "NO RESULT  $*"; exit 3; }; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
quiet sudo apt-get update -qq
quiet sudo -E apt-get install -y -qq --no-install-recommends gdb xvfb xauth dbus gnome-keyring libsecret-1-0 libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri libegl1 fonts-dejavu-core libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libxtst6 libxkbcommon0 libxkbcommon-x11-0 libxcb-xkb1 libxcb-xinput0 libxinerama1 libxcursor1 libgbm1 libasound2t64 libgtk-3-0t64
quiet sudo sysctl -w kernel.yama.ptrace_scope=0 kernel.apparmor_restrict_unprivileged_userns=0
mkdir -p "$RUNNER_TEMP/saved"; tar -xzf "$(ls "$AGENT_DOWNLOADS"/*/*/artifact.tgz | head -1)" -C "$RUNNER_TEMP/saved"
saved=$(find "$RUNNER_TEMP/saved" -name apps.tar.zst | head -1); [ -n "$saved" ] || { echo "NO RESULT  the saved apps aren't there"; exit 3; }
echo "3a4dd28a196c66e4fb48073dd7adc2f9ca3fb0aef8c95d7916954142b0d2500d  $saved" | sha256sum -c --quiet || { echo "NO RESULT  the saved apps are not F8's"; exit 3; }
tar -I zstd -xf "$saved" -C "$apps"; cp -a "$apps/without" "$apps/copy"
declare -A folder=([main]=without [copy]=copy [batch]=with-fix)
orders=("main copy batch" "copy batch main" "batch main copy" "batch copy main" "main batch copy" "copy main batch")
for round in $(seq 1 "${ROUNDS:-12}"); do
  [ "$SECONDS" -lt "${LIMIT:-5400}" ] || { echo "time is up before round $round"; break; }
  args=(); for name in ${orders[$(((round - 1) % 6))]}; do args+=("$name=$apps/${folder[$name]}"); done
  node loads/loads.mjs --out "$out/r$round" --loads 1 "${args[@]}" > "$out/r$round.log" 2>&1; echo "round $round exit $? after $SECONDS s: ${orders[$(((round - 1) % 6))]}"
  grep -E "^(SLOW LOAD|FAILED)" "$out/r$round.log" | cut -c1-200
done
node loads/verdict.mjs "$out"
