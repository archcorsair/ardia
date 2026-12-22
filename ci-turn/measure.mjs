import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as smoke from "./scripts/linux/smoke-gpui.mjs";
import { devtools, freePort, UBO_ID } from "./scripts/lib/instance.mjs";
import { AD_URL } from "./scripts/verify-packaged-features.mjs";

const [source, out, name, words] = process.argv.slice(2);
const has = (word) => words.split("+").includes(word);
const [keep, kind] = [has("kept") ? join(process.env.HOME, "pe", `kept-${words.includes("ci") ? "ci" : "release"}`) : null, has("trace") ? "trace" : has("unheld") ? "nothing held" : "held"];
mkdirSync(out, { recursive: true });
if (keep) mkdirSync(keep, { recursive: true });
const work = keep ?? mkdtempSync(join(tmpdir(), "hold-"));
const appDir = has("copy") ? join(work, "app") : source;
if (has("copy")) cpSync(source, appDir, { recursive: true, verbatimSymlinks: true });
if (has("sync")) spawnSync("sync");
const layout = smoke.resolveAppLayout(appDir);
const data = join(work, "data");
const home = join(work, "home");
for (const dir of [data, home]) mkdirSync(dir, { recursive: true });
if (!existsSync(join(data, "session.json"))) smoke.seedSession(data);
let t0 = 0;
const rows = [];
const at = (ms = Date.now()) => Math.round(ms - t0);
const mark = (what, ms = Date.now()) => { rows.push([at(ms), what]); };
const page = (title) => `<!doctype html><title>${title}</title><h1>${title}</h1><script>
const from = Date.now();
Promise.all([fetch("/own", { cache: "no-store" }).then(() => "loaded", () => "failed"), fetch(${JSON.stringify(AD_URL)}, { mode: "no-cors", cache: "no-store" }).then(() => "loaded", () => "failed")])
  .then(([own, ad]) => fetch("/report?" + new URLSearchParams({ page: "${title}", own, ad, took: Date.now() - from })));
</script>`;
const reports = {};
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/report") {
    const seen = Object.fromEntries(url.searchParams);
    reports[seen.page] = seen;
    mark(`page "${seen.page}" reports: own request ${seen.own}, ad request ${seen.ad} after ${seen.took} ms`);
    return res.end("ok");
  }
  if (["/first", "/same-tab", "/new-tab", "/late"].includes(url.pathname)) mark(`the server gets the request for ${url.pathname}`);
  res.setHeader("Content-Type", "text/html");
  res.setHeader("Cache-Control", "no-store");
  res.end(url.pathname === "/own" ? "ok" : page(url.pathname.slice(1)));
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${server.address().port}`;
const port = await freePort();
const marker = randomUUID();
const base = { ...process.env, HOME: home, ARDIA_BACKGROUND: "1", ARDIA_DATA_DIR: data, ARDIA_LOG: "info,ardia_app=debug", [smoke.RUN_MARKER]: marker, ...(has("slowdraw") ? { LP_NUM_THREADS: "1" } : {}), ...(has("old") ? { ARDIA_NO_HOST_TURN: "1" } : {}) };
const sway = has("wayland") ? await smoke.startSway(mkdtempSync(join(tmpdir(), "sway-"))) : null;
const { command, args, env } = smoke.displayLaunch({ noSandbox: !has("sandbox"), remoteDebuggingPort: port, wayland: sway }, layout.launcher, base);
let log = "";
t0 = Date.now();
const start = has("keyring") ? [join(process.cwd(), "scripts/linux/keyring-session"), command, ...args] : [command, ...args];
if (has("keyring")) for (const [key, folder] of [["XDG_DATA_HOME", "share"], ["XDG_RUNTIME_DIR", "run"]]) mkdirSync((env[key] = join(work, folder)), { mode: 0o700, recursive: true });
t0 = Date.now();
const child = spawn(start[0], start.slice(1), { cwd: layout.runtime, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let exit = null;
child.on("exit", (code, signal) => (exit = `${code ?? signal}`));
for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => {
  log += chunk;
  for (const line of chunk.split("\n")) if (/navigation hold|\[blocker\]|arrived in window|first window's tabs/.test(line)) mark(`log: ${line.replace(/^.*?(navigation hold|\[blocker\]|tab-\w+ arrived|the first window)/, "$1").replace(UBO_ID, "uBlock Origin").slice(0, 200)}`);
});
const family = smoke.watchProcessFamily(child.pid, { marker });
const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const totals = new Map();
const samples = [];
let last = null;
const typeOf = (pid) => {
  const cmd = read(`/proc/${pid}/cmdline`).split(/[\0 ]/);
  if (/Xvfb/.test(cmd[0])) return "xvfb";
  const type = cmd.find((one) => one.startsWith("--type="))?.slice(7);
  if (!cmd[0]?.endsWith("/ardia")) return null;
  if (!type) return "browser";
  if (type === "renderer") return cmd.includes("--extension-process") ? "extension renderer" : "renderer";
  return type === "utility" ? `utility ${cmd.find((one) => one.startsWith("--utility-sub-type="))?.split(".").at(-1) ?? ""}` : type;
};
const kinds = new Map();
const sample = () => {
  const now = {};
  for (const pid of readdirSync("/proc").filter((one) => /^\d+$/.test(one))) {
    if (!kinds.get(pid)) { const type = typeOf(pid); if (!type) continue; kinds.set(pid, type); if (type === "extension renderer") mark(`the extension renderer's process ${pid} exists`); }
    const stat = read(`/proc/${pid}/stat`);
    if (!stat) continue;
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const threads = { wait: 0 };
    const [run, wait] = read(`/proc/${pid}/task/${pid}/schedstat`).split(" ").map(Number);
    now[pid] = { type: kinds.get(pid), cpu: (Number(fields[11]) + Number(fields[12])) * 10, nice: Number(fields[16]), mainRun: (run || 0) / 1e6, mainWait: (wait || 0) / 1e6, threads };
  }
  const machine = read("/proc/stat").split("\n")[0].trim().split(/\s+/).slice(1).map(Number);
  const entry = { at: at(), processes: now, idle: machine[3] * 10, disk: machine[4] * 10, written: read("/proc/diskstats").split("\n").map((line) => line.trim().split(/\s+/)).filter((one) => /^(sd[a-z]|nvme\dn\d|vd[a-z])$/.test(one[2])).reduce((sum, one) => sum + Number(one[9]) / 2048, 0), dirty: Number(/Dirty:\s+(\d+)/.exec(read("/proc/meminfo"))?.[1] ?? 0) / 1024, stalled: Number(/some.*total=(\d+)/.exec(read("/proc/pressure/io"))?.[1] ?? 0) / 1000, all: machine.slice(0, 8).reduce((a, b) => a + b, 0) * 10, pressure: read("/proc/pressure/cpu").match(/total=(\d+)/)?.[1] };
  if (last) {
    const by = {};
    for (const [pid, one] of Object.entries(now)) {
      const old = last.processes[pid] ?? { cpu: 0, mainRun: 0, mainWait: 0 };
      const sum = (by[one.type] ??= { cpu: 0, mainRun: 0, mainWait: 0, nice: one.nice });
      sum.cpu += one.cpu - old.cpu; sum.mainRun += one.mainRun - old.mainRun; sum.mainWait += one.mainWait - old.mainWait;
      sum.nice = Math.max(sum.nice, one.nice);
    }
    samples.push({ at: entry.at, ms: entry.at - last.at, idle: entry.all > last.all ? (entry.idle - last.idle) / (entry.all - last.all) : null, disk: entry.all > last.all ? (entry.disk - last.disk) / (entry.all - last.all) : 0, written: entry.written - last.written, dirty: entry.dirty, stalled: entry.stalled - last.stalled, by });
  }
  last = entry;
};
const sampler = setInterval(sample, 250);
const known = new Map();
const targets = async () => fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json(), () => []);
const watching = { on: true };
const watch = (async () => {
  while (watching.on) {
    for (const one of await targets()) if (!known.has(one.id)) {
      known.set(one.id, one);
      mark(`DevTools lists ${one.type} ${one.url.replace(UBO_ID, "uBlock Origin").replace(origin, "")}`);
    }
    await sleep(100);
  }
})();
let browser = null;
const events = [];
const startTrace = async () => {
  for (let tries = 0; tries < 100 && !browser; tries += 1) {
    const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json(), () => null);
    if (version) browser = await devtools({ webSocketDebuggerUrl: version.webSocketDebuggerUrl, url: "browser" }).catch(() => null);
    else await sleep(20);
  }
  browser.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  await browser.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: ["toplevel", "navigation", "browser", "extensions", "loading", "devtools.timeline", "v8", "blink.user_timing", "startup", "IndexedDB", "disabled-by-default-devtools.timeline", "disabled-by-default-lifecycles"] } }, { timeout: 20_000 });
  mark("tracing on");
};
const stopTrace = async () => {
  const done = new Promise((ready) => browser.on("Tracing.tracingComplete", ready));
  await browser.send("Tracing.end", {}, { timeout: 30_000 });
  await Promise.race([done, sleep(90_000)]);
  writeFileSync(join(out, `${name}-trace.json`), JSON.stringify({ traceEvents: events, metadata: { t0 } }));
};
let client = null;
let seq = 0;
const call = async (method, params = {}) => client.request(++seq, method, params, 60_000);
const until = async (what, test, ms) => {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    if (exit) throw new Error(`Ardia ended (${exit})`);
    const found = await test();
    if (found) return found;
    if (Date.now() > end) throw new Error(`${what} within ${ms / 1000} s`);
  }
};
const PAGE_CLOCK = `(() => { const n = performance.getEntriesByType("navigation")[0] ?? {}; return {
  began: performance.timeOrigin, html: n.responseEnd, interactive: n.domInteractive, loaded: n.loadEventEnd,
  T0: self.vAPI?.T0, ready: self.µBlock?.readyToFilter ?? null, allReady: self.µBlock?.supportStats?.allReadyAfter ?? null, now: Date.now(),
  files: performance.getEntriesByType("resource").map((r) => [r.name.split("/").slice(3).join("/"), Math.round(r.startTime), Math.round(r.responseEnd)]) }; })()`;
