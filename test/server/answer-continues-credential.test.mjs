import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { CLOUD_ENV, actionOf, askedGate, card, listing, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { pause } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §26.
// Contract: docs/plans/answer-continues-work/slice.md clause 15.
// With no confirmation outside the page, only the review page's own write session can answer a gate and so continue its work:
// a request without it, from another origin or site, or not sent as JSON, records nothing and starts nothing.

function send(base, body, headers) {
  const url = new URL(`${base.replace(/\/$/, "")}/api/actions/apply`);
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: "POST", headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: response.statusCode, json, text }); });
    });
    request.on("error", reject);
    request.end(payload);
  });
}

async function attempt(t, headersOf) {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const action = actionOf(await listing(review.base, target(id), review.headers), "gate.answer");
  const body = { action: "gate.answer", target: target(id), input: { choice: "drop" }, revision: action.revision };
  const response = await send(review.base, body, headersOf(review));
  await pause(300, "a refused answer must send no wake, which no event signals");
  return { s, id, review, response };
}

const json = { "Content-Type": "application/json" };
const origin = (review) => new URL(review.base).origin;

test("clause 15: an answer without the page's write session is refused and sends no wake", { skip: posixOnly }, async (t) => {
  const { s, id, review, response } = await attempt(t, () => ({ ...json }));
  assert.deepEqual([response.status, response.json?.code], [403, "write_forbidden"]);
  assert.equal((await card(review, id)).answer ?? null, null);
  assert.deepEqual(s.wakes(), []);
});

test("clause 15: an answer from another origin is refused even with the write session", { skip: posixOnly }, async (t) => {
  const { s, response } = await attempt(t, (review) => ({ ...json, ...review.headers, Origin: "http://127.0.0.1:1" }));
  assert.deepEqual([response.status, response.json?.code], [403, "origin_refused"]);
  assert.deepEqual(s.wakes(), []);
});

for (const site of ["same-site", "cross-site"]) {
  test(`clause 15: an answer whose browser names it ${site} is refused even with the write session and a matching Origin`, { skip: posixOnly }, async (t) => {
    const { s, id, review, response } = await attempt(t, (review) => ({ ...json, ...review.headers, Origin: origin(review), "Sec-Fetch-Site": site }));
    assert.deepEqual([response.status, response.json?.code], [403, "origin_refused"]);
    assert.equal((await card(review, id)).answer ?? null, null);
    assert.deepEqual(s.wakes(), []);
  });
}

test("clause 15: an answer that is not sent as JSON is refused", { skip: posixOnly }, async (t) => {
  const { s, response } = await attempt(t, (review) => ({ "Content-Type": "text/plain", ...review.headers }));
  assert.deepEqual([response.status, response.json?.code], [403, "origin_refused"]);
  assert.deepEqual(s.wakes(), []);
});

test("clause 15: the page's own same-origin answer with its write session answers and continues", { skip: posixOnly }, async (t) => {
  const { s, response } = await attempt(t, (review) => ({ ...json, ...review.headers, Origin: origin(review), "Sec-Fetch-Site": "same-origin" }));
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.continuation.kind, "wake");
  assert.equal(s.wakes().length, 1);
});
