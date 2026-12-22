import assert from "node:assert/strict";
import { test } from "node:test";
import { summary, verdict } from "./loads.mjs";

const page = (name, took, tries = 1) => ({ name, took, tries, notes: took > 20_000 ? ["note"] : [] });
const run = (part, label, times, extra = {}) => ({ part, label, load: 1, failed: null, pages: [12_345, ...times].map((took, at) => page(`p${at}`, took)), ...extra });

test("each build gets a row for each part", () => {
  const lines = summary([run("one at a time", "a", [100, 300]), run("one at a time", "b", [], { pages: [page("x", 91_000, 2)] }), run("one at a time", "a", [200], { failed: "why" }), run("four at once", "a", [25_000])]);
  assert.deepEqual(lines.slice(2), [
    "| one at a time | a | 2 | 5 | 12345, 12345 | 200 | 300 | 300 | none | none | 1 |",
    "| one at a time | b | 1 | 1 | 91000 | - | - | - | x | x | 0 |",
    "| four at once | a | 1 | 2 | 12345 | 25000 | 25000 | 25000 | p1 | none | 0 |",
  ]);
});

test("the slow page only counts as explained when one at a time is quick and four at once is slow", () => {
  const alone = run("one at a time", "a", [500, 900]);
  assert.match(verdict([alone, run("four at once", "a", [12_000, 40_000])]), /^EXPLAINED/);
  assert.match(verdict([alone, run("four at once", "a", [4_000, 9_000])]), /^LIKELY, NOT PROVEN/);
  assert.match(verdict([alone, run("four at once", "a", [500, 1_000])]), /^NOT EXPLAINED/);
  assert.match(verdict([run("one at a time", "a", [8_000]), run("four at once", "a", [40_000])]), /^NOT EXPLAINED/);
  assert.match(verdict([alone]), /^NOT DECIDED/);
  assert.match(verdict([run("one at a time", "a", [], { pages: [page("x", 95_000, 2)] }), run("four at once", "a", [40_000])]), /^POSSIBLE FAULT .*a load 1/);
  assert.match(verdict([run("one at a time", "a", [10], { failed: "x" }), run("four at once", "a", [40_000])]), /^POSSIBLE FAULT/);
});
