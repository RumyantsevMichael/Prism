import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { agentsProject, INITIATIVE, plannedSlices, waitFor, writeClaim } from "./fixtures/agents.mjs";
import { get } from "./fixtures/review-actions.mjs";

// /api/mention-sessions: the agent sessions a note may mention, each with its holder id, for the page's write session alone,
// while /api/agents keeps naming no holder.
const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-mention-sessions-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

test("the mention picker's sessions carry holder ids, only for the write session, and the agents list names none", { timeout: 120000 }, async (t) => {
  const s = await agentsProject(t, { before: (fixture) => plannedSlices(fixture.root, [["download", "Signed download link"], ["naming", "Export file naming"]]) });
  await writeClaim(s.root, INITIATIVE, "download", { label: "Dana on studio-mac", host: "Codex", holder: "session-00000000000000d1", activity: "design", minutesLeft: 22 });
  await writeClaim(s.root, INITIATIVE, "naming", { label: "Michael on work-mac", host: "Claude Code", holder: "session-00000000000000e2", minutesLeft: -120 });
  const agents = await waitFor(async () => {
    const read = await s.agents();
    return read.json?.agents?.length === 2 ? read : null;
  }, { what: "both claims on the agents list" });
  assert.equal(agents.text.includes("session-00000000000000d1"), false, "the agents list names no holder");

  const refused = await get(s.base, "api/mention-sessions");
  assert.equal(refused.status, 403, "a tab without the write session reads no holder");
  assert.equal(refused.text.includes("session-0000"), false);

  const read = await get(s.base, "api/mention-sessions", s.headers);
  assert.equal(read.status, 200);
  const byId = new Map(read.json.sessions.map((session) => [session.id, session]));
  assert.deepEqual([...byId.keys()].sort(), ["session-00000000000000d1", "session-00000000000000e2"], "every session the agents list holds, by holder id");
  assert.equal(byId.get("session-00000000000000d1").running, true);
  assert.equal(byId.get("session-00000000000000d1").activity, "design");
  assert.equal(byId.get("session-00000000000000d1").label, "Dana on studio-mac");
  assert.equal(byId.get("session-00000000000000d1").workItem.id, INITIATIVE);
  assert.equal(byId.get("session-00000000000000e2").running, false, "an expired claim's session is listed as not running");
  assert.equal(read.json.sessions[0].id, "session-00000000000000d1", "running sessions list first");
});