const clockOf = async (one) => {
  const session = await devtools(one, { connectTimeout: 5000 });
  try { return await session.eval(PAGE_CLOCK, { timeout: 30_000 }); } finally { session.close(); }
};
try {
  const tracing = kind === "trace" ? startTrace() : null;
  client = await until("no control socket", () => smoke.tryConnectUnix(join(data, smoke.SOCKET_NAME)).catch(() => null), 60_000);
  await until("no hello", () => client.request(++seq, "hello", { protocol: smoke.CONTROL_PROTOCOL }).catch(() => null), 30_000);
  await until("no started window", async () => { const seen = await client.request(++seq, "status", {}, 5000).catch(() => null); return seen?.started === true && seen.windows >= 1; }, 60_000);
  mark("Ardia reports a started window");
  await tracing;
  if (kind !== "nothing held") {
    await call("new_tab", { url: `${origin}/first` });
    mark("asked for the first page");
    await until("the first page never reported", () => reports.first, 60_000);
  } else await sleep(14_000);
  const background = await until("no background page", async () => (await targets()).find((one) => one.type === "background_page" && one.url.includes(UBO_ID)), 30_000);
  const clock = await until("uBlock Origin never got ready", async () => { const seen = await clockOf(background).catch(() => null); return seen?.allReady ? seen : null; }, 60_000);
  mark("uBlock Origin's background page begins to load", clock.began);
  mark("uBlock Origin's background page has its HTML", clock.began + clock.html);
  mark("uBlock Origin's code starts (T0)", clock.T0);
  mark(`uBlock Origin is ready by its own count (${clock.allReady})`, clock.T0 + parseInt(clock.allReady, 10));
  writeFileSync(join(out, `${name}-background.json`), JSON.stringify(clock, null, 1));
  if (kind === "trace") await stopTrace();
  await sleep(1500);
  if (kind !== "nothing held") {
    const first = (await targets()).find((one) => one.type === "page" && one.url === `${origin}/first`);
    const session = await devtools(first);
    await session.send("Page.navigate", { url: `${origin}/same-tab` });
    session.close();
    await until("the next page in the same tab never reported", () => reports["same-tab"], 40_000);
  }
  await call("new_tab", { url: `${origin}/new-tab` });
  await until("the page in a new tab never reported", () => reports["new-tab"], 40_000);
  await sleep(6000);
} catch (error) {
  mark(`STOPPED: ${error.message}; ${log.slice(-1500)}`);
  process.exitCode = 1;
} finally {
  clearInterval(sampler);
  watching.on = false;
  await watch;
  await call("quit").catch(() => {});
  for (let i = 0; i < 40 && !exit; i += 1) await sleep(250);
  await family.stop();
  await sway?.stop();
  client?.close?.();
  server.closeAllConnections();
  server.close();
  writeFileSync(join(out, `${name}-ardia.log`), log);
  writeFileSync(join(out, `${name}-samples.json`), JSON.stringify(samples));
  rows.sort((a, b) => a[0] - b[0]);
  console.log(`\n### ${name} (${words})`);
  for (const [ms, what] of rows) console.log(`${String(ms).padStart(7)} ms  ${what}`);
  const types = [...new Set(samples.flatMap(({ by }) => Object.keys(by)))];
  console.log(`CPU ms used per second, and in brackets how long the main thread waited for a CPU, of 4000 ms in all`);
  for (let from = 0; from < Math.min(at(), 24_000); from += 1000) {
    const part = samples.filter((one) => one.at >= from && one.at < from + 1000);
    if (!part.length) continue;
    const sum = (key) => part.reduce((all, one) => all + one[key], 0);
    const idle = part.reduce((sum, one) => sum + (one.idle ?? 0) / part.length, 0);
    const spent = sum("ms"); const main = part.reduce((all, one) => all + (one.by.browser?.mainRun ?? 0), 0); const passes = log.split("\n").filter((line) => /video upscaling/.test(line)).map((line) => Date.parse(/^\[(\S+Z)/.exec(line)?.[1]) - t0).filter((ms) => ms >= from && ms < from + 1000).length;
    const cells = types.map((type) => { const cpu = part.reduce((sum, one) => sum + (one.by[type]?.cpu ?? 0), 0); const wait = part.reduce((sum, one) => sum + (one.by[type]?.mainWait ?? 0), 0); return cpu > 20 || wait > 50 ? `${type} ${Math.round(cpu)} (${Math.round(wait)})` : null; }).filter(Boolean);
    console.log(`${String(from / 1000).padStart(3)} s  main thread ${Math.round(100 * main / spent)}%, ${passes} passes, idle ${Math.round(idle * 100)}%, disk wait ${Math.round(sum("disk") / part.length * 100)}%, ${Math.round(sum("written"))} MB written, ${Math.round(part.at(-1).dirty)} MB still to write, someone waits for the disk ${Math.round(sum("stalled"))} ms  | ${cells.join(", ")}`);
  }
  if (!keep) rmSync(work, { recursive: true, force: true });
}
process.exit();
