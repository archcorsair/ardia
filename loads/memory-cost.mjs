#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { totalmem, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NoResult, colourArea, keptOnMaximum, launch, loadPage, pause, sleepReasons } from "./memory-saver.mjs";
import { startColour, startPages } from "./pages.mjs";

const USAGE = `usage: node memory-cost.mjs --without DIR --with DIR [--base DIR] [--names without=NAME,with=NAME] --out DIR [--repo DIR] [--rounds N] [--limit-minutes N]

Opens the same tabs in the same order in two builds of a packaged Linux Ardia, with Memory Saver on Maximum, waits until no
more tabs go to sleep, and compares how many stay awake and how much memory (PSS) all of Ardia's processes use.
Each round runs both builds side by side and swaps which one starts first. Exits 0 when every round gave numbers, else 3.`;

const MIB = 1024;
const LEAST_MIB = 200;

export const HEAVY = ["socket", "plain", "closedSocket", "plain", "socket", "untouched", "plain", "socket", "form", "plain", "closedSocket", "socket", "plain", "untouched", "socket", "plain", "closedSocket", "plain", "socket", "untouched"];
export const EVERYDAY = Array.from({ length: 20 }, (_, at) => ([4, 13].includes(at) ? "socket" : "plain"));

export function pagesFor(keep, mix = HEAVY, background = mix.length) {
  const seen = {};
  const kinds = Array.from({ length: background }, (_, at) => mix[at % mix.length]);
  const named = kinds.map((kind) => ({ kind, name: `${kind}-${(seen[kind] = (seen[kind] ?? 0) + 1)}` }));
  return [...named, ...Array.from({ length: keep }, (_, at) => ({ kind: "plain", name: `newest-${at + 1}` }))];
}

export function parseSizes(text) {
  const sizes = new Map();
  for (const part of text.split("== ").slice(1)) {
    const field = (name) => new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(part)?.[1];
    if (field("Pss") !== undefined) sizes.set(Number(part.split("\n")[0]), { pss: Number(field("Pss")), swap: Number(field("SwapPss") ?? 0) });
  }
  return sizes;
}

const SCRIPT = `for p in "$@"; do echo "== $p"; cat "/proc/$p/smaps_rollup"; done 2>/dev/null; true`;

