import assert from "node:assert/strict";
import { test } from "node:test";
import { bursts, fontReads, report, split } from "./split.mjs";

const MS = 1_000_000;
const lines = [];
let at = 1_000 * MS;
const line = (kind, took, ...rest) => lines.push(`${kind} ${(at += took * MS)} ${took * MS} ${rest.join(" ")}`);
for (let file = 1; file <= 100; file += 1) {
  line("O", 1, `/usr/share/fonts/truetype/noto/Check${file}.ttf`);
  line("F", 5, 77, file);
}
line("F", 9, 8, 1);
line("O", 1, "/usr/share/fonts/truetype/noto/Shaped.ttf");
for (let page = 0; page < 40; page += 1) line("F", 5, 77, 500);
at += 10_000 * MS;
line("F", 5, 77, 3);
const named = "F 5000000000 5000000 77 9 Noto Sans.ttf\nO 4990000000 1000000 /usr/share/fonts/Other.ttf\nF 4994000000 2000000 77 9 Noto Sans.ttf";

test("many files with a page each and one file with many pages are told apart, by name", () => {
  const reads = fontReads(lines.join("\n"));
  const groups = bursts(reads);
  assert.equal(groups.length, 2);
  const { few, many, top } = split(groups[0]);
  assert.deepEqual(few, { files: 100, pages: 100, waited: 600 });
  assert.deepEqual(many, { files: 1, pages: 40, waited: 201 });
  assert.equal(top[0].name, "Shaped.ttf");
  assert.equal(split(groups[1]).top[0].name, "Check3.ttf");
  assert.match(report(lines.join("\n"))[0], /BURST 1 .*140 page reads in 101 files, 0\.80 s waited\n {2}one or two pages each: 100 files, 100 page reads, 0\.60 s\n {2}more pages each: +1 files, 40 page reads, 0\.20 s\n +40 pages +0\.20 s {2}Shaped\.ttf/);
  assert.deepEqual(report("READY\n"), []);
  assert.ok(fontReads(named).filter(({ ino }) => ino).every(({ name }) => name === "Noto Sans.ttf"));
});
