import assert from "node:assert/strict";
import { test } from "node:test";
import { leaveQuestion } from "./memory-saver.mjs";
import { EDITORS, PLACES, TYPED, answerOf, editorHtml, judge, orderAfterRestart, startServer } from "./restart.mjs";

test("only a difference between the slept page and the control counts", () => {
  assert.equal(judge("a", "a", "a", "a"), "still there, like the control");
  assert.equal(judge("a", "", "a", "a"), 'COUNTS: the control has "a", the slept page ""');
  assert.equal(judge("a", "b", "a", "a"), 'COUNTS: the control has "a", the slept page "b"');
  assert.equal(judge("", "", "", ""), "gone in both, lost by the restart");
  assert.match(judge("a", undefined, "a", "a"), /UNCLEAR/);
  assert.match(judge("", "", "a", "a"), /UNCLEAR/);
  assert.equal(judge("a", "a", undefined, undefined), "still there, no control to compare with");
  assert.match(judge("a", "", undefined, undefined), /UNCLEAR, "a" became ""/);
  assert.match(judge("", "", undefined, undefined), /UNCLEAR/);
  assert.equal(new Set(Object.values(TYPED)).size, 3);
  assert.deepEqual(Object.keys(TYPED), Object.keys(PLACES));
});

test("only the question's white box on a coloured page counts as a question", () => {
  const frame = (box, page) => {
    const pixels = Buffer.alloc(1280 * 1024 * 3, page);
    for (let y = 156; y < 156 + box[1]; y += 1) for (let x = 505; x < 505 + box[0]; x += 1) pixels.fill(255, (y * 1280 + x) * 3, (y * 1280 + x) * 3 + 3);
    return { width: 1280, height: 1024, pixels };
  };
  assert.equal(leaveQuestion(frame([450, 146], 100)), true);
  assert.equal(leaveQuestion(frame([0, 0], 100)), false);
  assert.equal(leaveQuestion(frame([0, 0], 255)), false);
});

test("the server serves every page and collects reports", async () => {
  const server = await startServer();
  const names = [...Object.keys(EDITORS), ...Object.keys(EDITORS).map((name) => `control-${name}`)];
  for (const name of names) assert.equal(await (await fetch(server.url(name))).text(), editorHtml(name, names.indexOf(name)));
  assert.match(editorHtml("control-always", 4), /if \("always" === "always"\) warn/);
  assert.match(await (await fetch(server.url("front-1"))).text(), /front-1/);
  await fetch(server.url("x"), { method: "POST", body: JSON.stringify({ name: "found", type: "typed", texts: {} }) });
  assert.equal(server.since(0, "found", ["typed"]).length, 1);
  await server.close();
});

test("after the restart the controls and the page on screen are the newest", () => {
  const order = orderAfterRestart(["found", "always", "typed"], ["c1", "c2", "c3"], ["front-1", "front-2"]);
  assert.deepEqual(order, ["found", "always", "typed", "ordinary", "front-1", "c1", "c2", "c3", "front-2"]);
});

test("a page without an answer never hides what the others showed", () => {
  assert.match(answerOf({ how: "quit", lost: 0, open: [] }), /every editor page/);
  assert.match(answerOf({ how: "quit", lost: 0, open: ["found"] }), /^no clear answer for found/);
  assert.match(answerOf({ how: "quit", lost: 2, open: ["found"] }), /^2 places lost.*no clear answer for found/);
});
