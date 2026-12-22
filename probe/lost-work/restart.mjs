#!/usr/bin/env node
import { spawn } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NoResult, colourArea, launch, loadPage, pause, sleepReasons } from "./memory-saver.mjs";
import { startColour } from "./pages.mjs";

const USAGE = `usage: node restart.mjs --out DIR [--repo DIR] NAME=APP-FOLDER...

Types with real keys into three places of a page with a leave warning, restarts Ardia on the same profile (once by quitting,
once by killing it), touches nothing, lets Memory Saver put the page to sleep, opens it again, and says for each place whether
the text was lost by the restart or by the sleep. Exits 0 when every session gave an answer, else 3.`;

export const PLACES = { area: "text area", block: "editable block", draft: "field that saves its own draft" };
export const TYPED = { area: "alpha", block: "bravo", draft: "delta" };
export const EDITORS = { found: "warns as soon as it finds text", always: "always warns", typed: "warns only after typing" };
const FRONTS = 6;

export function editorHtml(name, index) {
  const colour = (at) => `rgb(${startColour(index * 3 + at).join(", ")})`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title><link rel="icon" href="data:,"><style>
html, body { margin: 0; height: 100%; overflow: hidden; }
#area, #block, #draft { display: block; box-sizing: border-box; width: 100%; height: 33.33vh; margin: 0; padding: 8px; border: 0; border-radius: 0; outline: 0; resize: none; font: 20px sans-serif; color: black; }
#area { background: ${colour(0)}; } #block { background: ${colour(1)}; } #draft { background: ${colour(2)}; }
</style></head><body><textarea id="area" spellcheck="false"></textarea><div id="block" contenteditable="true" spellcheck="false"></div><input id="draft" autocomplete="off" spellcheck="false"><script>
const name = ${JSON.stringify(name)};
const id = crypto.randomUUID().slice(0, 8);
const [area, block, draft] = ["area", "block", "draft"].map((one) => document.getElementById(one));
let warning = false;
const ask = (event) => { event.preventDefault(); event.returnValue = true; };
const warn = () => { if (!warning) addEventListener("beforeunload", ask); warning = true; };
const texts = () => ({ area: area.value, block: block.textContent, draft: draft.value });
const report = (type) => fetch("/report", { method: "POST", keepalive: true, cache: "no-store",
  body: JSON.stringify({ name, id, type, warning, used: navigator.userActivation.hasBeenActive, discarded: document.wasDiscarded === true, texts: texts() }) }).catch(() => {});
if (name === "always") warn();
draft.value = localStorage.getItem("draft-" + name) ?? "";
for (const place of [area, block, draft]) place.addEventListener("input", () => { warn(); localStorage.setItem("draft-" + name, draft.value); report("typed"); });
document.addEventListener("visibilitychange", () => report(document.visibilityState === "visible" ? "shown" : "hidden"));
addEventListener("load", () => setTimeout(() => { if (name === "found" && Object.values(texts()).some(Boolean)) warn(); report("loaded"); }, 700));
</script></body></html>`;
}

const plainHtml = (name) => `<!doctype html><html><head><title>${name}</title><link rel="icon" href="data:,"></head><body><p>${name}</p><script>
const id = crypto.randomUUID().slice(0, 8);
const report = (type) => fetch("/report", { method: "POST", keepalive: true, body: JSON.stringify({ name: "${name}", id, type }) }).catch(() => {});
document.addEventListener("visibilitychange", () => report(document.visibilityState === "visible" ? "shown" : "hidden"));
addEventListener("load", () => setTimeout(() => report("loaded"), 100));
</script></body></html>`;

export async function startServer() {
  const reports = [];
  const asked = new Map();
  const editors = Object.keys(EDITORS);
  const server = http.createServer((req, res) => {
    const name = req.url.split("/").pop();
    if (req.method === "POST") {
      let text = "";
      req.on("data", (chunk) => (text += chunk)).on("end", () => {
        reports.push({ ...JSON.parse(text), at: Date.now() });
        res.writeHead(204).end();
      });
      return;
    }
    asked.set(name, (asked.get(name) ?? 0) + 1);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }).end(editors.includes(name) ? editorHtml(name, editors.indexOf(name)) : plainHtml(name));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: (name) => `http://127.0.0.1:${server.address().port}/page/${name}`,
    mark: () => reports.length,
    asked: (name) => asked.get(name) ?? 0,
    since: (mark, name, types) => reports.slice(mark).filter((report) => report.name === name && types.includes(report.type)),
    close: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  };
}

export function judge(wanted, restarted, reopened) {
  if (restarted !== wanted) return restarted === "" ? "lost by the restart" : `changed by the restart to "${restarted}"`;
  if (reopened === undefined) return "UNCLEAR, the page never answered";
  if (reopened === wanted) return "still there";
  return reopened === "" ? "LOST BY THE SLEEP" : `CHANGED BY THE SLEEP to "${reopened}"`;
}