export function measure(app) {
  const processes = app.processes();
  const got = spawnSync("sudo", ["-n", "sh", "-c", SCRIPT, "sh", ...processes.map(({ pid }) => String(pid))], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (got.status !== 0) throw new NoResult(`reading process memory failed: ${got.stderr}`);
  const sizes = parseSizes(got.stdout);
  const running = new Set(app.processes().map(({ pid }) => pid));
  return processes.filter(({ pid }) => running.has(pid)).map(({ pid, type, extension }) => ({ pid, type, extension, pss: sizes.get(pid)?.pss ?? null, swap: sizes.get(pid)?.swap ?? 0 }));
}

export function listOf(rows) {
  const groups = new Map();
  for (const { type, extension, pss, swap } of rows) {
    const name = extension ? "extension" : type === "renderer" ? "page" : type;
    groups.set(name, [...(groups.get(name) ?? []), (pss ?? 0) + swap]);
  }
  return [...groups].map(([name, sizes]) => `${name} x${sizes.length}: ${sizes.sort((a, b) => b - a).map((size) => (size / MIB).toFixed(0)).join("+")} MiB`).join("; ");
}

export function totals(rows) {
  const unread = rows.filter(({ pss }) => pss === null).length;
  if (unread || !rows.length) throw new NoResult(`${unread} of ${rows.length} processes had no readable memory`);
  const sum = (list) => list.reduce((all, { pss, swap }) => all + pss + swap, 0) / MIB;
  const pages = rows.filter(({ type, extension }) => type === "renderer" && !extension);
  const count = (wanted) => rows.filter(({ type }) => type === wanted).length;
  const problems = [];
  if (count("browser") !== 1) problems.push(`${count("browser")} browser processes`);
  if (count("gpu-process") !== 1) problems.push(`${count("gpu-process")} graphics processes`);
  if (!pages.length) problems.push("no page process");
  if (sum(rows) < LEAST_MIB) problems.push(`only ${sum(rows).toFixed(0)} MiB in all`);
  if (problems.length) throw new NoResult(`these numbers can't be Ardia's: ${problems.join(", ")} (${listOf(rows)})`);
  return { total: sum(rows), main: sum(rows.filter(({ type }) => type === "browser")), renderers: sum(pages), rendererCount: pages.length, processes: rows.length, list: listOf(rows) };
}

export async function side(app, pages, server, { ready = async () => {}, settleMs = 200_000, limitMs, floorMs = 600_000, pollMs = 10_000, patienceMs = 90_000, read = measure }) {
  const tabs = new Map();
  const loads = [];
  const until = async (test, what) => {
    const limit = Date.now() + patienceMs;
    for (;;) {
      const found = await test();
      if (found) return found;
      app.check();
      if (Date.now() > limit) throw new NoResult(what);
      await pause(Math.min(150, pollMs));
    }
  };
  for (const { name, kind } of pages) {
    const one = await loadPage(app, { name, url: server.url(name), open: () => app.open(server.url(name)), loaded: () => server.reports(name, "loaded")[0], asked: () => server.facts(name).gets, pollMs: Math.min(100, pollMs) });
    tabs.set(name, one.tab);
    loads.push({ name, took: one.took, tries: one.tries });
    if (kind === "untouched") continue;
    const at = await until(async () => colourArea(await app.capture(), startColour(server.page(name).index)), `${name} never reached the screen`);
    await app.click(at);
    await until(() => (kind === "form" ? server.reports(name, "loaded").find(({ state }) => state === "receipt") : server.reports(name, "done")[0]), `a click on ${name} did nothing`);
  }
  await ready();
  const opened = Date.now();
  const awakeTabs = async () => {
    const rows = new Map((await app.tabs()).map((tab) => [tab.id, tab.page]));
    return pages.filter(({ name }) => rows.get(tabs.get(name)) !== "asleep").map(({ name }) => name);
  };
  const before = totals(read(app));
  let awake = await awakeTabs();
  if (before.rendererCount < pages.length / 2) throw new NoResult(`${pages.length} tabs were open but only ${before.rendererCount} page processes ran (${before.list})`);
  let changed = Date.now();
  let settled = false;
  while (Date.now() - opened < limitMs) {
    app.check();
    const now = await awakeTabs();
    if (now.join() !== awake.join()) changed = Date.now();
    awake = now;
    if (Date.now() - opened >= floorMs + settleMs && Date.now() - changed >= settleMs) {
      settled = true;
      break;
    }
    await pause(pollMs);
  }
  const seen = [];
  for (let at = 0; at < 3; at += 1) {
    seen.push(totals(read(app)));
    await pause(Math.min(5_000, pollMs));
  }
  const after = seen.sort((a, b) => a.total - b.total)[1];
  const reasons = sleepReasons(app.log());
  return { settled, loads, before, after, awake: awake.map((name) => ({ name, why: reasons.get(tabs.get(name))?.at(-1) ?? "no line about this tab" })), opened: pages.length };
}

export function pressure(meminfo, psi) {
  const field = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(meminfo)[1]) / MIB;
  const line = (kind) => /avg10=([\d.]+) .*total=(\d+)/.exec(new RegExp(`^${kind} .*`, "m").exec(psi)?.[0] ?? "");
  const [some, full] = [line("some"), line("full")];
  if (!some) throw new NoResult("this machine doesn't report memory pressure");
  return { free: field("MemAvailable"), total: field("MemTotal"), swapUsed: field("SwapTotal") - field("SwapFree"), some: Number(some[2]) / 1000, someAvg: Number(some[1]), full: full ? Number(full[2]) / 1000 : 0 };
}

export function roundPressure(samples) {
  const [first, last] = [samples[0], samples.at(-1)];
  const stalled = last.some - first.some;
  const free = Math.min(...samples.map((sample) => sample.free));
  const busiest = Math.max(...samples.map((sample) => sample.someAvg));
  const why = [];
  if (free < first.total * 0.2) why.push(`free memory fell to ${mib(free)}`);
  if (busiest >= 1) why.push(`tasks waited for memory ${busiest}% of some 10 seconds`);
  if (stalled > 1_000) why.push(`tasks waited ${stalled.toFixed(0)} ms for memory in all`);
  if (last.swapUsed - first.swapUsed > 64) why.push(`${mib(last.swapUsed - first.swapUsed)} went to swap`);
  return { valid: why.length === 0, why, text: `lowest free memory ${mib(free)} of ${mib(first.total)}; tasks waited ${stalled.toFixed(0)} ms for memory in all, at most ${busiest}% of any 10 seconds` };
}

