import assert from "node:assert/strict";
import test from "node:test";

const { canonicalJson, sharedRequests } = await import("../../dist/server/review/shared-requests.mjs");

function response() {
  const sent = { status: null, headers: null, body: null, destroyed: false };
  return { sent, writeHead(status, headers) { sent.status = status; sent.headers = headers; }, end(body) { sent.body = Buffer.from(body).toString("utf8"); }, destroy() { sent.destroyed = true; } };
}

test("canonical JSON ignores object key order at every depth", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: 3 } }), canonicalJson({ a: { c: 3, d: [2, { x: 2, y: 1 }] }, b: 1 }));
  assert.notEqual(canonicalJson({ a: [1, 2] }), canonicalJson({ a: [2, 1] }));
});

test("requests of one key in flight share one computation, and a request after it settled computes afresh", async () => {
  const table = sharedRequests();
  let computed = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const write = async (recorded) => { computed += 1; await gate; recorded.writeHead(201, { "Content-Type": "text/plain" }); recorded.end(`answer ${computed}`); };
  const first = response(), second = response(), other = response();
  const answered = Promise.all([table.answer(first, "a", write), table.answer(second, "a", write), table.answer(other, "b", write)]);
  assert.equal(table.size, 2);
  release();
  await answered;
  assert.equal(computed, 2);
  assert.deepEqual(second.sent, first.sent);
  assert.equal(first.sent.status, 201);
  assert.equal(table.size, 0);
  const later = response();
  await table.answer(later, "a", write);
  assert.equal(computed, 3);
  assert.equal(later.sent.body, "answer 3");
});

test("a failure reaches each shared request, and one after the answer began ends each connection", async () => {
  const table = sharedRequests();
  const failure = new Error("broken");
  await assert.rejects(Promise.all([table.answer(response(), "a", async () => { throw failure; }), table.answer(response(), "a", async () => { throw new Error("not run"); })]), failure);
  const first = response(), second = response();
  await Promise.all([table.answer(first, "b", async (recorded) => { recorded.writeHead(200, {}); throw failure; }), table.answer(second, "b", async () => {})]);
  assert.equal(first.sent.destroyed, true);
  assert.equal(second.sent.destroyed, true);
});
