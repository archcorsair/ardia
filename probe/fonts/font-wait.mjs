#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FONTS = "/usr/share/fonts";
const TITLE = "中文标题 測試 😀🎉 한국어";
const MS = 1_000_000;
const now = () => Number(process.hrtime.bigint());
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export function parseTrace(text) {
  const events = [];
  for (const line of text.split("\n")) {
    const found = /^([FRODTW]) (\d+) (\d+)(?: (\S+))?(?: (\S+))?(?: .*)?$/.exec(line);
    if (!found) continue;
    const [, kind, at, took, a, b] = found;
    events.push({ kind, at: Number(at), took: Number(took), from: Number(at) - Number(took), ...(kind === "O" ? { path: a } : a ? { dev: Number(a), ino: Number(b) } : {}) });
  }
  return events;
}

export function measure(events, { from, to, dev }) {
  const inside = events.filter((event) => event.at >= from && event.from <= to);
  const pages = inside.filter(({ kind, dev: where }) => (kind === "F" || kind === "R") && where === dev);
  const waited = pages.filter(({ took }) => took >= MS / 2);
  const opens = inside.filter(({ kind }) => kind === "O");
  const disk = inside.filter(({ kind }) => kind === "D");
  const turns = inside.filter(({ kind }) => kind === "T");
  const others = inside.filter(({ kind }) => kind === "W");
  const longest = turns.reduce((best, turn) => (turn.took > (best?.took ?? 0) ? turn : best), null);
  const most = (list) => list.reduce((best, { took }) => Math.max(best, took), 0) / MS;
  const sum = (list) => list.reduce((all, { took }) => all + took, 0) / MS;
  const within = longest ? [...waited, ...opens].filter((event) => event.from >= longest.from && event.at <= longest.at) : [];
  return {
    longestStretch: most(turns), fontsInStretch: sum(within), fontWait: sum(waited) + sum(opens), pageReads: waited.length,
    files: new Set(pages.map(({ ino }) => ino)).size, opened: new Set(opens.map(({ path }) => path)).size, longestRead: most([...waited, ...opens]), diskWait: sum(disk), longestDisk: most(disk), otherWait: sum(others), longestOther: most(others),
  };
}

const ms = (value) => `${value.toFixed(value < 10 ? 1 : 0)}`;
export const row = (cells) => `| ${cells.join(" | ")} |`;
export function describe({ round, label, step, m, answer, note }) {
  return row([round, label, step, ms(m.longestStretch), ms(m.fontsInStretch), answer === null ? "-" : ms(answer), ms(m.fontWait), m.pageReads, m.files, m.opened, ms(m.longestRead), ms(m.diskWait), `${ms(m.otherWait ?? 0)} (${ms(m.longestOther ?? 0)})`, note ?? ""]);
}
export const HEAD = [
  row(["Round", "App", "Step", "**Longest stretch without returning to its loop, ms**", "of it waiting for fonts, ms", "Longest unanswered question, ms", "All font waits, ms", "Font page reads waited for", "Font files read", "Font files opened", "Longest single font wait, ms", "All disk waits, ms", "Waiting for another thread or process, ms (longest)", "Note"]),
  row(Array.from({ length: 14 }, () => "---")),
];

const root = (command, options = {}) => {
  const got = spawnSync("sudo", ["-n", "bash", "-c", command], { encoding: "utf8", ...options });
  if (got.status !== 0) throw new Error(`${command} failed: ${got.stderr}`);
  return got.stdout.trim();
};
const dropFonts = () => root(`find ${FONTS} -type f -print0 | python3 -I -c '
import os, sys
for name in sys.stdin.buffer.read().split(b"\\0"):
    if name:
        file = os.open(name, os.O_RDONLY); os.posix_fadvise(file, 0, 0, os.POSIX_FADV_DONTNEED); os.close(file)
'; sync; echo 2 > /proc/sys/vm/drop_caches; blockdev --flushbufs "$(findmnt -no SOURCE ${FONTS})"`);
const warmFonts = () => root(`find ${FONTS} -type f -print0 | xargs -0 cat > /dev/null`);

function stateOf(pid) {
  try {
    return /State:\s*(\S)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1];
  } catch {
    return null;
  }
}

const stackOf = (pid) => new Promise((done) => {
  const gdb = spawn("sudo", ["-n", "gdb", "-q", "-batch", "-nx", "-p", String(pid), "-ex", "bt 70"], { stdio: ["ignore", "pipe", "ignore"] });
  let text = "";
  gdb.stdout.setEncoding("utf8").on("data", (chunk) => (text += chunk));
  gdb.on("close", () => done(text));
});

