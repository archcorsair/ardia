import assert from "node:assert/strict";
import { test } from "node:test";

import { describeStall, parse, parseReads, passes, percentiles, readsBetween, stalls, swayMessage, xwaylandWindows } from "./graphics-run.mjs";

test("waits that overlap are one freeze, with what came before it", () => {
  const events = [
    { at: 100, event: "click", took: 20 }, { at: 3_000, event: "log", line: "t1 slept: unused" }, { at: 4_000, event: "asked", took: 30 },
    { at: 6_000, event: "waiting", state: "D", wchan: "folio_wait" }, { at: 6_250, event: "waiting", state: "D", wchan: "folio_wait" }, { at: 7_000, event: "graphics", pid: 9 },
    { at: 25_000, event: "click", took: 20_000 }, { at: 25_100, event: "asked", took: 19_900 }, { at: 60_000, event: "click", took: 1_200 },
  ];
  const [first, second, ...more] = stalls(events);
  assert.equal(more.length, 0);
  assert.deepEqual([first.from, first.to, first.ms, first.by], [5_000, 25_100, 20_100, ["asked", "click"]]);
  assert.deepEqual(first.before.map(({ event }) => event), ["log"]);
  assert.deepEqual(first.during.map(({ event }) => event), ["graphics"]);
  assert.equal(second.ms, 1_200);
  const text = describeStall(first, 0);
  assert.match(text, /LONG WAIT {2}20\.1 s, 0\.1 min in, seen by asked and click\n.*D\/folio_wait x2\n.*-2\.0 s log: t1 slept: unused\n.*2\.0 s graphics 9/);
  assert.deepEqual(stalls(events.filter(({ took }) => !(took > 999))), []);
});

test("the small parts", () => {
  assert.equal(percentiles([5, 1, 9]), "half within 5 ms, 99% within 9 ms, longest 9 ms, 3 in all");
  assert.equal(percentiles([]), "none");
  const message = swayMessage(4, "ab");
  assert.equal(message.toString("latin1", 0, 6), "i3-ipc");
  assert.deepEqual([message.readUInt32LE(6), message.readUInt32LE(10), message.toString("latin1", 14)], [2, 4, "ab"]);
  assert.deepEqual(xwaylandWindows({ nodes: [{ nodes: [{ shell: "xwayland", pid: 5, rect: { width: 9 }, window_properties: { class: "Ardia" } }, { shell: "xdg_shell", pid: 6 }], floating_nodes: [] }] }), [{ pid: 5, class: "Ardia", rect: { width: 9 } }]);
  assert.equal(parse(["--app", "/a", "--out", "/b", "--minutes", "1"]).minutes, 1);
  assert.throws(() => parse(["--out", "/b"]));
});

test("update passes are counted from the app's own log, inside the watched time only", () => {
  const at = (second) => Date.parse("2026-12-22T11:00:00.000Z") + second * 1000;
  const line = (second, text = "the engine didn't take the video upscaling setting: no") => `[${new Date(at(second)).toISOString()} \x1b[34mDEBUG\x1b[0m ardia_app::media] ${text}\n`;
  const log = [line(1), line(61), line(62), line(70, "something else"), line(130), line(400)].join("");
  assert.deepEqual(passes(log, at(60), at(180)), { count: 3, perSecond: 0.025, quietest: 1, busiest: 2 });
  assert.equal(passes("", at(0), at(60)).count, 0);
});

test("a long wait says what the main thread was reading", () => {
  const reads = parseReads(["READY", "F 2000000000 5000000 NotoSans-Bold.ttf", "F 2100000000 7000000 libardia_app.so", "S 2200000000 900000000 swap", "R 2300000000 1000000 resources.pak", "M 2400000000 2000000 reclaim", "F 9000000000 5000000 libc.so.6"].join("\n"));
  assert.deepEqual(reads.map(({ kind }) => kind), ["fonts", "Ardia's own code and resources", "its swapped memory", "Ardia's own code and resources", "making room for new memory", "system libraries"]);
  assert.equal(readsBetween(reads, 1_900, 2_500), "its swapped memory 0.9 s in 1 waits; Ardia's own code and resources 0.0 s in 2 waits, 2 files; fonts 0.0 s in 1 waits, 1 files; making room for new memory 0.0 s in 1 waits");
  assert.match(describeStall({ from: 1_900, to: 2_500, ms: 600, by: ["click"], before: [], during: [], main: [] }, 0, reads), /reading: its swapped memory 0\.9 s/);
  assert.equal(readsBetween([], 0, 1), "no waits over 0.2 ms seen");
  assert.equal(parse(["--app", "/a", "--out", "/b", "--squeeze", "yes"]).squeeze, true);
});
