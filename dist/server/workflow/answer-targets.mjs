// Generated from src/server/workflow/answer-targets.mts by scripts/native-build/compile.mjs.
import { computerOnline } from "./computers.mjs";
const NO_WAKER = "A wake must be sent from your own computer, and none of yours that can send it is online.";
const UNKNOWN_COMPUTER = "Prism does not know which computer this session ran on.";
const TEAMMATE_NOTE = "Only recorded: the person whose session asked continues the work.";
const TEAMMATE_CONTINUE = "The person whose session asked continues the work.";
const RESUMABLE_HARNESSES = /* @__PURE__ */ new Set(["Claude Code", "Codex", "Antigravity"]);
const offline = (host) => `${host} is offline.`;
function gateOwner(asker, here) {
  if (!asker.known || asker.account === null) return "own";
  if (asker.machineId !== null && asker.machineId === here.machineId) return "own";
  return here.account !== null && asker.account === here.account ? "own" : "teammate";
}
const CONSEQUENCES = {
  resume: "Resumes the session that asked with your answer.",
  wake: "Wakes the cloud session that asked with your answer.",
  "new-session": "Starts a new orchestration session with your answer."
};
const REPLY_CONSEQUENCES = {
  resume: "Resumes the session with your reply.",
  wake: "Wakes the cloud session with your reply.",
  "new-session": "Starts a new orchestration session of the work item, which reads your reply."
};
const harnessOf = (asker) => asker.harness ?? "The session that asked";
const askerLabel = (asker) => asker.checkout ? `${harnessOf(asker)} in ${asker.checkout}` : harnessOf(asker);
function answerTargets(asker, here, computers, persons, consequences = CONSEQUENCES) {
  const self = { id: here.machine.id, host: here.machine.host, thisMachine: true };
  const elsewhere = (record) => ({ id: record.machine.id, host: record.machine.host, thisMachine: false });
  const options = [];
  if (asker.known && asker.cloud) {
    const display = `${harnessOf(asker)} \xB7 cloud`;
    const waker = here.account !== null && (asker.cloudAccount === null || asker.cloudAccount === here.account) ? persons.find((record) => record.online && record.can.wake) : void 0;
    if (here.wakeReason === null) options.push({ consequence: consequences.wake, value: `wake@${self.id}`, label: askerLabel(asker), reason: null, group: "asker", kind: "wake", machine: self, online: true, seenAt: null, display, detail: "Cloud session \xB7 wakes it now" });
    else if (waker) options.push({ consequence: consequences.wake, value: `wake@${waker.machine.id}`, label: askerLabel(asker), reason: null, group: "asker", kind: "wake", machine: elsewhere(waker), online: true, seenAt: waker.seenAt, display, detail: `Cloud session \xB7 ${waker.machine.host} wakes it` });
    else options.push({ consequence: consequences.wake, value: "wake@none", label: askerLabel(asker), reason: here.remote ? NO_WAKER : here.wakeReason, group: "asker", kind: "wake", machine: null, online: false, seenAt: null, display, detail: "Cloud session" });
  } else if (asker.known) {
    const resumable = RESUMABLE_HARNESSES.has(asker.harness ?? "");
    const onThis = asker.machineId === here.machine.id || asker.machineId === null && asker.kept;
    if (onThis) {
      const reason = resumable ? here.resumeReason : `${harnessOf(asker)} does not let Prism resume a session by its id.`;
      options.push({ consequence: consequences.resume, value: `resume@${self.id}`, label: askerLabel(asker), reason, group: "asker", kind: "resume", machine: self, online: true, seenAt: null, display: `${harnessOf(asker)} \xB7 ${self.host}`, detail: "Resumes it now on this computer" });
    } else if (asker.machineId === null) {
      const reason = resumable ? UNKNOWN_COMPUTER : `${harnessOf(asker)} does not let Prism resume a session by its id.`;
      const host = asker.machine ?? "another computer";
      options.push({ consequence: consequences.resume, value: "resume@none", label: askerLabel(asker), reason, group: "asker", kind: "resume", machine: null, online: false, seenAt: null, display: `${harnessOf(asker)} \xB7 ${host}`, detail: `Resumes it on ${host}` });
    } else {
      const record = computers.get(asker.machineId) ?? null;
      const host = record?.machine.host ?? asker.machine ?? "another computer";
      const online = record !== null && computerOnline(record);
      const reason = !resumable ? `${harnessOf(asker)} does not let Prism resume a session by its id.` : online ? null : offline(host);
      options.push({ consequence: consequences.resume, value: `resume@${asker.machineId}`, label: askerLabel(asker), reason, group: "asker", kind: "resume", machine: { id: asker.machineId, host, thisMachine: false }, online, seenAt: record?.seenAt ?? null, display: `${harnessOf(asker)} \xB7 ${host}`, detail: `Resumes it on ${host}` });
    }
  }
  options.push({ consequence: consequences["new-session"], value: `new-session@${self.id}`, label: `On this computer \xB7 ${self.host}`, reason: here.newSessionReason, group: "new-session", kind: "new-session", machine: self, online: true, seenAt: null, display: "New session \xB7 this computer", detail: `Starts ${here.newSessionHost} with the initiative's models` });
  for (const record of persons) {
    if (!record.can.newSession) continue;
    const reason = here.initiativeReason ?? (record.online ? null : offline(record.machine.host));
    options.push({ consequence: consequences["new-session"], value: `new-session@${record.machine.id}`, label: `On ${record.machine.host}`, reason, group: "new-session", kind: "new-session", machine: elsewhere(record), online: record.online, seenAt: record.seenAt, display: `New session \xB7 ${record.machine.host}`, detail: record.online ? "Online" : "Offline" });
  }
  return options;
}
function withAnswerTarget(target, question) {
  return {
    value: `with-answer@${target}`,
    label: `With your answer to \u201C${question}\u201D`,
    consequence: `Goes with your answer to \u201C${question}\u201D; nothing starts now.`,
    reason: null,
    group: "answer",
    kind: "with-answer",
    machine: null,
    online: true,
    seenAt: null,
    display: "With your answer",
    detail: `Goes with your answer to \u201C${question}\u201D`
  };
}
const presetTarget = (options) => options.find((option) => option.reason === null)?.value ?? null;
const DOING = { wake: "wake the cloud session that asked", resume: "resume the session that asked", "new-session": "start a new orchestration session" };
const waitingReason = (host, kind) => `Waiting for ${host} to ${DOING[kind] ?? "continue the work"}.`;
export {
  CONSEQUENCES,
  NO_WAKER,
  REPLY_CONSEQUENCES,
  TEAMMATE_CONTINUE,
  TEAMMATE_NOTE,
  UNKNOWN_COMPUTER,
  answerTargets,
  gateOwner,
  offline,
  presetTarget,
  waitingReason,
  withAnswerTarget
};
