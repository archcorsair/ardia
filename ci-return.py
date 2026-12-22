import base64, importlib.machinery, importlib.util, os, pathlib, re, subprocess, time
loader = importlib.machinery.SourceFileLoader("film", "scripts/agent/film-android")
film = importlib.util.module_from_spec(importlib.util.spec_from_loader("film", loader)); loader.exec_module(film)
assert film.on_a_github_hosted_runner()
film.OUT.mkdir(parents=True, exist_ok=True)
sdk = pathlib.Path(os.environ["ANDROID_HOME"])
os.environ["PATH"] = f"{sdk / 'platform-tools'}:{pathlib.Path.home() / '.cargo/bin'}:{os.environ['PATH']}"
os.environ.update(JAVA_HOME=os.environ["JAVA_HOME_17_X64"], ARDIA_MOBILE_PROFILE="mobile-ci")
film.run(["sudo", "chmod", "666", "/dev/kvm"]); film.run(["sudo", "rm", "-rf", "/usr/share/dotnet", "/opt/ghc", "/usr/local/share/boost"])
prepare, device = film.PREPARE_SOURCE.read_text(), film.Device()
image = film.install_sdk(sdk, "35")
import subprocess as sp
gradle = film.ROOT / "apps/android/app/build.gradle.kts"; gradle_kept = gradle.read_text()
builds = {"with the fix": film.build("after", prepare)}
film.run(["./gradlew", "--stop"], film.OUT / "stop.log", cwd=film.ROOT / "apps/android")
film.boot(sdk, image, device)
film.until(lambda: "launcher" in device.shell("dumpsys window | grep mCurrentFocus", may_fail=True).lower(), 90)
shots = film.OUT / "tabs"
def do(verb, value=""):
    try: problem = device.step(verb, value, shots)
    except film.DeviceError as error: problem = str(error)
    if problem: print("STEP", verb, value, "->", problem[:300])
    return not problem
def texts(): return [t for n in device.screen().iter("node") for t in (n.get("content-desc"), n.get("text")) if t]
def loaded(): return "Example Domain" in texts()
def fresh():
    film.prepare_app(device, "after", apks, [])
    device.shell("logcat -c", may_fail=True)
    for _ in range(5):
        do("open", "https://example.com/")
        if film.until(loaded, 25): return
    raise RuntimeError("example.com never loaded")
def discards(): return re.findall(r"(discard \S+ at scroll|makeLive \S+)", device.shell("logcat -d", 60, may_fail=True))
print("ONLY WITH THE FIX")
apks = builds["with the fix"]; shots = film.OUT / "return"
def log(): return re.findall(r"((?:discard|recreate) \S+[^\r\n]{0,70})", device.shell("logcat -d -s ArdiaPages:I", 60, may_fail=True))
def fill(count=7):
    for n in range(1, count + 1): do("open", f"https://example.org/?n={n}"); do("wait", "2")
def switch(letters, host):
    do("tap", "Tabs, "); do("wait", "1"); do("tap", "New Tab"); do("wait", "2")
    for l in letters: device.shell(f"input text {l}"); time.sleep(0.6)
    time.sleep(2); return do("tap", f"Switch to Tab · {host}")
def seen(): return [(n.get("text")[:40], n.get("bounds")) for n in device.screen().iter("node") if n.get("text") and "EditText" not in n.get("class", "")][:6]
print("CASE 6: no network")
fresh()
for n in range(1, 8): do("open", f"https://www.iana.org/help/example-domains?n={n}"); do("wait", "2")
print("  log:", log()); device.shell("svc wifi disable; svc data disable", may_fail=True); time.sleep(4)
switch("ex", "example.com"); time.sleep(10); print("  offline:", texts()[:14], "| log:", log()); do("shot", "offline")
device.shell("svc wifi enable; svc data enable", may_fail=True); time.sleep(8)
print("CASE 5: playing media")
VIDEO = "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3"
film.prepare_app(device, "after", apks, []); device.shell("logcat -c", may_fail=True)
device.start(f"-a android.intent.action.VIEW -d '{VIDEO}' -p {film.PACKAGE}"); time.sleep(12)
def playing():
    sessions = re.findall(r"state=(\w+\(\d\)|\d), position=(\d+)", device.shell("dumpsys media_session", 60, may_fail=True))[:2]
    players = [l.strip()[-150:] for l in device.shell("dumpsys audio", 60, may_fail=True).splitlines() if "state:started" in l]
    return sessions, len(players), players[:2]
time.sleep(4); first = playing(); print("  playing by itself:", first); do("shot", "video-opened")
if not first[1]: device.shell("input tap 540 1100"); time.sleep(1); device.shell("input tap 540 1100"); time.sleep(5); print("  after tapping:", playing())
do("shot", "playing")
for n in range(1, 9): do("open", f"https://example.org/?n={n}"); do("wait", "1")
print("  after eight more tabs:", playing(), "| log:", log()); do("shot", "still-playing")
switch("sound", "soundhelix.com") or switch("sound", "www.soundhelix.com"); time.sleep(5); print("  back on it:", playing(), "| log:", log()); do("shot", "back-on-video")
device.adb("emu", "kill", may_fail=True)
