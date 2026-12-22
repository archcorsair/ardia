#!/usr/bin/env node
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { EVERYDAY, HEAVY, pagesFor } from "./memory-cost.mjs";
import { NoResult, colourArea, keptOnMaximum, launch, loadPage, pause } from "./memory-saver.mjs";
import { startColour, startPages } from "./pages.mjs";

const USAGE = `usage: node loads.mjs --out DIR [--repo DIR] [--loads N] [--minutes N] [--together MINUTES] [--beside yes] NAME=APP-FOLDER...

Starts each build in turn, alone on the machine, and with --together also four at once driven by this one program, opens the normal mix of tabs, uses each page once, and times every page. A page
that isn't loaded after 20 seconds leaves its evidence in DIR, and after 90 seconds it gets a second try. With --beside yes, both
builds keep opening 64 tabs each beside the measured one, like the round in which a page never loaded. Exits 0 when every load finished, else 3.`;

const ALONE = "one at a time";
const TOGETHER = "four at once";
const timesOf = (runs) => runs.flatMap((run) => run.pages.slice(1).map(({ took }) => took)).sort((a, b) => a - b);
const within = (times, part) => times[Math.min(times.length - 1, Math.floor(times.length * part))];

export function summary(runs) {
  const lines = ["| Driven | App | Loads | Pages loaded | First page after each launch, ms | The other pages: half within, ms | 95% within, ms | Slowest, ms | Not loaded after 20 s | Needed a second try | Loads that failed |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"];
  for (const part of [ALONE, TOGETHER]) {
    for (const label of [...new Set(runs.map((run) => run.label))]) {
      const mine = runs.filter((run) => run.label === label && run.part === part);
      if (!mine.length) continue;
      const pages = mine.flatMap((run) => run.pages);
      const times = timesOf(mine);
      const names = (test) => pages.filter(test).map(({ name }) => name).join(", ") || "none";
      lines.push(`| ${part} | ${label} | ${mine.length} | ${pages.length} | ${mine.filter((run) => run.pages.length).map((run) => run.pages[0].took).join(", ") || "-"} | ${within(times, 0.5) ?? "-"} | ${within(times, 0.95) ?? "-"} | ${times.at(-1) ?? "-"} | ${names(({ notes }) => notes?.length)} | ${names(({ tries }) => tries > 1)} | ${mine.filter(({ failed }) => failed).length} |`);
    }
  }
  return lines;
}

export function verdict(runs) {
  const alone = runs.filter(({ part }) => part === ALONE);
  const together = runs.filter(({ part }) => part === TOGETHER);
  const hung = alone.filter(({ failed, pages }) => failed || pages.some(({ tries }) => tries > 1));
  if (hung.length) return `POSSIBLE FAULT  with one Ardia at a time, ${hung.map(({ label, load }) => `${label} load ${load}`).join(", ")} had a page that didn't load in 90 seconds, or failed`;
  const quick = within(timesOf(alone), 0.95);
  const slow = within(timesOf(together), 0.95);
  if (quick === undefined || slow === undefined) return "NOT DECIDED  one of the two parts has no page times";
  if (quick < 5_000 && slow > 20_000) return `EXPLAINED  one at a time 95% of the pages load within ${quick} ms, four at once within ${slow} ms: the test's own driving makes pages that slow`;
  if (quick < 5_000 && slow > 4 * quick) return `LIKELY, NOT PROVEN  four at once is much slower (95% within ${slow} ms against ${quick} ms), but not near 90 seconds`;
  return `NOT EXPLAINED  95% of the pages load within ${quick} ms one at a time and ${slow} ms four at once`;
}