const mib = (value) => `${value.toFixed(0)} MiB`;
const range = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return `${mib(sorted[Math.floor(sorted.length / 2)])} (${sorted.map((value) => value.toFixed(0)).join(", ")})`;
};

const PLAINLY = { socket: "with an open connection", closedSocket: "whose connection had already closed (the known cost shared with Windows, #12658)", form: "that came from a form", untouched: "nobody used", plain: "ordinary" };
const kindsOf = (awake) => awake.reduce((all, { name }) => ({ ...all, [name.replace(/-\d+$/, "")]: (all[name.replace(/-\d+$/, "")] ?? 0) + 1 }), {});

const background = ({ awake, opened }, newest) => {
  const total = opened - newest;
  const kept = awake.filter(({ name }) => !name.startsWith("newest")).length;
  return { total, kept, slept: total - kept };
};

export function table(rounds, newest, names = {}) {
  const lines = ["| Round | App | Background tabs opened | Slept of those | Main process before, MiB | after | All pages before, MiB | after | Everything before, MiB | after |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"];
  for (const [at, round] of rounds.entries()) {
    for (const [label, one] of Object.entries(round)) {
      const { total, slept } = background(one, newest);
      const cells = [one.before.main, one.after.main, one.before.renderers, one.after.renderers, one.before.total, one.after.total].map((value) => value.toFixed(0));
      lines.push(`| ${at + 1} | ${names[label] ?? label} | ${total} | ${slept} | ${cells.join(" | ")} |`);
    }
  }
  return lines;
}

export function summary(rounds, newest, names = {}) {
  const lines = [];
  const labels = Object.keys(rounds[0]);
  const called = (label) => names[label] ?? label;
  for (const label of labels.filter((one) => one !== "with")) {
    const extra = rounds.map((round) => round.with.awake.length - round[label].awake.length);
    const more = (part) => rounds.map((round) => round.with.after[part] - round[label].after[part]);
    const offset = (part) => rounds.map((round) => round.with.before[part] - round[label].before[part]);
    const fair = (part) => more(part).map((value, at) => value - offset(part)[at]);
    lines.push(`AGAINST  ${called(label)}`);
    if (extra.every((count) => count > 0)) {
      lines.push(`  PER EXTRA TAB  ${range(more("total").map((value, at) => value / extra[at]))} as measured; ${range(fair("total").map((value, at) => value / extra[at]))} once the difference between the builds is taken off`);
    } else lines.push("  PER EXTRA TAB  no number: the two builds kept the same tabs awake in at least one round");
    lines.push(`  TOTAL          ${range(more("total"))} more with the fix as measured; ${range(fair("total"))} once the difference between the builds is taken off`);
    lines.push(`  MAIN PROCESS   ${range(more("main"))} more; ${range(fair("main"))} without the builds' difference`);
    lines.push(`  PAGES          ${range(more("renderers"))} more; ${range(fair("renderers"))} without the builds' difference`);
    lines.push(`  BUILDS         with all ${rounds[0].with.opened} tabs awake the build with the fix already used ${range(offset("total"))} more`);
    lines.push(`  EXTRA TABS     ${extra.join(", ")}`);
  }
  const first = kindsOf(rounds[0].with.awake);
  const other = kindsOf(rounds[0][labels.find((one) => one !== "with")].awake);
  lines.push(`KINDS    of the extra tabs in round 1: ${Object.keys(first).filter((kind) => first[kind] > (other[kind] ?? 0)).map((kind) => `${first[kind] - (other[kind] ?? 0)} ${PLAINLY[kind] ?? kind}`).join(", ") || "none"}`);
  return [...lines, ...table(rounds, newest, names)];
}

