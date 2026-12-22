set -uo pipefail
root=$PWD; mkdir -p target; f=crates/ardia-sync/src/vault_cloud/hydration.rs; cp "$f" target/new.rs
build() { cargo test -p ardia-sync --lib --no-run 2>&1 | tee target/build.log | grep -E "^error|Executable"; local b; b=$(sed -n 's/.*Executable .*(\(.*\))/\1/p' target/build.log | tail -1 | tr '\\' '/'); case $b in /*|[A-Za-z]:*) ;; *) b=$root/$b;; esac; cp "$b" "target/$1.exe"; }
build new; cp hydration-main.rs.txt "$f"; build old; cp target/new.rs "$f"
n=$(nproc); busy=(); for i in $(seq $((n * 3))); do (while :; do :; done) & busy+=($!); done
echo "== $n processors, ${#busy[@]} busy loops"
for v in old new; do
  good=0; bad=0; s=$SECONDS
  for r in 1 2 3 4; do pids=(); for i in $(seq 6); do (cd crates/ardia-sync && "$root/target/$v.exe" vault_cloud::hydration > "$root/target/$v-$r-$i" 2>&1) & pids+=($!); done; for p in "${pids[@]}"; do if wait "$p"; then good=$((good+1)); else bad=$((bad+1)); fi; done; done
  echo "$v: good $good bad $bad in $((SECONDS - s)) s; slowest $(grep -hoE 'finished in [0-9.]+s' target/$v-* | sort -k3 -V | tail -1)"; grep -hE "\.\.\. FAILED" target/$v-* | sort | uniq -c
  [ "$v" = old ] || result=$bad
done
kill "${busy[@]}" 2>/dev/null; wait 2>/dev/null
perl -0pi -e 's/state\.pending\.pop_front\(\)\.inspect/None::<PathBuf>.inspect/; s/from_secs\(120\)/from_secs(3)/' "$f"; cmp -s "$f" target/new.rs && echo "BREAK NOT APPLIED"
build stuck; echo "== the queue never goes on (limit cut to 3 s)"; (cd crates/ardia-sync && "$root/target/stuck.exe" vault_cloud::hydration 2>&1 | grep -E "test result|FAILED|never")
cp target/new.rs "$f"; exit "$result"
