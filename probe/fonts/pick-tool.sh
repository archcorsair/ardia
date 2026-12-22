#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); device=$1; work=$(mktemp -d)
mapfile -t files < <(find /usr/share/fonts -name '*.ttf' -size +60k | sort | awk 'NR % 20 == 0' | awk 'NR <= 60')
run() { case "$1" in *.py) exec sudo -n python3 -I "$1" "$2" "$3" ;; *) exec sudo -n env BPFTRACE_STRLEN=160 BPFTRACE_MAX_STRLEN=160 bpftrace -B line "$1" "$2" "$3" ;; esac; }
for tool in "$here/trace.bt" "$here/trace-numbers.bt" "$here/sampler.py"; do
  python3 -I - "${files[@]}" <<'PY'
import os, sys
for name in sys.argv[1:]:
    file = os.open(name, os.O_RDONLY); os.posix_fadvise(file, 0, 0, os.POSIX_FADV_DONTNEED); os.close(file)
PY
  python3 -I "$here/known-reader.py" "${files[@]}" & reader=$!
  until [ "$(awk '/^State/ {print $2}' "/proc/$reader/status" 2>/dev/null)" = T ]; do sleep 0.02; done
  (run "$tool" "$reader" "$device") > "$work/said" 2> "$work/problem" & watcher=$!
  for _ in $(seq 150); do grep -q READY "$work/said" && break; kill -0 "$watcher" 2>/dev/null || break; sleep 0.1; done
  kill -CONT "$reader"; wait "$reader"; sleep 0.5
  sudo pkill -INT -x bpftrace; sudo pkill -INT -f "[s]ampler\.py"; wait "$watcher" 2>/dev/null
  if python3 -I - "$work/said" "$device" "${#files[@]}" <<'PY'
import sys
path, device, wanted = sys.argv[1], sys.argv[2], int(sys.argv[3])
rows = [line.split(' ', 5) for line in open(path) if line.startswith('F ')]
rows = [row for row in rows if row[3] == device and int(row[2]) >= 500_000]
files, waited = len({row[4] for row in rows}), sum(int(row[2]) for row in rows) / 1e6
print(f'      saw {files} of {wanted} files, {len(rows)} waits, {waited:.0f} ms (about {wanted * 2} waits and {wanted * 10} ms expected)', file=sys.stderr)
sys.exit(0 if files >= wanted * 0.9 and wanted * 6 <= waited <= wanted * 20 else 1)
PY
  then echo "TOOL  $(basename "$tool") gives the right answer on a program with known reads" >&2; echo "$tool"; exit 0; fi
  echo "NOTE  $(basename "$tool") doesn't: it said:" >&2; { grep -v deprecated "$work/problem"; grep -vE '^[FRODTX] ' "$work/said"; } | cut -c1-240 | awk 'NR <= 8 { print "      " $0 }' >&2
done
exit 1
