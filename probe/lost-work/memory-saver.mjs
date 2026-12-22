#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { doneColour, startColour, startPages } from "./pages.mjs";

const USAGE = `usage: node memory-saver.mjs (--app DIR | --package FILE) --out DIR [options]

Opens pages in a packaged Linux Ardia under Xvfb, uses each one with a real mouse click, leaves them in the background
with Memory Saver on Maximum, and says for each page whether it was kept or lost when the person comes back.

  --repo DIR            the Ardia checkout whose scripts/linux/smoke-gpui.mjs is used (default: the current folder)
  --expect WHAT         lost: a build without the fix; kept: a build with it; any: only record (default)
  --wait-minutes N      how long the ordinary pages may take to go to sleep (default 45)
  --watch-minutes N     after the verdicts, keep clicking and watching for a stuck window this long (default 0)
  --beat-seconds N      seconds between two clicks in the front page (default 5)
  --no-sandbox          pass --no-sandbox to Ardia
  --label NAME          what the table at the end calls this build (default: its version)
  --env NAME=VALUE      an extra environment variable for Ardia (repeatable)

Exits 0 when the run gave a verdict for every page and it matches --expect, 1 when it doesn't match, and 3 when the run
proved nothing.`;

export const SUBJECTS = [
  { name: "plain-first", kind: "plain", role: "must sleep" },
  { name: "edit", kind: "edit", role: "must be kept", issue: "#12496" },
  { name: "receipt", kind: "form", role: "must be kept", issue: "#12281" },
  { name: "socket", kind: "socket", role: "must be kept", issue: "#12543" },
  { name: "lock", kind: "lock", role: "must be kept", issue: "#12543" },
  { name: "download", kind: "download", role: "must be kept" },
  { name: "upload", kind: "upload", role: "record only", issue: "#12553" },
  { name: "untouched", kind: "untouched", role: "must sleep", issue: "#9848" },
  { name: "draft", kind: "draft", role: "draft must survive" },
  { name: "plain", kind: "plain", role: "must sleep" },
  { name: "plain-last", kind: "plain", role: "must sleep" },
];
const MENU_PAGES = [
  { name: "menu-socket", kind: "socket", what: "a page with an open socket" },
  { name: "menu-receipt", kind: "form", what: "a receipt that came from a form" },
];
const GIB = 1024 ** 3;

export const keptOnMaximum = (bytes) => Math.min(8, Math.max(4, Math.round((bytes / GIB) * 0.25)));
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export class NoResult extends Error {}

function stateOf({ pid, type, command }) {
  const read = (name) => {
    try {
      return readFileSync(`/proc/${pid}/${name}`, "utf8").trim();
    } catch (error) {
      return `unreadable: ${error.code}`;
    }
  };
  const status = read("status");
  return { pid, type, state: /State:\s*(.*)/.exec(status)?.[1], rss: /VmRSS:\s*(.*)/.exec(status)?.[1], threads: /Threads:\s*(.*)/.exec(status)?.[1], wchan: read("wchan"), schedstat: read("schedstat"), command: command?.slice(0, 160) };
}

export const isSilence = (error) => error?.code === "timeout" || /didn't answer in time/.test(error?.message ?? "");

export const canAskAgain = (method, params) => ["settings.set", "settings.get", "tabs.list", "status", "hello"].includes(method) || (method === "apply" && params.ops.every(({ op }) => op === "tab.activate"));

export async function patiently({ what, ask, answers, save, again, tell = () => {}, ms = 120_000, pollMs = 1_000 }) {
  try {
    return await ask();
  } catch (error) {
    if (!isSilence(error)) throw error;
    const from = Date.now();
    const seconds = () => ((Date.now() - from) / 1_000).toFixed(1);
    await save("no-answer");
    while (Date.now() - from < ms) {
      if (await answers()) {
        tell(`NO ANSWER IN TIME  to ${what}, but Ardia answered again ${seconds()} s later, so it was slow, not stuck`);
        if (again) return ask();
        throw new NoResult(`${what} got no answer in time; Ardia answered again ${seconds()} s later, but asking twice could do it twice`);
      }
      await pause(pollMs);
    }
    await save("still-no-answer");
    throw new NoResult(`STUCK  Ardia didn't answer ${what}, nor anything else for ${seconds()} s after it`);
  }
}

const textOf = (command, args, ms) => new Promise((done) => execFile(command, args, { encoding: "utf8", timeout: ms, maxBuffer: 1 << 26 }, (error, stdout, stderr) => done(`${stdout}\n${stderr}\n${error ? `ENDED WITH  ${error.message.slice(0, 300)}` : ""}`)));
const stackOf = (pid, all) => textOf("gdb", ["-q", "-batch", "-nx", "-p", String(pid), "-ex", all ? "thread apply all bt 60" : "bt 60", "-ex", "info sharedlibrary"], 90_000);

