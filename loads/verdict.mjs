import { existsSync, readFileSync, readdirSync } from "node:fs";
const T = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export function range(diffs) {
  const n = diffs.length;
  if (n < 3) return null;
  const middle = mean(diffs), half = ((T[n - 1] ?? 2.1) * Math.sqrt(diffs.reduce((a, d) => a + (d - middle) ** 2, 0) / (n - 1))) / Math.sqrt(n);
  return { n, middle, low: middle - half, high: middle + half };
}
export function compare(rounds) {
  const lines = [], result = {};
  for (const [name, one] of [["median of a launch", median], ["mean of a launch", mean]]) for (const other of ["batch", "copy"]) {
    const both = rounds.filter((r) => r.main?.length === r[other]?.length && r.main?.length >= 20);
    const r = range(both.map((round) => one(round[other]) - one(round.main)));
    if (!r) { lines.push(`${name}, ${other} against main: not enough rounds (${both.length})`); continue; }
    result[`${name} ${other}`] = r;
    lines.push(`${name}, ${other} against main: ${Math.round(r.middle)} ms (95%: ${Math.round(r.low)} to ${Math.round(r.high)}), main ${Math.round(median(both.map((round) => one(round.main))))} ms, ${r.n} rounds`);
  }
  const batch = result["median of a launch batch"], copy = result["median of a launch copy"];
  if (!batch || !copy) lines.push("RESULT  not enough rounds");
  else if (copy.low > 0 || copy.high < 0) lines.push("RESULT  unusable: main differs from its own copy");
  else if (batch.low > 0) lines.push("RESULT  the slowdown holds");
  else if (batch.high < 150) lines.push("RESULT  no slowdown of 0.15 s or more");
  else lines.push("RESULT  can't tell");
  return lines;
}
if (process.argv[1]?.endsWith("verdict.mjs")) {
  const out = process.argv[2];
  const rounds = readdirSync(out).filter((d) => /^r\d+$/.test(d) && existsSync(`${out}/${d}/loads.json`)).map((d) => Object.fromEntries(JSON.parse(readFileSync(`${out}/${d}/loads.json`, "utf8")).filter((run) => !run.failed).map((run) => [run.label, run.pages.slice(1).map((page) => page.took)])));
  console.log(compare(rounds).join("\n"));
}
