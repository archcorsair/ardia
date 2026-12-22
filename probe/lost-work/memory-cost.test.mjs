import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { EVERYDAY, HEAVY, pagesFor, parseSizes, pressure, roundPressure, side, summary, totals } from "./memory-cost.mjs";
import { processesIn } from "./memory-saver.mjs";
import { startPages } from "./pages.mjs";
import { FakeApp } from "./memory-saver.test.mjs";

test("Ardia's processes are found by their folder, whatever they call themselves", () => {
  const proc = mkdtempSync(join(tmpdir(), "f8b-proc-"));
  const app = "/tmp/a/without/lib/ardia";
  const add = (pid, command) => (mkdirSync(join(proc, String(pid))), writeFileSync(join(proc, String(pid), "cmdline"), command));
  add(1, `${app}/ardia\0--no-onboarding\0`);
  add(2, `${app}/ardia --type=gpu-process --x`);
  add(3, `${app}/ardia --type=renderer --y`);
  add(4, `${app}/ardia --type=renderer --extension-process`);
  add(5, `${app}/chrome_crashpad_handler\0--monitor-self\0`);
  add(6, "/tmp/a/with/lib/ardia/ardia --type=renderer");
  add(7, "Xvfb\0:99\0");
  add(8, `bash\0${app}/ardia-launch\0`);
  mkdirSync(join(proc, "sys"));
  assert.deepEqual(processesIn(app, proc).map(({ pid, type, extension }) => [pid, type, extension]), [[1, "browser", false], [2, "gpu-process", false], [3, "renderer", false], [4, "renderer", true], [5, "crash handler", false]]);
});

test("impossible numbers give no result", () => {
  const one = (type, pss, extension = false) => ({ type, pss, swap: 0, extension });
  const good = [one("browser", 204800), one("gpu-process", 51200), one("renderer", 40960), one("renderer", 10240, true)];
  assert.deepEqual(totals(good), { total: 300, main: 200, renderers: 40, rendererCount: 1, processes: 4, list: "browser x1: 200 MiB; gpu-process x1: 50 MiB; page x1: 40 MiB; extension x1: 10 MiB" });
  assert.throws(() => totals([one("crash handler", 3072)]), /can't be Ardia's: 0 browser processes, 0 graphics processes, no page process, only 3 MiB in all \(crash handler x1: 3 MiB\)/);
  assert.throws(() => totals(good.filter(({ type }) => type !== "gpu-process")), /0 graphics processes/);
  assert.throws(() => totals(good.filter(({ type, extension }) => type !== "renderer" || extension)), /no page process/);
  assert.throws(() => totals([...good, one("browser", 1)]), /2 browser processes/);
  assert.throws(() => totals([...good, one("renderer", null)]), /1 of 5 processes had no readable memory/);
  assert.throws(() => totals([]), /0 of 0/);
  assert.deepEqual([...parseSizes("== 12\nPss:   100 kB\nPss_Anon: 5 kB\nSwapPss:  7 kB\n== 13\n")], [[12, { pss: 100, swap: 7 }]]);
});

test("60 tabs are the 20 tab mix three times over, and the newest come on top", () => {
  const count = (list, kind) => list.filter((one) => one.kind === kind).length;
  const small = pagesFor(4);
  const large = pagesFor(4, HEAVY, 60);
  assert.deepEqual([small.length, large.length, pagesFor(4, EVERYDAY).length], [24, 64, 24]);
  for (const kind of ["socket", "closedSocket", "untouched", "form"]) assert.equal(count(large, kind), 3 * count(small, kind));
  assert.deepEqual(["socket", "closedSocket", "untouched", "form"].map((kind) => count(small, kind)), [6, 3, 3, 1]);
  assert.equal(count(pagesFor(4, EVERYDAY), "socket"), 2);
  assert.equal(new Set(large.map(({ name }) => name)).size, 64);
});

const drive = async (sleeps, extra = {}) => {
  const pages = pagesFor(4);
  const server = await startPages(pages, { updateMs: 30 });
  const app = new FakeApp({ sleeps: (name) => !name.startsWith("newest") && sleeps(name) });
  const read = () => [{ type: "browser", pss: 102400, swap: 0 }, { type: "gpu-process", pss: 102400, swap: 0 }, ...app.rows.filter(({ asleep }) => !asleep).map(() => ({ type: "renderer", pss: 20480, swap: 0 }))];
  try {
    return await side(app, pages, server, { settleMs: 200, floorMs: 100, limitMs: 4_000, pollMs: 20, read, ...extra });
  } finally {
    for (const tab of app.rows) if (tab.page) app.discard(tab);
    await server.close();
  }
};