async function start({ smoke, layout, dataDir, home, display, dev, out, stackLaunch }) {
  const base = { ...process.env, HOME: home, DISPLAY: display, ARDIA_DATA_DIR: dataDir, ARDIA_LOG: "info", ARDIA_TEST_TELEMETRY_ENDPOINT: "" };
  delete base.ARDIA_BACKGROUND;
  const { command, args, env } = smoke.displayLaunch({ xvfb: false }, layout.launcher, base);
  const proc = spawn("bash", ["-c", 'kill -STOP $$; exec "$0" "$@"', command, ...args], { cwd: layout.runtime, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (log += chunk));
  let ended = null;
  proc.on("exit", (code, signal) => (ended = { code, signal }));
  for (let tries = 0; stateOf(proc.pid) !== "T"; tries += 1) {
    if (tries > 200) throw new Error("the app's process never paused for the trace");
    await pause(20);
  }
  const trace = spawn("sudo", ["-n", ...(process.env.TRACE.endsWith(".py") ? ["python3", "-I"] : ["env", "BPFTRACE_STRLEN=96", "BPFTRACE_MAX_STRLEN=96", "bpftrace", "-B", "line"]), process.env.TRACE, String(proc.pid), String(dev)], { stdio: ["ignore", "pipe", "pipe"] });
  let traced = "";
  let traceSaid = "";
  let traceEnded = false;
  trace.stdout.setEncoding("utf8").on("data", (chunk) => (traced += chunk));
  trace.stderr.setEncoding("utf8").on("data", (chunk) => (traceSaid += chunk));
  trace.on("exit", () => (traceEnded = true));
  for (let tries = 0; !traced.includes("READY"); tries += 1) {
    if (traceEnded || tries > 600) throw new Error(`the kernel trace didn't start: ${traceSaid.slice(-1500)}`);
    await pause(50);
  }
  const began = now();
  process.kill(proc.pid, "SIGCONT");
  const check = () => {
    if (ended) throw new Error(`Ardia ended early ${JSON.stringify(ended)}: ${log.slice(-1500)}`);
  };
  let client = null;
  let id = 0;
  const call = (method, params = {}, limit = 180_000) => client.request(++id, method, params, limit);
  const limit = Date.now() + 240_000;
  let stacks = "";
  const photograph = stackLaunch && (async () => {
    for (const wait of [700, 1_200, 1_200, 1_200]) {
      await pause(wait);
      stacks += `\n== launch stack, ${((now() - began) / MS / 1000).toFixed(1)} s in\n${await stackOf(proc.pid)}`;
    }
  })();
  for (;;) {
    check();
    if (Date.now() > limit) throw new Error(`Ardia wasn't ready in four minutes: ${log.slice(-1500)}`);
    client ??= await smoke.tryConnectUnix(join(dataDir, smoke.SOCKET_NAME)).catch(() => null);
    if (client && (await call("hello", { protocol: smoke.CONTROL_PROTOCOL }).catch(() => null)) && smoke.statusReady(await call("status").catch(() => null))) break;
    await pause(100);
  }
  await photograph;
  const ready = now();
  const stop = async () => {
    client?.close();
    try {
      process.kill(proc.pid, "SIGTERM");
    } catch {}
    for (let tries = 0; !ended && tries < 150; tries += 1) await pause(100);
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {}
    spawnSync("sudo", ["-n", "pkill", "-INT", "-x", "bpftrace"]);
    spawnSync("sudo", ["-n", "pkill", "-INT", "-f", "[s]ampler\\.py"]);
    for (let tries = 0; !traceEnded && tries < 100; tries += 1) await pause(100);
    writeFileSync(`${out}.trace`, traced);
    writeFileSync(`${out}.log`, log);
  };
  return { pid: proc.pid, began, ready, stacks: () => stacks, call, check, stop, events: () => parseTrace(traced), lost: () => /Lost (\d+)/.exec(traceSaid)?.[1] };
}

async function windowCount(display) {
  const got = spawnSync("xwininfo", ["-root", "-tree", "-display", display], { encoding: "utf8" });
  let open = 0;
  for (const [, id, width, height] of got.stdout.matchAll(/^\s{5}(0x[0-9a-f]+) .*?(\d+)x(\d+)\+/gm)) {
    if (Number(width) < 300 || Number(height) < 200) continue;
    if (spawnSync("xwininfo", ["-id", id, "-display", display], { encoding: "utf8" }).stdout.includes("IsViewable")) open += 1;
  }
  return open;
}

async function during(app, act, { stack } = {}) {
  const from = now();
  let slowest = 0;
  let quietSince = now();
  let shot = null;
  const acted = act().catch((error) => error);
  const limit = Date.now() + 150_000;
  while (Date.now() < limit) {
    const asked = now();
    const asking = app.call("tabs.list").catch((error) => error);
    for (let taken = 0; stack && taken < 8; taken += 1) {
      const late = await Promise.race([asking.then(() => false), pause(taken ? 1_500 : 400).then(() => true)]);
      if (!late) break;
      shot = `${shot ?? ""}\n== stack ${taken + 1}, ${((now() - from) / MS / 1000).toFixed(1)} s in\n`;
      shot += await stackOf(app.pid);
    }
    await asking;
    const took = now() - asked;
    slowest = Math.max(slowest, took);
    if (took > 60 * MS) quietSince = now();
    app.check();
    if (now() - quietSince > 4_000 * MS) break;
    await pause(40);
  }
  await acted;
  return { from, to: now(), answer: slowest / MS, shot };
}

async function session({ smoke, app, round, dev, slow, stack, options, print }) {
  const work = mkdtempSync(join(tmpdir(), "ardia-fonts-"));
  const dataDir = join(work, "data");
  const home = join(work, "home");
  for (const dir of [dataDir, home]) mkdirSync(dir, { recursive: true });
  const layout = smoke.resolveAppLayout(app.dir);
  smoke.seedSession(dataDir);
  const name = `${round}-${app.label}`;
  const screen = spawn("Xvfb", ["-displayfd", "1", "-screen", "0", "1280x1024x24", "-nolisten", "tcp"], { stdio: ["ignore", "pipe", "ignore"] });
  const display = `:${await new Promise((done, fail) => (screen.stdout.once("data", (chunk) => done(String(chunk).trim())), screen.once("exit", () => fail(new Error("Xvfb didn't start")))))}`;
  const titles = { "/": TITLE, "/thai": "ภาษาไทย ทดสอบ", "/arabic": "العربية اختبار", "/plain": "Plain title" };
  const page = http.createServer((req, res) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><title>${titles[req.url] ?? "none"}</title><link rel="icon" href="data:,"><p>page</p>`));
  await new Promise((done) => page.listen(0, "127.0.0.1", done));
  const picture = (step) => {
    try {
      writeFileSync(join(options.out, `${name}-${step}.png`), smoke.encodePng(smoke.captureX11Frame({ DISPLAY: display, XAUTHORITY: "" }, join(work, "frame.ppm"))));
    } catch (error) {
      print(`NOTE  no picture of ${name} ${step}: ${error.message.slice(0, 200)}`);
    }
  };
  const cool = () => slow && dropFonts();
  const rows = [];
  const tell = (one) => (rows.push(one), print(describe(one)));
  let running = null;
  try {
    for (const launch of [1, 2]) {
      cool();
      running = await start({ smoke, layout, dataDir, home, display, dev, out: join(options.out, `${name}-launch${launch}`), stackLaunch: stack && launch === 2 });
      if (running.stacks()) writeFileSync(join(options.out, `${name}-launch-stack.txt`), running.stacks());
      await pause(launch === 1 ? 6_000 : 15_000);
      const index = existsSync(join(dataDir, "Cache/font-index"));
      tell({ round, label: app.label, step: launch === 1 ? "launch, no index" : "launch again", m: measure(running.events(), { from: running.began, to: running.ready + 2_000 * MS, dev }), answer: null, note: `ready after ${((running.ready - running.began) / MS / 1000).toFixed(1)} s; index file ${index ? "there" : "not there"} afterwards` });
      if (launch === 1) {
        picture("launch");
        for (let tries = 0; app.hasIndex && !existsSync(join(dataDir, "Cache/font-index")) && tries < 60; tries += 1) await pause(500);
        await running.stop();
        running = null;
      }
    }
    const quiet = measure(running.events(), { from: running.ready + 5_000 * MS, to: now(), dev });
    tell({ round, label: app.label, step: "nothing happening, about 10 s", m: quiet, answer: null });
    const step = async (title, act, extra = {}) => {
      cool();
      const seen = await during(running, act, extra);
      await pause(300);
      tell({ round, label: app.label, step: title, m: measure(running.events(), { ...seen, dev }), answer: seen.answer, note: seen.shot ? "a debugger stopped it several times here, so don't use these times" : "" });
      if (seen.shot) writeFileSync(join(options.out, `${name}-title-stack.txt`), seen.shot);
      return seen;
    };
    const before = await windowCount(display);
    const settings = () => running.call("eval_command", { command: "openSettings" });
    await step("Settings, first time", settings);
    picture("settings");
    const opened = await windowCount(display);
    if (opened <= before) print(`NOTE  ${name}: windows before Settings ${before}, after ${opened}; look at the picture before trusting the Settings row`);
    const tab = (path) => () => running.call("new_tab", { url: `http://127.0.0.1:${page.address().port}${path}` });
    await step("Chinese and emoji tab title", tab("/"), { stack });
    picture("title");
    if (!stack) {
      await step("the same title again", tab("/"));
      await step("Thai tab title", tab("/thai"));
      await step("Arabic tab title", tab("/arabic"));
      await step("Latin tab title", tab("/plain"));
      picture("titles");
    }
    if (running.lost()) print(`NOTE  ${name}: the kernel trace lost ${running.lost()} events`);
  } finally {
    await running?.stop();
    screen.kill();
    page.close();
    page.closeAllConnections();
    if (work.startsWith(join(tmpdir(), "ardia-fonts-"))) spawnSync("sudo", ["-n", "rm", "-rf", "--", work]);
  }
  return rows;
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
export function summary(rows, labels) {
  const lines = [];
  for (const step of [...new Set(rows.map((one) => one.step))]) {
    for (const label of labels) {
      const same = rows.filter((one) => one.step === step && one.label === label);
      if (!same.length) continue;
      const all = same.map(({ m }) => m.longestStretch);
      lines.push(`${step.padEnd(32)} ${label.padEnd(12)} longest stretch, median ${ms(median(all))} ms (${all.map(ms).join(", ")}); waiting for fonts in it ${same.map(({ m }) => ms(m.fontsInStretch)).join(", ")} ms; font files read ${same.map(({ m }) => m.files).join(", ")}`);
    }
  }
  return lines;
}

async function main() {
  const [out, repo, rounds, delay, ...apps] = process.argv.slice(2);
  const options = { out: resolve(out), repo: resolve(repo) };
  mkdirSync(options.out, { recursive: true });
  const report = join(options.out, "fonts.txt");
  const print = (line) => (console.log(line), appendFileSync(report, `${line}\n`));
  const smoke = await import(pathToFileURL(join(options.repo, "scripts/linux/smoke-gpui.mjs")).href);
  const pair = apps.map((text) => {
    const [label, dir, hasIndex] = text.split("=");
    return { label, dir: resolve(dir), hasIndex: hasIndex === "index" };
  });
  const [major, minor] = root(`mountpoint -d ${FONTS}`).split(":").map(Number);
  const dev = major * 2 ** 20 + minor;
  const count = readdirSync(FONTS, { recursive: true }).filter((name) => /\.(ttf|otf|ttc|otc)$/i.test(String(name))).length;
  print(`FONTS  ${count} font files on their own disk (${major}:${minor}); every read from it takes ${delay} ms longer in the slow rounds`);
  for (const line of HEAD) print(line);
  const setDelay = (value) => root(`slow=$(findmnt -no SOURCE ${FONTS}); name=$(basename "$slow"); table=$(dmsetup table "$name"); set -- $table; dmsetup suspend "$name"; dmsetup reload "$name" --table "$1 $2 delay $4 $5 ${value}"; dmsetup resume "$name"`);
  const slowRows = [];
  let failed = 0;
  const attempt = async (one, keep) => {
    try {
      keep?.push(...(await session({ smoke, dev, options, print, ...one })));
    } catch (error) {
      failed += 1;
      print(`FAILED  ${one.round} ${one.app.label}: ${error.stack}`);
    }
  };
  for (let round = 1; round <= Number(rounds); round += 1) for (const app of round % 2 ? pair : [...pair].reverse()) await attempt({ app, round, slow: true }, slowRows);
  print("SUMMARY, slow font disk");
  for (const line of summary(slowRows, pair.map(({ label }) => label))) print(line);
  if (!process.env.STACKS_ONLY) {
  setDelay(0);
  warmFonts();
  const normal = [];
  for (const app of pair) await attempt({ app, round: "normal", slow: false }, normal);
  print("SUMMARY, normal disk, fonts already in memory");
  for (const line of summary(normal, pair.map(({ label }) => label))) print(line);
  setDelay(delay);
  }
  for (const app of pair) await attempt({ app, round: "stack", slow: true, stack: true }, []);
  print(`DONE  ${failed} of the sessions failed`);
  process.exit(failed ? 3 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
