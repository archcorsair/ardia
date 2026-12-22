#!/usr/bin/env bash
set -euo pipefail
commit=$1 crate=$2 name=$3
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "NO RESULT  $commit isn't a full commit id"; exit 3; }
root=$PWD; work=$(mktemp -d); src=$work/src
git fetch -q --no-tags --depth 1 https://github.com/ardia-browser/ardia.git "$commit"; git worktree add -q --detach "$src" "$commit"
folder=${FONT_FOLDER:-/usr/share/fonts}; [ -d "$folder" ] || { echo "NO RESULT  no font folder at $folder"; exit 3; }
fonts=$(find -L "$folder" -type f \( -iname '*.ttf' -o -iname '*.otf' -o -iname '*.ttc' -o -iname '*.otc' \) | wc -l)
status=0; (cd "$src" && CARGO_TARGET_DIR="$root/target" cargo test --locked -p "$crate" -- "$name" --include-ignored --nocapture) > "$work/log" 2>&1 || status=$?
grep -E "^test |^test result|panicked at|^error|[0-9]+ (fonts|faces|styles)" "$work/log" | grep -v " 0 passed; 0 failed" | cut -c1-300 | awk 'NR <= 40' || true
ran=$(grep -cE "^test .*${name}.* \.\.\. (ok|FAILED)|^test .*${name}" "$work/log" || true)
if [ "$status" != 0 ]; then tail -40 "$work/log"; echo "WHOLE FONT SET  FAILED with $fonts font files installed"; exit 1; fi
[ "$ran" -gt 0 ] && grep -qE "^test result: ok\. [1-9][0-9]* passed" "$work/log" || { echo "NO RESULT  no test named $name ran in $crate"; exit 3; }
echo "WHOLE FONT SET  passed with $fonts font files installed ($name in $crate, commit ${commit:0:12})"
