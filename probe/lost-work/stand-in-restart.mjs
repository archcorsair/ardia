import vm from "node:vm";
const profiles = new Map();
export async function launch({ profile, out }) {
  const bad = out.includes("bad") || profile.bad;
  const saved = profiles.get(profile) ?? { tabs: [], storage: new Map() };
  profiles.set(profile, saved);
  let rows = saved.tabs.map((tab, at) => ({ id: `t${at}-${crypto.randomUUID()}`, url: tab.url, form: tab.form, page: "asleep" }));
  let active = null; let log = ""; let focus = null; const trouble = process.env.TROUBLE ?? "";
  const load = async (row, discarded = false) => {
    const html = await (await fetch(row.url)).text();
    const els = {}; const listeners = {};
    const make = (id) => (els[id] = { value: "", textContent: "", on: [], addEventListener: (_, f) => els[id].on.push(f) });
    for (const id of ["area", "block", "draft"]) make(id);
    if (row.form) els.area.value = row.form;
    const doc = { getElementById: (id) => els[id], wasDiscarded: discarded, get visibilityState() { return active === row ? "visible" : "hidden"; }, addEventListener: (type, f) => ((listeners[type] ??= []).push(f)) };
    row.els = els; row.used = false; row.listeners = listeners;
    vm.runInNewContext(/<script>([\s\S]*)<\/script>/.exec(html)[1], { document: doc, crypto, JSON, Object, setTimeout: (f) => setTimeout(f, 5), localStorage: { getItem: (k) => saved.storage.get(k) ?? null, setItem: (k, v) => saved.storage.set(k, v) }, navigator: { userActivation: { get hasBeenActive() { return row.used; } } }, addEventListener: (type, f) => ((listeners[type] ??= []).push(f)), fetch: (path, init) => fetch(new URL(path, row.url), init) });
    row.page = "loaded";
    for (const f of listeners.load ?? []) f();
  };
  const show = async (row) => { const was = active; active = row; if (was && was !== row) { was.hiddenAt = Date.now(); for (const f of was.listeners?.visibilitychange ?? []) f(); } if (row.page === "asleep") await load(row, true); else for (const f of row.listeners.visibilitychange ?? []) f(); };
  const { startColour } = await import("./pages.mjs");
  const nameOf = (row) => row.url.split("/").pop(); const index = () => ["found", "always", "typed", "control-found", "control-always", "control-typed"].indexOf(nameOf(active));
  const seen = (row) => (row === active ? Date.now() : row.hiddenAt ?? 0);
  const save = () => (saved.last = rows.indexOf(active), saved.tabs = rows.map((r) => ({ url: r.url, form: r.els?.area.value ?? r.form })));
  if (saved.last !== undefined) { await show(rows[saved.last]); await load(rows[saved.last - 1]); rows[saved.last - 1].hiddenAt = Date.now(); }
  return {
    open: async (url) => { const row = { id: `n${rows.length}`, url, page: "asleep" }; rows.push(row); await show(row); return row.id; },
    capture: () => { const w = 400, h = 390, pixels = Buffer.alloc(w * h * 3); for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) pixels.set(startColour(index() * 3 + Math.floor(y / 130)), (y * w + x) * 3); return { width: w, height: h, pixels }; },
    click: ({ y }) => { active.used = true; focus = ["area", "block", "draft"][Math.floor(y / 130)]; },
    key: (k) => { const e = active.els[focus]; if (focus === "block") e.textContent += k; else e.value += k; for (const f of e.on) f(); },
    check() {}, ended: () => ({ code: 0 }), log: () => log, shot: async () => {}, stop: async () => {}, quit: async () => (save(), { asked: 6, ended: true }), kill: async () => (save(), true), reload: async () => {}, saveStuck: async () => {},
    tabs: async () => {
      const awake = rows.filter((row) => row.page === "loaded").sort((a, b) => seen(b) - seen(a));
      for (const row of awake.slice(trouble === "few" ? 2 : 4)) if (Date.now() - seen(row) > 600 && nameOf(row) !== trouble) { row.form = bad ? "" : row.els.area.value; row.page = "asleep"; log += `${row.id} slept: more tabs were awake than Memory Saver keeps\n`; }
      return rows.filter((row) => !(saved.last !== undefined && trouble === "lost-control" && nameOf(row) === "control-always")).map(({ id, url, page }) => ({ id, url, page }));
    },
    activate: async (id) => show(rows.find((row) => row.id === id)),
  };
}