async function evidence(app, { name, url, tab, asked, server = () => null, waitedMs }) {
  const file = (path) => {
    try {
      return `${path}: ${readFileSync(`/proc/${path}`, "utf8").trim()}`;
    } catch {
      return `${path}: unreadable`;
    }
  };
  const found = {
    name, url, waitedMs, serverSawRequests: asked(), server: server(), tab: (await app.tabs().catch(() => [])).find(({ id }) => id === tab) ?? "not listed",
    machine: ["loadavg", "pressure/cpu", "pressure/memory", "pressure/io"].map(file),
    processes: (app.processes?.() ?? []).map(stateOf), log: app.log().replace(/\x1b\[[0-9;]*m/g, "").split("\n"),
  };
  if (app.out) {
    const base = join(app.out, `not-loaded-${name}-after-${Math.round(waitedMs / 1000)}s`);
    try {
      mkdirSync(app.out, { recursive: true });
      writeFileSync(`${base}.json`, JSON.stringify(found, null, 1));
    } catch (error) {
      console.log(`NOTE  the evidence for ${name} couldn't be saved: ${error.message}`);
    }
    await app.shot(`not-loaded-${name}-after-${Math.round(waitedMs / 1000)}s`).catch(() => {});
  }
  await app.saveStuck?.(`not-loaded-${name}`, { name, url, waitedMs, serverSawRequests: found.serverSawRequests, server: found.server });
  const pages = found.processes.filter(({ type }) => type === "renderer").map(({ state }) => state?.[0]).join("");
  return `${name} wasn't loaded after ${(waitedMs / 1000).toFixed(0)} s; the server saw ${found.serverSawRequests ?? "an unknown number of"} requests for it; the tab says ${found.tab.page ?? found.tab}; states of the page processes: ${pages || "none"}; ${found.machine[0]}`;
}

export async function loadPage(app, { name, url, open, loaded, asked = () => null, server, noteMs = 20_000, firstMs = 90_000, againMs = 90_000, pollMs = 100 }) {
  const from = Date.now();
  const tab = await open();
  const notes = [];
  let pausedMs = 0;
  const look = async () => {
    const at = Date.now();
    notes.push(await evidence(app, { name, url, tab, asked, server, waitedMs: at - from - pausedMs }));
    pausedMs += Date.now() - at;
  };
  const wait = async (ms, notedAt) => {
    const began = Date.now() - pausedMs;
    for (;;) {
      const found = await loaded();
      if (found) return found;
      app.check();
      const waited = Date.now() - began - pausedMs;
      if (notedAt && !notes.length && waited >= notedAt) await look();
      if (waited > ms) return null;
      await pause(pollMs);
    }
  };
  let report = await wait(firstMs, noteMs);
  if (report) return { tab, report, took: Date.now() - from - pausedMs, tries: 1, notes };
  await look();
  const again = Date.now();
  await app.reload(tab).catch(() => {});
  report = await wait(againMs);
  const summary = notes.at(-1);
  if (!report) throw new NoResult(`${notes.join(" || ")}; a second try didn't load it either`);
  return { tab, report, took: Date.now() - from - pausedMs, secondTry: Date.now() - again, tries: 2, notes, summary };
}

export function parseArgs(argv) {
  const options = { app: null, pkg: null, out: null, repo: process.cwd(), expect: "any", waitMinutes: 45, watchMinutes: 0, beatSeconds: 5, noSandbox: false, label: null, env: {} };
  const words = [...argv];
  const next = (flag) => words.shift() ?? fail(`${flag} needs a value`);
  const fail = (why) => {
    throw new Error(why);
  };
  const number = (flag) => {
    const value = Number(next(flag));
    return Number.isFinite(value) && value >= 0 ? value : fail(`${flag} needs a number`);
  };
  while (words.length) {
    const flag = words.shift();
    if (flag === "--app") options.app = next(flag);
    else if (flag === "--package") options.pkg = next(flag);
    else if (flag === "--out") options.out = next(flag);
    else if (flag === "--repo") options.repo = resolve(next(flag));
    else if (flag === "--expect") options.expect = next(flag);
    else if (flag === "--wait-minutes") options.waitMinutes = number(flag);
    else if (flag === "--watch-minutes") options.watchMinutes = number(flag);
    else if (flag === "--beat-seconds") options.beatSeconds = number(flag);
    else if (flag === "--label") options.label = next(flag);
    else if (flag === "--no-sandbox") options.noSandbox = true;
    else if (flag === "--env") {
      const [, name, value] = /^([A-Za-z_]\w*)=(.*)$/s.exec(next(flag)) ?? fail("--env needs NAME=VALUE");
      options.env[name] = value;
    } else fail(`unknown option ${flag}`);
  }
  if (Boolean(options.app) === Boolean(options.pkg)) fail("give --app or --package");
  if (!options.out) fail("--out is required");
  if (!["lost", "kept", "any"].includes(options.expect)) fail("--expect is lost, kept or any");
  return options;
}

export function showsBrowserMessage({ width, height, pixels }) {
  let dark = 0;
  let white = 0;
  let all = 0;
  for (let y = Math.floor(height * 0.25); y < height * 0.6; y += 1) for (let x = Math.floor(width * 0.3); x < width * 0.85; x += 1) {
    const at = (y * width + x) * 3;
    const [r, g, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
    all += 1;
    if (Math.max(r, g, b) < 130 && Math.max(r, g, b) - Math.min(r, g, b) < 12) dark += 1;
    if (Math.min(r, g, b) > 250) white += 1;
  }
  return white > all * 0.8 && dark > 1_000 && dark < all * 0.2;
}

export function verdictOf({ before, answer, kind }) {
  if (kind === "draft") return answer?.state === "restored" ? "safe" : "gone";
  return answer?.id === before.id ? "kept" : "lost";
}

export function expected(role, expect) {
  if (role === "draft must survive") return "safe";
  if (expect === "any" || role === "record only") return null;
  return role === "must sleep" ? "lost" : expect;
}

export function tableRow({ name, label, slept, verdict, answer, reason, want, wrong }) {
  const work = { kept: "still there", safe: "still there", lost: "lost", gone: "lost" }[verdict];
  const shown = answer ? work : slept && verdict === "lost" ? "lost: the page didn't come back by itself" : "unclear: the page gave no answer when it was opened again";
  return `| ${name} | ${label} | ${slept ? "slept" : "stayed awake"} | ${shown} | ${reason ?? "none logged"} | ${want ? (wrong ? "NO" : "yes") : "record only"} |`;
}

const did = (value) => (value ? "yes" : "no");

export function serverSaw(facts, lockHeld) {
  const parts = [`GET ${facts.gets}`, `POST ${facts.posts}`];
  if (facts.socket) parts.push(`socket ${facts.socket.open ? "open" : "closed"} (${facts.socket.answered} of ${facts.socket.sent} updates answered)`);
  if (facts.download) parts.push(`download ${facts.download.open ? "still open" : "cut off"} at ${facts.download.sent} bytes`);
  if (facts.upload) parts.push(`upload ${facts.upload.ended} at ${facts.upload.received} of ${facts.upload.declared} bytes${facts.upload.at ? `, ${Math.round((facts.upload.at - facts.upload.started) / 1000)} s after it started, at ${new Date(facts.upload.at).toISOString().slice(11, 19)}` : ""}`);
  if (lockHeld !== undefined) parts.push(`lock ${lockHeld ? "still held" : "gone"}`);
  return parts.join(", ");
}

export function sleepReasons(log) {
  const reasons = new Map();
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    const found = /([\w-]+) (slept: .*|stays awake: .*)$/.exec(line.trim());
    const said = reasons.get(found?.[1]) ?? [];
    if (found && said.at(-1) !== found[2]) reasons.set(found[1], [...said, found[2]]);
  }
  return reasons;
}

export function colourArea({ width, height, pixels }, [r, g, b], tolerance = 6) {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const at = (y * width + x) * 3;
      if (Math.abs(pixels[at] - r) > tolerance || Math.abs(pixels[at + 1] - g) > tolerance || Math.abs(pixels[at + 2] - b) > tolerance) continue;
      count += 1;
      sumX += x;
      sumY += y;
    }
  }
  return count < 10_000 ? null : { x: Math.round(sumX / count), y: Math.round(sumY / count), pixels: count * 4 };
}

