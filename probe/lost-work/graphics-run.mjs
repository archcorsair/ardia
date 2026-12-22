#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NoResult, colourArea, launch, pause, readings } from "./memory-saver.mjs";
import { startColour, startPages } from "./pages.mjs";

const USAGE = `usage: node graphics-run.mjs (--app DIR | --package FILE) --out DIR [--repo DIR] [--minutes N] [--squeeze yes]

Runs a packaged Linux Ardia as an X11 app under XWayland on a headless sway, with more than 12 tabs awake, clicks the page
and asks Ardia something every 250 ms, and lists every wait over a second with what happened just before it.
With --squeeze it watches with normal memory first, then lets Ardia keep only part of the memory it uses, in three steps, and
says what the main thread was reading in each long wait: fonts, Ardia's own code, or its swapped memory.
Exits 0 when it watched the whole time, whether or not anything froze, and 3 when it couldn't.`;

const IDLE = ["socket", "plain", "closedSocket", "socket", "untouched", "plain", "socket", "plain", "untouched", "closedSocket", "plain", "socket"];
const LONG = 1_000;
const now = () => Number(process.hrtime.bigint() / 1_000_000n);

export function busy() {
  return ["busy-1", "busy-2", "busy-3"].map((name) => ({ name, kind: "front" }));
}

export function stalls(events, longMs = LONG, lookBackMs = 10_000) {
  const waits = events.filter(({ event, took }) => ["click", "asked"].includes(event) && took >= longMs).map(({ at, took, event }) => ({ from: at - took, to: at, by: new Set([event]) }));
  waits.sort((a, b) => a.from - b.from);
  const joined = [];
  for (const wait of waits) {
    const last = joined.at(-1);
    if (last && wait.from <= last.to) {
      last.to = Math.max(last.to, wait.to);
      for (const by of wait.by) last.by.add(by);
    } else joined.push(wait);
  }
  const quiet = new Set(["click", "asked", "waiting", "awake"]);
  return joined.map(({ from, to, by }) => ({
    from, to, ms: to - from, by: [...by].sort(),
    before: events.filter(({ at, event }) => at >= from - lookBackMs && at <= from && !quiet.has(event)),
    during: events.filter(({ at, event }) => at > from && at <= to && !quiet.has(event)),
    main: events.filter(({ at, event }) => event === "waiting" && at > from && at <= to).map(({ state, wchan }) => `${state}/${wchan}`),
  }));
}

export function describeStall({ from, to, ms, by, before, during, main }, start, reads) {
  const list = (events) => events.map(({ at, event, line, file, pid, name }) => `${((at - from) / 1000).toFixed(1)} s ${event}${line ? `: ${line}` : ""}${file ? ` ${file}` : ""}${pid ? ` ${pid}` : ""}${name ? ` ${name}` : ""}`).join("\n            ") || "nothing";
  const states = Object.entries(main.reduce((all, one) => ({ ...all, [one]: (all[one] ?? 0) + 1 }), {})).map(([state, count]) => `${state} x${count}`).join(", ");
  return `LONG WAIT  ${(ms / 1000).toFixed(1)} s, ${((from - start) / 60_000).toFixed(1)} min in, seen by ${by.join(" and ")}\n        main thread: ${states || "not sampled"}${reads ? `\n        reading: ${readsBetween(reads, from, to)}` : ""}\n        before: ${list(before)}\n        during: ${list(during)}`;
}

const KINDS = [["fonts", /\.(ttf|otf|ttc|otc|pcf|pfb)(\.gz)?$/i], ["Ardia's own code and resources", /^(ardia|chrome|libardia_app\.so|.*\.pak|icudtl\.dat|.*_snapshot.*\.bin)$/], ["system libraries", /\.so(\.|$)/]];
export const kindOf = (kind, name) => (kind === "S" ? "its swapped memory" : kind === "M" ? "making room for new memory" : (KINDS.find(([, pattern]) => pattern.test(name))?.[0] ?? "other files"));

