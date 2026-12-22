import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import * as smoke from "./scripts/linux/smoke-gpui.mjs";
import { devtools, freePort } from "./scripts/lib/instance.mjs";

const [appDir, out, name, words] = process.argv.slice(2);
const has = (word) => words.split("+").includes(word);
const now = () => (performance.timeOrigin + performance.now()) * 1000;
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "pace-"));
const [data, home, turns, extra] = ["data", "home", "turns.txt", "extra.txt"].map((one) => join(work, one));
for (const dir of [data, home]) mkdirSync(dir);
writeFileSync(extra, "0");
smoke.seedSession(data);
const BUSY = `<!doctype html><title>busy</title><p id=p>busy</p><script>let n = 0; setInterval(() => { document.title = "busy " + (n += 1); }, 10); setInterval(() => { const end = performance.now() + 6; while (performance.now() < end) document.getElementById("p").textContent = Math.random(); }, 12);</script>`;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  if (req.url === "/never") return void res.write(BUSY);
  res.end("<!doctype html><title>calm</title><p>calm</p>");
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${server.address().port}`;
const sway = has("wayland") ? await smoke.startSway(join(work, "sway")) : null;
const port = await freePort();
const marker = randomUUID();
const base = { ...process.env, HOME: home, ARDIA_BACKGROUND: "1", ARDIA_DATA_DIR: data, ARDIA_LOG: "warn", ARDIA_TURNS: turns, ARDIA_FRAME_EXTRA: extra, [smoke.RUN_MARKER]: marker, ...(has("slowdraw") ? { LP_NUM_THREADS: "1" } : {}), ...(has("old") ? { ARDIA_NO_HOST_TURN: "1" } : {}) };
const { command, args, env } = smoke.displayLaunch({ noSandbox: true, remoteDebuggingPort: port, wayland: sway }, smoke.resolveAppLayout(appDir).launcher, base);
let log = "";
const child = spawn(command, args, { cwd: smoke.resolveAppLayout(appDir).runtime, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let exit = null;
child.on("exit", (code, signal) => (exit = `${code ?? signal}`));
for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk));
const family = smoke.watchProcessFamily(child.pid, { marker });
const until = async (what, test, ms = 60_000) => {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    if (exit) throw new Error(`Ardia ended (${exit}) while waiting for ${what}: ${log.slice(-800)}`);
    const found = await test();
    if (found) return found;
    if (Date.now() > end) throw new Error(`no ${what} within ${ms / 1000} s`);
  }
};
const sorted = (list) => [...list].sort((a, b) => a - b);
const at = (list, part) => (list.length ? sorted(list)[Math.min(list.length - 1, Math.floor(list.length * part))] : NaN);
const ms = (value) => (Number.isFinite(value) ? (value / 1000).toFixed(1) : "-");
let client; let injector; let browser;
try {
  client = await until("control socket", () => smoke.tryConnectUnix(join(data, smoke.SOCKET_NAME)).catch(() => null));
  let seq = 0;
  const call = (method, params = {}) => client.request(++seq, method, params, 60_000);
  await until("hello", () => call("hello", { protocol: smoke.CONTROL_PROTOCOL }).catch(() => null));
  await until("window", async () => (await call("status").catch(() => null))?.windows >= 1);
  await call("settings.set", { values: { newTabOpens: "commandBar" } });
  await call("new_tab", { url: `${origin}/calm` });
  await sleep(6000);
  let inject;
  if (sway) {
    const wl = smoke.clientEnv(sway);
    const run = (...one) => { const from = now(); const done = spawnSync(one[0], one.slice(1), { env: wl, encoding: "utf8", timeout: 10_000 }); if (done.status !== 0) throw new Error(`${one.join(" ")}: ${done.stderr || done.stdout}`); return from; };
    inject = async (kind, ...rest) => (kind === "key" ? run("wtype", "-k", rest[0]) : (run("swaymsg", "-s", sway.ipc, `seat - cursor set ${rest.join(" ")}`), run("swaymsg", "-s", sway.ipc, "seat - cursor press button1"), run("swaymsg", "-s", sway.ipc, "seat - cursor release button1"), now()));
  } else {
    const display = smoke.xDisplayOf(smoke.markedEnvirons(marker), {});
    injector = spawn("python3", ["ci-turn/inject.py", display.DISPLAY], { env: { ...process.env, ...display }, stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: injector.stdout })[Symbol.asyncIterator]();
    await lines.next();
    inject = async (...one) => { injector.stdin.write(`${one.join(" ")}\n`); return Number((await lines.next()).value.split(" ")[1]); };
    smoke.keysX11(display, "ctrl+t");
  }
  const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
  browser = await devtools({ webSocketDebuggerUrl: version.webSocketDebuggerUrl, url: "browser" });
  const openBar = async () => (sway ? spawnSync("wtype", ["-M", "ctrl", "-k", "t", "-m", "ctrl"], { env: smoke.clientEnv(sway) }) : null);
  await openBar();
  await sleep(1500);
  const read = () => readFileSync(turns, "utf8").trim().split("\n").map((line) => { const [kind, from, to] = line.split(" "); return { kind, from: Number(from), to: Number(to) }; });
  const phase = async (title, wait, count, every, clicks) => {
    writeFileSync(extra, String(wait));
    await sleep(Math.max(600, wait * 2));
    const from = now();
    const sent = []; const answers = [];
    let asking = true;
    const ask = (async () => { while (asking) { const began = now(); await browser.send("Browser.getVersion", {}, { timeout: 30_000 }).catch(() => {}); answers.push(now() - began); await sleep(20); } })();
    for (let n = 0; n < count; n += 1) {
      await sleep(every + (n * 37) % 90);
      sent.push({ kind: "K", at: await inject("key", "a") });
    }
    const keysEnd = now();
    if (clicks) for (let n = 0; n < count / 2; n += 1) {
      await sleep(every + (n * 53) % 90);
      sent.push({ kind: "C", at: await inject("click", 130, 640) });
    }
    await sleep(Math.max(300, wait * 2));
    asking = false; await ask;
    const end = now();
    const rows = read().filter((one) => one.to >= from && one.from <= end);
    const of = (kind) => rows.filter((one) => one.kind === kind);
    const [draws, presents, loops] = [of("D"), of("P"), of("T").sort((a, b) => a.from - b.from)];
    const gaps = loops.slice(1).map((one, n) => one.from - loops[n].to).filter((gap) => gap >= 0);
    const result = {};
    for (const kind of ["K", "C"]) {
      const handled = of(kind).map((one) => one.from).sort((a, b) => a - b);
      const mine = sent.filter((one) => one.kind === kind);
      const pairs = mine.map(({ at: sentAt }) => ({ sentAt, handled: handled.find((time) => time >= sentAt - 500) })).filter((one) => one.handled);
      const frameEnds = pairs.map((one) => { const inside = draws.find((draw) => draw.from <= one.sentAt && draw.to >= one.sentAt); return inside ? one.handled - inside.to : null; }).filter((one) => one !== null);
      const shown = pairs.map((one) => { const draw = draws.find((next) => next.from >= one.handled); const present = draw && presents.find((next) => next.to >= draw.to); return present ? present.to - one.sentAt : null; }).filter((one) => one !== null);
      result[kind] = `${pairs.length} of ${mine.length} handled, after sending ${ms(at(pairs.map((one) => one.handled - one.sentAt), 0.5))} (longest ${ms(at(pairs.map((one) => one.handled - one.sentAt), 1))}) ms, after the frame it came in ${frameEnds.length ? `${ms(at(frameEnds, 0.5))} (longest ${ms(at(frameEnds, 1))}) ms, ${frameEnds.length} times` : "-"}${kind === "K" ? `, sent to drawn ${ms(at(shown, 0.5))} (95% ${ms(at(shown, 0.95))}) ms` : ""}`;
    }
    const seconds = (end - from) / 1e6;
    console.log(`PACE ${name} | ${title} | ${(draws.length / seconds).toFixed(1)} frames/s, each ${ms(at(draws.map((one) => one.to - one.from), 0.5))} ms | pauses ${(of("H").length / seconds).toFixed(1)}/s | our turns apart: half ${ms(at(gaps, 0.5))}, 99% ${ms(at(gaps, 0.99))}, longest ${ms(at(gaps, 1))} ms | Chromium answers ${answers.length} times: half ${ms(at(answers, 0.5))}, longest ${ms(at(answers, 1))} ms`);
    console.log(`PACE ${name} | ${title} | keys: ${result.K}`);
    if (clicks) console.log(`PACE ${name} | ${title} | clicks: ${result.C}`);
    return keysEnd;
  };
  await phase("nothing loads, typing", 0, 30, 120, false);
  const tab = await call("new_tab", { url: `${origin}/never` });
  await sleep(2500);
  if (sway) await openBar(); else smoke.keysX11(smoke.xDisplayOf(smoke.markedEnvirons(marker), {}), "ctrl+t");
  await sleep(1500);
  await phase("busy page loads, frames as they are", 0, 30, 120, false);
  await phase("busy page loads, frames 5 ms longer", 5, 20, 120, false);
  await phase("busy page loads, frames 18 ms longer", 18, 20, 120, false);
  await phase("busy page loads, frames 500 ms longer", 500, 10, 700, true);
  writeFileSync(extra, "0");
  if (!tab) throw new Error("no tab");
} catch (error) {
  console.log(`STOPPED ${name}: ${error.message}`);
  process.exitCode = 1;
} finally {
  writeFileSync(extra, "0");
  injector?.kill();
  browser?.close();
  await client?.request(99_999, "quit", {}).catch(() => {});
  for (let i = 0; i < 40 && !exit; i += 1) await sleep(250);
  await family.stop();
  await sway?.stop();
  server.closeAllConnections();
  server.close();
  writeFileSync(join(out, `${name}-pace.log`), log.slice(-20_000));
  rmSync(work, { recursive: true, force: true });
}
process.exit();
