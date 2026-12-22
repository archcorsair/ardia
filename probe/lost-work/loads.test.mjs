import assert from "node:assert/strict";
import { test } from "node:test";
import { summary } from "./loads.mjs";

test("each build gets one row with its slowest page and second tries", () => {
  const page = (name, took, tries = 1) => ({ name, took, tries });
  const lines = summary([{ label: "a", pages: [page("x", 100), page("y", 300)], failed: null }, { label: "b", pages: [page("x", 91_000, 2)], failed: null }, { label: "a", pages: [page("x", 200)], failed: "why" }]);
  assert.deepEqual(lines.slice(2), ["| a | 2 | 3 | 200 | 300 | 300 | none | none | 1 |", "| b | 1 | 1 | 91000 | 91000 | 91000 | none | x | 0 |"]);
});