export function parseReads(text) {
  return [...text.matchAll(/^([FRSM]) (\d+) (\d+) (.*)$/gm)].map(([, kind, at, took, name]) => ({ at: Number(at) / 1e6, took: Number(took) / 1e6, kind: kindOf(kind, name), name }));
}

export function readsBetween(reads, from, to) {
  const groups = new Map();
  for (const { at, took, kind, name } of reads) {
    if (at < from || at - took > to) continue;
    const group = groups.get(kind) ?? { kind, waited: 0, count: 0, files: new Set() };
    group.waited += took;
    group.count += 1;
    group.files.add(name);
    groups.set(kind, group);
  }
  return [...groups.values()].sort((a, b) => b.waited - a.waited).map(({ kind, waited, count, files }) => `${kind} ${(waited / 1000).toFixed(1)} s in ${count} waits${kind.includes("memory") ? "" : `, ${files.size} files`}`).join("; ") || "no waits over 0.2 ms seen";
}

export function passes(log, fromMs, toMs) {
  const times = [...log.replace(/\x1b\[[0-9;]*m/g, "").matchAll(/^\[(\S+Z) .*video upscaling setting/gm)].map(([, at]) => Date.parse(at)).filter((at) => at >= fromMs && at <= toMs);
  const seconds = (toMs - fromMs) / 1000;
  const perMinute = Array.from({ length: Math.floor(seconds / 60) }, (_, minute) => times.filter((at) => at >= fromMs + minute * 60_000 && at < fromMs + (minute + 1) * 60_000).length).sort((a, b) => a - b);
  return { count: times.length, perSecond: times.length / seconds, quietest: perMinute[0] ?? times.length, busiest: perMinute.at(-1) ?? times.length };
}

export function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))];
  return sorted.length ? `half within ${at(0.5)} ms, 99% within ${at(0.99)} ms, longest ${sorted.at(-1)} ms, ${sorted.length} in all` : "none";
}

export function swayMessage(type, text) {
  const body = Buffer.from(text);
  const head = Buffer.alloc(14);
  head.write("i3-ipc", 0, "latin1");
  head.writeUInt32LE(body.length, 6);
  head.writeUInt32LE(type, 10);
  return Buffer.concat([head, body]);
}

export function xwaylandWindows(tree) {
  const found = [];
  const walk = (node) => {
    if (node.shell === "xwayland") found.push({ pid: node.pid, class: node.window_properties?.class, rect: node.rect });
    for (const child of [...(node.nodes ?? []), ...(node.floating_nodes ?? [])]) walk(child);
  };
  walk(tree);
  return found;
}

function gpuProcess(pids) {
  for (const pid of pids) {
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (command.includes("--type=gpu-process")) return { pid, command: command.replaceAll("\0", " ") };
    } catch {}
  }
  return null;
}

function threads(pid) {
  const found = {};
  try {
    for (const tid of readdirSync(`/proc/${pid}/task`)) {
      const name = readFileSync(`/proc/${pid}/task/${tid}/comm`, "utf8").trim();
      if (/^(VizCompositor|GpuWatchdog)/.test(name)) found[name] = { state: /State:\s*(\S)/.exec(readFileSync(`/proc/${pid}/task/${tid}/status`, "utf8"))[1], ran: Number(readFileSync(`/proc/${pid}/task/${tid}/schedstat`, "utf8").split(" ")[0]) };
    }
  } catch {}
  return found;
}

const sudo = (command) => {
  const got = spawnSync("sudo", ["-n", "bash", "-c", command], { encoding: "utf8" });
  if (got.status !== 0) throw new NoResult(`${command} failed: ${got.stderr}`);
};

const dumpsIn = (dataDir) => {
  const folder = join(dataDir, "Chromium", "Ardia Crash Reports");
  return existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => String(name).endsWith(".dmp")) : [];
};