export function leaveQuestion({ width, height, pixels }) {
  let white = 0;
  for (let y = 155; y < Math.min(height, 910); y += 2) {
    for (let x = 195; x < Math.min(width, 1265); x += 2) {
      const at = (y * width + x) * 3;
      if (pixels[at] > 252 && pixels[at + 1] > 252 && pixels[at + 2] > 252) white += 4;
    }
  }
  return white > 25_000 && white < 150_000;
}

export async function run(app, { subjects = SUBJECTS, expect = "any", waitMs, watchMs = 0, beatMs = 5_000, keep, print, note, settleMs = 200_000, pollMs = 10_000, answerMs = 20_000, menuMs = 30_000, lateMs = 50_000, loading = {}, label = "this build", updateMs, stepMs }) {
  const fronts = Array.from({ length: keep }, (_, index) => ({ name: `front-${index + 1}`, kind: "front" }));
  const pages = [...subjects, ...MENU_PAGES, ...fronts];
  const table = [];
  const server = await startPages(pages, { updateMs, stepMs });
  const tabs = new Map();
  const started = new Map();
  const front = fronts.at(-1).name;
  let beats = { sent: 0, missed: 0, timer: null };
  let slowest = null;
  const notLoaded = [];
  const openings = [];
  const allFacts = () => Object.fromEntries(pages.map(({ name }) => [name, server.facts(name)]));
  const load = async (name, how, openIt, loaded) => {
    try {
      const one = await loadPage(app, { name, url: server.url(name), open: openIt, loaded, asked: () => server.facts(name).gets, server: allFacts, ...loading });
      openings.push({ name, took: one.took });
      for (const line of one.notes) print(`SLOW LOAD  ${how}: ${line}`);
      if (one.tries > 1) notLoaded.push(`${name} (${how}; only a second try loaded it)`);
      return one.report;
    } catch (error) {
      if (!(error instanceof NoResult)) throw error;
      notLoaded.push(`${name} (${how})`);
      print(`NOT LOADED  ${name}, ${how}: ${error.message}`);
      throw error;
    }
  };
  const until = async (test, ms, what) => {
    const limit = Date.now() + ms;
    for (;;) {
      const found = await test();
      if (found) return found;
      app.check();
      if (Date.now() > limit) {
        await app.saveStuck?.(what, { what, server: allFacts() });
        throw new NoResult(what);
      }
      await pause(Math.min(150, pollMs));
    }
  };
  const skip = (name, why) => {
    subjects = subjects.filter((subject) => subject.name !== name);
    print(`SKIPPED ${name}: ${why}`);
  };
  const row = async (name) => (await app.tabs()).find((tab) => tab.id === tabs.get(name));
  const click = async (name, colour) => {
    const { index } = server.page(name);
    const at = await until(async () => colourArea(await app.capture(), colour(index)), 45_000, `${name} never reached the screen`);
    await app.click(at);
    return at;
  };
  const open = async (name) => {
    const openIt = async () => (tabs.set(name, await app.open(server.url(name))), tabs.get(name));
    await load(name, "opened", openIt, () => server.reports(name, "loaded")[0]);
  };
  const use = async (name) => {
    const { kind } = server.page(name);
    const kindDone = () => (kind === "form" ? server.reports(name, "loaded").find((report) => report.state === "receipt") : server.reports(name, "done")[0]);
    await click(name, startColour);
    started.set(name, await until(kindDone, 30_000, `a click on ${name} did nothing`));
  };
  const hear = async (mark, name) => {
    const from = Date.now();
    const quick = await hearQuickly(mark, name);
    const resubmits = async () => {
      if (server.page(name).kind !== "form") return false;
      const title = (await row(name))?.title ?? "";
      return /resubmission/i.test(title) || (title === new URL(server.url(name)).hostname && showsBrowserMessage(await app.capture()));
    };
    const asksAgain = !quick && (await resubmits());
    if (asksAgain) print(`NOTE  ${name}, opened again: the browser shows its own "Confirm Form Resubmission" page, which is meant to happen, so it isn't a page that didn't load`);
    if (quick || asksAgain) {
      openings.push({ name, took: Date.now() - from });
      return quick;
    }
    const heardMs = Date.now() - from;
    print(`SLOW LOAD  opened again: ${await evidence(app, { name, url: server.url(name), tab: tabs.get(name), asked: () => server.facts(name).gets, server: allFacts, waitedMs: heardMs })}`);
    const resumed = Date.now();
    let answer = null;
    while (!(answer = server.since(mark, name).at(-1)) && Date.now() - resumed < lateMs) {
      app.check();
      await pause(100);
    }
    const took = heardMs + Date.now() - resumed;
    if (answer) openings.push({ name, took });
    else {
      notLoaded.push(`${name} (opened again)`);
      print(`NOT LOADED  ${name}, opened again: no answer within ${(took / 1_000).toFixed(0)} s`);
    }
    return answer ?? null;
  };
  const hearQuickly = async (mark, name) => {
    const heard = () => server.since(mark, name).filter((report) => ["shown", "loaded"].includes(report.type)).at(-1);
    let answer = null;
    const wait = Date.now() + answerMs;
    while (!(answer = heard()) && Date.now() < wait) await pause(100);
    if (answer) return answer;
    const frame = await app.capture();
    const at = colourArea(frame, doneColour(server.page(name).index)) ?? colourArea(frame, startColour(server.page(name).index));
    if (!at) return null;
    await app.click(at);
    const again = Date.now() + answerMs;
    while (!(answer = server.since(mark, name).at(-1)) && Date.now() < again) await pause(100);
    return answer ?? null;
  };
  const lockHeld = () => server.reports(front, "locks").at(-1)?.held.includes("editing-lock");

  const beat = async (point) => {
    if (beats.waiting) {
      beats.missed += 1;
      note("beat-missed", { beat: beats.sent, since: Date.now() - beats.sentAt });
      if (beats.stuck !== beats.sent) await app.stuck(beats.sent);
      beats.stuck = beats.sent;
      return;
    }
    beats.sent += 1;
    beats.waiting = true;
    beats.sentAt = Date.now();
    await app.click(point);
  };
  const startBeats = async () => {
    const point = await until(async () => colourArea(await app.capture(), startColour(server.page(front).index)), 45_000, "the front page never reached the screen");
    let running = true;
    const stopListening = server.onReport((report) => {
      if (report.name !== front || report.type !== "beat" || !beats.waiting) return;
      beats.waiting = false;
      const took = report.at - beats.sentAt;
      note("beat", { beat: beats.sent, took });
      if (!slowest || took > slowest.took) slowest = { beat: beats.sent, took };
    });
    const loop = (async () => {
      while (running) {
        await beat(point);
        const next = Date.now() + beatMs;
        while (running && Date.now() < next) await pause(Math.min(200, beatMs));
      }
    })();
    return async () => {
      running = false;
      await loop;
      const patience = Date.now() + 120_000;
      while (beats.waiting && Date.now() < patience) {
        app.check();
        await pause(Math.min(200, beatMs));
      }
      if (beats.waiting) {
        beats.waiting = false;
        beats.missed += 1;
        print(`STUCK   click ${beats.sent} in the front page was not handled within two minutes`);
        await app.stuck(beats.sent);
      }
      stopListening();
    };
  };

  try {
    for (const { name, kind } of subjects) {
      await open(name);
      if (kind !== "untouched") await use(name);
      else started.set(name, server.reports(name, "loaded")[0]);
      if (kind === "draft") {
        const edited = started.get(name).id;
        try {
          const again = async () => (await app.reload(tabs.get(name)), tabs.get(name));
          started.set(name, await load(name, "reloaded", again, () => server.reports(name, "loaded").find((report) => report.id !== edited)));
          if (started.get(name).state !== "restored") throw new NoResult("a plain reload already lost its draft");
        } catch (error) {
          app.check();
          skip(name, error.message);
        }
      }
      note("opened", { name, tab: tabs.get(name), id: started.get(name).id });
    }
    for (const { name } of fronts) await open(name);

    const before = new Map();
    for (const { name } of subjects) {
      const left = await until(() => server.reports(name, "hidden").findLast((report) => report.id === started.get(name).id), 30_000, `${name} never said it was hidden`);
      before.set(name, left);
    }
    if (!before.get("edit").used) throw new NoResult("the edited page says nobody ever used it, so the click wasn't a real one");
    if (before.get("untouched").used) throw new NoResult("the untouched page says somebody used it");
    if (before.get("draft")?.used) skip("draft", "it says somebody used it since its reload");
    const facts = new Map(subjects.map(({ name }) => [name, server.facts(name)]));
    if (!facts.get("socket").socket?.open) throw new NoResult("the socket page has no open socket");
    if (!facts.get("download").download?.open) throw new NoResult("no download is running");
    if (!facts.get("upload").upload?.open) throw new NoResult("no upload is running");
    await until(lockHeld, 30_000, "the front page can't see the held lock");
    print(`SET UP  ${subjects.length} pages used and left in the background, ${keep} newer pages in front of them, which is how many Maximum keeps on this machine`);

    const stopBeats = await startBeats();
    const sleepers = subjects.filter(({ kind }) => kind === "plain").map(({ name }) => name);
    const limit = Date.now() + waitMs;
    const asleepSince = new Map();
    let settled = null;
    for (;;) {
      const rows = new Map((await app.tabs()).map((tab) => [tab.id, tab]));
      for (const { name } of subjects) {
        const page = rows.get(tabs.get(name))?.page;
        if (page === "asleep" && !asleepSince.has(name)) {
          asleepSince.set(name, Date.now());
          note("asleep", { name });
        }
      }
      const plain = sleepers.every((name) => asleepSince.has(name));
      const all = subjects.every(({ name }) => asleepSince.has(name));
      if (plain && settled === null) settled = Date.now();
      if (all || (plain && Date.now() - settled >= settleMs)) break;
      if (Date.now() > limit) break;
      app.check();
      await pause(pollMs);
    }
    await stopBeats();

    const lockBefore = lockHeld();
    const left = new Map();
    for (const { name } of subjects) left.set(name, { page: (await row(name))?.page ?? "gone", facts: server.facts(name) });
    const reasons = () => sleepReasons(app.log());
    let failures = 0;
    const proven = sleepers.every((name) => asleepSince.has(name));
    if (!proven) print(`NO RESULT  not every ordinary page went to sleep (${sleepers.filter((name) => !asleepSince.has(name)).join(", ")}), so a page that was kept proves nothing`);
    for (const { name, role, issue } of subjects) {
      const mark = server.mark();
      await app.activate(tabs.get(name));
      const answer = await hear(mark, name);
      await app.shot(`return-${name}`);
      const was = before.get(name);
      const verdict = verdictOf({ before: was, answer, kind: server.page(name).kind });
      const want = expected(role, expect);
      const wrong = want !== null && want !== verdict;
      if (wrong) failures += 1;
      const now = await row(name);
      print(
        `${verdict.toUpperCase().padEnd(5)} ${name.padEnd(12)} ${role}${issue ? ` (${issue})` : ""}${want ? (wrong ? `, NOT AS EXPECTED: wanted ${want}` : ", as expected") : ""}\n` +
          `        page:    ${was.id} "${was.state}" -> ${answer ? `${answer.id} "${answer.state}"` : `no answer, the tab shows "${now?.title ?? "?"}"`}; someone had used it: ${did(was.used)}\n` +
          `        before the return: tab ${left.get(name).page}; server saw ${serverSaw(left.get(name).facts, name === "lock" ? lockBefore : undefined)}\n` +
          `        after the return:  server saw ${serverSaw(server.facts(name))}\n` +
          `        Ardia said: ${reasons().get(tabs.get(name))?.join("; ") ?? "nothing about this tab"}`,
      );
      table.push(tableRow({ name, label, slept: asleepSince.has(name), verdict, answer, reason: reasons().get(tabs.get(name))?.join("; "), want, wrong }));
    }
    server.releaseUploads();
    const uploads = Date.now() + 60_000;
    while (subjects.some(({ name }) => server.facts(name).upload?.open) && Date.now() < uploads) await pause(200);
    for (const { name } of subjects) if (server.facts(name).upload) print(`        ${name} without the brake: ${serverSaw(server.facts(name))}`);

    for (const { name, kind, what } of MENU_PAGES) {
      await open(name);
      await use(name);
      await app.activate(tabs.get(front));
      const was = await until(() => server.reports(name, "hidden").findLast((report) => report.id === started.get(name).id), 30_000, `${name} was never hidden`);
      if (kind === "socket" && !server.facts(name).socket?.open) throw new NoResult(`${name} has no open socket`);
      const outcome = await app.sleep(tabs.get(name));
      const closed = Date.now() + menuMs;
      const isAsleep = async () => (await row(name))?.page === "asleep" && !server.facts(name).socket?.open;
      let slept = await isAsleep();
      while (!slept && Date.now() < closed) {
        await pause(Math.min(500, menuMs / 4));
        slept = await isAsleep();
      }
      const page = (await row(name))?.page;
      const saw = serverSaw(server.facts(name));
      if (!slept) failures += 1;
      const mark = server.mark();
      await app.activate(tabs.get(name));
      const answer = await hear(mark, name);
      await app.shot(`return-${name}`);
      const verdict = verdictOf({ before: was, answer, kind });
      const reason = reasons().get(tabs.get(name))?.join("; ");
      print(
        `${slept ? "SLEPT" : "AWAKE"} ${name.padEnd(12)} Sleep Tab on ${what}${slept ? ", as expected" : ", NOT AS EXPECTED: it must sleep"}\n` +
          `        Ardia answered "${outcome}"; tab ${page}; server saw ${saw}\n` +
          `        opened again: ${was.id} "${was.state}" -> ${answer ? `${answer.id} "${answer.state}"` : `no answer, the tab shows "${(await row(name))?.title ?? "?"}"`}\n` +
          `        Ardia said: ${reason ?? "nothing about this tab"}`,
      );
      table.push(tableRow({ name, label, slept, verdict, answer, reason, want: "asleep", wrong: !slept }));
    }

    if (watchMs > 0) {
      await app.activate(tabs.get(front));
      const stopWatching = await startBeats();
      const end = Date.now() + watchMs;
      while (Date.now() < end) {
        app.check();
        await pause(Math.min(1_000, watchMs));
      }
      await stopWatching();
    }
    print(
      `CLICKS  ${beats.sent} in the front page, one every ${beatMs / 1000} s; ${beats.missed ? `the next one was due ${beats.missed} times before the last was handled` : "each handled before the next was due"}` +
        `${slowest ? `; the slowest, number ${slowest.beat}, took ${slowest.took} ms` : ""}`,
    );
    print("\n| Case | App | Stayed awake or slept | Work | What the app logged | As expected |\n| --- | --- | --- | --- | --- | --- |");
    for (const line of table) print(line);
    print(`| draft, after Ardia restarts | ${label} | not tested | not tested | | |`);
    if (!proven) print("The table proves nothing: not every ordinary page went to sleep.");
    const longest = openings.reduce((most, one) => (one.took > most.took ? one : most), { took: 0 });
    print(notLoaded.length ? `NOT EVERY PAGE LOADED  ${notLoaded.join("; ")}` : `EVERY PAGE LOADED  ${openings.length} openings, the slowest ${longest.took} ms (${longest.name}); the first page after a launch can include 10 s of waiting for the ad blocker (#14538)`);
    return { code: !proven || notLoaded.length ? 3 : failures ? 1 : 0, missed: beats.missed, notLoaded };
  } finally {
    await server.close();
  }
}

