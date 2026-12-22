#!/usr/bin/env bash
set -uo pipefail
bad=0
fail() { echo "UNEXPECTED: $*"; bad=1; }
here=$(cd "$(dirname "$0")" && pwd)
logs=$(mktemp -d); saved=$(mktemp -d)
crates=(-p ardia-sync -p ardia-ui -p ardia-app)
errors() { grep -E "^(warning|error)" -A12 "$1" | cut -c1-240 | head -120; }
files=(crates/ardia-app/src/sync_engine/ui_bridge/paused.rs crates/ardia-app/src/sync_engine/ui_bridge.rs crates/ardia-app/src/sync_engine/unfinished_loads.rs crates/ardia-sync/src/choices.rs crates/ardia-sync/src/session_marks.rs crates/ardia-ui/src/settings/sync_sheets.rs crates/ardia-ui/src/tests/sync_sheets.rs)
for f in "${files[@]}"; do mkdir -p "$saved/$(dirname "$f")"; cp "$f" "$saved/$f"; done
take_out() {
  local f
  for f in "${files[@]}"; do cmp -s "$f" "$saved/$f" || { cp "$saved/$f" "$f"; touch "$f"; }; done
  python3 "$here/take_out.py" "$1" || { fail "set $1 can't be taken out"; exit 1; }
  cargo test --locked "${crates[@]}" --lib --test integration --no-run > "$logs/build" 2>&1 || { errors "$logs/build"; fail "set $1 doesn't build"; exit 1; }
  echo "set $1 built after $((SECONDS / 60)) min"
}
must_fail() {
  local reason=$1; shift
  if cargo test --locked "${crates[@]}" "$@" > "$logs/one" 2>&1; then
    fail "still passes: $*"
  elif grep -qF -- "$reason" "$logs/one"; then
    echo "ok, fails as expected: ${*: -1}: $reason"
  else
    errors "$logs/one"; grep "panicked at" -A7 "$logs/one" | head -40; fail "fails for another reason: $*"
  fi
}
echo "== A"
take_out A
must_fail "left: None" --test integration sync_now_that_never_finishes_a_round
must_fail "the sidebar never reads the document" --test integration a_paused_start_says_why
must_fail "Paused false" --lib two_minutes_alive
must_fail "timed out waiting" --test integration the_sidebar_gets_its_first_status
must_fail "no count is left" --test integration a_start_with_sync_off
must_fail "the empty session deleted" --lib an_empty_session_deletes_nothing
must_fail "the old message stays" --lib a_refused_delete_leads
echo "== B"
take_out B
must_fail "the shared data is still there" --test integration deleting_the_data_while_paused
must_fail "left: Ok(())" --lib deleting_without_the_key
must_fail "engine.stop_checked(true).is_err()" --lib deleting_the_data_behind_a_locked_keyring
must_fail "sync is off, but the next start would be paused" --test integration stop_syncing_without_the_key_ends
echo "== C"
take_out C
must_fail "the start after two crashed ones loaded sync" --test integration a_start_after_two_that_crashed_with_sync_loaded
must_fail "sync-phrase is outside the window" --lib a_refused_delete_leads
must_fail "sync-connect is outside the window" --lib a_pause_after_crashes
echo "took $((SECONDS / 60)) min $((SECONDS % 60)) s"
[ "$bad" = 0 ] && echo "ALL AS EXPECTED"
exit "$bad"