async function startDesktop(smoke, runtimeDir) {
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  const { width, height } = smoke.SWAY_OUTPUT;
  writeFileSync(join(runtimeDir, "config"), [`output * mode ${width}x${height} position 0 0 scale 1`, "xwayland force", "default_border none", "focus_follows_mouse no", `exec sh -c 'echo "$DISPLAY" > ${runtimeDir}/x-display'`, ""].join("\n"));
  let log = "";
  let ended = null;
  const proc = spawn("sway", ["-c", join(runtimeDir, "config")], { env: smoke.swayEnv(runtimeDir), detached: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (log += chunk));
  proc.on("exit", (code, signal) => (ended = { code, signal }));
  proc.on("error", (error) => (ended = { error: error.message }));
  const stop = async () => {
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      if (ended) return;
      try {
        process.kill(-proc.pid, signal);
      } catch {}
      await pause(2_000);
    }
  };
  for (let tries = 0; tries < 150 && !ended; tries += 1) {
    const names = readdirSync(runtimeDir);
    const name = names.find((entry) => /^wayland-\d+$/.test(entry));
    const ipc = names.find((entry) => /^sway-ipc\..+\.sock$/.test(entry));
    const display = names.includes("x-display") && readFileSync(join(runtimeDir, "x-display"), "utf8").trim();
    if (name && ipc && display) {
      const connection = net.createConnection(join(runtimeDir, ipc));
      const waiting = [];
      let rest = Buffer.alloc(0);
      connection.on("data", (chunk) => {
        rest = Buffer.concat([rest, chunk]);
        while (rest.length >= 14 && rest.length >= 14 + rest.readUInt32LE(6)) {
          const end = 14 + rest.readUInt32LE(6);
          waiting.shift()?.(JSON.parse(rest.subarray(14, end)));
          rest = rest.subarray(end);
        }
      });
      connection.on("error", () => {});
      const ask = (type, text) => new Promise((done, fail) => {
        const timer = setTimeout(() => fail(new NoResult(`sway didn't answer "${text}"`)), 30_000);
        waiting.push((answer) => (clearTimeout(timer), done(answer)));
        connection.write(swayMessage(type, text));
      });
      const sway = { name, runtimeDir, ipc: join(runtimeDir, ipc), display, ask, log: () => log, ended: () => ended };
      const pointer = await smoke.holdVirtualPointer(sway);
      return { ...sway, stop: async () => (pointer.close(), connection.destroy(), await stop()) };
    }
    await pause(100);
  }
  await stop();
  throw new NoResult(`sway with XWayland didn't start: ${JSON.stringify(ended)} ${log.slice(-800)}`);
}

