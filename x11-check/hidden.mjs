import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CONTROL_PROTOCOL, RUN_MARKER, SOCKET_NAME, isTransientStartupTimeout, resolveAppLayout, seedSession, statusReady, tryConnectUnix, watchProcessFamily } from "../scripts/linux/smoke-gpui.mjs";

const [apps, clis, out, desktop] = process.argv.slice(2);
const pairs = (text) => Object.fromEntries(text.split(",").map((pair) => pair.split("=")));
const [APPS, CLIS] = [pairs(apps), pairs(clis)];
const TRIES = Number(process.env.TRIES ?? 3);
const ended = Date.now() + Number(process.env.CHECK_SECONDS ?? 600) * 1000;
const BACKENDS = ["wayland", "x11"];
const ASKS = ["open with 0.8.0", "open with 0.11.0", "set viewport with 0.11.0", "GitHub check"];
const rows = [];
const short = (text, n = 330) => String(text ?? "").trim().replace(/\s+/g, " ").slice(0, n);

async function once(version, backend) {
  const row = { version, backend, tries: [] };
  rows.push(row);
  const file = join(out, `${desktop}-${version}-${backend}`);
  const scratch = mkdtempSync(join(tmpdir(), "hid-"));
  const marker = randomUUID();
  const env = { ...process.env, GSETTINGS_BACKEND: "memory", LC_ALL: "C.UTF-8", RUST_LOG: "info", XDG_SESSION_TYPE: "wayland", XDG_CURRENT_DESKTOP: desktop === "hyprland" ? "Hyprland" : "sway", WLR_BACKENDS: "headless", WLR_RENDERER: "pixman", WLR_LIBINPUT_NO_DEVICES: "1", [RUN_MARKER]: marker };
  for (const n of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "GNOME_KEYRING_CONTROL", "ARDIA_BACKGROUND", "ARDIA_TEST", "XMODIFIERS"]) delete env[n];
  for (const [n, d] of Object.entries({ HOME: "home", XDG_RUNTIME_DIR: "run", XDG_CONFIG_HOME: "config", XDG_DATA_HOME: "share", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state", ARDIA_DATA_DIR: "data" })) mkdirSync((env[n] = join(scratch, d)), { mode: 0o700 });
  const seen = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/loaded") seen.push(url.searchParams.get("n"));
    const n = url.searchParams.get("n");
    res.writeHead(url.pathname === "/page" ? 200 : 204, { "Content-Type": "text/html", "Cache-Control": "no-store" });
    res.end(url.pathname === "/page" ? `<!doctype html><title>Hidden check ${n}</title><h1>Marker ${n} is here</h1><script>addEventListener("load",()=>fetch("/loaded?n=${n}"))</script>` : undefined);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  let family = null;
  let client = null;
  const begin = (name, command, args, { stdio, cwd, env: own = env } = {}) => {
    const log = openSync(`${file}.${name}.log`, "a");
    const proc = spawn(command, args, { env: own, cwd, detached: true, stdio: stdio?.(log) ?? ["ignore", log, log] });
    closeSync(log);
    proc.on("error", (error) => (row.error ??= `${name} didn't start: ${error.message}`));
    if (!family && proc.pid) family = watchProcessFamily(proc.pid, { marker });
    return proc;
  };
  const wait = async (what, ms, probe) => {
    for (const end = Date.now() + ms; ; await sleep(50)) {
      const found = await probe();
      if (found) return found;
      if (row.error) throw new Error(row.error);
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    }
  };
  const tool = (c, a, input) => spawnSync(c, a, { env, input, encoding: "utf8", timeout: 10_000 });
  try {
    let text = "";
    begin("dbus", "dbus-daemon", ["--session", "--nofork", "--print-address=3"], { stdio: (log) => ["ignore", log, log, "pipe"] }).stdio[3].on("data", (c) => (text += c));
    env.DBUS_SESSION_BUS_ADDRESS = (await wait("dbus", 10_000, () => /^(.+)\n/.exec(text)))[1];
    const exported = join(scratch, "desktop.env");
    if (desktop === "hyprland") {
      const config = join(scratch, "hyprland.conf");
      writeFileSync(config, `monitor=,1280x1024@60,0x0,1\nexec-once = env > ${exported}\nanimations {\n  enabled = false\n}\nmisc {\n  disable_hyprland_logo = true\n  disable_splash_rendering = true\n}\necosystem {\n  no_update_news = true\n  no_donation_nag = true\n}\ndebug {\n  disable_logs = false\n}\n`);
      begin("desktop", "Hyprland", ["-c", config]);
    } else {
      const config = join(scratch, "sway.config");
      writeFileSync(config, `output * mode 1280x1024 position 0 0 scale 1\nxwayland force\nexec env > ${exported}\n`);
      begin("desktop", "sway", ["-c", config]);
    }
    const names = ["WAYLAND_DISPLAY", "DISPLAY", desktop === "hyprland" ? "HYPRLAND_INSTANCE_SIGNATURE" : "SWAYSOCK"];
    Object.assign(env, await wait(`${desktop} and its XWayland`, 40_000, () => {
      const all = existsSync(exported) ? readFileSync(exported, "utf8") : "";
      const found = Object.fromEntries(names.map((n) => [n, new RegExp(`^${n}=(.+)$`, "m").exec(all)?.[1]]));
      return Object.values(found).every(Boolean) && found;
    }));
    tool("gnome-keyring-daemon", ["--unlock", "--components=secrets"], randomBytes(16).toString("hex"));
    seedSession(env.ARDIA_DATA_DIR);
    writeFileSync(join(env.ARDIA_DATA_DIR, "telemetry.json"), JSON.stringify({ sharing: false, installId: null, decidedAt: 1, askDoneAt: 1 }));
    const layout = resolveAppLayout(APPS[version]);
    const appEnv = { ...env };
    if (backend === "x11") delete appEnv.WAYLAND_DISPLAY;
    begin("app", layout.launcher, ["--no-onboarding", ...(backend === "x11" ? ["--ozone-platform=x11"] : [])], { cwd: layout.runtime, env: appEnv });
    client = await wait("the control socket", 90_000, () => tryConnectUnix(join(env.ARDIA_DATA_DIR, SOCKET_NAME)).catch(() => null));
    let id = 0;
    const call = (m, p = {}, ms) => client.request((id += 1), m, p, ms);
    const early = (m, p) => call(m, p).catch((e) => (isTransientStartupTimeout(e) ? null : Promise.reject(e)));
    await wait("hello", 30_000, () => early("hello", { protocol: CONTROL_PROTOCOL }));
    await wait("a window", 30_000, async () => statusReady(await early("status")));
    await call("new_tab", { url: `http://127.0.0.1:${server.address().port}/page?n=start` });
    await wait("the start page", 40_000, () => seen.includes("start"));
    await sleep(1_000);
    row.runs = [...new Set((existsSync("/proc") ? readdirSync("/proc") : []).filter((n) => /^\d+$/.test(n)).flatMap((pid) => {
      try {
        if (!readFileSync(`/proc/${pid}/environ`, "latin1").includes(marker)) return [];
        return /--ozone-platform=([a-z0-9]+)/.exec(readFileSync(`/proc/${pid}/cmdline`, "latin1"))?.[1] ?? [];
      } catch {
        return [];
      }
    }))].join(" and ") || "unknown";
    if (row.runs !== "unknown" && row.runs !== backend) throw new Error(`the app runs on ${row.runs}, not on ${backend}`);
    const command = (cli, args) => new Promise((done) => {
      const proc = spawn(CLIS[cli], args, { env, stdio: ["ignore", "pipe", "pipe"] });
      let said = "";
      const timer = setTimeout(() => {
        said += " [stopped after 40 s]";
        proc.kill("SIGKILL");
      }, 40_000);
      for (const pipe of [proc.stdout, proc.stderr]) pipe.on("data", (c) => (said += c));
      proc.on("error", (error) => done({ code: null, said: error.message }));
      proc.on("close", (code) => {
        clearTimeout(timer);
        done({ code, said });
      });
    });
    const base = `http://127.0.0.1:${server.address().port}/page`;
    const inWindows = async (mark) => JSON.stringify(await call("windows")).includes(`page?n=${mark}"`);
    for (const cli of ["0.8.0", "0.11.0"]) for (let n = 1; n <= TRIES; n += 1) {
      const mark = `${cli.replaceAll(".", "")}-${n}`;
      const result = await command(cli, ["browse", "open", `${base}?n=${mark}`, "--session", `s${mark}`]);
      const loaded = Boolean(await wait("the page", 5_000, () => seen.includes(mark)).catch(() => null));
      const read = await command(cli, ["browse", "read", "--session", `s${mark}`]);
      row.tries.push({ ask: `open with ${cli}`, ok: result.code === 0 && loaded, code: result.code, loaded, readable: read.said.includes(`Marker ${mark} is here`), shown: await inWindows(mark), said: short(result.said) });
      if (cli !== "0.11.0") continue;
      const size = await command(cli, ["browse", "set", "viewport", "390", "844", "3", "--session", `s${mark}`]);
      row.tries.push({ ask: "set viewport with 0.11.0", ok: result.code === 0 && size.code === 0, code: size.code, shown: await inWindows(mark), said: short(size.said) });
    }
    const folder = await call("live.create", { kind: "pullRequests", sources: ["github"], name: "Check" });
    for (let n = 1; n <= TRIES; n += 1) {
      if (n > 1) await call("live.refresh", { folder: folder.id }, 80_000);
      const now = await wait("GitHub's answer", 80_000, async () => {
        const mine = (await call("live.list")).folders.find((f) => f.id === folder.id);
        return mine && !["initializing", "updating"].includes(mine.status.state) && (mine.status.error || mine.status.lastFetch) && mine;
      });
      const error = now.status.error;
      row.tries.push({ ask: "GitHub check", ok: !error || !/off-screen window/.test(error.message), code: null, said: error ? `${error.kind}: ${short(error.message)}` : "no error" });
    }
  } catch (error) {
    row.error ??= error.message;
  } finally {
    client?.close();
    server.close();
    server.closeAllConnections();
    await family?.stop();
    if (desktop === "hyprland") {
      const logs = spawnSync("find", [join(env.XDG_RUNTIME_DIR, "hypr"), "-name", "*.log"], { encoding: "utf8" }).stdout ?? "";
      for (const [n, path] of logs.split("\n").filter(Boolean).entries()) writeFileSync(`${file}.own-${n}.txt`, readFileSync(path).subarray(-300_000));
    }
    try {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.log(`left ${scratch} behind: ${error.code}`);
    }
  }
  console.log(`START | ${desktop} ${backend} | ${version} | the app says it runs on ${row.runs ?? "nothing"}`);
  for (const one of row.tries) console.log(`TRY | ${desktop} ${backend} | ${version} | ${one.ask} | ${one.ok ? "works" : "FAILS"} | exit ${one.code ?? "-"}${one.loaded === undefined ? "" : `, page loaded ${one.loaded ? "yes" : "no"}, readable ${one.readable ? "yes" : "no"}`}${one.shown === undefined ? "" : `, in a visible window ${one.shown ? "yes" : "no"}`} | ${one.said}`);
  if (row.error) console.log(`NOT RUN | ${desktop} ${backend} | ${version} | after ${row.tries.length} tries: ${row.error}`);
}

mkdirSync(out, { recursive: true });
for (const version of Object.keys(APPS)) for (const backend of BACKENDS) if (Date.now() < ended) await once(version, backend);
writeFileSync(join(out, `${desktop}.json`), JSON.stringify(rows, null, 1));
let missing = 0;
for (const ask of ASKS) for (const backend of BACKENDS) console.log(`ANSWER | ${desktop} ${backend} | ${ask} | ${Object.keys(APPS).map((version) => {
  const row = rows.find((r) => r.version === version && r.backend === backend);
  const mine = row?.tries.filter((one) => one.ask === ask) ?? [];
  if (mine.length < TRIES) {
    missing += 1;
    return `${version}: NOT RUN (${mine.length} of ${TRIES}, ${row?.error ?? "no time left"})`;
  }
  const good = mine.filter((one) => one.ok).length;
  const why = mine.find((one) => !one.ok);
  return `${version}: works ${good} of ${TRIES}${why ? `, "${short(why.said, 130)}"` : ""}`;
}).join(" | ")}`);
console.log(`VERDICT ${desktop} | ${missing ? `NOT RUN, ${missing} answers missing` : "complete"}`);
process.exit(missing ? 3 : 0);
