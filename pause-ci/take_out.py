import sys

paused = "crates/ardia-app/src/sync_engine/ui_bridge/paused.rs"
bridge = "crates/ardia-app/src/sync_engine/ui_bridge.rs"
loads = "crates/ardia-app/src/sync_engine/unfinished_loads.rs"
choices = "crates/ardia-sync/src/choices.rs"
marks = "crates/ardia-sync/src/session_marks.rs"
sheets = "crates/ardia-ui/src/settings/sync_sheets.rs"
clicks = "crates/ardia-ui/src/tests/sync_sheets.rs"

sets = {
    "A": [
        (paused, 1, "sync_init.load == Load::Allowed;", "sync_init.load != Load::Undecided;"),
        (paused, 1, "matches!(load, Load::Allowed | Load::Resumed)", "matches!(load, Load::Allowed | Load::Resumed | Load::Paused)"),
        (paused, 1, "        Load::Paused => {}\n", "        Load::Paused => refresh(coordinator),\n"),
        (paused, 1, "if wanted && !paused {", "if wanted && paused {"),
        (bridge, 1, "if engine.status().state == SyncState::Off {", "if engine.status().state == SyncState::Unavailable {"),
        (marks, 1, "    if stale {\n", '    if stale && here == "never" {\n'),
        (sheets, 1, "            view.sync.failure = match answer {\n                SyncAnswer::Failed(problem) => Some(problem),\n                _ => None,\n            };",
         "            if let SyncAnswer::Failed(problem) = answer {\n                view.sync.failure = Some(problem);\n            }"),
    ],
    "B": [
        (choices, 2, "filter(|_| *delete_data)", "filter(|_| false)"),
        (choices, 1, "if delete_data && self.enabled()", "if false && self.enabled()"),
        (paused, 1, "SyncState::Updated | SyncState::Off)", "SyncState::Updated)"),
    ],
    "C": [
        (loads, 1, "const PAUSES_AT: u64 = 2;", "const PAUSES_AT: u64 = 99;"),
        (clicks, 1, "size(px(850.), px(1600.))", "size(px(900.), px(660.))"),
    ],
}

for path, times, old, new in sets[sys.argv[1]]:
    text = open(path).read()
    assert text.count(old) == times, (path, text.count(old), old)
    open(path, "w").write(text.replace(old, new))
