import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, measure, parseTrace, summary } from "./font-wait.mjs";

const MS = 1_000_000;
const text = [
  "READY", "X 5", `F ${20 * MS} ${5 * MS} 77 1`, `F ${26 * MS} ${5 * MS} 77 2`, `F ${27 * MS} 900 77 3`, `F ${40 * MS} ${6 * MS} 8 1`, `O ${15 * MS} ${4 * MS} /usr/share/fonts/a.ttf`,
  `R ${45 * MS} ${1 * MS} 77 2`, `D ${20 * MS} ${5 * MS}`, `T ${50 * MS} ${45 * MS}`, `W ${49 * MS} ${30 * MS}`, `T ${90 * MS} ${8 * MS}`, `F ${500 * MS} ${5 * MS} 77 9`, "T 12", "garbage",
].join("\n");

test("only waits for the font disk count, and the longest stretch says how much of it was fonts", () => {
  const events = parseTrace(text);
  assert.equal(events.length, 11);
  const m = measure(events, { from: 1 * MS, to: 100 * MS, dev: 77 });
  assert.deepEqual(m, { longestStretch: 45, fontsInStretch: 15, fontWait: 15, pageReads: 3, files: 3, opened: 1, longestRead: 5, diskWait: 5, longestDisk: 5, otherWait: 30, longestOther: 30 });
  const none = measure([], { from: 0, to: 1, dev: 77 });
  assert.equal(none.longestStretch, 0);
  const one = { round: 1, label: "a", step: "launch", m, answer: null };
  assert.match(describe(one), /^\| 1 \| a \| launch \| 45 \| 15 \| - \| 15 \| 3 \| 3 \| 1 \| 5\.0 \| 5\.0 \| 30 \(30\) \|  \|$/);
  assert.match(summary([one, { ...one, m: { ...m, longestStretch: 90 } }, { ...one, m: { ...m, longestStretch: 60 } }], ["a", "b"])[0], /launch +a +longest stretch, median 60 ms \(45, 90, 60\)/);
});
