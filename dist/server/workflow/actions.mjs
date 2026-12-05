// Generated from src/server/workflow/actions.mts by scripts/native-build/compile.mjs.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { realpath } from "node:fs/promises";
import { listComponents } from "./components.mjs";
import { appendIndexHistory } from "./index-history.mjs";
import { readInitiativeWithClaims } from "./initiative.mjs";
import { SLUG_PATTERN } from "./initiative-graph.mjs";
import { isStoreWithoutCheckout, recordStoreOf, storeFormatOf } from "./record-store.mjs";
import { runGit } from "./record-store-sync.mjs";
import { storeFormatMessage } from "./store-format.mjs";
import { REPOSITORY_NAME } from "./repository-names.mjs";
import { withoutCredentials } from "./remote-url.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { readRoadmap } from "./roadmap.mjs";
import { roadmapEntry, shippedActionReason, shippedDecision } from "./shipped-history.mjs";
import { earlierReason, INITIATIVE_SETTINGS, readCoordinationState, recordPersonAction, validEarlierName } from "./state.mjs";
import { recordWorkItemAnswer } from "./work-items.mjs";
import { recommendedChoice } from "./format-migrations.mjs";
import { RERUNNABLE, RUN_ID, allRuns, answerMigrationRun, answerRevision, closedReason, continueMigrationRun, failContinuation, followedRun, questionPoints, readRun, rerunMigration, settledRunLaunches, takesAnswers } from "./migration-runs.mjs";
import { ambiguousApprovalMessage, answerArtifactApproval, answeredApprovalGates, commentOnArtifact, pendingApprovalGates, storeArtifactTarget, withdrawArtifactApproval } from "./store-artifacts.mjs";
import { readWorkflowConfig } from "./workflow-config.mjs";
import { WITHDRAWN_REASON } from "./gate-wait.mjs";
import { checkoutLabel, readWorkspaceIdentity } from "../review/workspace-identity.mjs";
import { confirmInstall, confirmLaunch, installText } from "../session/launch-confirmation.mjs";
import { installAgent, removeAgent, updateAgent } from "../session/agent-installs.mjs";
import { answerRequest, launchRequests } from "../session/permission-requests.mjs";
import { HOSTS, resolveHost } from "../session/launch-hosts.mjs";
import { isCloudSessionId, keepGateWake, sendWake, wakePointer } from "../session/cloud-wakes.mjs";
import { signedInClaudeAccount, thisClaudeAccount } from "../session/claude-account.mjs";
import { claimContinuation, effectiveState, finishContinuation, liveClaim, partyIsHere, readContinuation, restoreContinuation, serializeContinuation, thisMachine } from "./gate-continuations.mjs";
import { answerTargets, gateOwner, presetTarget, TEAMMATE_CONTINUE, TEAMMATE_NOTE, waitingReason } from "./answer-targets.mjs";
import { personsComputers, readComputers } from "./computers.mjs";
import { ACP_ID_PATTERN, agentsFolder, isAcpHost, OWN_INTEGRATION_IDS, OWN_INTEGRATION_REASON, readInstalls } from "../session/acp-agents.mjs";
import { LAUNCH_ID_PATTERN, launchFolder, readLaunchRecord } from "../session/launch-records.mjs";
import { AUTOMATIC, AUTOMATIC_LABEL, PrismRunsError, readPrismRunsChoice, writePrismRunsChoice } from "../session/prism-runs.mjs";
import { choiceReasons, nameRuleBreach, NAME_RULE_MESSAGES, readRunOptions, RUN_KINDS, validProvider } from "../session/run-options.mjs";
import {
  answerLaunchGate,
  gateOfLaunch,
  hostAvailability,
  initiativeRunning,
  launchRunStatus,
  launchRunningMessage,
  LaunchError,
  listLaunches,
  resumeLaunch,
  hostSessionRunning,
  resumeRefusal,
  startAskerResume,
  startLaunch,
  stopLaunch
} from "../session/launched-sessions.mjs";
const GATE_ID = /^gate-[0-9a-f]{8,32}$/;
const APPROVAL_ID = /^approval-[0-9a-f]{8,32}$/;
const NOTE_LIMIT = 4e3;
const SCOPE_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const LINE_LIMIT = 16;
class ActionError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ActionError";
    this.code = code;
    Object.assign(this, details);
  }
}
const fail = (code, message, details) => new ActionError(code, message, details);
const order = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const option = (value, label, consequence = null) => ({ value, label, consequence });
function field(name, kind, label, extra = {}) {
  return { name, kind, label, options: null, required: false, requiredWhen: null, maxLength: null, multiline: null, ...extra };
}
const choice = (name, label, options, extra = {}) => field(name, "choice", label, { options, ...extra });
const choices = (name, label, options, extra = {}) => field(name, "choices", label, { options, ...extra });
const toggle = (name, label, off, on) => field(name, "toggle", label, { options: [option("off", "Off", off), option("on", "On", on)], required: true });
const text = (name, label, maxLength, extra = {}) => field(name, "text", label, { maxLength, multiline: false, ...extra });
const MACHINE_TARGETS = ["machine:prism-runs"];
function parseTarget(reference) {
  if (typeof reference !== "string") return null;
  let match = /^initiative:([^/]+)$/.exec(reference);
  if (match && SLUG_PATTERN.test(match[1])) return { kind: "initiative", reference, initiative: match[1] };
  match = /^slice:([^/]+)\/([^/]+)$/.exec(reference);
  if (match && SLUG_PATTERN.test(match[1]) && SLUG_PATTERN.test(match[2])) return { kind: "slice", reference, initiative: match[1], slice: match[2] };
  match = /^gate:([^/]+)\/([^/]+)$/.exec(reference);
  if (match && SLUG_PATTERN.test(match[1]) && GATE_ID.test(match[2])) return { kind: "gate", reference, initiative: match[1], gate: match[2] };
  match = /^approval:(.+)$/.exec(reference);
  if (match && APPROVAL_ID.test(match[1])) return { kind: "approval", reference, gate: match[1] };
  match = /^artifact:([^:]+):([^:]+)$/.exec(reference);
  if (match && SCOPE_LABEL.test(match[1])) return { kind: "artifact", reference, scope: match[1], path: match[2] };
  match = /^launch:(.+)$/.exec(reference);
  if (match && LAUNCH_ID_PATTERN.test(match[1])) return { kind: "launch", reference, launch: match[1] };
  match = /^migration-run:(.+)$/.exec(reference);
  if (match && RUN_ID.test(match[1])) return { kind: "migration-run", reference, run: match[1] };
  match = /^index:([^/]+)\/([^/]+)$/.exec(reference);
  if (match && REPOSITORY_NAME.test(match[1]) && REPOSITORY_NAME.test(match[2])) return { kind: "index", reference, identity: `${match[1]}/${match[2]}` };
  match = /^agent:(.+)$/.exec(reference);
  if (match && ACP_ID_PATTERN.test(match[1])) return { kind: "agent", reference, agent: match[1] };
  if (MACHINE_TARGETS.includes(reference)) return { kind: "machine", reference, machine: reference.slice("machine:".length) };
  return null;
}
const unknownTarget = (reference) => fail("unknown_target", `No action target ${JSON.stringify(String(reference ?? ""))} exists on this page.`);
async function checkoutComponents(root) {
  const config = await readWorkflowConfig(root);
  const listed = listComponents(config);
  const repository = listed.repository ?? "root";
  if (listed.problem || listed.declared.length === 0) return [{ identity: `${repository}/${repository}`, folder: "", root }];
  return listed.declared.map((component) => ({ identity: component.component, folder: component.folder, root }));
}
async function indexComponents(projectRoot, checkouts = null) {
  if (checkouts === null) return checkoutComponents(projectRoot);
  const byRepository = /* @__PURE__ */ new Map();
  for (const root of checkouts) {
    const components = await checkoutComponents(root).catch(() => []);
    const repository = components[0]?.identity.split("/")[0];
    if (repository && !byRepository.has(repository)) byRepository.set(repository, components);
  }
  return [...byRepository].sort(([left], [right]) => order(left, right)).flatMap(([, components]) => components);
}
async function listActionTargets({ projectRoot, kind, checkouts = null }) {
  if (kind !== "index") throw fail("unknown_target", "Only index targets are listed.");
  return { targets: (await indexComponents(projectRoot, checkouts)).map((component) => `index:${component.identity}`) };
}
const listingReads = new AsyncLocalStorage();
const readsOf = () => listingReads.getStore() ?? {};
async function initiativeExists(projectRoot, initiative, record) {
  if (record) return true;
  const roadmap = await (readsOf().roadmap ?? readRoadmap)(projectRoot).catch(() => null);
  return Boolean(roadmap?.loaded?.record?.initiatives?.some((item) => item.id === initiative));
}
const storeRefusal = (error) => fail(error.code, error.message, { unavailable: true });
const storeRefused = (error) => error?.name === "ArtifactError" && typeof error.code === "string";
async function pendingApprovals(projectRoot, id) {
  const config = await readWorkflowConfig(projectRoot);
  if ((config.workspace?.store ?? null) === null) return [];
  const gates = await (readsOf().pendingApprovalGates ?? pendingApprovalGates)(projectRoot).catch((error) => {
    if (error?.code === "store_not_configured") return [];
    throw storeRefused(error) ? storeRefusal(error) : error;
  });
  return gates.filter((gate) => gate.id === id);
}
async function seenArtifact(projectRoot, parsed) {
  return storeArtifactTarget(projectRoot, parsed.scope, parsed.path).catch((error) => {
    throw storeRefused(error) ? storeRefusal(error) : error;
  });
}
async function readTarget(projectRoot, parsed, indexer, state = void 0, env = process.env, checkouts = null, readOptions = null) {
  if (parsed.kind === "migration-run") {
    const root = await realpath(projectRoot);
    const record2 = await readRun(root, parsed.run).catch((error) => {
      throw typeof error?.code === "string" ? storeRefusal(error) : error;
    });
    if (!record2) throw unknownTarget(parsed.reference);
    const followed = RERUNNABLE.has(record2.status) ? followedRun(await allRuns(root).catch(() => []), record2) : false;
    return { ...parsed, runRecord: record2, followed };
  }
  if (parsed.kind === "artifact") {
    const artifact = await seenArtifact(projectRoot, parsed);
    if (!artifact) throw unknownTarget(parsed.reference);
    return { ...parsed, artifact };
  }
  if (parsed.kind === "approval") {
    const pending = await pendingApprovals(projectRoot, parsed.gate);
    const asker = await askerOf(projectRoot, { gate: parsed.gate }, env);
    const listed = pending.length === 0 && (asker.known || await readContinuation(projectRoot, { gate: parsed.gate }) !== null);
    const gates = pending.length ? pending : listed ? await answeredApprovals(projectRoot, parsed.gate) : [];
    if (!gates.length) throw unknownTarget(parsed.reference);
    const context2 = { ...parsed, gateRecord: gates[0], ambiguous: gates.length > 1 ? ambiguousApprovalMessage(parsed.gate, gates) : null, asker };
    await withContinuationRecord(projectRoot, context2, env);
    if (state === void 0) {
      context2.continuation = await continuationOf(projectRoot, context2, env, readOptions);
      context2.targeting = await targetingOf(projectRoot, context2, env);
    }
    return context2;
  }
  if (parsed.kind === "launch") {
    const view2 = (await listLaunches({ projectRoot, env })).launches.find((item) => item.id === parsed.launch);
    if (!view2) throw unknownTarget(parsed.reference);
    const status = await launchRunStatus({ id: parsed.launch, env });
    const resumeReason2 = status === "running" ? "The session is running." : await resumeRefusal({ id: parsed.launch, env });
    const shipped2 = view2.initiative === null ? null : await shippedDecision(projectRoot, view2.initiative).catch(() => null);
    const folder = launchFolder(env, parsed.launch);
    const record2 = await readLaunchRecord(folder);
    const permissions = await launchRequests(folder, record2).catch(() => []);
    const askerResume = record2?.askerResume ?? null;
    return { ...parsed, view: view2, initiative: view2.initiative, running: status === "running", resumeReason: resumeReason2, shipped: shipped2, permissions, askerResume };
  }
  if (parsed.kind === "agent") {
    const installed = readInstalls(env).find((item) => item.id === parsed.agent) ?? null;
    return { ...parsed, installed, present: existsSync(path.join(agentsFolder(env), parsed.agent)) };
  }
  if (parsed.kind === "machine") {
    return { ...parsed, prismRuns: await readPrismRunsChoice(env), hosts: await hostAvailability({ env }), readOptions: readOptions ?? runOptionsReader(projectRoot, env) };
  }
  if (parsed.kind === "index") {
    const component = (await indexComponents(projectRoot, checkouts)).find((item) => item.identity === parsed.identity);
    if (!component) throw unknownTarget(parsed.reference);
    const status = await Promise.resolve(indexer.status(component.root, component)).catch(() => null);
    return { ...parsed, component, indexState: status?.state ?? null };
  }
  const running = parsed.kind === "initiative" ? initiativeRunning({ projectRoot, initiative: parsed.initiative, env }) : null;
  running?.catch(() => {
  });
  const coordination = state ?? await readCoordinationState({ projectRoot, initiative: parsed.initiative }).then((read) => ({ exists: read.exists, revision: read.revision, state: read.state, valid: read.valid }));
  const { loaded } = await readInitiativeWithClaims(projectRoot, parsed.initiative).catch(() => ({ loaded: { exists: false, record: null } }));
  const record = loaded.exists ? loaded.record : null;
  const shipped = await shippedDecision(projectRoot, parsed.initiative).catch(() => null);
  const context = { ...parsed, coordination, record, shipped, initiativeTarget: `initiative:${parsed.initiative}` };
  if (parsed.kind === "initiative" && !await initiativeExists(projectRoot, parsed.initiative, record)) throw unknownTarget(parsed.reference);
  if (parsed.kind === "initiative" || parsed.kind === "slice") {
    context.hosts = await hostAvailability({ env });
    context.readOptions = readOptions ?? runOptionsReader(projectRoot, env);
  }
  if (parsed.kind === "initiative") {
    context.launchRunning = await running;
    const host = launchHostOf(context);
    if (isAcpHost(host) && context.hosts.find((item) => item.host === host)?.available && !(context.coordination.exists && !context.coordination.valid)) {
      context.launchReport = await context.readOptions({ host, purpose: "coordinator" });
    }
  }
  if (parsed.kind === "slice" && !(record?.slices && Object.hasOwn(record.slices, parsed.slice))) throw unknownTarget(parsed.reference);
  if (parsed.kind === "gate") {
    const gate = (coordination.state?.pending ?? []).find((item) => isRecord(item) && item.id === parsed.gate);
    if (!gate) throw unknownTarget(parsed.reference);
    context.gateRecord = gate;
    context.asker = await askerOf(projectRoot, { initiative: parsed.initiative, gate: parsed.gate }, env);
    context.launchedGate = await gateOfLaunch({ projectRoot, initiative: parsed.initiative, gate: parsed.gate, env });
    await withContinuationRecord(projectRoot, context, env);
    if (state === void 0) {
      context.continuation = await continuationOf(projectRoot, context, env, readOptions);
      context.targeting = await targetingOf(projectRoot, context, env);
    }
  }
  return context;
}
async function askerOf(projectRoot, key, env) {
  const [{ readGateAsker, targetOf }, { askerState, readAskerSessions }] = await Promise.all([import("./gate-askers.mjs"), import("../session/asker-sessions.mjs")]);
  const read = await readGateAsker(projectRoot, key);
  const kept = await readAskerSessions(env).catch(() => ({}));
  const target = targetOf(key);
  const own = read.known && Object.hasOwn(kept, target) ? kept[target] : null;
  const state = await askerState(read, own, env).catch(() => ({ state: "unknown", reason: "Prism cannot tell whether this session is open." }));
  return { ...state, known: read.known, harness: read.harness, machine: read.machine, machineId: read.machineId, account: read.account, checkout: read.checkout, cloud: read.cloud, cloudSession: read.cloudSession, cloudAccount: read.cloudAccount, launched: read.launched, kept: own };
}
async function withContinuationRecord(projectRoot, context, env) {
  const key = context.kind === "gate" ? { initiative: context.initiative, gate: context.gate } : { gate: context.gate };
  const [record, machine] = await Promise.all([readContinuation(projectRoot, key), thisMachine(env).catch(() => null)]);
  context.continuationRecord = record;
  context.machine = machine;
}
async function answeredApprovals(projectRoot, id) {
  const config = await readWorkflowConfig(projectRoot);
  if ((config.workspace?.store ?? null) === null) return [];
  const gates = await (readsOf().answeredApprovalGates ?? answeredApprovalGates)(projectRoot).catch((error) => {
    if (error?.code === "store_not_configured") return [];
    throw storeRefused(error) ? storeRefusal(error) : error;
  });
  return gates.filter((gate) => gate.id === id);
}
const settingsOf = (context) => (context.coordination.valid ? context.coordination.state?.settings : null) ?? {};
function setting({ name, label, fields, effect, confirm = null, value, stored = null, after = (values) => values.value, ignores = () => [] }) {
  return {
    id: `initiative.${name}`,
    kinds: ["initiative", "slice"],
    label,
    group: "Initiative settings",
    effect,
    target: (context) => context.initiativeTarget,
    fields: typeof fields === "function" ? fields : () => fields,
    value,
    ...stored ? { stored } : {},
    context: () => null,
    recommended: () => null,
    confirm: () => confirm,
    revision: (context) => context.coordination.revision,
    unavailable: () => null,
    ignores,
    after,
    change: (context, after2) => ({ setting: { name, value: after2 } })
  };
}
const NEXT_AGENT = "Applies to agents started after the change.";
const autonomyOf = (context) => settingsOf(context).autonomy ?? "conservative";
const OWN_RUNS_ON_ACP = "Prism's own runs do not run on ACP agents.";
function hostOptions(context, consequence, { ownRuns = false } = {}) {
  const hosts = context.hosts ?? HOSTS.map(({ host, label }) => ({ host, label, available: false, reason: null }));
  return hosts.map(({ host, label, available, reason }) => {
    const why = ownRuns && isAcpHost(host) ? OWN_RUNS_ON_ACP : available ? null : reason ?? `${label} was not found.`;
    return { value: host, label, consequence: consequence(label), reason: why };
  });
}
const hostLabel = (context, host) => context.hosts?.find((item) => item.host === host)?.label ?? host;
const firstFoundHost = (context) => context.hosts?.find((item) => item.available)?.host ?? null;
const HOST_DEFAULT_CHOICE = Object.freeze({ model: null, effort: null, typed: false });
function fullEntry(stored) {
  const entry = isRecord(stored) ? stored : {};
  const choiceOf = (value) => {
    if (!isRecord(value)) return { ...HOST_DEFAULT_CHOICE };
    if (typeof value.earlier === "string") return { ...HOST_DEFAULT_CHOICE, earlier: value.earlier };
    return { model: value.model ?? null, effort: value.effort ?? null, typed: value.typed === true };
  };
  return { provider: typeof entry.provider === "string" ? entry.provider : null, ...Object.fromEntries(RUN_KINDS.map(({ kind }) => [kind, choiceOf(entry[kind])])) };
}
const modelsOf = (context) => {
  const stored = isRecord(settingsOf(context).models) ? settingsOf(context).models : {};
  const hosts = [.../* @__PURE__ */ new Set([...(context.hosts ?? HOSTS).map(({ host }) => host), ...Object.keys(stored).filter(isAcpHost)])];
  return Object.fromEntries(hosts.map((host) => [host, fullEntry(stored[host])]));
};
function compactModels(value) {
  const compact = {};
  for (const [host, entry] of Object.entries(value)) {
    const kept = {};
    if (entry.provider !== null) kept.provider = entry.provider;
    for (const { kind } of RUN_KINDS) {
      const choice2 = entry[kind];
      if (typeof choice2.earlier === "string") {
        kept[kind] = { earlier: choice2.earlier };
        continue;
      }
      const part = { ...choice2.model === null ? {} : { model: choice2.model }, ...choice2.effort === null ? {} : { effort: choice2.effort }, ...choice2.typed ? { typed: true } : {} };
      if (Object.keys(part).length) kept[kind] = part;
    }
    if (Object.keys(kept).length) compact[host] = kept;
  }
  return compact;
}
function runOptionsReader(projectRoot, env) {
  const reads = /* @__PURE__ */ new Map();
  return (selection) => {
    const key = JSON.stringify(selection);
    if (!reads.has(key)) reads.set(key, readRunOptions({ ...selection, checkout: projectRoot, env }));
    return reads.get(key);
  };
}
const optionOf = (report, id) => report.options.find((item) => item.id === id) ?? null;
const refusedChoice = (report) => ["model", "effort"].map((id) => optionOf(report, id)?.chosen).find((chosen) => chosen?.state === "not-offered" || chosen?.state === "unchecked")?.reason ?? null;
const RUN_CHOICE_HINTS = {
  coordinator: "Only coordinates: it plans the order of work, starts the agents below and asks you at gates. It writes no code.",
  designImplementation: "Writes each slice's design, tests and code.",
  codeReview: "Reviews each finished slice.",
  securityReview: "Reviews slices that touch access, secrets or other trust boundaries.",
  gateSummary: "Turns the design's tests into the short summaries you read at the design gate."
};
const PROVIDER_HINT = "Where the host sends its model requests; only some hosts offer a choice.";
function modelsFields(context) {
  return [
    choice("host", "Host", hostOptions(context, (label) => `Shows and changes the choices kept for ${label}.`), { required: true }),
    field("provider", "run-option", "Provider", { for: "coordinator", option: "provider", hint: PROVIDER_HINT }),
    ...RUN_KINDS.map(({ kind, label, purpose }) => field(kind, "run-choice", label, { for: purpose, hint: RUN_CHOICE_HINTS[kind] }))
  ];
}
async function checkHostChoices(context, { host, provider, choices: choices2, ownRuns = false }, refuse) {
  const label = hostLabel(context, host);
  const missing = hostOptions(context, () => "", { ownRuns }).find((item) => item.value === host)?.reason;
  if (missing) throw refuse("host", missing);
  if (provider !== null) {
    if (!validProvider(provider)) throw refuse("provider", NAME_RULE_MESSAGES.provider);
    const base = await context.readOptions({ host, purpose: "coordinator" });
    if (base.state === "unavailable" || base.state === "sign-in") throw refuse("host", base.reason);
    if (base.state === "failed") throw refuse("provider", base.reason);
    if (!optionOf(base, "provider")?.values.some((item) => item.value === provider)) throw refuse("provider", choiceReasons.provider(label, provider));
  }
  for (const { name, purpose, choice: choice2 } of choices2) {
    if (choice2.earlier !== void 0) throw refuse(name, earlierReason(label, choice2.earlier));
    if (choice2.typed && choice2.model === null) throw refuse(name, "Only a model name can be typed.");
    const breach = nameRuleBreach({ model: choice2.model, effort: choice2.effort });
    if (breach) throw refuse(name, breach.message);
    if (choice2.effort === null && (choice2.model === null || choice2.typed)) continue;
    const report = await context.readOptions({ host, purpose, provider, model: choice2.model, effort: choice2.effort, typed: choice2.typed });
    if (report.state === "unavailable" || report.state === "sign-in") throw refuse("host", report.reason);
    if (report.state === "failed") throw refuse(name, report.reason);
    const refused = refusedChoice(report);
    if (refused) throw refuse(name, refused);
  }
}
const refuseChoice = (name, message) => invalid(name, "A value that the host reports, the host default, or a model name typed as such.", message);
async function checkedModels(values, context) {
  const { host, provider } = values;
  const choices2 = RUN_KINDS.map(({ kind, purpose }) => ({ name: kind, purpose, choice: values[kind] ?? HOST_DEFAULT_CHOICE }));
  await checkHostChoices(context, { host, provider, choices: choices2 }, refuseChoice);
  const after = modelsOf(context);
  after[host] = { provider, ...Object.fromEntries(RUN_KINDS.map(({ kind }) => [kind, values[kind] ?? { ...HOST_DEFAULT_CHOICE }])) };
  return after;
}
const SETTING_DEFINITIONS = [
  setting({
    name: "host",
    label: "Host",
    fields: (context) => [choice("value", "Host", hostOptions(context, (label) => `${label} runs the launched session and its agents.`), { required: true })],
    effect: "Launches started after the change run on this host; a running or resumed session keeps the host it started on.",
    // With no host stored, the first host this computer finds shows, and choosing it still stores it as the person's.
    value: (context) => settingsOf(context).host ?? firstFoundHost(context),
    stored: (context) => settingsOf(context).host ?? null,
    after: (values, context) => {
      const options = hostOptions(context, () => "");
      const chosen = options.find((item) => item.value === values.value);
      if (chosen?.reason) throw invalid("value", options.map((item) => item.value), chosen.reason);
      return values.value;
    }
  }),
  setting({
    name: "autonomy",
    label: "Autonomy",
    fields: [choice("value", "Autonomy", [
      option("conservative", "Conservative", "You approve every design and answer every decision."),
      option("broad", "Broad", "Designs that change no requirement, add no decision record and raise no open question are accepted without you; you answer the rest."),
      option("full", "Full", "Agents accept every design and settle internal decisions without you; they never turn on Push.")
    ], { required: true })],
    effect: "Decides which later gates wait for you; a gate already open keeps waiting for you.",
    confirm: { field: "value", values: ["full"], message: "Agents will accept every design and resolve internal decisions without you." },
    value: autonomyOf
  }),
  setting({
    name: "commit",
    label: "Commit",
    fields: [toggle("value", "Commit", "Agents leave their changes uncommitted.", "Agents commit their changes to Git history.")],
    effect: NEXT_AGENT,
    confirm: { field: "value", values: ["on"], message: "Agents will commit their changes to Git history." },
    value: (context) => settingsOf(context).commit ?? (autonomyOf(context) === "full" ? "on" : "off")
  }),
  setting({
    name: "push",
    label: "Push",
    fields: [toggle("value", "Push", "Finished slices stay on this machine.", "Agents push finished slices beyond this machine.")],
    effect: NEXT_AGENT,
    confirm: { field: "value", values: ["on"], message: "Agents will push finished slices beyond this machine." },
    value: (context) => settingsOf(context).push ?? "off"
  }),
  setting({
    name: "continuation",
    label: "Continuation",
    fields: [choice("value", "Continuation", [
      option("auto", "Automatic", "The next slice starts as soon as one finishes."),
      option("stepwise", "Stepwise", "The run stops after each slice until you continue it.")
    ], { required: true })],
    effect: "Whether the next slice starts by itself; applies when the slice in progress finishes.",
    value: (context) => settingsOf(context).continuation ?? "auto"
  }),
  setting({
    name: "review",
    label: "Review",
    fields: [choice("value", "Review", [
      option("marked", "Marked slices", "Only slices you mark for review at the design gate."),
      option("recommended", "Recommended slices", "Slices you mark, plus those the design recommends reviewing."),
      option("all", "All slices", "Every slice gets a code review.")
    ], { required: true })],
    effect: "Which slices get a code review before they count as done; a slice whose design is already accepted keeps its review.",
    value: (context) => settingsOf(context).review ?? "marked"
  }),
  {
    ...setting({
      name: "models",
      label: "Models",
      fields: modelsFields,
      effect: "The coordinator's model and effort apply to launches started after the change, and each agent's to agents started after it; a running session or agent keeps its own.",
      value: modelsOf,
      after: checkedModels
    }),
    change: (context, after) => ({ setting: { name: "models", value: compactModels(after) } })
  }
];
const SETTING_ACTIONS = SETTING_DEFINITIONS.filter((definition) => INITIATIVE_SETTINGS.includes(definition.id.slice("initiative.".length)));
function gateFields(gate) {
  const note = (extra) => text("note", "Note", NOTE_LIMIT, { multiline: true, ...extra });
  if (gate.kind === "visual-review" || gate.kind === "correctness" || gate.kind === "approval") {
    return [choice("choice", "Answer", [
      option("approve", "Approve", "The agent goes on with the work as it stands."),
      option("request-changes", "Request changes", "The agent revises the work from your note before it goes on.")
    ], { required: true }), note({ requiredWhen: { field: "choice", values: ["request-changes"] } })];
  }
  if (gate.kind === "decision" && Array.isArray(gate.options) && gate.options.length) {
    return [choice("choice", "Answer", gate.options.map((item) => option(item.id, item.label, typeof item.consequence === "string" ? item.consequence : null))), note({ requiredWhen: { field: "choice", values: [null] } })];
  }
  if (gate.kind === "decision") return [note({ required: true })];
  return [choice("choice", "Answer", [option("done", "Done")], { required: true }), note()];
}
function gateRecommendation(gate) {
  const recommended = gate.recommended;
  if (!isRecord(recommended) || typeof recommended.reason !== "string") return null;
  return { value: typeof recommended.option === "string" ? recommended.option : null, reason: recommended.reason };
}
const GATE_ANSWER = {
  id: "gate.answer",
  kinds: ["gate"],
  label: "Answer",
  group: "Question",
  effect: "Records your answer, and the agent waiting on the question resumes with it.",
  target: (context) => context.reference,
  fields: (context) => [...gateFields(context.gateRecord), ...goesToFields(context)],
  value: () => null,
  context: (context) => typeof context.gateRecord.context === "string" && context.gateRecord.context ? context.gateRecord.context : null,
  recommended: (context) => gateRecommendation(context.gateRecord),
  confirm: () => null,
  revision: (context) => context.coordination.revision,
  unavailable: (context) => context.gateRecord.answer ? "The question already has an answer." : null,
  after: (values) => ({ choice: values.choice ?? null, note: values.note ?? null }),
  change: (context, after) => ({ answer: { id: context.gate, choice: after.choice, note: after.note } })
};
const APPROVAL_CHANGED = "The file changed since this approval was asked, so approving it would approve a version nobody asked about. The agent asks again for the current version.";
const APPROVAL_ANSWER = {
  ...GATE_ANSWER,
  kinds: ["approval"],
  effect: "Records your answer; approving sets the file's status, and the agent that asked resumes with it.",
  fields: (context) => [...gateFields({ kind: "approval" }), ...goesToFields(context)],
  context: (context) => context.ambiguous ? null : GATE_ANSWER.context(context),
  recommended: () => null,
  // An id that several pending gates hold names no version to answer against.
  revision: (context) => context.ambiguous ? null : context.gateRecord.current,
  unavailable: (context) => context.ambiguous ?? (context.gateRecord.answer ? "The question already has an answer." : context.gateRecord.changed ? APPROVAL_CHANGED : null),
  unavailableCode: (context) => context.ambiguous ? "approval_ambiguous" : context.gateRecord.answer ? "action_unavailable" : "artifact_changed",
  change: void 0
};
function withdrawUnavailable(context) {
  if (context.gateRecord.answer) return "The question already has an answer.";
  if (context.asker?.state === "waiting") return "A session waits on this question, so it reads your answer.";
  if (context.asker?.state === "open") return "The session that asked is open, so withdraw the question only after that session ends.";
  return null;
}
const GATE_WITHDRAW = {
  id: "gate.withdraw",
  kinds: ["gate"],
  label: "Withdraw",
  group: "Question",
  effect: "Closes the question without an answer and removes it from Attention; no session starts.",
  target: (context) => context.reference,
  fields: () => [],
  value: () => null,
  context: () => null,
  recommended: () => null,
  confirm: () => null,
  revision: (context) => context.coordination.revision,
  unavailable: withdrawUnavailable,
  after: () => "withdrawn",
  change: (context) => ({ withdraw: { id: context.gate, reason: WITHDRAWN_REASON } })
};
const APPROVAL_WITHDRAW = {
  ...GATE_WITHDRAW,
  kinds: ["approval"],
  // An id that several pending gates hold names no one gate to withdraw.
  revision: (context) => context.ambiguous ? null : context.gateRecord.current,
  unavailable: (context) => context.ambiguous ?? withdrawUnavailable(context),
  unavailableCode: (context) => context.ambiguous ? "approval_ambiguous" : "action_unavailable",
  change: void 0
};
function commentLine(value) {
  const line = /^[0-9]+$/.test(value ?? "") ? Number(value) : NaN;
  if (!Number.isSafeInteger(line) || line < 1) throw invalid("line", "Decimal digits naming a whole number of at least 1.", "Line must be a whole number of at least 1.");
  return line;
}
const ARTIFACT_COMMENT = {
  id: "artifact.comment",
  kinds: ["artifact"],
  label: "Comment",
  group: "Review",
  effect: "Adds your comment on that line for everyone whose checkout sees this file; the file itself does not change.",
  target: (context) => context.reference,
  fields: () => [text("line", "Line", LINE_LIMIT, { required: true }), text("text", "Comment", NOTE_LIMIT, { required: true, multiline: true })],
  value: () => null,
  context: () => null,
  recommended: () => null,
  confirm: () => null,
  revision: (context) => context.artifact.version,
  unavailable: () => null,
  after: (values, context) => ({ version: context.artifact.version, line: commentLine(values.line), text: values.text })
};
const INDEX_REBUILD = {
  id: "index.rebuild",
  kinds: ["index"],
  label: "Rebuild index",
  group: "Index",
  effect: "Starts a new build of this component's index now; searches use the current index until it finishes.",
  target: (context) => context.reference,
  fields: () => [],
  value: () => null,
  context: () => null,
  recommended: () => null,
  confirm: () => null,
  revision: () => null,
  unavailable: (context) => context.indexState === "preparing" ? "An index build is already running." : null,
  after: () => "started"
};
const LAUNCH_GROUP = "Launched session";
const launchBase = {
  group: LAUNCH_GROUP,
  fields: () => [],
  value: () => null,
  context: () => null,
  recommended: () => null,
  confirm: () => null,
  revision: () => null
};
const hostList = (labels) => labels.length > 2 ? `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}` : labels.join(" and ");
const noHost = (hosts) => `No host that Prism supports was found on this computer. Prism supports ${hostList(hosts.map(({ label }) => label))}.`;
const launchHostOf = (context) => settingsOf(context).host ?? firstFoundHost(context);
const UNREADABLE_STATE = "This initiative's saved settings cannot be read, so Prism cannot tell which host, models, and efforts to launch with.";
const notOffered = (label, reason) => fail("choice_not_offered", `${label}: ${reason}`);
async function checkedLaunchChoices(context, host) {
  const label = hostLabel(context, host);
  const entry = modelsOf(context)[host];
  const { provider } = entry;
  const report = async (fieldLabel, selection) => {
    const read = await context.readOptions({ host, ...selection });
    if (read.state === "unavailable" || read.state === "sign-in") throw fail("host_unavailable", read.reason);
    if (read.state === "failed") throw notOffered(fieldLabel, read.reason);
    return read;
  };
  if (provider !== null) {
    const base = await report("Provider", { purpose: "coordinator" });
    if (!optionOf(base, "provider")?.values.some((item) => item.value === provider)) throw notOffered("Provider", choiceReasons.provider(label, provider));
  }
  for (const { kind, label: kindLabel, purpose } of RUN_KINDS) {
    const choice2 = entry[kind];
    if (choice2.earlier !== void 0) throw notOffered(kindLabel, earlierReason(label, choice2.earlier));
    if (choice2.effort === null && (choice2.model === null || choice2.typed)) continue;
    const read = await report(kindLabel, { purpose, provider, model: choice2.model, effort: choice2.effort, typed: choice2.typed });
    const refused = refusedChoice(read);
    if (refused) throw notOffered(kindLabel, refused);
  }
  const { model, effort, typed } = entry.coordinator;
  return { provider, model, effort, typed };
}
const LAUNCH_RUN = {
  ...launchBase,
  id: "launch.run",
  kinds: ["initiative"],
  label: "Launch",
  effect: "Starts a headless session of this initiative's host on this computer with its settings; you confirm it outside the browser unless you confirmed in the last 30 minutes.",
  target: (context) => context.initiativeTarget,
  unavailable: (context) => {
    if (!context.hosts.some((item) => item.available)) return noHost(context.hosts);
    if (context.coordination.exists && !context.coordination.valid) return UNREADABLE_STATE;
    const host = launchHostOf(context);
    const availability = context.hosts.find((item) => item.host === host);
    if (!availability?.available) return availability?.reason ?? `${hostLabel(context, host)} was not found.`;
    if (isAcpHost(host) && ["failed", "sign-in"].includes(context.launchReport?.state)) return context.launchReport.reason;
    return context.launchRunning ? launchRunningMessage(context.initiative) : null;
  },
  after: () => null,
  async launch({ projectRoot, context, env }) {
    const host = launchHostOf(context);
    const coordinator = await checkedLaunchChoices(context, host);
    const checkout = await realpath(projectRoot);
    await confirmLaunch({ initiative: context.initiative, host, checkout, env });
    const { launch } = await startLaunch({ projectRoot: checkout, initiative: context.initiative, host, coordinator, env });
    const { provider, model, effort } = coordinator;
    return { launch, after: { launch: launch.id, host, coordinator: { provider, model, effort } }, initiative: context.initiative, started: launch.id };
  }
};
const NO_INITIATIVE = "The question names no initiative, so a new session has nothing to resume from.";
const NOT_LISTED = "The roadmap does not list this initiative, so a new session has nothing to resume from.";
const SUPERSEDED = "The initiative was superseded, so it is history.";
const LAUNCHED_ASKER = "Prism launched the session that asked, so answering resumes it from its launched session.";
const NO_ASKER_ACCOUNT = "Prism does not know which Claude account started the cloud session that asked, so no computer wakes it.";
const NO_LOCAL_ACCOUNT = "Prism cannot tell which Claude account this computer is signed in to, so it does not wake the cloud session that asked.";
const OTHER_ACCOUNT = "Another Claude account started the cloud session that asked, so this computer does not wake it.";
const CONTINUE_EFFECT = "Continues the work with the answer on this computer: Prism wakes the cloud session that asked, resumes the session that asked, or starts a new orchestration session, whichever applies first.";
async function continuationOf(projectRoot, context, env, readOptions) {
  const named = context.kind === "gate" ? context.initiative : typeof context.gateRecord.initiative === "string" ? context.gateRecord.initiative : null;
  const hosts = await hostAvailability({ env });
  const remote = env.CLAUDE_CODE_REMOTE === "true" || Boolean(env.CLAUDE_CODE_REMOTE_SESSION_ID);
  const sessionId = context.asker?.kept?.sessionId;
  const askerRunning = typeof sessionId === "string" && sessionId ? await hostSessionRunning(env, sessionId).catch(() => false) : false;
  const account = context.asker?.cloud ? await signedInClaudeAccount(env) : null;
  if (named === null) return { initiative: null, inRoadmap: false, listed: false, superseded: false, shipped: null, launch: null, hosts, running: false, remote, askerRunning, account };
  const [{ entry }, shipped, running] = await Promise.all([
    roadmapEntry(projectRoot, named).catch(() => ({ entry: void 0 })),
    context.kind === "gate" ? context.shipped : shippedDecision(projectRoot, named).catch(() => null),
    initiativeRunning({ projectRoot, initiative: named, env }).catch(() => false)
  ]);
  const superseded = entry?.decision?.kind === "superseded";
  let launch = null;
  if (entry && !superseded && !shipped) {
    const initiative = parseTarget(`initiative:${named}`);
    const target = initiative ? await readTarget(projectRoot, initiative, null, void 0, env, null, readOptions ?? runOptionsReader(projectRoot, env)).catch(() => null) : null;
    launch = target ? { context: target, reason: LAUNCH_RUN.unavailable(target) } : null;
  }
  return { initiative: named, inRoadmap: Boolean(entry), listed: Boolean(entry) && launch !== null, superseded, shipped, launch, hosts, running, remote, askerRunning, account };
}
function initiativeReason(c) {
  if (c.initiative === null) return NO_INITIATIVE;
  if (c.superseded) return SUPERSEDED;
  if (c.shipped) return shippedActionReason(c.shipped);
  return c.inRoadmap ? null : NOT_LISTED;
}
async function targetingOf(projectRoot, context, env) {
  const c = context.continuation;
  if (!c || !context.asker || !continuesHere(context) || !context.machine) return null;
  const account = await thisClaudeAccount(env);
  const asker = context.asker;
  const owner = gateOwner(asker, { machineId: context.machine.id, account });
  if (owner === "teammate") return { owner, options: null, preset: null };
  const computers = await readComputers(projectRoot);
  const persons = personsComputers(computers, { machineId: context.machine.id, account });
  const launchContext = c.launch?.context ?? null;
  const newSessionHost = launchContext ? hostLabel(launchContext, launchHostOf(launchContext)) : c.hosts.find((item) => item.available)?.label ?? "a session host";
  const options = answerTargets(
    { known: asker.known, cloud: asker.cloud, cloudAccount: asker.cloudAccount, harness: asker.harness, checkout: asker.checkout, machine: asker.machine, machineId: asker.machineId, account: asker.account, kept: Boolean(asker.kept) },
    { machine: context.machine, account, remote: c.remote, wakeReason: wakeReason(context, c), resumeReason: asker.known && !asker.cloud ? resumeReason(context, c) : null, newSessionReason: newSessionReason(c), initiativeReason: initiativeReason(c), newSessionHost },
    computers,
    persons
  );
  return { owner, options, preset: presetTarget(options) };
}
function goesToFields(context) {
  const targeting = context.targeting;
  if (!targeting?.options) return [];
  return [choice("goesTo", "Goes to", targeting.options, { required: false, preset: targeting.preset })];
}
function answerGoal(context, value) {
  const targeting = context.targeting;
  if (!targeting) return null;
  if (targeting.owner === "teammate") return { mode: "teammate" };
  const chosen = value ?? targeting.preset;
  const option2 = chosen === null ? null : targeting.options.find((item) => item.value === chosen) ?? null;
  if (option2 && option2.reason !== null) throw notOffered("Goes to", option2.reason);
  if (!option2) {
    const fallback = targeting.options.find((item) => context.asker?.cloud ? item.kind === "wake" : item.kind === "new-session" && item.machine?.thisMachine);
    return { mode: "none", reason: fallback?.reason ?? nothingReason(context) };
  }
  return { mode: "target", option: option2 };
}
function claimedGoal(context, targeting, value, here) {
  const listed = targeting?.options ? answerGoal({ ...context, targeting }, value) : null;
  if (!continuesHere(context)) return listed;
  const asker = context.asker ?? { known: false, machineId: null, account: null };
  if (gateOwner({ known: Boolean(asker.known), machineId: asker.machineId ?? null, account: asker.account ?? null }, here) === "teammate") return { mode: "teammate" };
  return listed ?? { mode: "deferred" };
}
const hereOf = async (context, env) => ({ machineId: context.machine?.id ?? null, account: await thisClaudeAccount(env).catch(() => null) });
const goalRunsHere = (goal) => goal === null || goal.mode === "deferred" || goal.mode === "target" && Boolean(goal.option.machine?.thisMachine);
function settledGoal(context, goal) {
  if (goal?.mode !== "deferred") return goal;
  if (context.targeting) return answerGoal(context, null);
  return { mode: "none", reason: context.continuation ? nothingReason(context) : "Prism cannot read how this question continues." };
}
const goalTarget = (goal) => goal?.mode === "target" && goal.option.machine ? { kind: goal.option.kind, machine: { id: goal.option.machine.id, host: goal.option.machine.host } } : null;
function newSessionReason(c) {
  if (c.initiative === null) return NO_INITIATIVE;
  if (c.superseded) return SUPERSEDED;
  if (c.shipped) return shippedActionReason(c.shipped);
  if (!c.listed) return NOT_LISTED;
  return c.launch.reason;
}
function resumeReason(context, c) {
  const asker = context.asker;
  if (asker.cloud) return "This is a cloud session; wake it instead.";
  if (!asker.kept) return asker.known ? `The session ran on ${asker.machine ?? "another machine"}; resume it there.` : "Prism kept no session id for it.";
  const host = asker.kept.host;
  if (host !== "claude-code" && host !== "codex") return `${asker.harness ?? "This harness"} does not let Prism resume a session by its id.`;
  if (!asker.kept.sessionId) return "Prism kept no session id for it.";
  if (asker.launched) return LAUNCHED_ASKER;
  if (asker.state === "unknown") return `Prism cannot tell whether the session is open: ${asker.reason}`;
  if (asker.state === "waiting") return "A session waits on this question, so it reads your answer.";
  if (asker.state === "open") return "The session is open, so a resume would run beside it.";
  if (c.askerRunning) return "The session is open, so a resume would run beside it.";
  if (c.running) return `A launched session of ${c.initiative} is running on this machine.`;
  const found = c.hosts.find((item) => item.host === host);
  if (!found?.available) return found?.reason ?? `${hostLabel(c, host)} was not found.`;
  return null;
}
function wakeReason(context, c) {
  if (!context.asker.cloud) return "The session that asked is not a cloud session.";
  if (c.remote) return "A wake must be sent from your own computer, not from a cloud session.";
  const claude = c.hosts.find((item) => item.host === "claude-code");
  if (!claude?.available) return claude?.reason ?? "Claude Code was not found: no claude executable on PATH.";
  if (!context.asker.cloudAccount) return NO_ASKER_ACCOUNT;
  if (!c.account) return NO_LOCAL_ACCOUNT;
  if (c.account !== context.asker.cloudAccount) return OTHER_ACCOUNT;
  return null;
}
const continuesHere = (context) => !["waiting", "open"].includes(context.asker?.state) && !context.asker?.launched && !context.launchedGate;
const gateKey = (context) => context.kind === "gate" ? { initiative: context.initiative, gate: context.gate } : { gate: context.gate };
const nothingReason = (context) => context.asker?.cloud ? wakeReason(context, context.continuation) : newSessionReason(context.continuation);
function chooseWay(context) {
  const c = context.continuation;
  const own = context.targeting?.owner === "own";
  if (own && wakeReason(context, c) === null) return { way: "wake" };
  if (own && resumeReason(context, c) === null) return { way: "resume" };
  if (newSessionReason(c) === null) return { way: "new-session" };
  return { state: "none", reason: nothingReason(context) };
}
function goalWay(context, goal) {
  if (goal.mode === "teammate") return { state: "pending", kind: null, reason: TEAMMATE_NOTE };
  if (goal.mode === "none") return { state: "none", kind: null, reason: goal.reason };
  const { kind, machine } = goal.option;
  if (!machine?.thisMachine) return { state: "pending", kind, reason: waitingReason(machine.host, kind) };
  if (typeof goal.failure === "string") return { state: "failed", kind, reason: goal.failure };
  const c = context.continuation;
  const reason = kind === "wake" ? wakeReason(context, c) : kind === "resume" ? resumeReason(context, c) : newSessionReason(c);
  return reason === null ? { way: kind } : { state: "failed", kind, reason };
}
const recordState = (context) => effectiveState(context.continuationRecord ?? null);
function continueUnavailable(context) {
  const c = context.continuation;
  if (c?.shipped && context.kind === "approval") return shippedActionReason(c.shipped);
  if (context.ambiguous) return context.ambiguous;
  if (!context.gateRecord.answer) return "Answer the question first.";
  if (context.asker?.state === "waiting") return "A session waits on this question, so it reads your answer.";
  if (context.asker?.state === "open") return "The session that asked is open, so it reads your answer when it gets a message.";
  if (context.asker?.launched || context.launchedGate) return LAUNCHED_ASKER;
  if (context.targeting?.owner === "teammate") return TEAMMATE_CONTINUE;
  const record = context.continuationRecord ?? null;
  const state = recordState(context);
  if (state === "delivered" || state === "started") return `The work already continued on ${record.machine.host}.`;
  if (state === "claimed" && record.machine.id !== context.machine?.id) return `${record.machine.host} is continuing the work.`;
  if (context.targeting?.options) {
    const goal = answerGoal(context, null);
    return goal?.mode === "none" ? `Nothing continues the work from this computer: ${goal.reason}` : null;
  }
  if (!c || chooseWay(context).way === void 0) return `Nothing continues the work from this computer: ${c ? nothingReason(context) : "Prism cannot read how this question continues."}`;
  return null;
}
function continuePreset(context) {
  const targeting = context.targeting;
  if (!targeting?.options) return null;
  const target = context.continuationRecord?.target ?? null;
  const value = target ? `${target.kind}@${target.machine.id}` : null;
  return targeting.options.some((option2) => option2.value === value && option2.reason === null) ? value : targeting.preset;
}
function continueFields(context) {
  const targeting = context.targeting;
  if (!targeting?.options || continueUnavailable(context) !== null) return [];
  return [choice("goesTo", "Goes to", targeting.options, { required: false, preset: continuePreset(context) })];
}
function continueGoal(context, value) {
  if (!context.targeting?.options) return null;
  return answerGoal(context, value ?? continuePreset(context));
}
function continueLabel(context) {
  const state = recordState(context);
  if (state === "failed") return "Try again";
  const target = context.continuationRecord?.target ?? null;
  if (state === "pending" && target && target.machine.id !== context.machine?.id) return "Send";
  return "Continue";
}
const LOCAL_SYNC = /* @__PURE__ */ new Set(["no_upstream", "not_a_repository"]);
const CONTINUATION_CHANGED = "The answer's continuation changed since the page read it; read it again.";
const CLAIM_UNREACHABLE = "The record store's remote could not be reached, so this computer did not continue the work; try again once it is reachable.";
async function confirmContinuationClaim(projectRoot, key, claim) {
  const { storeSyncBase } = await import("./store-artifacts.mjs");
  const store = await storeSyncBase(projectRoot).catch(() => null);
  if (!store?.sync) return "won";
  const { syncRecordStoreNow } = await import("./record-store-sync.mjs");
  const status = await syncRecordStoreNow(store.base).catch(() => ({ state: "git_failed" }));
  if (LOCAL_SYNC.has(status?.state)) return "won";
  if (status?.state !== "ok" && status?.state !== "conflicts") {
    await restoreContinuation(projectRoot, key, claim.record, claim.previous).catch(() => {
    });
    return "unreachable";
  }
  return (await readContinuation(projectRoot, key))?.nonce === claim.record.nonce ? "won" : "lost";
}
async function remoteLastReached(projectRoot) {
  const { storeSyncBase } = await import("./store-artifacts.mjs");
  const store = await storeSyncBase(projectRoot).catch(() => null);
  if (!store?.sync) return true;
  const { readSyncStatus } = await import("./record-store-sync.mjs");
  const status = await readSyncStatus(store.base);
  return !status || LOCAL_SYNC.has(status.state) || status.state === "ok" || status.state === "conflicts";
}
function answerEntryOf(context) {
  if (context.continuationRecord?.answer) return context.continuationRecord.answer;
  if (context.kind === "gate") {
    const entries = (context.coordination?.state?.history ?? []).filter((item) => item?.action === "gate.answer" && item.target === context.reference);
    if (entries.length) return entries.at(-1).id;
  }
  const answer = context.gateRecord.answer;
  return isRecord(answer) && (typeof answer.entry === "string" ? answer.entry : isRecord(answer.entry) && typeof answer.entry.id === "string" ? answer.entry.id : null) || context.gate;
}
const GATE_CONTINUE = {
  ...launchBase,
  id: "gate.continue",
  kinds: ["gate", "approval"],
  label: continueLabel,
  group: "Question",
  effect: CONTINUE_EFFECT,
  target: (context) => context.reference,
  fields: continueFields,
  revision: (context) => context.kind === "approval" ? context.ambiguous ? null : context.gateRecord.current : context.coordination.revision,
  unavailable: continueUnavailable,
  unavailableCode: (context) => context.ambiguous ? "approval_ambiguous" : "action_unavailable",
  after: () => null,
  async launch({ projectRoot, context, env, input }) {
    const key = gateKey(context);
    const earlier = context.continuationRecord ?? null;
    const goal = continueGoal(context, input?.goesTo ?? null);
    const claim = await claimContinuation(projectRoot, key, answerEntryOf(context), env, { ...earlier ? { answeredBy: earlier.answeredBy } : {}, target: goal ? goalTarget(goal) : earlier?.target ?? null, expected: earlier });
    if (!claim) {
      const now = await readContinuation(projectRoot, key);
      const reason = liveClaim(now) && now.machine.id !== context.machine?.id ? `${now.machine.host} is continuing the work.` : CONTINUATION_CHANGED;
      throw fail("action_unavailable", reason, { reason });
    }
    if (goalRunsHere(goal)) {
      const confirmed = await confirmContinuationClaim(projectRoot, key, claim);
      if (confirmed === "unreachable") throw fail("action_unavailable", CLAIM_UNREACHABLE, { reason: CLAIM_UNREACHABLE });
      if (confirmed === "lost") {
        const winner = await readContinuation(projectRoot, key);
        const reason = `${winner?.machine.host ?? "Another computer"} is continuing the work.`;
        throw fail("action_unavailable", reason, { reason });
      }
    }
    const record = claim.record;
    const done = await continueClaimed({ projectRoot, context, env, claimed: record, goal });
    const initiative = context.continuation.initiative;
    return {
      launch: done.launch,
      after: { continuation: done.continuation.kind, state: done.continuation.state, launch: done.continuation.launch },
      initiative,
      started: done.continuation.state === "started" ? done.continuation.launch : null,
      continuation: done.continuation,
      ...done.wake ? { wake: done.wake } : {},
      ...initiative === null ? { record: false } : {}
    };
  }
};
async function continueClaimed({ projectRoot, context, env, claimed, goal, record = null }) {
  const chosen = goal && !goalRunsHere(goal) ? goalWay(context, goal) : !context.continuation ? { state: "none", kind: null, reason: "Prism cannot read how this question continues." } : goal ? goalWay(context, goal) : chooseWay(context);
  let outcome;
  if (chosen.way === "wake") outcome = await wakeAsker({ projectRoot, context, env });
  else if (chosen.way === "resume") outcome = await resumeAsker({ context, env });
  else if (chosen.way === "new-session") outcome = await startAnsweredSession({ projectRoot, context, env });
  else outcome = { kind: chosen.kind ?? null, state: chosen.state, reason: chosen.reason, launch: null };
  const at = outcome.wake?.at ?? (/* @__PURE__ */ new Date()).toISOString();
  const finished = finishContinuation(projectRoot, gateKey(context), claimed, { state: outcome.state, kind: outcome.kind, reason: outcome.reason, at, ...goal ? { target: goalTarget(goal) } : {} }).catch(() => {
  });
  if (record) await Promise.all([finished, record(outcome)]);
  else await finished;
  return {
    continuation: { kind: outcome.kind, state: outcome.state, reason: outcome.reason, at, machine: claimed.machine.host, launch: outcome.launch?.id ?? null },
    launch: outcome.launch ?? null,
    wake: outcome.wake ?? null
  };
}
const failedWay = (kind, error) => ({ kind, state: "failed", reason: String(error?.message ?? error).slice(0, 300) || "The continuation failed.", launch: null });
async function startAnsweredSession({ projectRoot, context, env }) {
  try {
    const target = context.continuation.launch.context;
    const host = launchHostOf(target);
    const coordinator = await checkedLaunchChoices(target, host);
    const checkout = await realpath(projectRoot);
    const { launch } = await startLaunch({ projectRoot: checkout, initiative: target.initiative, host, coordinator, answeredGate: context.gate, env });
    return { kind: "new-session", state: "started", reason: null, launch };
  } catch (error) {
    return failedWay("new-session", error);
  }
}
async function resumeAsker({ context, env }) {
  try {
    const kept = context.asker.kept;
    const initiative = context.continuation.initiative;
    const resume = { gate: context.gate, initiative, artifact: initiative === null ? context.gateRecord.artifact?.path ?? null : null };
    const { launch } = await startAskerResume({ checkout: kept.checkout, host: kept.host, hostSessionId: kept.sessionId, resume, env });
    return { kind: "resume", state: "started", reason: null, launch };
  } catch (error) {
    return failedWay("resume", error);
  }
}
async function wakeAsker({ projectRoot, context, env }) {
  try {
    const initiative = context.continuation.initiative;
    const subject = { gate: context.gate, initiative, artifact: initiative === null ? context.gateRecord.artifact?.path ?? null : null };
    const cloud = context.asker.cloudSession;
    if (!isCloudSessionId(cloud)) throw new Error("The session that asked is not a cloud session.");
    const claude = await resolveHost("claude-code", env);
    if (!claude?.available || !claude.command) throw new Error(claude?.reason ?? "Claude Code was not found: no claude executable on PATH.");
    const checkout = await realpath(projectRoot);
    const wake = await sendWake({ command: claude.command, prefix: claude.prefix, cloud, pointer: wakePointer(subject), checkout, env });
    await keepGateWake(context.reference, wake, env).catch(() => {
    });
    return { kind: "wake", state: wake.delivered ? "delivered" : "failed", reason: wake.reason, launch: null, wake };
  } catch (error) {
    return failedWay("wake", error);
  }
}
const LAUNCH_STOP = {
  ...launchBase,
  id: "launch.stop",
  kinds: ["launch"],
  label: "Stop",
  effect: "Interrupts the host's turn as the host's own Stop button does, and ends the host process if it still runs after the grace period.",
  target: (context) => context.reference,
  // The shipped state never decides a stop.
  ownsShipped: true,
  unavailable: (context) => context.running ? null : "The session is not running.",
  after: () => null,
  async launch({ projectRoot, context, env }) {
    const launch = await stopLaunch({ id: context.launch, env });
    if (context.initiative === null) return { launch, after: "stopped", initiative: null, started: null, record: false };
    const shipped = await shippedDecision(projectRoot, context.initiative).catch(() => null);
    return { launch, after: "stopped", initiative: context.initiative, started: null, record: !shipped };
  }
};
const LAUNCH_RESUME = {
  ...launchBase,
  id: "launch.resume",
  kinds: ["launch"],
  label: "Resume",
  effect: "Starts the host session again headless; you confirm it outside the browser unless you confirmed in the last 30 minutes.",
  target: (context) => context.reference,
  ownsShipped: true,
  unavailable: (context) => {
    if (context.running) return "The session is running.";
    return context.shipped ? shippedActionReason(context.shipped) : context.resumeReason;
  },
  after: () => null,
  async launch({ projectRoot, context, env }) {
    const named = context.view.initiative !== null;
    await confirmLaunch({ initiative: context.view.initiative, host: context.view.host, checkout: context.view.checkout, resume: named ? null : context.askerResume, env });
    const shipped = named ? await shippedDecision(projectRoot, context.initiative).catch(() => null) : null;
    if (shipped) throw fail("action_unavailable", shippedActionReason(shipped), { reason: shippedActionReason(shipped) });
    const launch = await resumeLaunch({ id: context.launch, env, cause: "person" });
    return { launch, after: { launch: launch.id, run: launch.runs }, initiative: context.initiative, started: launch.id, ...named ? {} : { record: false } };
  }
};
const POINT_TEXT_MAX = 500;
const answerablePoints = (context) => questionPoints(context.runRecord).filter((entry) => !entry.closed);
const ENTRY_OPTIONS = [
  option("same", "They mean the same", "The target keeps its words, and the source's text counts as kept."),
  option("target", "They differ: keep the target's", "The target's entry stays as it is."),
  option("source", "They differ: take the source's", "The source's text replaces the target's entry.")
];
const CONFLICT_OPTIONS = [option("target", "Keep the target's definition", "The target's entry stays as it is."), option("source", "Take the source's definition", "The source's version replaces the target's entry.")];
const REMOVE_OPTIONS = [option("remove", "Remove the source", "The source file is removed once its file applies, since its statements now live in the target.")];
function pointField({ point, number }) {
  const label = `Point ${number}`;
  if (point.kind === "entry") return choice(point.id, label, ENTRY_OPTIONS, { point: point.kind });
  if (point.kind === "conflict") return choice(point.id, label, CONFLICT_OPTIONS, { point: point.kind });
  if (point.kind === "remove-source") return choice(point.id, label, REMOVE_OPTIONS, { point: point.kind });
  return text(point.id, label, POINT_TEXT_MAX, { multiline: point.kind === "leftover", point: point.kind, ...point.kind === "unknown" ? { allowsUnknown: point.allowsUnknown === true } : {} });
}
function pointValue({ point, answer }) {
  if (answer) return point.kind === "entry" || point.kind === "conflict" || point.kind === "remove-source" ? answer.choice ?? null : answer.value ?? null;
  if (point.kind === "entry" || point.kind === "conflict") return recommendedChoice(point.kind, point.recommendation);
  if (point.kind === "remove-source") return "remove";
  return typeof point.recommendation === "string" ? point.recommendation : null;
}
function pointAnswer({ point, number }, given) {
  const label = `Point ${number}`;
  if (point.kind === "remove-source") return { choice: given, value: null };
  if (point.kind === "entry" || point.kind === "conflict") return { choice: given, value: null };
  if (typeof given !== "string" || !given.trim()) throw invalid(point.id, `Text of 1 to ${POINT_TEXT_MAX} characters.`, `${label} needs an answer of 1 to ${POINT_TEXT_MAX} characters.`);
  if (given.length > POINT_TEXT_MAX) throw invalid(point.id, `Text of 1 to ${POINT_TEXT_MAX} characters.`, `${label} takes at most ${POINT_TEXT_MAX} characters.`);
  if (point.kind === "unknown") {
    if (/[\r\n]/.test(given)) throw invalid(point.id, "One line of 1 to 500 characters.", `${label} is one line: write the missing value without a line break.`);
    if (given.trim().toLowerCase() === "unknown" && point.allowsUnknown !== true) throw invalid(point.id, "A value other than unknown.", `${label} needs a real value: this file is decided, so unknown cannot stay in it.`);
    return { choice: "value", value: given };
  }
  return { choice: null, value: given };
}
const RUN_NOT_ASKING = (record) => `The format migration run is ${record.status === "waiting-for-host" ? "waiting for a host" : record.status}, so it asks nothing to answer.`;
const answerRefusal = (record) => takesAnswers(record) ? null : RUN_NOT_ASKING(record);
function closedRefusal(definition, context, input) {
  if (!isRecord(input)) return null;
  const entries = questionPoints(context.runRecord);
  if (definition.id === "migration-run.answer") {
    const closed2 = entries.find((entry) => entry.closed && Object.hasOwn(input, entry.point.id));
    return closed2 ? { reason: closedReason(closed2), point: closed2.point.id } : null;
  }
  const migration = (context.runRecord.migrations ?? []).find((item) => item.id === input.migration);
  if (!migration) return null;
  const own = entries.filter((entry) => entry.point.migration === migration.id);
  if (own.some((entry) => entry.open)) return null;
  const closed = own.find((entry) => entry.closed);
  return { reason: closed ? closedReason(closed) : `${migration.source.path} holds no open point: each of its points already has an answer.`, point: closed?.point.id ?? null };
}
const MIGRATION_RUN_ANSWER = {
  id: "migration-run.answer",
  kinds: ["migration-run"],
  label: "Send answer",
  group: "Format migration",
  effect: "Records your answer to this one point. Prism applies its file, with the files linked to it, once their last point is answered, and you can change the answer until then.",
  target: (context) => context.reference,
  fields: (context) => answerablePoints(context).map(pointField),
  value: (context) => Object.fromEntries(answerablePoints(context).map((entry) => [entry.point.id, pointValue(entry)])),
  // Every answer is recorded, also one that takes the recommendation or repeats the recorded answer.
  stored: () => null,
  context: () => null,
  recommended: () => null,
  confirm: () => null,
  revision: (context) => answerRevision(context.runRecord),
  unavailable: (context) => answerRefusal(context.runRecord),
  unavailableCode: () => "run_not_asking",
  after(values, context) {
    const answers = {};
    for (const entry of answerablePoints(context)) {
      const given = values[entry.point.id];
      if (given === null || given === void 0) continue;
      answers[entry.point.id] = pointAnswer(entry, given);
    }
    if (!Object.keys(answers).length) throw invalid(null, "One or more fields named by a point's id.", "Answer at least one point.");
    return answers;
  }
};
const acceptableMigrations = (context) => {
  const open = new Set(questionPoints(context.runRecord).filter((entry) => entry.open).map((entry) => entry.point.migration));
  return (context.runRecord.migrations ?? []).filter((migration) => open.has(migration.id));
};
const MIGRATION_RUN_ACCEPT = {
  id: "migration-run.accept",
  kinds: ["migration-run"],
  label: "Accept Prism's recommendations",
  group: "Format migration",
  effect: "Records Prism's recommendation as your answer to each point of this file that has none yet. Prism applies the file, with the files linked to it, once their last point is answered.",
  target: (context) => context.reference,
  fields: (context) => [choice("migration", "File", acceptableMigrations(context).map((migration) => option(migration.id, migration.source.path)), { required: true })],
  value: () => null,
  stored: () => null,
  context: () => null,
  recommended: () => null,
  confirm: () => null,
  revision: (context) => answerRevision(context.runRecord),
  unavailable: (context) => answerRefusal(context.runRecord),
  unavailableCode: () => "run_not_asking",
  // Each open point of the migration takes Prism's recommendation, and a recommendation that cannot stand as its answer refuses the whole step.
  after(values, context) {
    const answers = {};
    for (const entry of questionPoints(context.runRecord).filter((item) => item.open && item.point.migration === values.migration)) {
      const recommended = pointValue({ point: entry.point, answer: null });
      try {
        answers[entry.point.id] = pointAnswer(entry, recommended);
      } catch (error) {
        throw invalid(entry.point.id, error.accepted, `Prism's recommendation for point ${entry.number} cannot stand as its answer: ${error.message} Answer it on its own.`);
      }
    }
    return answers;
  }
};
const runNotFailed = (context) => !RERUNNABLE.has(context.runRecord.status) ? `The format migration run is ${context.runRecord.status === "waiting-for-host" ? "waiting for a host" : context.runRecord.status}, and only a failed or partly applied run runs again.` : context.followed ? "A later format migration run already follows this one." : null;
const MIGRATION_RUN_RERUN = {
  id: "migration-run.rerun",
  kinds: ["migration-run"],
  label: "Run again",
  group: "Format migration",
  effect: "Starts this format migration again for the files of the run that still break their format, apart from every other task.",
  target: (context) => context.reference,
  fields: () => [],
  value: () => null,
  stored: () => null,
  context: () => null,
  recommended: () => null,
  confirm: () => ({ field: null, values: [], message: "Prism starts a new run of this format migration on this computer for the files that still break their format." }),
  revision: (context) => context.runRecord.endedAt ?? context.runRecord.status,
  unavailable: runNotFailed,
  unavailableCode: () => "run_not_failed",
  after: () => ({ rerun: true })
};
const LAUNCH_PERMISSION = {
  ...launchBase,
  id: "launch.permission",
  kinds: ["launch"],
  label: "Answer the permission request",
  effect: "Allows or refuses one permission request of the session; you confirm an approval outside the browser every time, and it allows only that one request.",
  target: (context) => context.reference,
  // A shipped initiative's session may still ask, and its requests stay answerable.
  ownsShipped: true,
  // Attention offers it on each request, so the session's own list of actions does not.
  listed: false,
  fields: () => [
    text("request", "Request", 40, { required: true }),
    choice("decision", "Decision", [option("approve", "Allow", "The host does this once, after you confirm outside the browser."), option("refuse", "Refuse", "The host is told that you refused.")], { required: true })
  ],
  unavailable: (context) => context.permissions.length ? null : "The session asks for no permission.",
  unavailableCode: () => "unknown_request",
  after: (values) => ({ request: values.request, decision: values.decision }),
  async launch({ projectRoot, context, env, values }) {
    const request = await answerRequest({ env, launch: context.launch, request: values.request, decision: values.decision });
    const shipped = context.initiative === null ? null : await shippedDecision(projectRoot, context.initiative).catch(() => null);
    return { launch: null, after: { decision: values.decision, action: request.action }, initiative: context.initiative, started: null, record: context.initiative !== null && !shipped };
  }
};
const agentBase = {
  ...launchBase,
  group: "Coding agents",
  kinds: ["agent"],
  target: (context) => context.reference,
  after: () => null
};
const ownIntegration = (context) => OWN_INTEGRATION_IDS.has(context.agent) ? OWN_INTEGRATION_REASON : null;
const confirmAgentInstall = (env) => (details) => confirmInstall({ text: installText(details), env });
const AGENT_INSTALL = {
  ...agentBase,
  id: "agents.install",
  label: "Install",
  effect: "Installs the version that the agent registry lists now into Prism's own folder on this computer, after you confirm it outside the browser; no install script runs.",
  unavailable: (context) => {
    if (ownIntegration(context)) return ownIntegration(context);
    if (!context.installed) return null;
    const version = context.installed?.install?.version;
    return `${context.installed?.label ?? context.agent}${version ? ` ${version}` : ""} is installed; update or remove it instead.`;
  },
  async launch({ context, env }) {
    const installed = await installAgent({ id: context.agent, env, confirm: confirmAgentInstall(env) });
    return { launch: null, after: { agent: installed.id, version: installed.version }, initiative: null, started: null, record: false };
  }
};
const AGENT_UPDATE = {
  ...agentBase,
  id: "agents.update",
  label: "Update",
  effect: "Installs the registry's newer version after you confirm it outside the browser and makes it the one new sessions run; the earlier version stays in use until then, and is removed once no session runs on it.",
  unavailable: (context) => ownIntegration(context) ?? (context.present ? null : `${context.agent} is not installed.`),
  async launch({ context, env }) {
    const updated = await updateAgent({ id: context.agent, env, confirm: confirmAgentInstall(env) });
    return { launch: null, after: { agent: updated.id, version: updated.version, from: updated.from }, initiative: null, started: null, record: false };
  }
};
const AGENT_REMOVE = {
  ...agentBase,
  id: "agents.remove",
  label: "Remove",
  effect: "Removes every installed version of the agent from this computer while no launched session runs on it; it is offered as a host no longer.",
  unavailable: (context) => context.present ? null : `${context.agent} is not installed.`,
  async launch({ context, env }) {
    const removed = await removeAgent({ id: context.agent, env });
    return { launch: null, after: { agent: removed.id, removed: true }, initiative: null, started: null, record: false };
  }
};
const AUTOMATIC_ONLY_DEFAULTS = "Any available host chooses its model itself.";
const UNREADABLE_PRISM_RUNS = "The stored choice could not be read, so each run starts on the first host Prism finds with its default model until you apply a host.";
const prismRunsValue = (context) => {
  const { state, choice: choice2 } = context.prismRuns;
  if (state === "unreadable") return { host: null, provider: null, run: { ...HOST_DEFAULT_CHOICE } };
  if (state !== "chosen") return { host: AUTOMATIC, provider: null, run: { ...HOST_DEFAULT_CHOICE } };
  return { host: choice2.host, provider: choice2.provider, run: { model: choice2.model, effort: choice2.effort, typed: choice2.typed } };
};
const MACHINE_PRISM_RUNS = {
  id: "machine.prismRuns",
  kinds: ["machine"],
  label: "Prism's own runs",
  group: "This computer",
  effect: "Prism's own runs on this computer, such as moving records to a new format, start with this host and model; a run already started keeps its own.",
  target: (context) => context.reference,
  fields: (context) => [
    choice("host", "Host", [
      { value: AUTOMATIC, label: AUTOMATIC_LABEL, consequence: "Each run starts with Codex and its GPT-6 Luna model where Codex lists it, and otherwise on the first host Prism finds on this computer with a small model.", reason: null },
      ...hostOptions(context, (label) => `${label} runs Prism's own runs.`, { ownRuns: true })
    ], { required: true, ...context.prismRuns.state === "unreadable" ? { hint: UNREADABLE_PRISM_RUNS } : {} }),
    field("provider", "run-option", "Provider", { for: "coordinator", option: "provider", hint: PROVIDER_HINT, fixedWhen: { field: "host", values: [AUTOMATIC] } }),
    field("run", "run-choice", "Model", { for: "coordinator", heading: "Model of Prism's own runs", hint: "The model and effort of each run, from what the host reports.", fixedWhen: { field: "host", values: [AUTOMATIC] } })
  ],
  value: prismRunsValue,
  // A change is compared with the value only while that value is stored or is the default of no choice, never an unreadable one.
  stored: (context) => context.prismRuns.state === "unreadable" ? null : prismRunsValue(context),
  context: () => null,
  recommended: () => null,
  confirm: () => null,
  revision: (context) => context.prismRuns.revision,
  unavailable: () => null,
  async after(values, context) {
    const { host, provider, run } = values;
    if (host === AUTOMATIC) {
      if (provider !== null) throw refuseChoice("provider", AUTOMATIC_ONLY_DEFAULTS);
      if (run.model !== null || run.effort !== null || run.typed) throw refuseChoice("run", AUTOMATIC_ONLY_DEFAULTS);
      return { host, provider: null, run: { ...HOST_DEFAULT_CHOICE } };
    }
    await checkHostChoices(context, { host, provider, choices: [{ name: "run", purpose: "coordinator", choice: run }], ownRuns: true }, refuseChoice);
    return { host, provider, run: { model: run.model, effort: run.effort, typed: run.typed } };
  }
};
const ACTIONS = [...SETTING_ACTIONS, LAUNCH_RUN, GATE_ANSWER, APPROVAL_ANSWER, GATE_WITHDRAW, APPROVAL_WITHDRAW, GATE_CONTINUE, MIGRATION_RUN_ANSWER, MIGRATION_RUN_ACCEPT, MIGRATION_RUN_RERUN, ARTIFACT_COMMENT, INDEX_REBUILD, LAUNCH_STOP, LAUNCH_RESUME, LAUNCH_PERMISSION, AGENT_INSTALL, AGENT_UPDATE, AGENT_REMOVE, MACHINE_PRISM_RUNS];
const actionEffect = (id) => ACTIONS.find((definition) => definition.id === id)?.effect ?? null;
function view(definition, context) {
  const reason = context.shipped && !definition.ownsShipped ? shippedActionReason(context.shipped) : definition.unavailable(context);
  return {
    id: definition.id,
    label: typeof definition.label === "function" ? definition.label(context) : definition.label,
    group: definition.group,
    target: definition.target(context),
    value: definition.value(context),
    fields: definition.fields(context),
    effect: definition.effect,
    context: definition.context(context),
    recommended: definition.recommended(context),
    available: reason === null,
    reason,
    confirm: definition.confirm(context),
    revision: definition.revision(context)
  };
}
const definitionsFor = (kind) => ACTIONS.filter((definition) => definition.kinds.includes(kind));
function componentIndexingStatus(status, component) {
  if (!Array.isArray(status?.components)) return status;
  return { state: status.components.find((entry) => entry.component === component?.identity)?.state ?? "none" };
}
const prismIndexer = Object.freeze({
  async status(projectRoot, component) {
    const [{ readIndexingStatus }, { nativeSemanticRuntime }] = await Promise.all([import("../repository-intelligence/index-status.mjs"), import("../repository-intelligence/native-semantic-runtime.mjs")]);
    return componentIndexingStatus(await readIndexingStatus(projectRoot, [nativeSemanticRuntime.directory]), component);
  },
  async rebuild(projectRoot, component) {
    const { startIndexRebuild } = await import("../repository-intelligence/background-preparation.mjs");
    void startIndexRebuild(projectRoot, { component: { identity: component.identity, folder: component.folder } });
  }
});
const LOCAL_TARGET_KINDS = /* @__PURE__ */ new Set(["index", "machine", "agent"]);
async function storeFormatRefusal(projectRoot, parsed) {
  if (LOCAL_TARGET_KINDS.has(parsed.kind)) return null;
  const check2 = await storeFormatOf(projectRoot).catch(() => null);
  return check2?.refused ? storeFormatMessage(check2) : null;
}
async function listActions({ projectRoot, target, indexer = prismIndexer, env = process.env, checkouts = null, reads = null }) {
  const parsed = parseTarget(target);
  if (!parsed) throw unknownTarget(target);
  const context = await listingReads.run(reads ?? {}, () => readTarget(projectRoot, parsed, indexer, void 0, env, checkouts));
  const refusal = await storeFormatRefusal(projectRoot, parsed);
  const actions = definitionsFor(parsed.kind).filter((definition) => definition.listed !== false).map((definition) => view(definition, context));
  return { target, actions: refusal === null ? actions : actions.map((item) => ({ ...item, available: false, reason: refusal })) };
}
const optionValues = (item) => item.options.map((entry) => entry.value);
const invalid = (name, accepted, message) => fail("invalid_input", message, { field: name, accepted });
function readInput(fields, input, ignores = () => []) {
  if (!isRecord(input)) throw invalid(null, `The input maps field names to values: ${fields.map((item) => item.name).join(", ") || "none"}.`, "The input must be an object of field values.");
  const names = new Set(fields.map((item) => item.name));
  for (const name of Object.keys(input)) {
    if (!names.has(name)) throw invalid(name, fields.length ? `The action has no field ${name}; its fields are ${fields.map((item) => item.name).join(", ")}.` : `The action has no field ${name}; it takes no fields.`, `The action has no field ${name}.`);
  }
  const values = {};
  const ordered = [...fields.filter((item) => item.kind !== "text"), ...fields.filter((item) => item.kind === "text")];
  let ignored = null;
  for (const item of ordered) {
    const raw = input[item.name];
    if (item.kind === "run-option" || item.kind === "run-choice") {
      values[item.name] = item.kind === "run-option" ? runOptionInput(item, raw) : runChoiceInput(item, raw);
    } else if (item.kind === "choices") {
      const accepted = optionValues(item);
      if (raw !== void 0 && raw !== null && (!Array.isArray(raw) || raw.some((value) => typeof value !== "string" || !accepted.includes(value)) || new Set(raw).size !== raw.length)) {
        throw invalid(item.name, accepted, `${item.label} must be a list of distinct values among ${accepted.join(", ") || "none"}.`);
      }
      values[item.name] = Array.isArray(raw) && raw.length ? accepted.filter((value) => raw.includes(value)) : null;
    } else if (item.kind === "text") {
      ignored ??= new Set(ignores(values));
      if (ignored.has(item.name)) {
        values[item.name] = null;
        continue;
      }
      const accepted = `Text of at most ${item.maxLength} characters.`;
      if (raw !== void 0 && raw !== null && typeof raw !== "string") throw invalid(item.name, accepted, `${item.label} must be text.`);
      if (typeof raw === "string" && raw.length > item.maxLength) throw invalid(item.name, accepted, `${item.label} takes at most ${item.maxLength} characters.`);
      values[item.name] = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    } else {
      if (raw === void 0 || raw === null || raw === "") {
        values[item.name] = null;
      } else if (typeof raw !== "string" || !optionValues(item).includes(raw)) {
        throw invalid(item.name, optionValues(item), `${item.label} must be one of ${optionValues(item).join(", ")}.`);
      } else {
        values[item.name] = raw;
      }
    }
  }
  for (const item of fields) {
    const when = item.requiredWhen;
    const required = item.required || when !== null && when.values.includes(values[when.field] ?? null);
    if (required && values[item.name] === null) {
      throw invalid(item.name, item.kind === "text" ? `Fill in ${item.label}.` : optionValues(item), `Fill in ${item.label}.`);
    }
  }
  return values;
}
function runOptionInput(item, raw) {
  if (raw === void 0 || raw === null || raw === "") return null;
  if (typeof raw !== "string") throw invalid(item.name, "A name, or null for the host default.", `${item.label} must be a name or the host default.`);
  return raw;
}
function runChoiceInput(item, raw) {
  const accepted = "{ model, effort, typed } with model and effort a name or null and typed true or false, or null for the host default.";
  if (raw === void 0 || raw === null) return { model: null, effort: null, typed: false };
  const malformed = () => invalid(item.name, accepted, `${item.label} must be a model, an effort, and whether the model was typed.`);
  const parts = item.for === "agents" ? ["model", "effort", "typed", "earlier"] : ["model", "effort", "typed"];
  if (!isRecord(raw) || Object.keys(raw).some((key) => !parts.includes(key))) throw malformed();
  if (raw.earlier !== void 0 && !validEarlierName(raw.earlier)) throw malformed();
  const part = (value) => {
    if (value === void 0 || value === null || value === "") return null;
    if (typeof value !== "string") throw malformed();
    return value;
  };
  if (raw.typed !== void 0 && typeof raw.typed !== "boolean") throw malformed();
  return { model: part(raw.model), effort: part(raw.effort), typed: raw.typed === true, ...raw.earlier === void 0 ? {} : { earlier: raw.earlier } };
}
function sameValue(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameValue(item, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
  }
  return left === right;
}
async function authorOf(projectRoot, { store = false } = {}) {
  const clone = store ? await recordStoreOf(projectRoot).then((found) => found.external ? found.base : null, () => null) : null;
  const read = async (where2, key) => {
    const result = await runGit(where2, ["config", key]);
    const value = result.ok ? result.text.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    return value || null;
  };
  const where = clone && await read(clone, "user.name") ? clone : projectRoot;
  const checkoutless = await isStoreWithoutCheckout(projectRoot);
  const [name, email, identity] = await Promise.all([read(where, "user.name"), read(where, "user.email"), checkoutless ? { repository: "review app", worktree: null, branch: null, detached: false } : readWorkspaceIdentity(projectRoot)]);
  return { name, email, checkout: checkoutLabel(identity).slice(0, 400) };
}
async function check(definition, context, { revision, input, confirmed }) {
  const current = view(definition, context);
  if ((revision ?? null) !== current.revision) throw fail("stale_revision", "The record changed since the page read it.", { current });
  if (!current.available) throw fail(definition.unavailableCode?.(context) ?? "action_unavailable", current.reason, { reason: current.reason, current });
  const values = readInput(current.fields, input, definition.ignores ?? (() => []));
  const after = await definition.after(values, context);
  const unchanged = definition.stored ? definition.stored(context) : current.value;
  if (unchanged !== null && sameValue(after, unchanged)) return null;
  if (current.confirm && (current.confirm.field === null || current.confirm.values.includes(values[current.confirm.field] ?? null)) && confirmed !== true) {
    throw fail("confirmation_required", current.confirm.message, { confirm: current.confirm });
  }
  return { current, after, values };
}
async function applyAction(request) {
  const parsed = parseTarget(request.target);
  if (parsed && (parsed.kind === "gate" || parsed.kind === "approval") && (request.action === "gate.answer" || request.action === "gate.continue")) {
    const key = parsed.kind === "gate" ? { initiative: parsed.initiative, gate: parsed.gate } : { gate: parsed.gate };
    return serializeContinuation(request.projectRoot, key, () => applyActionNow(request));
  }
  return applyActionNow(request);
}
async function applyActionNow({ projectRoot, target, action, input, revision, confirmed, via = "review-app", indexer = prismIndexer, env = process.env, checkouts = null }) {
  const parsed = parseTarget(target);
  if (!parsed) throw unknownTarget(target);
  const refusal = await storeFormatRefusal(projectRoot, parsed);
  if (refusal !== null) throw fail("store_format_newer", refusal);
  const definition = definitionsFor(parsed.kind).find((item) => item.id === action);
  const readOptions = runOptionsReader(projectRoot, env);
  const read = await readTarget(projectRoot, parsed, indexer, void 0, env, checkouts, readOptions);
  if (!definition) throw fail("unknown_action", `The target ${target} has no action ${JSON.stringify(String(action ?? ""))}.`);
  const request = { revision, input, confirmed };
  const entryOf = async (checked, context) => ({
    id: randomBytes(16).toString("hex"),
    action: definition.id,
    target: checked.current.target,
    before: checked.current.value,
    after: checked.after,
    at: (/* @__PURE__ */ new Date()).toISOString(),
    by: await authorOf(projectRoot, { store: parsed.kind === "artifact" }),
    via: typeof via === "string" && via ? via : "review-app"
  });
  if (definition.launch) return applyLaunchAction({ projectRoot, definition, context: read, request, entryOf, env, target, indexer, checkouts });
  let applied = null;
  let claim = null;
  let goal = null;
  let stored = null;
  if (parsed.kind === "approval") {
    if (read.ambiguous) throw fail("approval_ambiguous", read.ambiguous, { reason: read.ambiguous });
    const checked = await check(definition, read, request);
    applied = await entryOf(checked, read);
    const gate = read.gateRecord;
    if (definition.id === "gate.withdraw") {
      await withdrawArtifactApproval(projectRoot, { path: gate.artifact.path, scope: gate.artifact.scope, id: gate.id, by: applied.by.name ? { name: applied.by.name, host: os.hostname() } : null, entry: applied }).catch((error) => {
        if (error?.code === "unknown_gate" || error?.code === "gate_answered") throw unknownTarget(target);
        if (error?.code === "approval_ambiguous") throw fail("approval_ambiguous", error.message, { reason: error.message });
        throw storeRefused(error) ? storeRefusal(error) : error;
      });
      return { applied, actions: [], artifact: { path: gate.artifact.path, scope: gate.artifact.scope } };
    }
    if (!applied.by.name) throw fail("author_unknown", "Git names no user.name for this checkout, so the answer cannot record who approved; set one with git config user.name and answer again.");
    goal = definition.id === "gate.answer" ? claimedGoal(read, read.targeting ?? null, checked.values.goesTo ?? null, await hereOf(read, env)) : null;
    if (continuesHere(read)) claim = await claimContinuation(projectRoot, { gate: parsed.gate }, applied.id, env, { target: goalTarget(goal) });
    await answerArtifactApproval(projectRoot, { path: gate.artifact.path, scope: gate.artifact.scope, id: gate.id, choice: checked.after.choice, note: checked.after.note, by: { name: applied.by.name, host: os.hostname() }, entry: applied }).catch((error) => {
      if (error?.code === "unknown_gate" || error?.code === "gate_answered") throw unknownTarget(target);
      if (error?.code === "artifact_changed") throw fail("artifact_changed", APPROVAL_CHANGED);
      if (error?.code === "invalid_answer") throw fail("invalid_input", error.message, { field: null });
      if (error?.code === "approval_ambiguous") throw fail("approval_ambiguous", error.message, { reason: error.message });
      if (error?.code === "artifact_nonconforming") throw fail("artifact_nonconforming", error.message, { reason: error.message, artifacts: error.artifacts });
      throw storeRefused(error) ? storeRefusal(error) : error;
    }).catch(async (error) => {
      if (claim) await restoreContinuation(projectRoot, { gate: parsed.gate }, claim.record, claim.previous).catch(() => {
      });
      throw error;
    });
  } else if (parsed.kind === "artifact") {
    const checked = await check(definition, read, request);
    applied = await entryOf(checked, read);
    if (!applied.by.name) throw fail("author_unknown", "Git names no user.name for this checkout, so the comment cannot record who wrote it; set one with git config user.name and comment again.");
    const { artifact } = read;
    stored = await commentOnArtifact(projectRoot, { path: artifact.path, location: artifact.location ?? null, label: artifact.scope.label, version: checked.after.version, line: checked.after.line, text: checked.after.text, author: { name: applied.by.name, host: os.hostname().slice(0, 255) }, entry: applied }).catch((error) => {
      if (error?.code === "artifact_not_found") throw unknownTarget(target);
      if (error?.code === "comment_limit") throw fail("comment_limit", error.message);
      if (error?.code === "version_conflict") throw fail("stale_revision", "The file changed since the page read it.", { current: view(definition, { ...read, artifact: { ...artifact, version: error.version ?? null } }) });
      throw storeRefused(error) ? storeRefusal(error) : error;
    });
  } else if (parsed.kind === "migration-run") {
    const reason = definition.unavailable(read);
    if (reason) throw fail(definition.unavailableCode(read), reason, { reason });
    const answering = definition.id === "migration-run.answer" || definition.id === "migration-run.accept";
    const closed = answering ? closedRefusal(definition, read, input) : null;
    if (closed) throw fail("answer_closed", closed.reason, closed);
    const checked = await check(definition, read, request);
    applied = await entryOf(checked, read);
    if (!applied.by.name) throw fail("author_unknown", "Git names no user.name for this checkout, so the answer cannot record who gave it; set one with git config user.name and answer again.");
    const runRefusal = (error) => {
      if (["run_not_asking", "answer_closed", "run_not_failed", "migration_run_conforming", "migration_run_closed"].includes(error?.code)) throw fail(error.code, error.message, { reason: error.message });
      if (error?.code === "stale_revision") throw fail("stale_revision", "The run's answers changed since the page read them.");
      if (error?.code === "invalid_input") throw fail("invalid_input", error.message, { field: error.point ?? null });
      if (error?.code === "migration_run_unknown") throw unknownTarget(target);
      throw typeof error?.code === "string" && error.name === "FormatMigrationError" ? storeRefusal(error) : error;
    };
    if (answering) {
      const by = { name: applied.by.name, email: applied.by.email, checkout: applied.by.checkout };
      const accepted = definition.id === "migration-run.accept";
      const answers = Object.fromEntries(Object.entries(checked.after).map(([id, answer]) => [id, { ...answer, by, at: applied.at, accepted }]));
      const { continued: continued2 } = await answerMigrationRun(projectRoot, parsed.run, answers, { revision: checked.current.revision }).catch(runRefusal);
      if (continued2) {
        await continueMigrationRun(projectRoot, parsed.run, { env }).catch(async (error) => {
          if (error?.code === "migration_run_closed") return;
          await failContinuation(projectRoot, parsed.run, error?.message || String(error)).catch(() => {
          });
        });
      }
    } else {
      await rerunMigration(projectRoot, parsed.run, { name: applied.by.name, email: applied.by.email }, { env }).catch(runRefusal);
      await settledRunLaunches(await realpath(projectRoot));
    }
  } else if (parsed.kind === "machine") {
    const checked = await check(definition, read, request);
    if (checked) {
      applied = await entryOf(checked, read);
      const { host, provider, run } = checked.after;
      await writePrismRunsChoice({ choice: { host, provider, ...run }, by: applied.by.name ?? applied.by.checkout, revision: read.prismRuns.revision, env }).catch(async (error) => {
        if (error instanceof PrismRunsError && error.code === "not_a_file") throw fail("invalid_input", error.message, { field: null });
        if (error instanceof PrismRunsError && error.code === "stale_revision") {
          const current = view(definition, await readTarget(projectRoot, parsed, indexer, void 0, env, checkouts, readOptions));
          throw fail("stale_revision", "The choice changed since the page read it.", { current });
        }
        throw error;
      });
    }
  } else if (parsed.kind === "index") {
    const checked = await check(definition, read, request);
    if (checked) {
      applied = await entryOf(checked, read);
      await indexer.rebuild(read.component.root, read.component);
      await appendIndexHistory(read.component.root, applied);
    }
  } else {
    const record = async (guard) => (await recordPersonAction({ projectRoot, initiative: parsed.initiative, prepare: async (coordination) => {
      const context = await readTarget(projectRoot, parsed, indexer, coordination, env, checkouts, readOptions);
      if (definition.id === "gate.answer") context.targeting = read.targeting ?? null;
      const checked = await check(definition, context, request);
      if (!checked) return null;
      if (guard) await guard(checked.after, coordination);
      if (definition.id === "gate.answer") goal = claimedGoal(context, read.targeting ?? null, checked.values.goesTo ?? null, await hereOf(context, env));
      const entry = await entryOf(checked, context);
      if (definition.id === "gate.answer" && continuesHere(context)) {
        const claimed = await claimContinuation(projectRoot, { initiative: parsed.initiative, gate: parsed.gate }, entry.id, env, { target: goalTarget(goal) });
        claim = { record: claimed.record, previous: claim ? claim.previous : claimed.previous };
      }
      return { entry, ...definition.change(context, checked.after) };
    } })).entry;
    try {
      applied = parsed.kind === "gate" && definition.id === "gate.answer" ? await recordWorkItemAnswer({ projectRoot, item: parsed.initiative, gate: parsed.gate, write: record }) : await record();
    } catch (error) {
      if (claim) await restoreContinuation(projectRoot, { initiative: parsed.initiative, gate: parsed.gate }, claim.record, claim.previous).catch(() => {
      });
      throw error;
    }
    if (claim && !applied) {
      await restoreContinuation(projectRoot, { initiative: parsed.initiative, gate: parsed.gate }, claim.record, claim.previous).catch(() => {
      });
      claim = null;
    }
  }
  const continued = claim && applied ? await continueAnswer({ projectRoot, parsed, read, claimed: claim.record, goal, env, indexer, checkouts, readOptions, by: applied.by, via: applied.via }) : null;
  if (parsed.kind === "approval") {
    return { applied, actions: [], artifact: { path: read.gateRecord.artifact.path, scope: read.gateRecord.artifact.scope }, ...definition.id === "gate.answer" ? { launch: continued?.launch ?? null, continuation: continued?.continuation ?? null } : {} };
  }
  if (parsed.kind === "artifact") return { applied, actions: [view(definition, read)], artifact: { path: read.artifact.path, ...read.artifact.path === null ? { location: read.artifact.location } : {}, scope: read.artifact.scope }, comment: stored.id };
  if (definition.id === "gate.withdraw") return { applied, actions: [] };
  const actions = (await listActions({ projectRoot, target, indexer, env, checkouts })).actions;
  if (parsed.kind === "gate") {
    const asked = applied ? await answerLaunchGate({ projectRoot, initiative: parsed.initiative, gate: parsed.gate, entry: applied.id, env }).catch(() => null) : null;
    return { applied, actions, launch: asked ?? continued?.launch ?? null, ...definition.id === "gate.answer" ? { continuation: continued?.continuation ?? null } : {} };
  }
  return { applied, actions };
}
function continueHistory({ projectRoot, reference, initiative, by, via }) {
  return async (outcome) => {
    if (initiative === null || !["delivered", "started", "failed"].includes(outcome.state)) return;
    const entry = { id: randomBytes(16).toString("hex"), action: "gate.continue", target: reference, before: null, after: { continuation: outcome.kind, state: outcome.state, launch: outcome.launch?.id ?? null }, at: (/* @__PURE__ */ new Date()).toISOString(), by, via };
    await recordPersonAction({ projectRoot, initiative, prepare: async () => ({ entry }) }).catch(() => {
    });
  };
}
async function continueTargeted({ projectRoot, reference, env = process.env }) {
  const parsed = parseTarget(reference);
  if (!parsed || parsed.kind !== "gate" && parsed.kind !== "approval") return null;
  const key = gateKey(parsed);
  return serializeContinuation(projectRoot, key, async () => {
    const context = await readTarget(projectRoot, parsed, prismIndexer, void 0, env).catch(() => null);
    if (!context?.gateRecord?.answer || !context.machine || !context.continuation) return null;
    const record = context.continuationRecord ?? null;
    if (!record?.target || effectiveState(record) !== "pending" || record.target.machine.id !== context.machine.id || !continuesHere(context)) return null;
    const kind = record.target.kind;
    const c = context.continuation;
    const reason = kind === "wake" ? wakeReason(context, c) : kind === "resume" ? resumeReason(context, c) : newSessionReason(c);
    const sentHere = partyIsHere(record.sentBy, { machineId: context.machine.id, account: await thisClaudeAccount(env).catch(() => null) });
    if (!sentHere && reason === null) return null;
    if (!await remoteLastReached(projectRoot)) return null;
    const claim = await claimContinuation(projectRoot, key, record.answer, env, { target: record.target, answeredBy: record.answeredBy, sentBy: record.sentBy, expected: record });
    if (!claim || await confirmContinuationClaim(projectRoot, key, claim) !== "won") return null;
    const goal = { mode: "target", option: { kind, machine: { id: record.target.machine.id, host: record.target.machine.host, thisMachine: true } }, ...sentHere ? {} : { failure: reason } };
    const history = continueHistory({ projectRoot, reference: context.reference, initiative: c.initiative ?? null, by: await authorOf(projectRoot), via: "review-app" });
    return (await continueClaimed({ projectRoot, context, env, claimed: claim.record, goal, record: history })).continuation;
  });
}
async function continueAnswer({ projectRoot, parsed, read, claimed, goal, env, indexer, checkouts, readOptions, by, via, readAgain = readTarget }) {
  let context;
  let unread = null;
  if (!goalRunsHere(goal)) {
    context = { kind: parsed.kind, initiative: parsed.kind === "gate" ? parsed.initiative : void 0, gate: parsed.gate, continuation: read.continuation ?? null };
  } else if (parsed.kind === "approval") {
    context = { ...read, gateRecord: { ...read.gateRecord, answer: read.gateRecord.answer ?? { entry: claimed.answer } } };
  } else {
    context = await readAgain(projectRoot, parsed, indexer, void 0, env, checkouts, readOptions).catch((error) => {
      unread = error;
      return null;
    });
  }
  const initiative = context ? context.continuation?.initiative ?? null : parsed.initiative;
  const record = continueHistory({ projectRoot, reference: parsed.reference, initiative, by, via });
  if (!context) return finishUnread({ projectRoot, key: { initiative: parsed.initiative, gate: parsed.gate }, claimed, error: unread, record });
  return continueClaimed({ projectRoot, context, env, claimed, goal: settledGoal(context, goal), record });
}
async function finishUnread({ projectRoot, key, claimed, error, record }) {
  const detail = withoutCredentials(String(error?.message ?? error ?? "")).trim();
  const reason = `Prism could not read the question again after the answer${detail ? `: ${detail}` : "."}`.slice(0, 300);
  const outcome = { kind: null, state: "failed", reason, launch: null };
  const at = (/* @__PURE__ */ new Date()).toISOString();
  await Promise.all([finishContinuation(projectRoot, key, claimed, { state: "failed", kind: null, reason, at }).catch(() => {
  }), record(outcome)]);
  return { continuation: { kind: null, state: "failed", reason, at, machine: claimed.machine.host, launch: null }, launch: null, wake: null };
}
const launchRefusal = (error) => error instanceof LaunchError ? fail(error.code, error.message) : error;
function wakeHistoryWarning(error) {
  return withoutCredentials(`The wake was sent, but Prism could not record it in the initiative's history: ${String(error?.message ?? error)}`);
}
async function applyLaunchAction({ projectRoot, definition, context, request, entryOf, env, target, indexer, checkouts = null }) {
  const checked = await check(definition, context, request);
  let outcome;
  try {
    outcome = await definition.launch({ projectRoot, context, env, values: checked?.after ?? null, input: checked?.values ?? null });
  } catch (error) {
    throw launchRefusal(error);
  }
  const entry = await entryOf({ ...checked, after: outcome.after }, context);
  const wake = { ...outcome.wake === void 0 ? {} : { wake: outcome.wake }, ...outcome.continuation === void 0 ? {} : { continuation: outcome.continuation } };
  if (outcome.record === false) return { applied: entry, actions: (await listActions({ projectRoot, target, indexer, env, checkouts })).actions, launch: outcome.launch, ...wake };
  try {
    await recordPersonAction({ projectRoot, initiative: outcome.initiative, prepare: async () => ({ entry }) });
  } catch (error) {
    if (outcome.wake !== void 0 || outcome.continuation !== void 0 && !outcome.started) {
      const actions = await listActions({ projectRoot, target, indexer, env, checkouts }).then((listed) => listed.actions, () => []);
      return { applied: null, actions, launch: outcome.launch, ...wake, warnings: [wakeHistoryWarning(error)] };
    }
    if (outcome.started) await stopLaunch({ id: outcome.started, env }).catch(() => {
    });
    throw error;
  }
  return { applied: entry, actions: (await listActions({ projectRoot, target, indexer, env, checkouts })).actions, launch: outcome.launch, ...wake };
}
export {
  ActionError,
  actionEffect,
  applyAction,
  claimedGoal,
  componentIndexingStatus,
  continueAnswer,
  continueTargeted,
  goalRunsHere,
  listActionTargets,
  listActions,
  parseTarget,
  prismIndexer,
  wakeHistoryWarning
};