test("both builds are compared after the sleeps have stopped", async () => {
  const [without, fixed] = await Promise.all([drive(() => true), drive((name) => !/^(socket|form)/.test(name))]);
  assert.equal(without.settled && fixed.settled, true);
  assert.equal(without.awake.length, 4);
  assert.equal(fixed.awake.length, 11);
  assert.equal(without.before.total, 680);
  const text = summary([{ without, with: fixed }, { without, with: fixed }, { without, with: fixed }], 4).join("\n");
  assert.match(text, /AGAINST {2}without\n {2}PER EXTRA TAB {2}20 MiB \(20, 20, 20\) as measured; 20 MiB/);
  assert.match(text, /TOTAL +140 MiB \(140, 140, 140\) more/);
  assert.match(text, /EXTRA TABS +7, 7, 7/);
  assert.match(text, /KINDS +of the extra tabs in round 1: 6 with an open connection, 1 that came from a form/);
  assert.match(text, /\| 1 \| without \| 20 \| 20 \| 100 \| 100 \| 480 \| 80 \| 680 \| 280 \|\n\| 1 \| with \| 20 \| 13 \| 100 \| 100 \| 480 \| 220 \| 680 \| 420 \|/);
  assert.match(text, /MAIN PROCESS +0 MiB/);
  const bigger = { ...fixed, before: { ...fixed.before, total: fixed.before.total + 50 }, after: { ...fixed.after, total: fixed.after.total + 50 } };
  const three = summary([{ without, base: without, with: bigger }], 4, { without: "nightly.6", with: "with the fix" }).join("\n");
  assert.match(three, /AGAINST {2}nightly\.6\n {2}PER EXTRA TAB {2}27 MiB \(27\) as measured; 20 MiB \(20\) once/);
  assert.match(three, /AGAINST {2}base\n/);
  assert.match(three, /BUILDS +with all 24 tabs awake the build with the fix already used 50 MiB/);
});

test("the same tabs awake in both gives no cost per tab, and sleeps that never stop aren't settled", async () => {
  const same = await drive(() => true);
  assert.match(summary([{ without: same, with: same }], 4).join("\n"), /PER EXTRA TAB {2}no number/);
  assert.equal((await drive(() => true, { limitMs: 50 })).settled, false);
});

test("a round only counts when nothing on the machine waited for memory", () => {
  const psi = (some, avg = "0.00") => `some avg10=${avg} avg60=0.00 avg300=0.00 total=${some}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;
  const at = (free, some, avg, swapFree = 4194304) => pressure(`MemTotal:       16777216 kB\nMemFree: 1 kB\nMemAvailable:   ${free * 1024} kB\nSwapTotal:   4194304 kB\nSwapFree:   ${swapFree} kB\n`, psi(some, avg));
  assert.deepEqual(at(8000, 5000), { free: 8000, total: 16384, swapUsed: 0, some: 5, someAvg: 0, full: 0 });
  const calm = roundPressure([at(12000, 5000), at(6000, 9000), at(7000, 9000)]);
  assert.equal(calm.valid, true);
  assert.match(calm.text, /lowest free memory 6000 MiB of 16384 MiB; tasks waited 4 ms/);
  assert.match(roundPressure([at(12000, 0), at(3000, 0)]).why[0], /free memory fell to 3000 MiB/);
  assert.match(roundPressure([at(12000, 0), at(9000, 900000, "4.20"), at(9000, 900000)]).why[0], /4.2% of some 10 seconds/);
  assert.match(roundPressure([at(12000, 0), at(9000, 2000000)]).why[0], /waited 2000 ms/);
  assert.match(roundPressure([at(12000, 0), at(9000, 0, "0.00", 3145728)]).why[0], /1024 MiB went to swap/);
  assert.throws(() => pressure("MemAvailable: 1 kB\nMemTotal: 1 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n", ""), /doesn't report memory pressure/);
});