export function processesIn(folder, proc = "/proc") {
  const found = [];
  for (const name of readdirSync(proc)) {
    if (!/^\d+$/.test(name)) continue;
    let command;
    try {
      command = readFileSync(`${proc}/${name}/cmdline`, "utf8").replaceAll("\0", " ").trim();
    } catch {
      continue;
    }
    if (!command.startsWith(`${folder}/`)) continue;
    const program = basename(command.slice(folder.length + 1).split(" ")[0]);
    const type = /--type=([\w-]+)/.exec(command)?.[1] ?? (program.includes("crashpad") ? "crash handler" : "browser");
    found.push({ pid: Number(name), type, extension: command.includes("--extension-process"), command });
  }
  return found;
}

export function readings(pid) {
  const read = (path) => {
    try {
      return readFileSync(path, "utf8").trim();
    } catch (error) {
      return `unreadable: ${error.code}`;
    }
  };
  const main = `/proc/${pid}/task/${pid}`;
  return { state: /State:\s*(.*)/.exec(read(`${main}/status`))?.[1], syscall: read(`${main}/syscall`), wchan: read(`${main}/wchan`), schedstat: read(`${main}/schedstat`), stat: read(`${main}/stat`), load: read("/proc/loadavg"), memory: read("/proc/pressure/memory"), io: read("/proc/pressure/io") };
}

