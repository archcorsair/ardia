#!/usr/bin/env bash
set -euo pipefail
export ARDIA_ARCH=arm64 GPUI_ALLOW_DIRTY=1
root=$PWD work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/launch-builds.XXXXXX") out=$PWD/target/launch-builds
min_macos=$(sed -n 's/^ARDIA_MIN_MACOS=//p' version.env)
rm -rf "$out"; mkdir -p "$out"
framework=$(scripts/build-gpui-macos.sh --release --print-framework | tail -1)
build() {
  mkdir -p "$work/$1"
  scripts/release/gpui-archive.sh "$work/$1" "$framework" "$root/target" 0.2.99 29900 stable "$min_macos" > "$work/$1.log" 2>&1 || { tail -40 "$work/$1.log"; tail -40 "$work/$1/gpui-build.log"; exit 1; }
  echo "BUILT $1 $(date -u +%T) $(shasum -a 256 "$work/$1/Ardia.xcarchive/Products/Applications/Ardia.app/Contents/MacOS/Ardia" | cut -c1-16)"
}
app() { echo "$work/$1/Ardia.xcarchive/Products/Applications/Ardia.app"; }
build main
tar -czf "$out/main.app.tar.gz" -C "$(dirname "$(app main)")" Ardia.app
for change in undo sparkle; do
  git apply "launch-builds/$change.patch"
  build $change
  gzip -c "$(app $change)/Contents/MacOS/Ardia" > "$out/$change.gz"
  git apply -R "launch-builds/$change.patch"
done
git rev-parse HEAD > "$out/commit"
ls -l "$out"
