#!/usr/bin/env node
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NoResult, colourArea, launch, loadPage, pause, sleepReasons } from "./memory-saver.mjs";
import { startColour } from "./pages.mjs";

const USAGE = `usage: node restart.mjs --out DIR [--repo DIR] [--how quit,kill,stay] NAME=APP-FOLDER...

Types with real keys into three places of a page with a leave warning, restarts Ardia on the same profile (once by quitting,
once by killing it), touches nothing, lets Memory Saver put the page to sleep, opens it again, and says for each place whether
the text was lost by the restart or by the sleep. Exits 0 when every session gave an answer, else 3.`;

export const PLACES = { area: "text area", block: "editable block", draft: "field that saves its own draft" };
export const TYPED = { area: "alpha", block: "bravo", draft: "delta" };
export const EDITORS = { found: "warns as soon as it finds text", always: "always warns", typed: "warns only after typing" };
const FRONTS = 2;
const SHOW_CONTROLS_EVERY_MS = 5 * 60_000;
const kindOf = (name) => name.replace("control-", "");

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
  body: JSON.stringify({ name, id, type, warning, used: navigator.userActivation.hasBeenActive, discarded: document.wasDiscarded === true, visible: document.visibilityState === "visible", texts: texts() }) }).catch(() => {});
if (${JSON.stringify(kindOf(name))} === "always") warn();
draft.value = localStorage.getItem("draft-" + name) ?? "";
for (const place of [area, block, draft]) place.addEventListener("input", () => { warn(); localStorage.setItem("draft-" + name, draft.value); report("typed"); });
document.addEventListener("visibilitychange", () => report(document.visibilityState === "visible" ? "shown" : "hidden"));
addEventListener("load", () => setTimeout(() => { if (${JSON.stringify(kindOf(name))} === "found" && Object.values(texts()).some(Boolean)) warn(); report("loaded"); }, 700));
</script></body></html>`;
}

const plainHtml = (name) => `<!doctype html><html><head><title>${name}</title><link rel="icon" href="data:,"></head><body><p>${name}</p><script>
const id = crypto.randomUUID().slice(0, 8);
const report = (type) => fetch("/report", { method: "POST", keepalive: true, body: JSON.stringify({ name: "${name}", id, type, visible: document.visibilityState === "visible" }) }).catch(() => {});
document.addEventListener("visibilitychange", () => report(document.visibilityState === "visible" ? "shown" : "hidden"));
addEventListener("load", () => setTimeout(() => report("loaded"), 100));
</script></body></html>`;

export async function startServer() {
  const reports = [];
  const asked = new Map();
  const editors = [...Object.keys(EDITORS), ...Object.keys(EDITORS).map((name) => `control-${name}`)];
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

export const orderAfterRestart = (slept, controls, fronts) => [...slept, "ordinary", ...fronts.slice(0, -1), ...controls, fronts.at(-1)];

export function judge(restarted, reopened, controlRestarted, controlReopened) {
  if (reopened === undefined) return "UNCLEAR, the page never answered";
  if (restarted === reopened && controlReopened === undefined) return reopened ? "still there, no control to compare with" : "UNCLEAR, already gone after the restart, no control to compare with";
  if (controlReopened === undefined) return `UNCLEAR, "${restarted}" became "${reopened}", no control to compare with`;
  if (restarted !== controlRestarted) return `UNCLEAR, the control page had "${controlRestarted}" after the restart`;
  if (reopened === controlReopened) return reopened ? "still there, like the control" : "gone in both, lost by the restart";
  return `COUNTS: the control has "${controlReopened}", the slept page "${reopened}"`;
}

export function answerOf({ how, lost, open }) {
  if (lost) return `${lost} places lost text that the control still has${open.length ? `; no clear answer for ${open.join(", ")}` : ""}`;
  if (open.length) return `no clear answer for ${open.join(", ")}; the other pages lost nothing by sleeping`;
  return how === "stay" ? "Ardia stayed open with all its text" : "every editor page slept and lost nothing by sleeping";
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

export async function session({ label, app: folder, how, options, smoke, drive, print }) {
  const work = mkdtempSync(join(tmpdir(), "ardia-restart-"));
  const copy = join(work, "app");
  cpSync(folder, copy, { recursive: true, verbatimSymlinks: true });
  const server = await startServer();
  const lines = [];
  const say = (line) => lines.push(line);
  const slept = Object.keys(EDITORS);
  const controls = slept.map((name) => `control-${name}`);
  const editors = [...slept, ...controls];
  const fronts = Array.from({ length: FRONTS }, (_, at) => `front-${at + 1}`);
  const start = (step) => launch({ app: copy, profile: work, out: join(options.out, `${label}-${how}-${step}`), repo: options.repo, noSandbox: false, env: {} }, smoke);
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
  let restart;
  let tabs;
  const restarted = {};
  const failed = new Map();
  const attempt = async (name, step) => {
    if (failed.has(name)) return;
    try {
      await step();
    } catch (error) {
      app.check();
      failed.set(name, error instanceof NoResult ? error.message : error.stack);
      say(`   FAILED  ${label}, ${how}, ${name}: ${failed.get(name)}`);
      await app.shot(`failed-${name}`).catch(() => {});
      await app.saveStuck(`failed-${name}`);
    }
  };
  const prepare = async () => {
    app = await start("first");
    for (const [index, name] of editors.entries()) {
      await attempt(name, async () => {
        await timed("first start", name, () => app.open(server.url(name)), () => server.since(0, name, ["loaded"])[0]);
        await type(app, server, name, index);
      });
    }
    for (const name of ["ordinary", ...fronts]) {
      await attempt(name, () => timed("first start", name, () => app.open(server.url(name)), () => server.since(0, name, ["loaded"])[0]));
    }
    const typed = Object.fromEntries(editors.map((name) => [name, server.since(0, name, ["hidden"]).at(-1)]));
    for (const name of editors) {
      await attempt(name, () => {
        if (!typed[name]?.used || !typed[name].warning) throw new NoResult(`it should have been used and warn before the restart: ${JSON.stringify(typed[name])}`);
      });
    }
    await pause(20_000);
    if (how === "stay") {
      const asks = await app.quit({ stay: true });
      const open = (await app.tabs()).length;
      const texts = [];
      for (const [name, tab] of (await app.tabs()).map((one) => [String(one.url).split("/").pop(), one.id]).filter(([one]) => editors.includes(one))) {
        await app.activate((await app.tabs()).find((one) => one.id !== tab).id);
        const mark = server.mark();
        await app.activate(tab);
        const back = await until(app, () => server.since(mark, name, ["shown"]).at(-1), 30_000, `${name} never answered after Cancel`);
        texts.push(back.id === typed[name]?.id && Object.keys(PLACES).every((place) => back.texts[place] === TYPED[place]));
      }
      return { ...asks, open, kept: texts.filter(Boolean).length };
    }
    const end = how === "quit" ? await app.quit() : { asked: 0, ended: await app.kill() };
    if (!end.ended) throw new NoResult(`Ardia was still running two minutes after the ${how}; it asked ${end.asked} times`);
    if (how === "quit" && !end.asked) throw new NoResult("Ardia quit without asking about unsaved text, so this wasn't the case that was meant");
    say(`${label}, ${how}: Ardia ended ${how === "quit" ? `by its own quit; it asked "Leave site?" ${end.asked} times and Leave was pressed each time` : "by a kill"}, ${JSON.stringify(app.ended())}`);
    await app.stop();

    restart = server.mark();
    app = await start("second");
    await pause(5_000);
    tabs = new Map((await app.tabs()).map((tab) => [String(tab.url).split("/").pop(), tab.id]));
    const order = orderAfterRestart(slept, controls, fronts);
    const early = order.map((name) => server.since(restart, name, ["loaded"])[0]).filter(Boolean);
    say(`   EARLY  ${label}, ${how}: before anything was shown on purpose, these pages had loaded: ${early.map((one) => `${one.name} (${one.visible ? "on screen" : "never on screen"})`).join(", ") || "none"}`);
    for (const name of order) {
      await attempt(name, async () => {
        if (!tabs.has(name)) throw new NoResult(`its tab wasn't restored after the ${how}`);
        const alone = server.since(restart, name, ["loaded"])[0];
        const show = async () => (await app.activate(tabs.get(name)), tabs.get(name));
        if (alone) await show();
        const first = alone ?? (await timed("after the restart", name, show, () => server.since(restart, name, ["loaded"])[0])).report;
        await until(app, () => server.since(restart, name, ["loaded", "shown", "hidden"]).at(-1)?.visible, 30_000, `it never came on screen after the ${how}`);
        restarted[name] = { ...first, shownFor: alone ? "loaded by itself" : "loaded when shown" };
        if (editors.includes(name)) await app.shot(`after-restart-${name}`);
      });
    }
    return null;
  };
  try {
    const stayed = await drive(prepare);
    if (stayed) {
      const alive = app.ended() === null;
      const fine = alive && !stayed.ended && stayed.asked > 0 && !stayed.stillAsking && stayed.kept === editors.length;
      say(`   STAYED  ${label}: ${stayed.asked ? "Ardia asked, and Cancel was pressed" : "Ardia DIDN'T ASK"}; ${stayed.stillAsking ? "the question is STILL THERE; " : ""}${alive ? "still running" : "NOT RUNNING ANY MORE"} with ${stayed.open} tabs; all text still in ${stayed.kept} of ${editors.length} pages`);
      return { label, how, lost: fine ? 0 : null, open: [], lines };
    }
    const asleep = new Set();
    const waiting = new Set(slept.filter((name) => restarted[name]));
    const reasons = () => sleepReasons(app.log());
    let lost = 0;
    const open = slept.filter((name) => !restarted[name]);
    const reopen = async (name) => {
      const before = server.since(restart, name, ["hidden", "loaded"]).at(-1);
      const mark = server.mark();
      await app.activate(tabs.get(name));
      await until(app, () => server.since(mark, name, ["shown", "loaded"]).at(-1), 45_000, "it never answered when it was opened again");
      await pause(1_500);
      const final = server.since(mark, name, ["shown", "loaded"]).at(-1);
      await app.shot(`after-sleep-${name}`);
      return { before, final, same: final.id === before.id };
    };
    const readControls = async (names) => {
      const read = {};
      for (const name of controls.filter((one) => restarted[one])) {
        await attempt(name, async () => {
          if (asleep.has(name)) throw new NoResult("this control went to sleep, so it isn't a control");
          const one = await reopen(name);
          if (!one.same || one.before.used) throw new NoResult(`this control ${one.same ? "counts as used" : "was loaded again"}, so it isn't a control`);
          read[name] = one.final;
        });
      }
      say(`   CONTROL  ${label}, ${how}, before opening ${names.join(", ")}: ${Object.keys(read).length} of ${controls.length} control pages awake, the same pages as after the restart, and nobody used them`);
      return read;
    };
    const judgePage = async (name, read) => {
      const { before, final, same } = await reopen(name);
      if (same) throw new NoResult("Ardia said it slept, but it is still the same page");
      const control = restarted[`control-${name}`];
      const now = read[`control-${name}`];
      let unclear = false;
      for (const place of Object.keys(PLACES)) {
        const verdict = judge(restarted[name].texts[place], final.texts[place], now && control.texts[place], now?.texts[place]);
        if (/^COUNTS/.test(verdict)) lost += 1;
        if (/^UNCLEAR/.test(verdict)) unclear = true;
        const show = (text) => (text === undefined ? "no control" : text || "empty");
        say(`| ${label} | ${how} | ${EDITORS[name]} | ${PLACES[place]} | slept, warning ${before.warning ? "on" : "off"}, ${before.used ? "used" : "not used"} | ${show(restarted[name].texts[place])} | ${show(final.texts[place])} | ${show(now && control.texts[place])} | ${show(now?.texts[place])} | ${verdict} |`);
      }
      if (unclear) open.push(name);
      say(`   ${name}: ${restarted[name].shownFor}; discarded flag after reopening: ${final.discarded}; Ardia said: ${reasons().get(tabs.get(name))?.join("; ") ?? "nothing about this tab"}`);
    };
    const limit = Date.now() + 22 * 60_000;
    let controlsShown = Date.now();
    while (waiting.size && Date.now() < limit) {
      app.check();
      if (Date.now() - controlsShown > SHOW_CONTROLS_EVERY_MS) {
        await drive(async () => {
          for (const name of [...controls.filter((one) => restarted[one]), fronts.at(-1)]) {
            await attempt(name, () => app.activate(tabs.get(name)));
            await pause(1_000);
          }
        });
        controlsShown = Date.now();
      }
      const states = new Map((await app.tabs()).map(({ id, page }) => [id, page]));
      for (const [name, id] of tabs) if (states.get(id) === "asleep") asleep.add(name);
      const ready = [...waiting].filter((name) => asleep.has(name));
      if (ready.length) {
        await drive(async () => {
          const read = await readControls(ready);
          controlsShown = Date.now();
          for (const name of ready) {
            waiting.delete(name);
            await attempt(name, () => judgePage(name, read));
            if (failed.has(name)) open.push(name);
          }
        });
      }
      await pause(5_000);
    }
    for (const name of waiting) say(`   AWAKE  ${label}, ${how}, ${name}: it never slept within 22 minutes; Ardia said: ${reasons().get(tabs.get(name))?.join("; ") ?? "nothing about this tab"}`);
    open.push(...waiting);
    say(`   ASLEEP AT SOME POINT  ${label}, ${how}: ${[...asleep].join(", ") || "none"}`);
    return { label, how, lost, open, lines };
  } catch (error) {
    if (app) await app.shot("failure").catch(() => {});
    if (app && !app.ended()) await app.saveStuck("failure");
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
  const options = { out: null, repo: process.cwd(), how: ["quit", "kill"] };
  const apps = [];
  const words = process.argv.slice(2);
  while (words.length) {
    const word = words.shift();
    if (word === "--out") options.out = resolve(words.shift());
    else if (word === "--repo") options.repo = resolve(words.shift());
    else if (word === "--how") options.how = words.shift().split(",");
    else apps.push(word.split("="));
  }
  if (!options.out || !apps.length || apps.some(([, folder]) => !folder)) {
    console.error(USAGE);
    process.exit(64);
  }
  mkdirSync(options.out, { recursive: true });
  const report = join(options.out, "restart.txt");
  writeFileSync(report, "");
  const print = (line) => (console.log(line), appendFileSync(report, `${line}\n`));
  const smoke = await import(pathToFileURL(join(options.repo, "scripts/linux/smoke-gpui.mjs")).href);
  let last = Promise.resolve();
  const drive = (run) => {
    const turn = last.then(run);
    last = turn.catch(() => {});
    return turn;
  };
  const results = await Promise.all(options.how.flatMap((how) => apps.map(([label, folder]) => session({ label, app: resolve(folder), how, options, smoke, drive, print }))));
  print("\n| App | Ended by | Page | Place | The page | After the restart | Opened again | Control, after the restart | Control, at the end | Result |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const { lines } of results) for (const line of lines.filter((one) => one.startsWith("|"))) print(line);
  for (const { label, how, lost, open } of results) print(`ANSWER  ${label}, ${how}: ${lost === null ? "no result" : answerOf({ how, lost, open })}`);
  process.exit(results.some(({ lost, open }) => lost === null || open.length) ? 3 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
