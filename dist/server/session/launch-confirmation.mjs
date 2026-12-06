// Generated from src/server/session/launch-confirmation.mts by scripts/native-build/compile.mjs.
import { spawn } from "node:child_process";
import { access, constants, link, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { askerResumeOf, askerSubject, hostDefinition } from "./launch-hosts.mjs";
import { HIDDEN_CHARACTER, shownForm } from "./permission-requests.mjs";
import { SLUG_PATTERN } from "../workflow/initiative-graph.mjs";
import { LaunchError, launchesDirectory, prepareLaunchesDirectory } from "./launch-records.mjs";
const WINDOW_MS = 30 * 60 * 1e3;
const COOLDOWN_MS = 30 * 1e3;
const DIALOG_MS = 120 * 1e3;
const DIALOG_BACKSTOP_MS = DIALOG_MS + 10 * 1e3;
const PENDING_STALE_MS = DIALOG_BACKSTOP_MS * 2;
const TAKEOVER_STALE_MS = 10 * 1e3;
const OUTPUT_WAIT_MS = 1e3;
const WINDOW_FILE = "window.json";
const COOLDOWN_FILE = "confirmation-cooldown.json";
const PENDING_FILE = "confirmation-pending.json";
const UNAVAILABLE_PREFIX = "This computer cannot show a confirmation outside the browser: ";
const STDERR_MAX = 500;
const CLOUD_LINK = /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]{8,120}$/;
const LAUNCH_BUTTONS = Object.freeze({ ok: "Launch", cancel: "Cancel" });
const APPROVAL_BUTTONS = Object.freeze({ ok: "Allow", cancel: "Refuse" });
const INSTALL_BUTTONS = Object.freeze({ ok: "Install", cancel: "Cancel" });
const HARNESS_BUTTONS = Object.freeze({ ok: "Set up", cancel: "Cancel" });
const zenityArgs = (buttons) => ["--question", "--default-cancel", "--title=Prism", `--ok-label=${buttons.ok}`, `--cancel-label=${buttons.cancel}`, "--timeout=120"];
const osascriptDialog = (buttons) => `display dialog (item 1 of argv) with title "Prism" buttons {"${buttons.cancel}", "${buttons.ok}"} default button "${buttons.cancel}" cancel button "${buttons.cancel}" with icon caution giving up after 120`;
const POWERSHELL_COMMAND = "$r = (New-Object -ComObject WScript.Shell).Popup($env:PRISM_LAUNCH_CONFIRM_TEXT, 120, 'Prism', 4 + 48 + 256); if ($r -eq 6) { exit 10 } elseif ($r -eq 7) { exit 11 } elseif ($r -eq -1) { exit 12 } else { exit 13 }";
const UNIX_DIALOG_PLATFORMS = /* @__PURE__ */ new Set(["linux", "freebsd", "openbsd"]);
let openHere = 0;
function backslashText(text) {
  return text.replace(/\\/g, "\\\\");
}
function pangoText(text) {
  return backslashText(text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
}
function qtText(text) {
  if (!/[<&]/.test(text)) return backslashText(text);
  return `<p style="margin:0; white-space:pre-wrap">${pangoText(text)}</p>`;
}
function confirmationText({ label, initiative, checkout }) {
  return `Start a ${label} session on this computer that runs Prism's orchestrate skill for the initiative ${initiative} in ${checkout}? Further launches in the next 30 minutes will start without asking.`;
}
function resumeConfirmationText({ label, resume, checkout }) {
  if (resume.gate === null) return `Resume the ${label} session that your note ${resume.note} on ${resume.artifact} is sent to, in ${checkout}? Further launches in the next 30 minutes will start without asking.`;
  return `Resume the ${label} session that asked question ${resume.gate} of ${askerSubject(resume)} in ${checkout}? Further launches in the next 30 minutes will start without asking.`;
}
function wakeConfirmationText({ subject, link: link2 }) {
  if (subject.gate === null) return `Wake the Claude Code cloud session ${link2} about your note ${subject.note} on ${subject.artifact}? Prism sends it only a pointer to the note in Prism's records, nothing else of it. Further launches in the next 30 minutes will start without asking.`;
  return `Wake the Claude Code cloud session ${link2} about question ${subject.gate} of ${askerSubject(subject)}? Prism sends it only a pointer to your answer in Prism's records, nothing else of the question. Further launches in the next 30 minutes will start without asking.`;
}
function approvalText({ initiative, artifact = null, host, action, reason }) {
  return `Allow ${host} to do this once, in its session for ${initiative === null && artifact ? artifact : `the initiative ${initiative}`}?

Action: ${action}
Reason: ${reason || "none given"}

Prism allows only this one request; anything else the session asks is asked again.`;
}
const oneLine = (value) => shownForm(value);
function installText({ name, id, version, from = null, authors, license, source, download }) {
  const heading = from === null ? `Install the coding agent ${oneLine(name)} (${oneLine(id)}) version ${oneLine(version)} from the ACP registry?` : `Update the coding agent ${oneLine(name)} (${oneLine(id)}) from version ${oneLine(from)} to version ${oneLine(version)} from the ACP registry?`;
  return [
    heading,
    "",
    `Authors: ${authors.length ? authors.map(oneLine).join(", ") : "not named"}`,
    `Version: ${oneLine(version)}`,
    `License: ${license === null ? "not named" : oneLine(license)}`,
    `Source: ${source === null ? "not named" : oneLine(source)}`,
    `Download: ${oneLine(download)}`,
    "",
    "Prism checks the download against the registry and runs no install script. It runs with your permissions on this computer."
  ].join("\n");
}
const shownWhole = (value) => HIDDEN_CHARACTER.test(value) ? shownForm(value) : value;
const quoted = (word) => `"${word.replace(/(\\*)("|$)/g, (_match, slashes, quote) => `${slashes}${slashes}${quote ? '\\"' : ""}`)}"`;
const commandLine = (words) => words.map((word) => word === "" || /[\s"]/.test(word) ? quoted(word) : word).join(" ");
function harnessChangeText({ release, harnesses }) {
  const codex = harnesses.some((harness) => harness.id === "codex");
  return [
    `Set up the Prism plugin of release ${shownWhole(release)} in these harnesses?`,
    ...harnesses.map(({ name, folder, commands }) => `${name} in ${shownWhole(folder)}: Prism runs ${commands.map((words) => shownWhole(commandLine(words))).join(", then ")}.`),
    `Afterwards each of these harnesses takes its Prism plugin from a catalog in Prism's own folder, which changes only when you confirm a change here again.${codex ? " Codex then asks you to trust Prism's hooks again through /hooks." : ""}`
  ].join("\n\n");
}
function unavailable(missing, { verbatim = false } = {}) {
  return new LaunchError("confirmation_unavailable", `${UNAVAILABLE_PREFIX}${missing}${verbatim ? "" : "."}`);
}
function launchesFile(env, name) {
  return path.join(launchesDirectory(env), name);
}
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}
async function launchWindow({ env = process.env, now = Date.now() } = {}) {
  const window = await readJson(launchesFile(env, WINDOW_FILE));
  const confirmedAt = Date.parse(window?.confirmedAt);
  const endsAt = Date.parse(window?.endsAt);
  if (!Number.isFinite(confirmedAt) || !Number.isFinite(endsAt)) return null;
  if (endsAt - confirmedAt > WINDOW_MS || now < confirmedAt || now >= endsAt) return null;
  return { confirmedAt: window.confirmedAt, endsAt: window.endsAt };
}
async function openWindow(env, now) {
  const window = { confirmedAt: new Date(now).toISOString(), endsAt: new Date(now + WINDOW_MS).toISOString() };
  await writeAtomically(launchesFile(env, WINDOW_FILE), `${JSON.stringify(window, null, 2)}
`, { mode: 384 });
  return window;
}
async function coolingDown(env, now) {
  const record = await readJson(launchesFile(env, COOLDOWN_FILE));
  const refusedAt = Date.parse(record?.refusedAt);
  return Number.isFinite(refusedAt) && now >= refusedAt && now < refusedAt + COOLDOWN_MS;
}
async function startCooldown(env, now) {
  await writeAtomically(launchesFile(env, COOLDOWN_FILE), `${JSON.stringify({ refusedAt: new Date(now).toISOString() })}
`, { mode: 384 });
}
function processRuns(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
async function holderIsLive(file) {
  const holder = await readJson(file);
  if (!holder) {
    try {
      return Date.now() - (await stat(file)).mtimeMs < PENDING_STALE_MS;
    } catch (error) {
      return error.code !== "ENOENT";
    }
  }
  const startedAt = Date.parse(holder.startedAt);
  return processRuns(holder.pid) && Number.isFinite(startedAt) && Date.now() - startedAt < PENDING_STALE_MS;
}
async function takeOverAbandoned(file) {
  const lock = `${file}.takeover`;
  try {
    await writeFile(lock, `${process.pid}
`, { mode: 384, flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    try {
      if (Date.now() - (await stat(lock)).mtimeMs >= TAKEOVER_STALE_MS) await rm(lock, { force: true });
    } catch (statError) {
      if (statError.code !== "ENOENT") throw statError;
    }
    return;
  }
  try {
    if (!await holderIsLive(file)) await rm(file, { force: true });
  } finally {
    await rm(lock, { force: true });
  }
}
async function dialogOpen(env) {
  return openHere > 0 || await holderIsLive(launchesFile(env, PENDING_FILE));
}
async function takePendingSlot(env, now) {
  if (openHere > 0) return null;
  openHere += 1;
  const file = launchesFile(env, PENDING_FILE);
  const draft = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  let taken = false;
  try {
    await writeFile(draft, `${JSON.stringify({ pid: process.pid, startedAt: (/* @__PURE__ */ new Date()).toISOString(), requestedAt: new Date(now).toISOString() })}
`, { mode: 384, flag: "wx" });
    for (let attempt = 0; attempt < 3 && !taken; attempt += 1) {
      try {
        await link(draft, file);
        taken = true;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (await holderIsLive(file)) break;
        await takeOverAbandoned(file);
      }
    }
  } finally {
    await rm(draft, { force: true });
    if (!taken) openHere -= 1;
  }
  if (!taken) return null;
  return async () => {
    openHere -= 1;
    const holder = await readJson(file);
    if (holder?.pid === process.pid) await rm(file, { force: true });
  };
}
async function executableFile(file) {
  try {
    if (!(await stat(file)).isFile()) return false;
    if (process.platform !== "win32") await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
const underTestRunner = (env) => Boolean(env.NODE_TEST_CONTEXT || process.env.NODE_TEST_CONTEXT);
async function testStub(file) {
  try {
    const [real, temporary] = await Promise.all([realpath(file), realpath(os.tmpdir())]);
    const relative = path.relative(temporary, real);
    return relative !== "" && relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}
async function findOnPath(env, name) {
  const value = env.PATH ?? env.Path ?? "";
  const testing = underTestRunner(env);
  for (const entry of value.split(path.delimiter)) {
    if (!entry || !path.isAbsolute(entry)) continue;
    const file = path.join(entry, name);
    if (await executableFile(file) && (!testing || await testStub(file))) return file;
  }
  return null;
}
async function nativeDialog({ text, env = process.env, platform = process.platform, buttons = LAUNCH_BUTTONS }) {
  if (UNIX_DIALOG_PLATFORMS.has(platform)) {
    const display = env.DISPLAY || env.WAYLAND_DISPLAY;
    if (!display) return unavailable("no graphical display (DISPLAY or WAYLAND_DISPLAY) is set for the review app");
    const zenity = await findOnPath(env, "zenity");
    if (zenity) {
      return {
        command: zenity,
        args: [...zenityArgs(buttons), `--text=${pangoText(text)}`],
        env,
        killAfterMs: DIALOG_BACKSTOP_MS,
        read: ({ code, stderr, timedOut }) => {
          if (timedOut) return "unanswered";
          if (code === 0) return "confirmed";
          if (code === 5) return "unanswered";
          if (code === 1) return /(failed to|cannot) open display/i.test(stderr) ? unavailable(`zenity could not open the display ${display}`) : "declined";
          return "unanswered";
        }
      };
    }
    const kdialog = await findOnPath(env, "kdialog");
    if (kdialog) {
      return {
        command: kdialog,
        args: ["--title", "Prism", "--yes-label", buttons.ok, "--no-label", buttons.cancel, "--warningyesno", qtText(text)],
        env,
        killAfterMs: DIALOG_MS,
        read: ({ code, timedOut }) => {
          if (timedOut) return "unanswered";
          if (code === 0) return "confirmed";
          if (code === 1) return "declined";
          return "unanswered";
        }
      };
    }
    return unavailable("neither zenity nor kdialog is installed");
  }
  if (platform === "darwin") {
    const osascript = await findOnPath(env, "osascript");
    if (!osascript) return unavailable("osascript was not found on PATH");
    return {
      command: osascript,
      args: ["-e", "on run argv", "-e", osascriptDialog(buttons), "-e", "end run", text],
      env,
      // A start failure is an osascript error: its message stands in for the standard error.
      readsStartFailure: true,
      killAfterMs: DIALOG_BACKSTOP_MS,
      read: ({ code, stdout, stderr, timedOut }) => {
        if (timedOut) return "unanswered";
        if (code === 0) {
          if (/gave up:\s*true/.test(stdout)) return "unanswered";
          return new RegExp(`button returned:\\s*${buttons.ok}\\b`).test(stdout) && /gave up:\s*false/.test(stdout) ? "confirmed" : "declined";
        }
        if (stderr.includes("(-128)")) return "declined";
        return unavailable(`osascript failed: ${stderr.trim().slice(0, STDERR_MAX)}`, { verbatim: true });
      }
    };
  }
  if (platform === "win32") {
    const powershell = await findOnPath(env, "powershell.exe");
    if (!powershell) return unavailable("powershell.exe was not found on PATH");
    return {
      command: powershell,
      args: ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_COMMAND],
      env: { ...env, PRISM_LAUNCH_CONFIRM_TEXT: text },
      readsStartFailure: true,
      killAfterMs: DIALOG_BACKSTOP_MS,
      read: ({ code, timedOut }) => {
        if (timedOut) return "unanswered";
        if (code === 10) return "confirmed";
        if (code === 11) return "declined";
        if (code === 12) return "unanswered";
        return unavailable("PowerShell could not show the dialog");
      }
    };
  }
  return unavailable(`Prism has no native dialog for ${platform}`);
}
function runDialog(dialog) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(dialog.command, dialog.args, { env: dialog.env, shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      resolve({ code: null, stdout, stderr: error.message, timedOut, spawnError: error });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, dialog.killAfterMs);
    let settled = false;
    let outputTimer = null;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(outputTimer);
      resolve(result);
    };
    child.stdout.on("data", (chunk) => {
      if (stdout.length < 64 * 1024) stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });
    child.on("error", (error) => done({ code: null, stdout, stderr: stderr || error.message, timedOut, spawnError: error }));
    child.on("exit", (code) => {
      clearTimeout(timer);
      outputTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        done({ code, stdout, stderr, timedOut });
      }, OUTPUT_WAIT_MS);
    });
    child.on("close", (code) => done({ code, stdout, stderr, timedOut }));
  });
}
async function confirmLaunch({ initiative, host, checkout, resume = null, wake = null, env = process.env, platform = process.platform, now = Date.now() }) {
  const definition = hostDefinition(host);
  if (!definition) throw new LaunchError("unknown_host", `Prism cannot launch the host ${host}.`);
  const asker = resume === null ? null : askerResumeOf(resume);
  if (resume !== null && !asker) throw new LaunchError("invalid_gate", "The answered gate is not a gate id that Prism records.");
  const woken = wake === null ? null : askerResumeOf(wake.subject);
  if (wake !== null && !woken) throw new LaunchError("invalid_gate", "The answered gate is not a gate id that Prism records.");
  if (wake !== null && !CLOUD_LINK.test(wake.link)) throw new LaunchError("invalid_session", "The session that asked is not a cloud session that Prism can wake.");
  if (!asker && !woken && (typeof initiative !== "string" || !SLUG_PATTERN.test(initiative))) throw new LaunchError("unknown_initiative", `Prism cannot launch the initiative ${String(initiative)}.`);
  await prepareLaunchesDirectory(env);
  const window = await launchWindow({ env, now });
  if (window) return { asked: false, windowEndsAt: window.endsAt };
  const pending = () => new LaunchError("confirmation_pending", "Another launch is waiting for your confirmation.");
  const cooldown = () => new LaunchError("confirmation_cooldown", "You declined a launch moments ago; wait a little before launching again.");
  if (await dialogOpen(env)) throw pending();
  if (await coolingDown(env, now)) throw cooldown();
  const text = woken ? wakeConfirmationText({ subject: woken, link: wake.link }) : asker ? resumeConfirmationText({ label: definition.label, resume: asker, checkout }) : confirmationText({ label: definition.label, initiative, checkout });
  const dialog = await nativeDialog({ text, env, platform });
  if (dialog instanceof LaunchError) throw dialog;
  const release = await takePendingSlot(env, now);
  if (!release) throw pending();
  try {
    const meanwhile = await launchWindow({ env, now });
    if (meanwhile) return { asked: false, windowEndsAt: meanwhile.endsAt };
    if (await coolingDown(env, now)) throw cooldown();
    const shownAt = Date.now();
    const outcome = await runDialog(dialog);
    const endedAt = now + (Date.now() - shownAt);
    if (outcome.spawnError && !dialog.readsStartFailure) throw unavailable(`${path.basename(dialog.command)} could not be started`);
    const answer = dialog.read(outcome);
    if (answer instanceof LaunchError) throw answer;
    if (answer === "confirmed") {
      const opened = await openWindow(env, endedAt);
      return { asked: true, windowEndsAt: opened.endsAt };
    }
    await startCooldown(env, endedAt);
    if (answer === "declined") throw new LaunchError("confirmation_declined", "You declined the launch.");
    throw new LaunchError("confirmation_timeout", "Nobody answered the confirmation within 2 minutes.");
  } finally {
    await release();
  }
}
async function confirmOnce({ text, env, platform, buttons, declined, unanswered }) {
  await prepareLaunchesDirectory(env);
  const pending = () => new LaunchError("confirmation_pending", "Another confirmation is waiting for your answer.");
  if (await dialogOpen(env)) throw pending();
  const dialog = await nativeDialog({ text, env, platform, buttons });
  if (dialog instanceof LaunchError) throw dialog;
  const release = await takePendingSlot(env, Date.now());
  if (!release) throw pending();
  try {
    const outcome = await runDialog(dialog);
    if (outcome.spawnError && !dialog.readsStartFailure) throw unavailable(`${path.basename(dialog.command)} could not be started`);
    const answer = dialog.read(outcome);
    if (answer instanceof LaunchError) throw answer;
    if (answer === "confirmed") return { asked: true };
    if (answer === "declined") throw new LaunchError("confirmation_declined", declined);
    throw new LaunchError("confirmation_timeout", unanswered);
  } finally {
    await release();
  }
}
function confirmApproval({ text, env = process.env, platform = process.platform }) {
  return confirmOnce({ text, env, platform, buttons: APPROVAL_BUTTONS, declined: "You refused the request in the confirmation, so it still waits.", unanswered: "Nobody answered the confirmation within 2 minutes, so the request still waits." });
}
function confirmInstall({ text, env = process.env, platform = process.platform }) {
  return confirmOnce({ text, env, platform, buttons: INSTALL_BUTTONS, declined: "You cancelled the install in the confirmation, so nothing was installed.", unanswered: "Nobody answered the confirmation within 2 minutes, so nothing was installed." });
}
function confirmHarnessChange({ text, env = process.env, platform = process.platform }) {
  return confirmOnce({ text, env, platform, buttons: HARNESS_BUTTONS, declined: "You cancelled the change in the confirmation, so no harness changed.", unanswered: "Nobody answered the confirmation within 2 minutes, so no harness changed." });
}
export {
  COOLDOWN_MS,
  DIALOG_MS,
  WINDOW_MS,
  approvalText,
  commandLine,
  confirmApproval,
  confirmHarnessChange,
  confirmInstall,
  confirmLaunch,
  confirmationText,
  harnessChangeText,
  installText,
  launchWindow,
  nativeDialog,
  resumeConfirmationText,
  wakeConfirmationText
};
