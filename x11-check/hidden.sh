#!/usr/bin/env bash
set -uo pipefail
here=x11-check out=target/x11-check work=$(mktemp -d "$RUNNER_TEMP/hid.XXXXXX")
mkdir -p "$out"
finish() { echo "VERDICT $1 | $SECONDS s"; docker rm -f ardia-hypr >/dev/null 2>&1; exit 0; }
fetch() (
  set -euo pipefail
  mkdir -p "$work/$1"
  cd "$work/$1"
  curl -fsSL --retry 3 --connect-timeout 10 --max-time 400 -o "$4" "https://github.com/ardia-browser/$2/releases/download/$3/$4"
  curl -fsSL --retry 3 --connect-timeout 10 --max-time 60 -o "$4.sha256" "https://github.com/ardia-browser/$2/releases/download/$3/$4.sha256"
  sha256sum -c "$4.sha256"
  case "$4" in *.tar.*) tar -xf "$4" ;; esac
)
versions=(0.2.51 0.2.52 0.2.53-nightly.7) commands=(0.8.0 0.11.0) names=() jobs=()
for v in "${versions[@]}"; do fetch "$v" ardia "v$v" "Ardia-$v-linux-x64.tar.xz" & jobs+=($!) names+=("$v"); done
for c in "${commands[@]}"; do fetch "cli-$c" plugins "cli-v$c" "ardia-cli-$c-linux-x64.tar.gz" & jobs+=($!) names+=("the ardia command $c"); done
fetch deb ardia v0.2.53-nightly.7 Ardia-0.2.53-nightly.7-linux-x64.deb & jobs+=($!) names+=("the .deb")
for n in "${!jobs[@]}"; do wait "${jobs[n]}" || finish "NOT RUN, the download of ${names[n]}"; done
sudo sysctl -qw kernel.apparmor_restrict_unprivileged_userns=0
chmod -R a+rwX "$work" && chmod a+rx "$RUNNER_TEMP"
apps= clis=
for v in "${versions[@]}"; do apps+="${apps:+,}$v=$work/$v/ardia"; done
for c in "${commands[@]}"; do clis+="${clis:+,}$c=$(ls "$work/cli-$c"/*/bin/ardia)"; done

scripts/linux/apt-install.sh sway xwayland dbus gnome-keyring libxtst6 >"$out/packages-sway.log" 2>&1 || finish "NOT RUN, packages for sway"
TRIES=1 CHECK_SECONDS=200 node "$here/hidden.mjs" "0.2.53-nightly.7=$work/0.2.53-nightly.7/ardia" "$clis" "$out/tryout" sway 2>&1 | tee "$out/tryout.txt"
[ "${PIPESTATUS[0]}" = 0 ] || finish "NOT RUN, the tryout: $(grep -m1 '^NOT RUN' "$out/tryout.txt")"
hypr() {
  timeout -k 10 420 bash "$here/hypr.sh" start "$out/hyprland" "$(ls "$work/deb/"*.deb)" >"$out/start.txt" 2>&1 || { echo "VERDICT hyprland | NOT RUN, $(grep '^HYPRLAND' "$out/start.txt" | tail -1)" >"$out/hyprland.txt"; return; }
  CHECK_SECONDS=720 timeout -k 10 800 bash "$here/hypr.sh" run "$out/hyprland" "$apps" "$clis" >"$out/hyprland.txt" 2>&1
}
hypr &
CHECK_SECONDS=720 timeout -k 10 800 node "$here/hidden.mjs" "$apps" "$clis" "$out/sway" sway >"$out/sway.txt" 2>&1 &
wait
cat "$out/hyprland.txt" "$out/sway.txt" | grep -v '^ANSWER'
echo "== answers"
cat "$out/hyprland.txt" "$out/sway.txt" | grep '^ANSWER'
finish "$(grep -h '^VERDICT' "$out/hyprland.txt" "$out/sway.txt" | cut -c9- | paste -sd ';' -)"