async function main() {
  const options = { out: null, repo: process.cwd(), loads: 6, minutes: 14, together: 0, beside: false };
  const apps = [];
  const words = process.argv.slice(2);
  while (words.length) {
    const word = words.shift();
    if (["--out", "--repo"].includes(word)) options[word.slice(2)] = resolve(words.shift());
    else if (word === "--beside") options.beside = words.shift() === "yes";
    else if (["--loads", "--minutes", "--together"].includes(word)) options[word.slice(2)] = Number(words.shift());
    else apps.push({ label: word.split("=")[0], folder: resolve(word.split("=")[1] ?? "") });
  }
  if (!options.out || !apps.length) {
    console.error(USAGE);
    process.exit(64);
  }
  mkdirSync(options.out, { recursive: true });
  const print = (line) => (console.log(line), appendFileSync(join(options.out, "loads.txt"), `${line}\n`));
  const smoke = await import(pathToFileURL(join(options.repo, "scripts/linux/smoke-gpui.mjs")).href);
  const pages = pagesFor(keptOnMaximum(totalmem()), EVERYDAY);
  const began = Date.now();
  const runs = [];
  const crowd = pagesFor(keptOnMaximum(totalmem()), HEAVY, 60);
  let crowding = options.beside;
  let opened = 0;
  const beside = apps.map(async ({ label, folder }, at) => {
    await pause(at * 5_000);
    while (crowding) {
      const work = mkdtempSync(join(tmpdir(), "ardia-beside-"));
      const server = await startPages(crowd);
      let app = null;
      try {
        cpSync(folder, join(work, "app"), { recursive: true, verbatimSymlinks: true });
        app = await launch({ app: join(work, "app"), out: join(options.out, `beside-${label}`), repo: options.repo, ownSession: true, noSandbox: false, env: {} }, smoke);
        for (const { name } of crowd) {
          if (!crowding) break;
          const one = await loadPage(app, { name, url: server.url(name), open: () => app.open(server.url(name)), loaded: () => server.reports(name, "loaded")[0], asked: () => server.facts(name).gets });
          opened += 1;
          for (const line of one.notes) print(`SLOW LOAD  beside, ${label}: ${line}`);
        }
      } catch (error) {
        print(`BESIDE  ${label}: ${error instanceof NoResult ? error.message : error.stack}`);
        await pause(1_000);
      } finally {
        await app?.stop();
        await server.close();
        rmSync(work, { recursive: true, force: true });
      }
    }
  });
  let starting = Promise.resolve();
  const startOne = (folder, out) => {
    const turn = starting.then(() => launch({ app: folder, out, repo: options.repo, ownSession: true, noSandbox: false, env: {} }, smoke));
    starting = turn.catch(() => {});
    return turn;
  };
  const measureOne = async ({ label, folder }, part, load, stopAt) => {
    const run = { label, part, load, pages: [], failed: null };
    runs.push(run);
    const where = `${part}, ${label}, load ${load}`;
    const work = mkdtempSync(join(tmpdir(), "ardia-loads-"));
    const server = await startPages(pages);
    let app = null;
    try {
      cpSync(folder, join(work, "app"), { recursive: true, verbatimSymlinks: true });
      app = await startOne(join(work, "app"), join(options.out, `${part}-${label}-${load}`));
      for (const { name } of pages) {
        if (Date.now() > stopAt) break;
        const one = await loadPage(app, { name, url: server.url(name), open: () => app.open(server.url(name)), loaded: () => server.reports(name, "loaded")[0], asked: () => server.facts(name).gets, pollMs: 20 });
        run.pages.push({ name, took: one.took, tries: one.tries, notes: one.notes });
        for (const line of one.notes) print(`SLOW LOAD  ${where}: ${line}`);
        if (one.tries > 1) print(`SLOW LOAD  ${where}: a second try loaded ${name} in ${one.secondTry} ms`);
        let at = null;
        for (const limit = Date.now() + 90_000; !at && Date.now() < limit; ) at = colourArea(await app.capture(), startColour(server.page(name).index)) ?? (await pause(100), null);
        if (!at) throw new NoResult(`${name} loaded but never reached the screen`);
        await app.click(at);
        for (const limit = Date.now() + 90_000; !server.reports(name, "done")[0]; await pause(20)) if (Date.now() > limit) throw new NoResult(`a click on ${name} did nothing`);
      }
    } catch (error) {
      run.failed = error instanceof NoResult ? error.message : error.stack;
      print(`FAILED  ${where}: ${run.failed}`);
      await app?.shot("failure").catch(() => {});
      if (app && !app.ended()) await app.saveStuck("failure");
    } finally {
      await app?.stop();
      await server.close();
      rmSync(work, { recursive: true, force: true });
    }
    print(`${where}: ${run.pages.length} of ${pages.length} pages, ms each: ${run.pages.map(({ took }) => took).join(" ")}`);
    writeFileSync(join(options.out, "loads.json"), JSON.stringify(runs, null, 1));
  };
  for (let load = 1; load <= options.loads; load += 1) {
    for (const app of load % 2 ? apps : [...apps].reverse()) {
      if (load > 5 && Date.now() - began > options.minutes * 60_000) continue;
      await measureOne(app, "one at a time", load, Infinity);
    }
  }
  if (options.together) {
    const stopAt = Date.now() + options.together * 60_000;
    print(`TOGETHER  four Ardias at once, two of each build, driven by this one program, for up to ${options.together} minutes`);
    await Promise.all([1, 2].flatMap((load) => apps.map((app) => measureOne(app, "four at once", load, stopAt))));
  }
  crowding = false;
  await Promise.all(beside);
  if (options.beside) print(`BESIDE  ${opened} pages were opened in other windows of both builds meanwhile`);
  for (const line of summary(runs)) print(line);
  print("NOTE  the first page after each launch is left out of the times and the verdict: on a new profile it can wait 10 s for the ad blocker (#14538)");
  if (options.together) print(verdict(runs));
  print(`DONE  after ${((Date.now() - began) / 60_000).toFixed(1)} minutes`);
  process.exit(runs.some(({ failed }) => failed) ? 3 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