function parse(argv) {
  const options = { rounds: 3, limitMinutes: 30, repo: process.cwd() };
  for (let at = 0; at < argv.length; at += 2) {
    const key = { "--without": "without", "--with": "with", "--base": "base", "--names": "names", "--out": "out", "--repo": "repo", "--rounds": "rounds", "--limit-minutes": "limitMinutes" }[argv[at]];
    if (!key || argv[at + 1] === undefined) throw new Error(`bad option ${argv[at]}`);
    options[key] = ["rounds", "limitMinutes"].includes(key) ? Number(argv[at + 1]) : key === "names" ? Object.fromEntries(argv[at + 1].split(",").map((one) => one.split("="))) : resolve(argv[at + 1]);
  }
  if (!options.without || !options.with || !options.out) throw new Error("--without, --with and --out are required");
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
  const report = join(options.out, "memory.txt");
  writeFileSync(report, "");
  const print = (line) => {
    console.log(line);
    appendFileSync(report, `${line}\n`);
  };
  const smoke = await import(pathToFileURL(join(options.repo, "scripts/linux/smoke-gpui.mjs")).href);
  const labels = ["without", "base", "with"].filter((label) => options[label]);
  const called = (label) => (options.names?.[label] ?? label).padEnd(11);
  const keep = keptOnMaximum(totalmem());
  const sample = () => pressure(readFileSync("/proc/meminfo", "utf8"), readFileSync("/proc/pressure/memory", "utf8"));
  const began = Date.now();
  const minutes = () => (Date.now() - began) / 60_000;
  let last = Promise.resolve();
  const start = (label, work, out) => {
    const turn = last.then(() => {
      cpSync(options[label], join(work, label), { recursive: true, verbatimSymlinks: true });
      return launch({ app: join(work, label), out: join(options.out, out), repo: options.repo, ownSession: true, noSandbox: false, env: {} }, smoke);
    });
    last = turn.catch(() => {});
    return turn;
  };
  const sizes = {};
  for (const label of labels) {
    const work = mkdtempSync(join(tmpdir(), "ardia-memory-proof-"));
    let app = null;
    let server = null;
    try {
      app = await start(label, work, `proof-${label}`);
      const pages = pagesFor(0).slice(0, 5);
      server = await startPages(pages);
      for (const { name } of pages) await app.open(server.url(name));
      await pause(5_000);
      const seen = totals(measure(app));
      if (seen.rendererCount < 3) throw new NoResult(`5 tabs were open but only ${seen.rendererCount} page processes ran (${seen.list})`);
      sizes[label] = { page: seen.renderers / seen.rendererCount, rest: seen.total - seen.renderers };
      print(`PROOF    ${called(label)} with 5 tabs: ${mib(seen.total)}: ${seen.list}`);
    } catch (error) {
      print(`NO RESULT  the small run on ${called(label).trim()}: ${error instanceof NoResult ? error.message : error.stack}`);
      await app?.stop();
      process.exit(3);
    }
    await app.stop();
    await server.close();
    rmSync(work, { recursive: true, force: true });
  }

  const both = labels.filter((label) => label !== "base");
  const groups = {
    heavy20: { title: "20 background tabs, many with connections or forms (a guess, far more than most people have)", labels, pages: pagesFor(keep), rounds: options.rounds },
    everyday20: { title: "20 background tabs, ordinary pages and two with a connection (a guess at normal use)", labels: both, pages: pagesFor(keep, EVERYDAY), rounds: 1 },
    heavy60: { title: "60 background tabs, the first mix three times over", labels: both, pages: pagesFor(keep, HEAVY, 60), rounds: options.rounds },
  };
  const results = Object.fromEntries(Object.keys(groups).map((key) => [key, []]));
  const need = ({ labels: apps, pages }) => apps.reduce((all, label) => all + sizes[label].rest + sizes[label].page * pages.length, 0);
  const { free, total } = sample();
  const together = need(groups.heavy20) + need(groups.heavy60);
  const parallel = free - together > total * 0.3;
  print(`PLAN     the 20 and 60 tab rounds need about ${mib(together)} together and ${mib(free)} is free, so they run ${parallel ? "at the same time" : "one after the other"}`);

  const runRound = async (key, round) => {
    const { labels: apps, pages } = groups[key];
    const lines = [];
    const say = (line) => lines.push(`${key.padEnd(10)} round ${round}  ${line}`);
    const work = mkdtempSync(join(tmpdir(), "ardia-memory-cost-"));
    const order = apps.map((_, at) => apps[(at + round - 1) % apps.length]);
    const running = {};
    const servers = [];
    const samples = [sample()];
    const watch = setInterval(() => samples.push(sample()), 2_000);
    let arrived = 0;
    let release;
    const all = new Promise((done) => (release = done));
    const ready = async () => {
      arrived += 1;
      if (arrived === order.length) release();
      await all;
    };
    try {
      for (const label of order) running[label] = await start(label, work, `${key}-${round}-${label}`);
      const settled = await Promise.allSettled(order.map(async (label) => {
        const server = await startPages(pages);
        servers.push(server);
        try {
          return [label, await side(running[label], pages, server, { ready, limitMs: options.limitMinutes * 60_000 })];
        } catch (error) {
          release();
          throw new NoResult(`${called(label).trim()}: ${error instanceof NoResult ? error.message : error.stack}`);
        }
      }));
      const broken = settled.find(({ status }) => status === "rejected");
      if (broken) throw broken.reason;
      const found = Object.fromEntries(settled.map(({ value }) => value));
      const result = Object.fromEntries(apps.map((label) => [label, found[label]]));
      for (const label of apps) {
        const one = result[label];
        const { total: opened, slept } = background(one, keep);
        say(`${called(label)} ${opened} background tabs, ${slept} slept; ${mib(one.before.total)} before, ${mib(one.after.total)} after${one.settled ? "" : "; NOT SETTLED"}`);
        say(`   before: ${one.before.list}`);
        say(`   after:  ${one.after.list}`);
        say(`   slowest page load ${Math.max(...one.loads.map(({ took }) => took))} ms, second tries: ${one.loads.filter(({ tries }) => tries > 1).map(({ name }) => name).join(", ") || "none"}`);
        say(`   kept in the background: ${one.awake.filter(({ name }) => !name.startsWith("newest")).map(({ name }) => name).join(", ") || "none"}`);
        if (!one.settled) throw new NoResult(`${called(label).trim()} was still putting tabs to sleep`);
      }
      samples.push(sample());
      const memory = roundPressure(samples);
      say(`${memory.valid ? "VALID" : "NOT VALID"}  ${memory.text}`);
      if (!memory.valid) throw new NoResult(`the machine ran short of memory (${memory.why.join("; ")}), so one app can have changed what the other did`);
      results[key].push(result);
    } catch (error) {
      say(`NO RESULT  ${error instanceof NoResult ? error.message : error.stack}`);
    } finally {
      clearInterval(watch);
      await Promise.all(Object.values(running).map((app) => app.stop().catch((error) => say(`stopping failed: ${error.message}`))));
      await Promise.all(servers.map((server) => server.close()));
      rmSync(work, { recursive: true, force: true });
      for (const line of lines) print(line);
      writeFileSync(join(options.out, "memory.json"), JSON.stringify(results, null, 1));
    }
  };
  const LAST_START = 80;
  const lane = async (rounds) => {
    for (const [key, round] of rounds) {
      if (minutes() > LAST_START) print(`${key.padEnd(10)} round ${round}  SKIPPED  no time left for it`);
      else await runRound(key, round);
    }
  };
  const roundsOf = (key, count = groups[key].rounds) => Array.from({ length: count }, (_, at) => [key, at + 1]);
  if (parallel) await Promise.all([lane([...roundsOf("heavy20"), ...roundsOf("everyday20")]), lane(roundsOf("heavy60"))]);
  else await lane([...roundsOf("heavy20"), ...roundsOf("heavy60", 2), ...roundsOf("everyday20")]);

  let short = false;
  for (const [key, { title, rounds }] of Object.entries(groups)) {
    const got = results[key];
    print(`\nRESULT   ${title}: ${got.length} rounds gave numbers`);
    if (got.length) for (const line of summary(got, keep, options.names)) print(line);
    if (got.length < (key === "heavy60" ? 2 : rounds)) short = true;
  }
  print(`\nNOTE     the ${keep} newest tabs always stay awake and aren't counted as background tabs; the pages here are almost empty, so a real page costs more`);
  print(`DONE     after ${minutes().toFixed(0)} minutes${short ? ", with rounds missing" : ""}`);
  process.exit(short ? 3 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
