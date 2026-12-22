import assert from "node:assert/strict";
import { test } from "node:test";
import { EDITORS, PLACES, TYPED, editorHtml, judge, startServer } from "./restart.mjs";

test("only text that survived the restart can be lost by the sleep", () => {
  assert.equal(judge("a", "a", "a"), "still there");
  assert.equal(judge("a", "a", ""), "LOST BY THE SLEEP");
  assert.equal(judge("a", "a", "b"), 'CHANGED BY THE SLEEP to "b"');
  assert.equal(judge("a", "", ""), "lost by the restart");
  assert.equal(judge("a", "", "a"), "lost by the restart");
  assert.match(judge("a", "a", undefined), /UNCLEAR/);
  assert.equal(new Set(Object.values(TYPED)).size, 3);
  assert.deepEqual(Object.keys(TYPED), Object.keys(PLACES));
});

test("the server serves every page and collects reports", async () => {
  const server = await startServer();
  for (const name of Object.keys(EDITORS)) assert.equal(await (await fetch(server.url(name))).text(), editorHtml(name, Object.keys(EDITORS).indexOf(name)));
  assert.match(await (await fetch(server.url("front-1"))).text(), /front-1/);
  await fetch(server.url("x"), { method: "POST", body: JSON.stringify({ name: "found", type: "typed", texts: {} }) });
  assert.equal(server.since(0, "found", ["typed"]).length, 1);
  await server.close();
});