async function watch({ smoke, options, print }) {
  const work = mkdtempSync(join(tmpdir(), "ardia-13338-"));
  const events = [];
  const start = now();
  const note = (event, extra = {}) => {
    const entry = { at: now(), event, ...extra };
    events.push(entry);
    appendFileSync(join(options.out, "timeline.jsonl"), `${JSON.stringify(entry)}\n`);
  };
  const reports = [];
  const inbox = http.createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8").on("data", (chunk) => (text += chunk)).on("end", () => {
      reports.push(text);
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
  });
  await new Promise((done) => inbox.listen(0, "127.0.0.1", done));
  const idle = IDLE.map((kind, at) => ({ kind, name: `idle-${at + 1}-${kind}` }));
  const fronts = busy();
  const server = await startPages([...idle, ...fronts]);
  let desktop = null;
  let app = null;
  let tracer = null;
  let traced = "";
  const cgroup = "/sys/fs/cgroup/ardia-squeeze";
  let running = true;
  const loops = [];
  try {
    if (options.squeeze) sudo(`echo +memory > /sys/fs/cgroup/cgroup.subtree_control; mkdir -p ${cgroup} && test -e ${cgroup}/memory.max`);
    desktop = await startDesktop(smoke, join(work, "run"));
    app = await launch({ ...options, cgroup: options.squeeze ? cgroup : null, ownSession: true, noSandbox: false, xDisplay: desktop.display, env: { ARDIA_PROFILE: "summary", ARDIA_TEST_TELEMETRY_ENDPOINT: `http://127.0.0.1:${inbox.address().port}/otel/v1/logs` }, settings: { memorySaverMode: "moderate", sleepUnusedTabsAfter: "1h" } }, smoke);
    const check = () => {
      app.check();
      if (desktop.ended()) throw new NoResult(`sway ended: ${JSON.stringify(desktop.ended())}`);
    };
    let appLines = 0;
    const until = async (test, ms, what) => {
      const limit = now() + ms;
      for (;;) {
        const found = await test();
        if (found) return found;
        check();
        if (now() > limit) throw new NoResult(what);
        await pause(50);
      }
    };
    const window = await until(async () => xwaylandWindows(await desktop.ask(4, "")).find(({ rect }) => rect.width > 300), 60_000, "Ardia opened no XWayland window");
    print(`SET UP   Ardia ${app.version} on headless sway, X11 through XWayland ${desktop.display}: sway lists its window (class ${window.class}, process ${window.pid}) as "xwayland"`);
    const capture = () => {
      const file = join(work, "frame.ppm");
      const got = spawnSync("grim", ["-t", "ppm", file], { env: smoke.clientEnv(desktop), encoding: "utf8", timeout: 20_000 });
      if (got.status !== 0) throw new NoResult(`grim failed: ${got.stderr}`);
      return smoke.parsePpm(readFileSync(file));
    };
    const click = async ({ x, y }) => {
      await desktop.ask(0, `seat - cursor set ${x} ${y}`);
      await desktop.ask(0, "seat - cursor press button1");
      await desktop.ask(0, "seat - cursor release button1");
    };
    const tabs = new Map();
    const pointOf = (name) => until(() => colourArea(capture(), startColour(server.page(name).index)), 45_000, `${name} never reached the screen`);
    for (const { name, kind } of [...idle, ...fronts]) {
      tabs.set(name, await app.open(server.url(name)));
      await until(() => server.reports(name, "loaded")[0], 60_000, `${name} never loaded`);
      if (["untouched", "front"].includes(kind)) continue;
      await click(await pointOf(name));
      await until(() => server.reports(name, "done")[0], 30_000, `a click on ${name} did nothing`);
    }
    let shown = fronts.at(-1).name;
    const point = await pointOf(shown);

    const gpu = () => gpuProcess(app.pids());
    let graphics = await until(gpu, 60_000, "Ardia has no graphics process");
    const dog = threads(graphics.pid);
    const chosen = [...graphics.command.matchAll(/--(use-gl|use-angle|disable-gpu[\w-]*|gpu-preferences)(=\S+)?/g)].map(([, name, value]) => (name === "gpu-preferences" ? null : `${name}${value ?? ""}`)).filter(Boolean);
    note("graphics", { pid: graphics.pid });
    print(`GRAPHICS process ${graphics.pid}, ${chosen.join(" ") || "no graphics switches"}; compositor thread ${dog.VizCompositorTh ? "found" : "not found"}; graphics watchdog thread ${dog.GpuWatchdog ? "running, so the compositor watchdog can run here unless drawing fell back to software" : "NOT running, so the compositor watchdog can't act in this run"}`);

    let waiting = null;
    let beating = true;
    let answered = 0;
    server.onReport((report) => {
      if (report.type !== "beat" || !waiting || report.name !== waiting.name) return;
      note("click", { took: now() - waiting.at });
      waiting = null;
      answered += 1;
    });
    let asking = null;
    const loop = (every, step) => loops.push((async () => {
      while (running) {
        const next = now() + every;
        await step();
        await pause(Math.max(10, next - now()));
      }
    })());
    loop(250, async () => {
      if (!beating || waiting) return;
      waiting = { at: now(), name: shown };
      await click(point);
    });
    loop(250, async () => {
      asking = now();
      await app.call("tabs.list", {}, 180_000);
      note("asked", { took: now() - asking });
      asking = null;
    });
    let stackedAt = 0;
    loop(250, async () => {
      const since = Math.min(waiting?.at ?? Infinity, asking ?? Infinity);
      if (now() - since < LONG) return;
      const { state, wchan, syscall } = readings(app.mainPid());
      const viz = threads(gpu()?.pid ?? 0).VizCompositorTh;
      note("waiting", { state: state?.split(" ")[0], wchan, syscall, compositor: viz?.state, compositorRan: viz?.ran });
      if (now() - since > 5_000 && stackedAt !== since) {
        stackedAt = since;
        const trace = spawn("gdb", ["-q", "-batch", "-nx", "-p", String(app.mainPid()), "-ex", "bt 60", "-ex", "info sharedlibrary"], { stdio: ["ignore", "pipe", "ignore"] });
        let text = "";
        trace.stdout.on("data", (chunk) => (text += chunk));
        trace.on("close", () => writeFileSync(join(options.out, `main-thread-${since}.txt`), text));
        trace.on("error", () => {});
        note("traced");
      }
    });
    loop(1_000, async () => {
      const found = gpu();
      if (found?.pid !== graphics?.pid) note("graphics", { pid: found?.pid ?? "gone", line: `was ${graphics?.pid ?? "gone"}` });
      graphics = found;
      const lines = app.log().replace(/\x1b\[[0-9;]*m/g, "").split("\n");
      for (const line of lines.slice(appLines, -1)) if (/slept|stays awake|trim|pressure|gpu|watchdog|compositor|crash|saving|saved|memory/i.test(line)) note("log", { line: line.trim().slice(0, 240) });
      appLines = Math.max(appLines, lines.length - 1);
    });
    loop(15_000, async () => {
      const awake = (await app.tabs()).filter(({ page }) => page !== "asleep").length;
      note("awake", { count: awake });
    });
    const failed = new Promise((_, fail) => loops.forEach((one) => one.catch(fail)));
    failed.catch(() => {});
    const wait = (ms) => Promise.race([pause(ms), failed]);

    await wait(5_000);
    if (answered < 5) throw new NoResult(`only ${answered} clicks were answered in the first five seconds, so the clicks don't reach the page`);
    const main = app.mainPid();
    const provenFrom = now();
    process.kill(main, "SIGSTOP");
    await pause(2_000);
    process.kill(main, "SIGCONT");
    await wait(3_000);
    const seen = stalls(events.filter(({ at }) => at >= provenFrom));
    if (!seen.some(({ ms }) => ms >= 1_500 && ms < 6_000)) throw new NoResult("stopping Ardia for two seconds on purpose went unnoticed, so this run can't see a freeze");
    print(`PROVEN   stopping Ardia on purpose for 2 s was seen as a wait of ${(seen[0].ms / 1000).toFixed(1)} s by ${seen[0].by.join(" and ")}`);

    const from = now();
    const fromDate = Date.now();
    const end = from + options.minutes * 60_000;
    let turn = 0;
    const levels = options.squeeze ? [null, 0.75, 0.6, 0.45] : [];
    const steps = levels.length;
    const starts = [];
    const mebibytes = (name) => Number(readFileSync(`${cgroup}/${name}`, "utf8").split("\n")[0]) / 1048576;
    let used = 0;
    if (options.squeeze) {
      used = mebibytes("memory.current");
      tracer = spawn("sudo", ["-n", "bpftrace", "-q", "-B", "line", join(fileURLToPath(import.meta.url), "../memory-trace.bt"), String(app.mainPid())], { stdio: ["ignore", "pipe", "pipe"] });
      let complaints = "";
      tracer.stdout.setEncoding("utf8").on("data", (chunk) => (traced += chunk));
      tracer.stderr.setEncoding("utf8").on("data", (chunk) => (complaints += chunk));
      await until(() => traced.includes("READY"), 60_000, "the kernel trace didn't start").catch((error) => {
        throw new NoResult(`${error.message}: ${complaints.slice(-800)}`);
      });
    }
    while (now() < end) {
      if (levels.length && now() >= from + (starts.length * (end - from)) / steps) {
        const share = levels.shift();
        starts.push({ at: now(), share });
        if (share) sudo(`echo ${Math.round(used * share)}M > ${cgroup}/memory.max`);
        note("memory limit", { line: share ? `${Math.round(used * share)} MiB of the ${Math.round(used)} MiB it used` : "none" });
      }
      await wait(Math.min(30_000, Math.max(0, end - now())));
      check();
      beating = false;
      await until(() => !waiting, 180_000, "a click was never answered in three minutes: Ardia is stuck");
      turn += 1;
      const next = fronts[turn % fronts.length].name;
      const mark = server.mark();
      const asked = now();
      await app.activate(tabs.get(next));
      await until(() => server.since(mark, next).length, 180_000, `${next} never came to the front`);
      note("switched", { name: next, took: now() - asked });
      shown = next;
      beating = true;
    }
    const watched = events.filter(({ at }) => at >= from);
    const minutes = ((now() - from) / 60_000).toFixed(0);
    const long = stalls(watched);
    const sleeps = watched.filter(({ event, line }) => event === "log" && /slept: /.test(line));
    print(`WATCHED  ${minutes} min; clicks: ${percentiles(watched.filter(({ event }) => event === "click").map(({ took }) => took))}; questions: ${percentiles(watched.filter(({ event }) => event === "asked").map(({ took }) => took))}; tab switches: ${percentiles(watched.filter(({ event }) => event === "switched").map(({ took }) => took))}`);
    const counts = watched.filter(({ event }) => event === "awake").map(({ count }) => count);
    print(`TABS     awake ${Math.max(...counts)} at most, ${counts.at(-1)} at the end; put to sleep: ${sleeps.length}${sleeps.length ? `, at ${sleeps.map(({ at }) => ((at - from) / 60_000).toFixed(1)).join(", ")} min` : ""}`);
    const pass = passes(app.log(), fromDate, Date.now());
    print(`PASSES   the app's whole update pass ran ${pass.count} times, ${pass.perSecond.toFixed(1)} a second, between ${pass.quietest} and ${pass.busiest} in any minute, with no download running (counted from its refused video upscaling call; the app doesn't log how long a pass takes, its own summaries are in ardia.log)`);
    print(`GRAPHICS process changes while watching: ${watched.filter(({ event }) => event === "graphics").length}`);
    const reads = options.squeeze ? parseReads(traced) : undefined;
    for (const [at, { at: began, share }] of starts.entries()) {
      const finish = starts[at + 1]?.at ?? now();
      const here = long.filter((stall) => stall.from >= began && stall.from < finish);
      print(`MEMORY   ${share ? `limited to ${Math.round(used * share)} MiB of the ${Math.round(used)} MiB it used` : "no limit"}, ${((finish - began) / 60_000).toFixed(0)} min: ${here.length} waits over a second${here.length ? `, the longest ${(Math.max(...here.map(({ ms }) => ms)) / 1000).toFixed(1)} s, ${(here.reduce((all, { ms }) => all + ms, 0) / 1000).toFixed(0)} s in all` : ""}; the main thread waited for ${readsBetween(reads, began, finish)}`);
    }
    if (options.squeeze) print(`MEMORY   processes killed for lack of memory: ${/^oom_kill (\d+)/m.exec(readFileSync(`${cgroup}/memory.events`, "utf8"))?.[1]}`);
    for (const [name, pattern] of [["GPU device lost, recreating context", /GPU device lost/i], ["GPU recovery failed, will retry on next frame", /GPU recovery failed/i]]) {
      const lines = watched.filter(({ event, line }) => event === "log" && pattern.test(line));
      print(`GPU LOG  "${name}": ${lines.length} times${lines.length ? `, at ${lines.slice(0, 40).map(({ at }) => ((at - from) / 60_000).toFixed(2)).join(", ")} min` : ""}`);
    }
    for (const stall of long.slice(0, 60)) print(describeStall(stall, from, reads));
    if (long.length > 60) print(`         and ${long.length - 60} more, all in timeline.jsonl`);
    print(long.length ? `FREEZES  ${long.length} waits over a second, the longest ${(Math.max(...long.map(({ ms }) => ms)) / 1000).toFixed(1)} s` : "FREEZES  none: no click and no question waited a second");
    print("LIMIT    this machine has no real graphics card, so a run without freezes doesn't clear the graphics part of #13338");

    if (options.squeeze) return 0;
    const dumps = dumpsIn(app.dataDir).length;
    const inboxBefore = reports.length;
    const victim = gpu();
    const killed = now();
    note("killing graphics", { pid: victim.pid });
    process.kill(victim.pid, "SIGTRAP");
    await until(() => gpu() && gpu().pid !== victim.pid, 60_000, "no new graphics process started after the kill").catch((error) => print(`GPU KILL ${error.message}`));
    await wait(30_000);
    const after = stalls(events.filter(({ at }) => at >= killed));
    const fresh = dumpsIn(app.dataDir).length - dumps;
    print(`GPU KILL SIGTRAP to process ${victim.pid}: new process ${gpu()?.pid ?? "none"}; ${fresh > 0 ? `${fresh} crash report written on this machine` : "NO crash report written"}; longest wait after it ${after.length ? `${(Math.max(...after.map(({ ms }) => ms)) / 1000).toFixed(1)} s` : "under a second"}; ${reports.length - inboxBefore} messages to the test address on this machine, ${reports.slice(inboxBefore).filter((text) => /crash/i.test(text)).length} naming a crash. Nothing was sent anywhere else`);
    return 0;
  } finally {
    running = false;
    await Promise.race([Promise.allSettled(loops), pause(5_000)]);
    if (tracer) spawnSync("sudo", ["-n", "pkill", "-INT", "-x", "bpftrace"]);
    if (traced) writeFileSync(join(options.out, "main-thread-reads.txt"), traced);
    if (desktop) writeFileSync(join(options.out, "sway.log"), desktop.log());
    await app?.stop();
    await desktop?.stop();
    await server.close();
    inbox.closeAllConnections();
    inbox.close();
    rmSync(work, { recursive: true, force: true });
  }
}