export async function launch(options, smoke) {
  const out = resolve(options.out);
  mkdirSync(join(out, "stuck"), { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "ardia-memory-saver-"));
  const dataDir = join(options.profile ?? work, "data");
  const home = join(options.profile ?? work, "home");
  for (const dir of [dataDir, join(home, "Downloads")]) mkdirSync(dir, { recursive: true });
  const note = (event, extra = {}) => appendFileSync(join(out, "events.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), event, ...extra })}\n`);
  let stderr = "";
  let exit = null;
  let client = null;
  let family = null;
  let watcher = null;
  let id = 0;
  let runtime = null;
  let saved = 0;
  const saveStuck = async (why, extra = null) => {
    const base = join(out, "stuck", `${(saved += 1)}-${why.replace(/[^\w-]+/g, "-").slice(0, 60)}`);
    const processes = runtime ? processesIn(runtime) : [];
    const main = processes.find(({ type }) => type === "browser");
    const pages = processes.filter(({ type }) => type === "renderer").slice(0, 4);
    note("stuck-saved", { why, main: main?.pid });
    writeFileSync(`${base}-processes.json`, JSON.stringify({ why, at: new Date().toISOString(), ...extra, processes: processes.map(stateOf) }, null, 1));
    writeFileSync(`${base}-log.txt`, stderr);
    const [list, ...stacks] = await Promise.all([
      textOf("ps", ["-eLo", "pid,tid,ppid,stat,pcpu,rss,wchan:32,comm"], 20_000),
      ...(main ? [stackOf(main.pid, true)] : []),
      ...pages.map(({ pid }) => stackOf(pid, false)),
    ]);
    writeFileSync(`${base}-all-processes.txt`, list);
    writeFileSync(`${base}-stacks.txt`, stacks.join("\n\n==========\n\n") || "no main process found");
  };
  const stop = async () => {
    clearInterval(watcher);
    client?.close();
    if (family) await family.stop();
    writeFileSync(join(out, "ardia.log"), stderr);
    if (existsSync(join(dataDir, "logs"))) cpSync(join(dataDir, "logs"), join(out, "logs"), { recursive: true });
    rmSync(work, { recursive: true, force: true });
  };
  try {
    const layout = options.pkg ? smoke.unpackPackage(options.pkg, mkdtempSync(join(work, "app-"))) : smoke.resolveAppLayout(options.app);
    smoke.checkLayout(layout, {});
    runtime = layout.runtime;
    if (!options.profile || !existsSync(join(dataDir, "session.json"))) smoke.seedSession(dataDir);
    const marker = randomUUID();
    const base = { ...process.env, HOME: home, ARDIA_BACKGROUND: "1", ARDIA_DATA_DIR: dataDir, ARDIA_LOG: "info,ardia_app=debug", [smoke.RUN_MARKER]: marker, ...options.env };
    const { command, args, env } = smoke.displayLaunch({ xvfb: !options.xDisplay, noSandbox: options.noSandbox }, layout.launcher, options.xDisplay ? { ...base, DISPLAY: options.xDisplay } : base);
    let words = [command, ...args];
    if (options.cgroup) words = ["bash", "-c", `echo $$ | sudo -n tee ${options.cgroup}/cgroup.procs > /dev/null || exit 9; exec "$0" "$@"`, ...words];
    if (options.ownSession) {
      for (const [name, folder] of [["XDG_DATA_HOME", "share"], ["XDG_RUNTIME_DIR", "run"]]) mkdirSync((env[name] = join(work, folder)), { mode: 0o700 });
      words = [join(options.repo, "scripts/linux/keyring-session"), ...words];
    }
    const proc = spawn(words[0], words.slice(1), { cwd: layout.runtime, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    proc.on("exit", (code, signal) => (exit = { code, signal }));
    proc.on("error", (error) => (exit = { error: error.message }));
    const heard = (chunk) => {
      stderr += chunk;
      for (const line of chunk.split("\n")) if (/slept|stays awake|trim|pressure|update|sav(e|ing)|sweep|sync|gpu|watchdog|software|compositor|crash/i.test(line)) note("app", { line: line.replace(/\x1b\[[0-9;]*m/g, "").trim().slice(0, 300) });
    };
    for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding("utf8").on("data", heard);
    family = smoke.watchProcessFamily(proc.pid, { marker });
    const check = () => {
      if (exit) throw new NoResult(`Ardia ended early: ${JSON.stringify(exit)}\n${stderr.slice(-3000)}`);
    };
    const wait = async (test, ms, what) => {
      const limit = Date.now() + ms;
      for (;;) {
        check();
        const found = await test();
        if (found) return found;
        if (Date.now() > limit) {
          await saveStuck("launch");
          throw new NoResult(what);
        }
        await pause(250);
      }
    };
    client = await wait(() => smoke.tryConnectUnix(join(dataDir, smoke.SOCKET_NAME)).catch(() => null), 120_000, "Ardia never opened its control socket");
    const raw = (method, params = {}, ms = 60_000) => client.request(++id, method, params, ms);
    const call = (method, params = {}, ms = 60_000) =>
      patiently({
        what: method, ask: () => raw(method, params, ms), again: canAskAgain(method, params), save: (when) => saveStuck(`${when}-${method}`),
        answers: async () => (check(), raw("status", {}, 5_000).then(() => true, () => false)), tell: (line) => (note("slow-answer", { line }), console.log(line)),
      });
    const hello = await wait(() => raw("hello", { protocol: smoke.CONTROL_PROTOCOL }).catch(() => null), 60_000, "hello was never answered");
    await wait(async () => smoke.statusReady(await raw("status").catch(() => null)), 60_000, "Ardia never opened a window");
    const values = { memorySaver: true, memorySaverMode: "maximum", sleepUnusedTabsAfter: "4h", keepActiveSites: [], busyTabWarnings: false, ...options.settings };
    await call("settings.set", { values });
    const set = await call("settings.get", { keys: Object.keys(values) }).catch((error) => ({ unread: error.message }));
    const display = await wait(() => smoke.xDisplayOf(smoke.markedEnvirons(marker), process.env), 30_000, "no X display found");
    const files = new Map();
    watcher = setInterval(() => {
      for (const name of readdirSync(dataDir)) {
        try {
          const { mtimeMs, size } = statSync(join(dataDir, name));
          if (files.has(name) && files.get(name) !== mtimeMs) note("saved", { file: name, size });
          files.set(name, mtimeMs);
        } catch {}
      }
    }, 1_000);
    const one = async (op) => {
      const answer = await call("apply", { ops: [op] });
      if (answer?.error) throw new NoResult(`${op.op} failed: ${JSON.stringify(answer.error)}`);
      return answer;
    };
    const frame = join(work, "frame.ppm");
    const capture = () => smoke.captureX11Frame(display, frame);
    return {
      version: hello.version,
      runtime: layout.runtime,
      dataDir,
      out,
      call,
      processes: () => processesIn(layout.runtime),
      mainPid: () => processesIn(layout.runtime).find(({ type }) => type === "browser")?.pid,
      pids: () => family.pids(),
      settings: set,
      note,
      saveStuck,
      stop,
      check,
      log: () => stderr,
      capture,
      click: (at) => smoke.clickX11(display, at, 1),
      key: (name) => smoke.keysX11(display, name),
      ended: () => exit,
      quit: async ({ stay = false, seconds = 120 } = {}) => {
        await raw("quit").catch(() => {});
        const running = () => processesIn(layout.runtime).length > 0;
        const limit = Date.now() + (stay ? 30 : seconds) * 1_000;
        let asked = 0;
        while (running() && !exit && Date.now() < limit) {
          await pause(1_000);
          if (!running() || exit) break;
          const frame = capture();
          if (!leaveQuestion(frame)) continue;
          asked += 1;
          writeFileSync(join(out, `quit-asks-${asked}.png`), smoke.encodePng(frame));
          smoke.keysX11(display, stay ? "Escape" : "Return");
          await pause(1_500);
          if (stay) break;
        }
        note("quit", { asked, stay });
        if (stay) {
          await pause(10_000);
          const frame = capture();
          writeFileSync(join(out, "after-cancel.png"), smoke.encodePng(frame));
          return { asked, ended: !running(), stillAsking: leaveQuestion(frame) };
        }
        if (running()) await saveStuck("still-running-after-quit");
        return { asked, ended: !running() };
      },
      kill: async () => {
        for (const { pid } of processesIn(layout.runtime)) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }
        for (let tries = 0; tries < 100 && processesIn(layout.runtime).length; tries += 1) await pause(100);
        return processesIn(layout.runtime).length === 0;
      },
      shot: async (name) => writeFileSync(join(out, `${name}.png`), smoke.encodePng(capture())),
      open: async (url) => (await call("new_tab", { url })).tab,
      tabs: async () => {
        const listed = await call("tabs.list");
        return Array.isArray(listed) ? listed : (listed.tabs ?? []);
      },
      activate: (tab) => one({ op: "tab.activate", tab }),
      reload: (tab) => call("tabs.reload", { tab }),
      sleep: async (tab) => {
        const answer = await one({ op: "tab.sleep", tabs: [tab] });
        return answer?.results?.[0]?.outcomes?.[tab] ?? JSON.stringify(answer).slice(0, 200);
      },
      stuck: async (beat) => {
        const pid = processesIn(layout.runtime).find(({ type }) => type === "browser")?.pid;
        if (!pid) return;
        const seen = [];
        for (let i = 0; i < 10; i += 1) {
          seen.push(readings(pid));
          await pause(100);
        }
        const trace = await stackOf(pid, false);
        writeFileSync(join(out, "stuck", `click-${beat}.txt`), `${seen.map((entry) => JSON.stringify(entry)).join("\n")}\n\n${trace}`);
        note("stuck", { beat, first: seen[0] });
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function main() {
  let options;
  try {
    if (process.argv.slice(2).some((word) => ["-h", "--help"].includes(word))) return void console.log(USAGE);
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`memory-saver.mjs: ${error.message}\n\n${USAGE}`);
    process.exit(64);
  }
  mkdirSync(options.out, { recursive: true });
  const report = join(resolve(options.out), "report.txt");
  writeFileSync(report, "");
  const print = (line) => {
    console.log(line);
    appendFileSync(report, `${line}\n`);
  };
  const smoke = await import(pathToFileURL(join(options.repo, "scripts/linux/smoke-gpui.mjs")).href);
  let app = null;
  let code = 3;
  const interrupted = async () => {
    print("NO RESULT  the run was interrupted");
    await app?.stop();
    process.exit(3);
  };
  process.once("SIGTERM", interrupted);
  process.once("SIGINT", interrupted);
  try {
    app = await launch(options, smoke);
    const memory = totalmem();
    print(`ARDIA   ${app.version}, ${(memory / GIB).toFixed(1)} GiB of memory, settings ${JSON.stringify(app.settings)}`);
    const result = await run(app, { expect: options.expect, waitMs: options.waitMinutes * 60_000, watchMs: options.watchMinutes * 60_000, beatMs: options.beatSeconds * 1_000, keep: keptOnMaximum(memory), label: options.label ?? app.version, print, note: app.note });
    code = result.code;
  } catch (error) {
    print(`NO RESULT  ${error instanceof NoResult ? error.message : error.stack}`);
    if (app) await app.shot("failure").catch(() => {});
  } finally {
    await app?.stop();
  }
  print(`DONE    exit ${code}`);
  process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