const until = async (app, test, ms, what) => {
  const limit = Date.now() + ms;
  for (;;) {
    const found = await test();
    if (found) return found;
    app.check();
    if (Date.now() > limit) throw new NoResult(what);
    await pause(200);
  }
};

async function type(app, server, name, index) {
  for (const [at, place] of Object.keys(PLACES).entries()) {
    const point = await until(app, async () => colourArea(app.capture(), startColour(index * 3 + at), 3), 60_000, `the ${PLACES[place]} of ${name} never reached the screen`);
    const mark = server.mark();
    app.click(point);
    await pause(200);
    for (const letter of TYPED[place]) app.key(letter);
    await until(app, () => server.since(mark, name, ["typed"]).at(-1)?.texts[place] === TYPED[place], 20_000, `typing into the ${PLACES[place]} of ${name} gave ${JSON.stringify(server.since(mark, name, ["typed"]).at(-1)?.texts)}`);
  }
}

export async function session({ label, app: folder, how, options, smoke, startApp, print }) {
  const work = mkdtempSync(join(tmpdir(), "ardia-restart-"));
  const copy = join(work, "app");
  cpSync(folder, copy, { recursive: true, verbatimSymlinks: true });
  const server = await startServer();
  const lines = [];
  const say = (line) => lines.push(line);
  const editors = Object.keys(EDITORS);
  const fronts = Array.from({ length: FRONTS }, (_, at) => `front-${at + 1}`);
  const start = (step) => startApp(() => launch({ app: copy, profile: work, out: join(options.out, `${label}-${how}-${step}`), repo: options.repo, noSandbox: false, env: {} }, smoke));
  let app = null;
  const loads = [];
  const timed = async (when, name, open, loaded) => {
    const before = server.asked(name);
    const one = await loadPage(app, { name, url: server.url(name), open, loaded, asked: () => server.asked(name) - before });
    loads.push({ when, name, took: one.took, tries: one.tries });
    for (const line of one.notes) say(`   SLOW LOAD  ${label}, ${how}, ${when}: ${line}`);
    if (one.tries > 1) say(`   SLOW LOAD  ${label}, ${how}, ${when}: a second try loaded ${name} in ${one.secondTry} ms`);
    return one;
  };
  try {
    app = await start("first");
    for (const [index, name] of editors.entries()) {
      await timed("first start", name, () => app.open(server.url(name)), () => server.since(0, name, ["loaded"])[0]);
      await type(app, server, name, index);
    }
    for (const name of ["ordinary", ...fronts]) {
      await timed("first start", name, () => app.open(server.url(name)), () => server.since(0, name, ["loaded"])[0]);
    }
    const typed = Object.fromEntries(editors.map((name) => [name, server.since(0, name, ["hidden"]).at(-1)]));
    for (const name of editors) if (!typed[name]?.used || !typed[name].warning) throw new NoResult(`${name} should have been used and warn before the restart: ${JSON.stringify(typed[name])}`);
    await pause(20_000);
    const gone = how === "quit" ? await app.quit() : await app.kill();
    if (!gone) throw new NoResult(`Ardia was still running a minute after the ${how}`);
    say(`${label}, ${how}: Ardia ended ${how === "quit" ? "by its own quit" : "by a kill"}, ${JSON.stringify(app.ended())}`);
    await app.stop();

    const restart = server.mark();
    app = await start("second");
    await pause(5_000);
    const tabs = new Map((await app.tabs()).map((tab) => [String(tab.url).split("/").pop(), tab.id]));
    const missing = [...editors, "ordinary", ...fronts].filter((name) => !tabs.has(name));
    if (missing.length) throw new NoResult(`after the ${how} these tabs weren't restored: ${missing.join(", ")}`);
    const restarted = {};
    for (const name of [...editors, "ordinary", ...fronts]) {
      const alone = server.since(restart, name, ["loaded"])[0];
      if (alone) restarted[name] = alone;
      else restarted[name] = (await timed("after the restart", name, async () => (await app.activate(tabs.get(name)), tabs.get(name)), () => server.since(restart, name, ["loaded"])[0])).report;
      restarted[name].shownFor = alone ? "loaded by itself" : "loaded when shown";
      if (editors.includes(name)) await app.shot(`after-restart-${name}`);
    }
    await app.activate(tabs.get(fronts.at(-1)));
    const asleep = new Map();
    const limit = Date.now() + 22 * 60_000;
    while (Date.now() < limit) {
      for (const { id, page } of await app.tabs()) if (page === "asleep" && !asleep.has(id)) asleep.set(id, Date.now());
      const control = asleep.get(tabs.get("ordinary"));
      if (control && (editors.every((name) => asleep.has(tabs.get(name))) || Date.now() - control > 200_000)) break;
      app.check();
      await pause(5_000);
    }
    if (!asleep.has(tabs.get("ordinary"))) throw new NoResult("the ordinary page never went to sleep, so nothing is proven about sleep");
    let lost = 0;
    const reasons = sleepReasons(app.log());
    for (const name of editors) {
      const before = server.since(restart, name, ["hidden", "loaded"]).at(-1);
      const mark = server.mark();
      await app.activate(tabs.get(name));
      const answer = await until(app, () => server.since(mark, name, ["shown", "loaded"]).at(-1), 45_000, "").catch((error) => {
        if (error.message) throw error;
        return null;
      });
      await pause(1_500);
      const final = server.since(mark, name, ["shown", "loaded"]).at(-1) ?? answer;
      await app.shot(`after-sleep-${name}`);
      const slept = asleep.has(tabs.get(name));
      if (slept !== (final?.id !== before.id)) say(`   NOTE  ${name}: Ardia said ${slept ? "asleep" : "awake"}, but the page ${final?.id === before.id ? "is the same one" : "is a new one"}`);
      for (const place of Object.keys(PLACES)) {
        const verdict = judge(TYPED[place], restarted[name].texts[place], final?.texts[place]);
        if (/BY THE SLEEP/.test(verdict)) lost += 1;
        say(`| ${label} | ${how} | ${EDITORS[name]} | ${PLACES[place]} | ${restarted[name].texts[place] || "empty"} | ${before.warning ? "on" : "off"} | ${before.used ? "yes" : "no"} | ${slept ? "slept" : "stayed awake"} | ${final ? final.texts[place] || "empty" : "no answer"} | ${verdict} |`);
      }
      say(`   ${name}: ${restarted[name].shownFor}; discarded flag after reopening: ${final?.discarded}; Ardia said: ${reasons.get(tabs.get(name))?.join("; ") ?? "nothing about this tab"}`);
    }
    return { label, how, lost, lines };
  } catch (error) {
    if (app) await app.shot("failure").catch(() => {});
    say(`NO RESULT  ${label}, ${how}: ${error instanceof NoResult ? error.message : error.stack}`);
    return { label, how, lost: null, lines };
  } finally {
    if (loads.length) {
      const all = loads.map(({ took }) => took).sort((a, b) => a - b);
      say(`   LOAD TIMES  ${label}, ${how}: ${all.length} loads, half within ${all[Math.floor(all.length / 2)]} ms, slowest ${all.at(-1)} ms (${loads.find(({ took }) => took === all.at(-1)).name}), second tries ${loads.filter(({ tries }) => tries > 1).length}`);
      writeFileSync(join(options.out, `loads-${label}-${how}.json`), JSON.stringify(loads));
    }
    await app?.stop();
    await server.close();
    rmSync(work, { recursive: true, force: true });
    for (const line of lines.filter((one) => !one.startsWith("|"))) print(line);
  }
}

