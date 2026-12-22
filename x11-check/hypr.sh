#!/usr/bin/env bash
set -uo pipefail
step=$1 out=$2 deb=${3:-}
name=ardia-hypr
case "$step" in
  start)
    mkdir -p "$out"
    command -v docker >/dev/null || { echo "HYPRLAND | not run: no docker here"; exit 4; }
    modinfo vkms >/dev/null 2>&1 || sudo timeout 100 apt-get install -y -qq --no-install-recommends "linux-modules-extra-$(uname -r)" >"$out/modules.log" 2>&1
    sudo timeout 30 modprobe vkms || { echo "HYPRLAND | not run: packages, vkms isn't there"; exit 4; }
    sleep 1
    card=
    for d in /sys/class/drm/card[0-9]; do [ "$(basename "$(readlink -f "$d/device/driver" 2>/dev/null)")" = vkms ] && card=/dev/dri/$(basename "$d"); done
    if [ -z "$card" ]; then
      for d in /dev/dri/card*; do sudo timeout 10 python3 -I x11-check/drm.py x 2>/dev/null | grep -q "^$d: driver vkms" && card=$d; done
    fi
    [ -n "$card" ] || { echo "HYPRLAND | not run: vkms gave no display device"; exit 4; }
    sudo chmod a+rw "$card"
    echo "vkms is $card"
    timeout 150 docker run -d --name "$name" --privileged --shm-size 2g --network host -v /dev:/dev -v /run/udev:/run/udev:ro -v "$PWD:$PWD" -v "$RUNNER_TEMP:$RUNNER_TEMP" -v "$(readlink -f "$(command -v node)"):/usr/local/bin/node:ro" -w "$PWD" -e "AQ_DRM_DEVICES=$card" -e LIBSEAT_BACKEND=seatd -e SEATD_VTBOUND=0 ubuntu:26.04 sleep infinity >"$out/docker.log" 2>&1 || { echo "HYPRLAND | not run: the container didn't start: $(tail -1 "$out/docker.log")"; exit 4; }
    docker exec "$name" bash -c "export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq --no-install-recommends hyprland xwayland seatd grim dbus gnome-keyring python3 python3-xlib x11-utils libxkbcommon-tools libxtst6 procps '$deb' && useradd -M -u $(id -u) tester" >"$out/packages.log" 2>&1 || { echo "HYPRLAND | not run: packages: $(tail -1 "$out/packages.log" | cut -c1-200)"; exit 4; }
    docker exec -d "$name" bash -c "exec seatd -u tester >'$PWD/$out/seatd.log' 2>&1"
    docker exec "$name" bash -c 'Hyprland --version | head -1'
    ;;
  run)
    docker exec -u tester -e HOME=/tmp -e "CHECK_SECONDS=${CHECK_SECONDS:-600}" -e "TRIES=${TRIES:-3}" "$name" node x11-check/hidden.mjs "$3" "$4" "$out" hyprland
    ;;
esac
