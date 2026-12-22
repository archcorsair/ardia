#!/usr/bin/env bash
set -uo pipefail
echo "machine $(nproc) cores, $(free -g | awk '/^Mem/ {print $2}') GiB, swap $(free -g | awk '/^Swap/ {print $2}') GiB, started $(date -u +%T)"
EXTRA_PACKAGES="sway xwayland grim bpftrace fonts-noto-core fonts-noto-extra fonts-noto-ui-core fonts-noto-ui-extra fonts-noto-cjk fonts-noto-color-emoji" SCRIPT=graphics-run.mjs \
  bash probe/lost-work/run.sh nightly:0.2.53-nightly.5 target/graphics/squeeze --squeeze yes --minutes "${MINUTES:-40}"
echo "squeeze exit $?, finished $(date -u +%T)"