async function main() {
  const options = { out: null, repo: process.cwd(), only: null };
  const apps = [];
  const words = process.argv.slice(2);
  while (words.length) {
    const word = words.shift();
    if (word === "--out") options.out = resolve(words.shift());
    else if (word === "--repo") options.repo = resolve(words.shift());
    else if (word === "--only") options.only = words.shift();
    else apps.push(word.split("="));
  }
  if (!options.out || !apps.length || apps.some(([, folder]) => !folder)) {
    console.error(USAGE);
    process.exit(64);
  }
  mkdirSync(options.out, { recursive: true });
  const saved = (label, how) => join(options.out, `result-${label}-${how}.json`);
  if (options.only) {
    const [label, folder] = apps[0];
    const smoke = await import(pathToFileURL(join(options.repo, "scripts/linux/smoke-gpui.mjs")).href);
    const result = await session({ label, app: resolve(folder), how: options.only, options, smoke, startApp: (run) => run(), print: console.log });
    writeFileSync(saved(label, options.only), JSON.stringify(result));
    process.exit(0);
  }
  const report = join(options.out, "restart.txt");
  writeFileSync(report, "");
  const print = (line) => (console.log(line), appendFileSync(report, `${line}\n`));
  const alone = apps.flatMap(([label, folder]) => ["quit", "kill"].map((how) => ({ label, folder, how })));
  const results = await Promise.all(alone.map(async ({ label, folder, how }, at) => {
    await pause(at * 10_000);
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--out", options.out, "--repo", options.repo, "--only", how, `${label}=${folder}`], { stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (said += chunk));
    const code = await new Promise((done) => child.on("close", done));
    for (const line of said.trimEnd().split("\n")) print(line);
    if (code === 0) return JSON.parse(readFileSync(saved(label, how), "utf8"));
    print(`NO RESULT  ${label}, ${how}: its test process ended with ${code}`);
    return { label, how, lost: null, lines: [] };
  }));
  print("\n| App | Ended by | Page | Place | After the restart | Leave warning when it slept | Counted as used | Slept | Opened again | Result |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const { lines } of results) for (const line of lines.filter((one) => one.startsWith("|"))) print(line);
  for (const { label, how, lost } of results) print(`ANSWER  ${label}, ${how}: ${lost === null ? "no result" : lost ? `${lost} places lost text to the sleep` : "no text was lost to the sleep"}`);
  process.exit(results.some(({ lost }) => lost === null) ? 3 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
