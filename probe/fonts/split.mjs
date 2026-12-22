#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const MS = 1_000_000;
const WAITED = MS / 2;
const FEW_PAGES = 2;

export function fontReads(text) {
  const lines = [...text.matchAll(/^([FRO]) (\d+) (\d+) (\S+)(?: (\d+))?(?: (.*))?$/gm)].map(([, kind, at, took, a, ino, name]) => ({ kind, at: Number(at), took: Number(took), a, ino, name }));
  lines.sort((x, y) => x.at - y.at);
  const devices = new Map();
  let opened = null;
  for (const line of lines) {
    if (line.kind === "O") opened = line;
    else if (opened && line.at - opened.at < 200 * MS) {
      devices.set(line.a, (devices.get(line.a) ?? 0) + 1);
      opened = null;
    }
  }
  const dev = [...devices].sort((x, y) => y[1] - x[1])[0]?.[0];
  const names = new Map();
  const reads = [];
  opened = null;
  for (const line of lines) {
    if (line.kind === "O") {
      opened = basename(line.a);
      reads.push({ at: line.at, took: line.took, name: opened, open: true });
    } else if (line.a === dev) {
      if (opened && !names.has(line.ino)) names.set(line.ino, opened);
      opened = null;
      if (line.name) names.set(line.ino, line.name);
      reads.push({ at: line.at, took: line.took, ino: line.ino });
    }
  }
  for (const read of reads) if (read.ino) read.name = names.get(read.ino) ?? `file ${read.ino}`;
  return reads;
}

export function bursts(reads, gapMs = 3_000) {
  const groups = [];
  for (const read of reads.filter(({ took }) => took >= WAITED)) {
    const last = groups.at(-1);
    if (last && read.at - read.took - last.at(-1).at < gapMs * MS) last.push(read);
    else groups.push([read]);
  }
  return groups;
}

export function split(group) {
  const files = new Map();
  for (const { name, took, open } of group) {
    const file = files.get(name) ?? { name, pages: 0, waited: 0, opening: 0 };
    if (open) file.opening += took / MS;
    else {
      file.pages += 1;
      file.waited += took / MS;
    }
    files.set(name, file);
  }
  const all = [...files.values()];
  const kind = (list) => ({ files: list.length, pages: list.reduce((sum, { pages }) => sum + pages, 0), waited: list.reduce((sum, { waited, opening }) => sum + waited + opening, 0) });
  return { few: kind(all.filter(({ pages }) => pages <= FEW_PAGES)), many: kind(all.filter(({ pages }) => pages > FEW_PAGES)), top: all.sort((x, y) => y.pages - x.pages || y.waited - x.waited) };
}

export function report(text) {
  return bursts(fontReads(text)).map((group, at) => {
    const { few, many, top } = split(group);
    const seconds = (value) => `${(value / 1000).toFixed(2)} s`;
    const from = group[0].at - group[0].took;
    const share = (one) => `${one.files} files, ${one.pages} page reads, ${seconds(one.waited)}`;
    return [
      `BURST ${at + 1}  ${seconds((group.at(-1).at - from) / MS)} long, ${few.pages + many.pages} page reads in ${few.files + many.files} files, ${seconds(few.waited + many.waited)} waited`,
      `  one or two pages each: ${share(few)}`,
      `  more pages each:       ${share(many)}`,
      ...top.filter(({ pages }) => pages > FEW_PAGES).slice(0, 15).map(({ name, pages, waited }) => `    ${String(pages).padStart(5)} pages  ${seconds(waited).padStart(8)}  ${name}`),
    ].join("\n");
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const path of process.argv.slice(2)) {
    const bytes = readFileSync(path);
    console.log(`== ${basename(path)}`);
    console.log(report(String(path.endsWith(".gz") ? gunzipSync(bytes) : bytes)).join("\n") || "no waits for fonts");
  }
}
