set -uo pipefail
KIT=ci-turn OUT=target/turn BUDGET=6300
. "$KIT/steps.sh"
v=0.2.53-nightly.7 sum=a7b8cd01dff340e34a0f59bfb66f17d758f73987ce1384246cdaa3fd87ec77e5 w=$HOME/pe
mkdir -p "$w/old"
errors() { grep -E -A14 "^(error|warning: unused)|panicked at|^failures:" "$logs/$1.log" | head -70; }
step packages 600 sudo apt-get install -y -q xvfb x11-utils xauth gnome-keyring at-spi2-core dbus-bin libpam-modules-bin mesa-vulkan-drivers sway wtype grim libxtst6 || tail -20 "$logs/packages.log"
step nightly 600 bash -c "curl -fsSL -o '$w/a.tar.xz' 'https://github.com/ardia-browser/ardia/releases/download/v$v/Ardia-$v-linux-x64.tar.xz' && echo '$sum  $w/a.tar.xz' | sha256sum -c && tar -xJf '$w/a.tar.xz' -C '$w/old' --strip-components=1"
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 > /dev/null
nproc; lscpu | grep "Model name"
attached() { GPUI_ATTACHED_REQUIRE_DISPLAY=1 xvfb-run -a -s "-screen 0 1280x1024x24 -noreset" cargo test --locked -p gpui_platform --features x11 --test attached_linux; }
export -f attached
export GPUI_ATTACHED_REQUIRE_DISPLAY=1
for name in fmt lint; do step $name 600 scripts/gpui-checks.sh --crates gpui_linux,gpui_platform $name || errors $name; done
if step tests 1500 cargo test --locked -p gpui_linux --features x11,wayland --lib; then :; else errors tests; fi
ran_ok "$logs/tests.log" whichever_end_comes_second_ends_nothing an_end_left_from_an_earlier_turn_doesnt_end_the_next_one a_late_frame_lets_the_hosts_waiting_work_run_before_the_next_one a_frame_that_is_on_time_changes_nothing_for_the_host a_timer_set_for_later_doesnt_count_as_due_again without_a_limit_the_loop_never_steps_back a_loop_that_steps_back_always_comes_back quitting_while_the_loop_steps_back_leaves_no_watch_and_no_turn
step attached 900 bash -c attached || errors attached
step clippy 1200 cargo clippy --locked --no-deps -p gpui_linux -p gpui_platform --features gpui_linux/x11,gpui_linux/wayland,gpui_platform/x11,gpui_platform/wayland --all-targets -- -D warnings || errors clippy
counts "$logs/tests.log"
echo "=== WITHOUT THE FIX these must fail"
P=third_party/gpui/gpui_linux/src/linux/platform.rs; cp $P /tmp/platform.rs
sed -i 's/} else if attached.watch.get().is_some() \&\& is_readable(attached.fd) {/} else if false \&\& attached.watch.get().is_some() \&\& is_readable(attached.fd) {/' $P; cmp -s $P /tmp/platform.rs && note undo "failed (nothing was undone)"
step undone-tests 600 cargo test --locked -p gpui_linux --features x11,wayland --lib linux::platform; failed_in "$logs/undone-tests.log" | tee /tmp/undone; sed -i '/^RESULT undone-tests: /d' "$results"
grep -q a_late_frame_lets_the_hosts_waiting_work_run_before_the_next_one /tmp/undone && note "without the pause the unit test fails" passed || note "without the pause the unit test fails" "failed (it passed)"
step undone-attached 600 bash -c attached; sed -i '/^RESULT undone-attached: /d' "$results"; grep -A3 "panicked at" "$logs/undone-attached.log" | head -6
grep -q "lets the host's work run first" "$logs/undone-attached.log" && note "without the pause the X11 test fails" passed || note "without the pause the X11 test fails" "failed (another reason or none)"
cp /tmp/platform.rs $P
echo "=== THE APP, with the job's own log lines; 'old' is the same build with the pause switched off"
step instrument 60 python3 "$KIT/instrument.py" || cat "$logs/instrument.log"
step app-build 2700 bash -c 'set -o pipefail; scripts/linux/build-gpui.sh app-lib --cpu x64 --native | tail -1 > /tmp/lib.path' || errors app-build
lib=$(cat /tmp/lib.path 2>/dev/null)
if [ ! -f "$lib" ]; then note measuring "NOT RUN, there is no app"; exit; fi
cp -a "$w/old" "$w/new" && cp "$lib" "$w/new/lib/ardia/libardia_app.so"
cp "$KIT/measure.mjs" ./measure-hold.mjs; cp "$KIT/pace.mjs" ./pace.mjs
smoke() { local name=$1 app=$2; shift 2; step "$name" 420 env "$@" node scripts/linux/smoke-gpui.mjs --app "$w/$app" --out "$w/smoke/$name" --require-ubo --no-features --no-menu; grep -hE "went ahead before|smoke-gpui.mjs:" "$logs/$name.log" | cut -c1-220 | head -3; }
echo "=== PACKAGE TEST"
smoke smoke-old-slow old LP_NUM_THREADS=1; sed -i 's/^RESULT smoke-old-slow: failed.*/RESULT the package test fails on nightly.7 with slow drawing: passed/; s/^RESULT smoke-old-slow: passed/RESULT the package test fails on nightly.7 with slow drawing: failed (it passed)/' "$results"
smoke smoke-new-slow new LP_NUM_THREADS=1
for n in 1 2 3; do smoke smoke-new-normal-$n new NOTHING=1; done
hold() { step "$1" 150 node measure-hold.mjs "$w/new" "$out" "$1" "$2"; }
echo "=== HOLD"
for n in 1 2 3; do for side in old new; do hold hold-x11-slow-$side-$n sandbox+keyring+slowdraw+$side; hold hold-x11-normal-$side-$n sandbox+keyring+$side; done; done
for n in 1 2; do for side in old new; do hold hold-wayland-slow-$side-$n wayland+slowdraw+$side; done; done
for side in old new; do hold hold-wayland-normal-$side-1 wayland+$side; done
for f in "$logs"/hold-*.log; do n=$(basename "$f" .log); echo "HOLD $n | $(node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log("first line of code after",Math.round(c.T0-c.began),"ms, own start",c.allReady)}catch{console.log("no answer")}' "$out/$n-background.json") | $(grep -q "navigation hold" "$f" && echo "HOLD RAN OUT" || echo "hold fine") | $(grep -oE 'page "[a-z-]+" reports: own request [a-z]+, ad request [a-z]+' "$f" | sed 's/ reports: own request loaded,//' | tr '\n' ';') $(grep -oE "STOPPED.{0,160}" "$f" | head -1)"; done
echo "=== PACE"
pace() { step "$1" 240 node pace.mjs "$w/new" "$out" "$1" "$2"; grep -hE "^(PACE|STOPPED)" "$logs/$1.log" || tail -5 "$logs/$1.log"; }
for system in x11 wayland; do for draw in normal slowdraw; do for side in old new; do pace pace-$system-$draw-$side $system+$draw+$side; done; done; done
rm -f "$out"/*-samples.json "$out"/*-ardia.log
