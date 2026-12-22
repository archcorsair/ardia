#!/usr/bin/env node
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { EVERYDAY, HEAVY, pagesFor } from "./memory-cost.mjs";
import { NoResult, colourArea, keptOnMaximum, launch, loadPage, pause } from "./memory-saver.mjs";
import { startColour, startPages } from "./pages.mjs";

const USAGE = `usage: node loads.mjs --out DIR [--repo DIR] [--loads N] [--minutes N] [--beside yes] NAME=APP-FOLDER...

Starts each build in turn, alone on the machine, opens the normal mix of tabs, uses each page once, and times every page. A page
that isn't loaded after 20 seconds leaves its evidence in DIR, and after 90 seconds it gets a second try. With --beside yes, both
builds keep opening 64 tabs each beside the measured one, like the round in which a page never loaded. Exits 0 when every load finished, else 3.`;

export function summary(runs) {
  const lines = ["| App | Loads | Pages loaded | Half within, ms | 95% within, ms | Slowest, ms | Pages not loaded after 20 s | Pages that needed a second try | Loads that failed |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"];
  for (const label of [...new Set(runs.map((run) => run.label))]) {
    const mine = runs.filter((run) => run.label === label);
    const pages = mine.flatMap((run) => run.pages);
    const times = pages.map(({ took }) => took).sort((a, b) => a - b);
    const at = (part) => times[Math.min(times.length - 1, Math.floor(times.length * part))] ?? "-";
    lines.push(`| ${label} | ${mine.length} | ${times.length} | ${at(0.5)} | ${at(0.95)} | ${times.at(-1) ?? "-"} | ${pages.filter(({ notes }) => notes?.length).map(({ name }) => name).join(", ") || "none"} | ${pages.filter(({ tries }) => tries > 1).map(({ name }) => name).join(", ") || "none"} | ${mine.filter(({ failed }) => failed).length} |`);
  }
  return lines;
}

async function main() {
  const options = { out: null, repo: process.cwd(), loads: 6, minutes: 14, beside: false };
  const apps = [];
  const words = process.argv.slice(2);
  while (words.length) {
    const word = words.shift();
    if (["--out", "--repo"].includes(word)) options[word.slice(2)] = resolve(words.shift());
    else if (word === "--beside") options.beside = words.shift() === "yes";
    else if (["--loads", "--minutes"].includes(word)) options[word.slice(2)] = Number(words.shift());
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
  for (let load = 1; load <= options.loads; load += 1) {
    for (const { label, folder } of load % 2 ? apps : [...apps].reverse()) {
      if (load > 5 && Date.now() - began > options.minutes * 60_000) continue;
      const run = { label, load, pages: [], failed: null };
      runs.push(run);
      const work = mkdtempSync(join(tmpdir(), "ardia-loads-"));
      const server = await startPages(pages);
      let app = null;
      try {
        cpSync(folder, join(work, "app"), { recursive: true, verbatimSymlinks: true });
        app = await launch({ app: join(work, "app"), out: join(options.out, `${label}-${load}`), repo: options.repo, ownSession: true, noSandbox: false, env: {} }, smoke);
        for (const { name } of pages) {
          const one = await loadPage(app, { name, url: server.url(name), open: () => app.open(server.url(name)), loaded: () => server.reports(name, "loaded")[0], asked: () => server.facts(name).gets, pollMs: 20 });
          run.pages.push({ name, took: one.took, tries: one.tries, notes: one.notes });
          for (const line of one.notes) print(`SLOW LOAD  ${label}, load ${load}: ${line}`);
          if (one.tries > 1) print(`SLOW LOAD  ${label}, load ${load}: a second try loaded ${name} in ${one.secondTry} ms`);
          let at = null;
          for (const limit = Date.now() + 90_000; !at && Date.now() < limit; ) at = colourArea(await app.capture(), startColour(server.page(name).index)) ?? (await pause(100), null);
          if (!at) throw new NoResult(`${name} loaded but never reached the screen`);
          await app.click(at);
          for (const limit = Date.now() + 90_000; !server.reports(name, "done")[0]; await pause(20)) if (Date.now() > limit) throw new NoResult(`a click on ${name} did nothing`);
        }
      } catch (error) {
        run.failed = error instanceof NoResult ? error.message : error.stack;
        print(`FAILED  ${label}, load ${load}: ${run.failed}`);
        await app?.shot("failure").catch(() => {});
      } finally {
        await app?.stop();
        await server.close();
        rmSync(work, { recursive: true, force: true });
      }
      const times = run.pages.map(({ took }) => took);
      print(`load ${load}  ${label.padEnd(12)} ${run.pages.length} of ${pages.length} pages, ms each: ${times.join(" ")}`);
      writeFileSync(join(options.out, "loads.json"), JSON.stringify(runs, null, 1));
    }
  }
  crowding = false;
  await Promise.all(beside);
  if (options.beside) print(`BESIDE  ${opened} pages were opened in other windows of both builds meanwhile`);
  for (const line of summary(runs)) print(line);
  print(`DONE  after ${((Date.now() - began) / 60_000).toFixed(1)} minutes`);
  process.exit(runs.some(({ failed }) => failed) ? 3 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