export function parse(argv) {
  const options = { app: null, pkg: null, out: null, repo: process.cwd(), minutes: 80, squeeze: false };
  for (let at = 0; at < argv.length; at += 2) {
    const key = { "--app": "app", "--package": "pkg", "--out": "out", "--repo": "repo", "--minutes": "minutes", "--squeeze": "squeeze" }[argv[at]];
    if (!key || argv[at + 1] === undefined) throw new Error(`bad option ${argv[at]}`);
    options[key] = key === "minutes" ? Number(argv[at + 1]) : key === "squeeze" ? argv[at + 1] === "yes" : resolve(argv[at + 1]);
  }
  if (Boolean(options.app) === Boolean(options.pkg) || !options.out || !(options.minutes > 0)) throw new Error("give --app or --package, --out and a number of minutes");
  return options;
}

async function main() {
  let options;
  try {
    options = parse(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exit(64);
  }
  mkdirSync(options.out, { recursive: true });
  const report = join(options.out, "report.txt");
  writeFileSync(report, "");
  const print = (line) => {
    console.log(line);
    appendFileSync(report, `${line}\n`);
  };
  const smoke = await import(pathToFileURL(join(options.repo, "scripts/linux/smoke-gpui.mjs")).href);
  let code = 3;
  try {
    code = await watch({ smoke, options, print });
  } catch (error) {
    print(`NO RESULT  ${error instanceof NoResult ? error.message : error.stack}`);
  }
  print(`DONE     exit ${code}`);
  process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
