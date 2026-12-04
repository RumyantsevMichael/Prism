import assert from "node:assert/strict";
import test from "node:test";
import { runOnceRegistrationSettles } from "../../dist/server/workflow/registration-wait.mjs";

// A call whose repository name check meets a registration that another check is still confirming waits for it before its tool does any work,
// so a tool with a side effect does that work exactly once, and only on a settled name.

const pending = () => Object.assign(new Error("The repository name api cannot be checked yet."), { code: "repository_unconfirmed", pending: true });
const refused = (code) => Object.assign(new Error(`refused: ${code}`), { code });

// A check refused as pending the given number of times, then accepting.
function checkPendingFor(times) {
  const state = { checks: 0 };
  state.check = async () => { state.checks += 1; if (state.checks <= times) throw pending(); };
  return state;
}

test("a tool with a side effect runs exactly once, after the pending registration settles", async () => {
  const name = checkPendingFor(3);
  const effects = [];
  const value = await runOnceRegistrationSettles({ check: name.check, run: async () => { effects.push(name.checks); return "done"; }, deadline: Date.now() + 60000, pollMs: 1 });
  assert.equal(value, "done");
  assert.deepEqual(effects, [4], "the tool ran once, and only after the fourth check accepted the name");
});

test("a pending refusal that the tool itself raises stands, and the tool is not run again", async () => {
  let runs = 0;
  const error = await runOnceRegistrationSettles({ check: async () => {}, run: async () => { runs += 1; throw pending(); }, deadline: Date.now() + 60000, pollMs: 1 }).catch((caught) => caught);
  assert.equal(error.code, "repository_unconfirmed");
  assert.equal(runs, 1, "the work the tool did before its refusal is not done twice");
});

test("a registration still pending at the deadline refuses the call without running the tool", async () => {
  let runs = 0;
  const error = await runOnceRegistrationSettles({ check: async () => { throw pending(); }, run: async () => { runs += 1; }, deadline: Date.now() + 20, pollMs: 5 }).catch((caught) => caught);
  assert.deepEqual({ code: error.code, pending: error.pending }, { code: "repository_unconfirmed", pending: true });
  assert.equal(runs, 0);
});

test("a call that ends while the registration is pending is refused without running the tool", async () => {
  const name = checkPendingFor(Infinity);
  let runs = 0;
  const error = await runOnceRegistrationSettles({ check: name.check, run: async () => { runs += 1; }, deadline: Date.now() + 60000, stopped: () => name.checks >= 2, pollMs: 1 }).catch((caught) => caught);
  assert.equal(error.code, "repository_unconfirmed");
  assert.equal(name.checks, 2, "the check stopped once the call ended");
  assert.equal(runs, 0);
});

test("a check that fails for another reason leaves the tool to report that failure itself, once", async () => {
  for (const code of ["repository_name_taken", "store_unavailable"]) {
    let checks = 0, runs = 0;
    const value = await runOnceRegistrationSettles({ check: async () => { checks += 1; throw refused(code); }, run: async () => { runs += 1; return code; }, deadline: Date.now() + 60000, pollMs: 1 });
    assert.equal(value, code);
    assert.deepEqual({ checks, runs }, { checks: 1, runs: 1 }, `${code} is neither waited on nor checked again`);
  }
});
