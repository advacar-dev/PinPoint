#!/usr/bin/env node
"use strict";

// Antigravity workflow nudge wrappers (`SessionStart`, `PreInvocation`, `PostToolUse`).
//
// Spec: docs/feature-specs/agent-hooks-and-process.md (§3.4–3.6, §6.6, §7.1–7.4, §7.6, §7.8).
//
// Modes (passed as process.argv[2]):
//   - session-start-guard-stack   : guard-stack canary (verify-guard-stack.cjs)
//   - session-start-prototype     : prototype-mode reminder when `.prototype-mode` exists
//   - session-start-chores        : weekly chores nag (skips dispatched subagents)
//   - session-start-bd-prime      : `bd prime` Beads context priming
//   - session-start-worktree-reap : 6-hourly dry-run worktree reap audit (skips subagents)
//   - pre-invocation              : pending post-commit UI screenshot reminder (any invocationNum)
//                                   + prototype-mode reminder (invocationNum === 0 only)
//   - post-tool-ui-reminder       : arms per-conversation UI screenshot reminder after a
//                                   UI-touching `git commit` (always outputs `{}`)
//
// Strict protojson contract:
//   - SessionStart / PreInvocation: `{}` or `{ "injectSteps": [{ "systemMessage": { "systemMessage": "..." } }] }`
//     (never deprecated `ephemeralMessage`, never unknown keys).
//   - PostToolUse: `{}`.
//   - Always fail open (exit 0 with `{}`) on any parse error, timeout, or child failure.

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  UI_REMINDER_MESSAGE,
  branchTouchesUi,
  findGitCommitDir,
  getHeadSha,
} = require("./ui-paths.cjs");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const UI_STATE_FILENAME = "pinpoint-ui-reminder.json";
const UI_STATE_TTL_MS = 24 * 60 * 60 * 1000;
const UI_STATE_MAX_ENTRIES = 64;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveCwd(payload, repoRoot = REPO_ROOT) {
  if (typeof payload.cwd === "string" && payload.cwd.length > 0) {
    return payload.cwd;
  }
  if (
    Array.isArray(payload.workspacePaths) &&
    typeof payload.workspacePaths[0] === "string" &&
    payload.workspacePaths[0].length > 0
  ) {
    return payload.workspacePaths[0];
  }
  return repoRoot;
}

/**
 * Return true if the payload comes from a dispatched subagent rather than a
 * top-level interactive session (§7.8).
 */
function isSubagent(payload) {
  if (!isPlainObject(payload)) return false;
  if (payload.isSubagent === true) return true;
  if (
    typeof payload.parentConversationId === "string" &&
    payload.parentConversationId.trim().length > 0
  ) {
    return true;
  }
  const transcript =
    typeof payload.transcriptPath === "string"
      ? payload.transcriptPath
      : typeof payload.transcript_path === "string"
        ? payload.transcript_path
        : "";
  return /[/\\]subagents[/\\]/.test(transcript);
}

function buildInjectResult(messages) {
  const cleaned = messages
    .filter((msg) => typeof msg === "string" && msg.trim().length > 0)
    .map((msg) => msg.trim());
  if (cleaned.length === 0) {
    return {};
  }
  return {
    injectSteps: cleaned.map((text) => ({
      systemMessage: {
        systemMessage: text,
      },
    })),
  };
}

function runCommandSafe(file, args, options) {
  try {
    const out = execFileSync(file, args, {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      ...options,
    });
    return typeof out === "string" ? out.trim() : "";
  } catch {
    return "";
  }
}

function resolveUiStateFile(payload, options = {}) {
  if (
    typeof options.uiStateFile === "string" &&
    options.uiStateFile.length > 0
  ) {
    return options.uiStateFile;
  }
  const artifactDir =
    typeof payload.artifactDirectoryPath === "string" &&
    payload.artifactDirectoryPath.trim().length > 0
      ? payload.artifactDirectoryPath.trim()
      : "";
  const baseDir = artifactDir
    ? path.join(artifactDir, "scratch")
    : path.join(os.tmpdir(), "pinpoint-antigravity-hooks");
  return path.join(baseDir, UI_STATE_FILENAME);
}

function resolveConversationKey(payload, fallbackKey) {
  if (
    typeof payload.conversationId === "string" &&
    payload.conversationId.trim().length > 0
  ) {
    return payload.conversationId.trim();
  }
  return fallbackKey;
}

function readUiState(stateFile) {
  try {
    if (!fs.existsSync(stateFile)) return {};
    const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function canonicalDir(dirPath) {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

/**
 * Resolve the enclosing git worktree root for `cwd` (falling back to `cwd`
 * when not inside a git worktree). Ensures subdirectory `cwd` values still
 * locate `.prototype-mode`, `scripts/worktree_reap.py`, and consistent state
 * keys.
 */
function resolveWorktreeRoot(cwd, repoRoot = REPO_ROOT) {
  const base = cwd || repoRoot;
  const top = runCommandSafe("git", ["rev-parse", "--show-toplevel"], {
    cwd: base,
    timeout: 2000,
    input: "",
  });
  if (top) {
    return canonicalDir(top);
  }
  return canonicalDir(base);
}

function didToolCallFail(payload) {
  if (typeof payload.error === "string" && payload.error.trim().length > 0) {
    return true;
  }
  if (payload.error && typeof payload.error !== "string") {
    return true;
  }
  if (payload.isError === true || payload.failed === true) {
    return true;
  }
  if (typeof payload.exitCode === "number" && payload.exitCode !== 0) {
    return true;
  }
  if (typeof payload.exit_code === "number" && payload.exit_code !== 0) {
    return true;
  }
  for (const field of ["toolResponse", "toolResult"]) {
    const nested = payload[field];
    if (isPlainObject(nested)) {
      if (nested.isError === true) return true;
      if (typeof nested.exitCode === "number" && nested.exitCode !== 0) {
        return true;
      }
      if (typeof nested.exit_code === "number" && nested.exit_code !== 0) {
        return true;
      }
    }
  }
  return false;
}

function pruneUiState(state, nowMs = Date.now()) {
  const kept = [];
  for (const [key, entry] of Object.entries(state)) {
    if (!isPlainObject(entry)) continue;
    const stampStr =
      typeof entry.updatedAt === "string"
        ? entry.updatedAt
        : typeof entry.deliveredAt === "string"
          ? entry.deliveredAt
          : "";
    const stampMs = stampStr ? Date.parse(stampStr) : NaN;
    if (Number.isFinite(stampMs) && nowMs - stampMs > UI_STATE_TTL_MS) {
      continue;
    }
    kept.push([key, entry, Number.isFinite(stampMs) ? stampMs : nowMs]);
  }
  kept.sort((a, b) => b[2] - a[2]);
  const pruned = {};
  for (const [key, entry] of kept.slice(0, UI_STATE_MAX_ENTRIES)) {
    pruned[key] = entry;
  }
  return pruned;
}

function writeUiState(stateFile, state) {
  let tmpFile = "";
  try {
    const dir = path.dirname(stateFile);
    fs.mkdirSync(dir, { recursive: true });
    const pruned = pruneUiState(state);
    const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
    tmpFile = path.join(dir, `.${path.basename(stateFile)}.${suffix}.tmp`);
    fs.writeFileSync(tmpFile, `${JSON.stringify(pruned, null, 2)}\n`, "utf8");
    fs.renameSync(tmpFile, stateFile);
  } catch {
    if (tmpFile) {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}

function runPrototypePoll(cwd, repoRoot, env) {
  const worktreeRoot = resolveWorktreeRoot(cwd, repoRoot);
  const markerPath = path.join(worktreeRoot, ".prototype-mode");
  if (!fs.existsSync(markerPath)) {
    return "";
  }
  const pollScript = path.join(
    repoRoot,
    "scripts",
    "hooks",
    "prototype-mode-poll.sh"
  );
  if (!fs.existsSync(pollScript)) {
    return "";
  }
  return runCommandSafe("bash", [pollScript], {
    cwd: worktreeRoot,
    env: { ...env, CLAUDE_PROJECT_DIR: worktreeRoot },
    timeout: 3000,
    input: "",
  });
}

function handleSessionStartGuardStack(payload, options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const cwd = resolveCwd(payload, repoRoot);
  const canaryScript = path.join(
    repoRoot,
    ".claude",
    "hooks",
    "verify-guard-stack.cjs"
  );
  if (!fs.existsSync(canaryScript)) {
    return {};
  }
  const out = runCommandSafe(process.execPath, [canaryScript], {
    cwd,
    env: options.env || process.env,
    timeout: 3500,
    input: "",
  });
  return buildInjectResult([out]);
}

function handleSessionStartPrototype(payload, options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const cwd = resolveCwd(payload, repoRoot);
  const env = options.env || process.env;
  const out = runPrototypePoll(cwd, repoRoot, env);
  return buildInjectResult([out]);
}

function handleSessionStartChores(payload, options = {}) {
  if (isSubagent(payload)) {
    return {};
  }
  const repoRoot = options.repoRoot || REPO_ROOT;
  const cwd = resolveCwd(payload, repoRoot);
  const choresScript = path.join(
    repoRoot,
    ".claude",
    "hooks",
    "session-start-chores-nag.sh"
  );
  if (!fs.existsSync(choresScript)) {
    return {};
  }
  const forwardedInput = JSON.stringify({
    transcript_path: payload.transcriptPath || payload.transcript_path || "",
  });
  const out = runCommandSafe("bash", [choresScript], {
    cwd,
    env: options.env || process.env,
    timeout: typeof options.timeoutMs === "number" ? options.timeoutMs : 6000,
    input: forwardedInput,
  });
  return buildInjectResult([out]);
}

function handleSessionStartBdPrime(payload, options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const cwd = resolveCwd(payload, repoRoot);
  const env = options.env || process.env;
  const bdBin = options.bdBin || env.PINPOINT_BD_BIN || "bd";
  const out = runCommandSafe(bdBin, ["prime"], {
    cwd,
    env,
    timeout: typeof options.timeoutMs === "number" ? options.timeoutMs : 6000,
    input: "",
  });
  return buildInjectResult([out]);
}

function handleSessionStartWorktreeReap(payload, options = {}) {
  if (isSubagent(payload)) {
    return {};
  }
  const repoRoot = options.repoRoot || REPO_ROOT;
  const cwd = resolveCwd(payload, repoRoot);
  const worktreeRoot = resolveWorktreeRoot(cwd, repoRoot);
  const env = options.env || process.env;
  const reapScript = path.join(
    repoRoot,
    ".claude",
    "hooks",
    "session-start-worktree-reap.sh"
  );
  if (!fs.existsSync(reapScript)) {
    return {};
  }
  const out = runCommandSafe("bash", [reapScript], {
    cwd: worktreeRoot,
    env: { ...env, CLAUDE_PROJECT_DIR: worktreeRoot },
    timeout: typeof options.timeoutMs === "number" ? options.timeoutMs : 24000,
    input: "",
  });
  return buildInjectResult([out]);
}

function handlePostToolUiReminder(payload, options = {}) {
  try {
    if (!isPlainObject(payload)) return {};
    if (didToolCallFail(payload)) {
      return {};
    }
    const toolCall = payload.toolCall;
    if (!isPlainObject(toolCall) || toolCall.name !== "run_command") {
      return {};
    }
    const args = toolCall.args;
    if (!isPlainObject(args) || typeof args.CommandLine !== "string") {
      return {};
    }

    const repoRoot = options.repoRoot || REPO_ROOT;
    const cwd = resolveCwd(payload, repoRoot);
    const commitDir = findGitCommitDir(args.CommandLine, cwd);
    if (!commitDir) {
      return {};
    }

    const headSha = getHeadSha(commitDir);
    if (!headSha) {
      return {};
    }

    const uiPathsFile =
      options.uiPathsFile ||
      path.join(repoRoot, "scripts", "workflow", "ui-paths.txt");
    if (!branchTouchesUi(commitDir, { uiPathsFile })) {
      return {};
    }

    const stateFile = resolveUiStateFile(payload, options);
    const fallbackKey = resolveWorktreeRoot(cwd, repoRoot);
    const key = resolveConversationKey(payload, fallbackKey);
    const state = readUiState(stateFile);
    const existing = state[key];
    // If HEAD has not advanced since we already delivered a reminder for this
    // commit (e.g., an aborted/no-op commit whose error wasn't surfaced), do
    // not re-arm a duplicate reminder.
    if (
      isPlainObject(existing) &&
      existing.pending === false &&
      existing.headSha === headSha
    ) {
      return {};
    }
    state[key] = {
      pending: true,
      headSha,
      updatedAt: new Date().toISOString(),
    };
    writeUiState(stateFile, state);
  } catch {
    // Fail open: PostToolUse never breaks the tool result.
  }
  return {};
}

function handlePreInvocation(payload, options = {}) {
  const messages = [];
  const repoRoot = options.repoRoot || REPO_ROOT;
  const cwd = resolveCwd(payload, repoRoot);
  const env = options.env || process.env;

  // 1. Pending post-commit UI screenshot reminder (any invocationNum so it
  //    delivers immediately after `git commit`, before E2E edits).
  const stateFile = resolveUiStateFile(payload, options);
  if (fs.existsSync(stateFile)) {
    const fallbackKey = resolveWorktreeRoot(cwd, repoRoot);
    const key = resolveConversationKey(payload, fallbackKey);
    const state = readUiState(stateFile);
    const entry = state[key];
    if (isPlainObject(entry) && entry.pending === true) {
      state[key] = {
        ...entry,
        pending: false,
        deliveredAt: new Date().toISOString(),
      };
      writeUiState(stateFile, state);
      messages.push(UI_REMINDER_MESSAGE);
    }
  }

  // 2. Prototype-mode reminder: once per user turn (`invocationNum === 0`)
  //    while `.prototype-mode` exists (§7.3, hooks.md firing cadence).
  if (payload.invocationNum === 0) {
    const protoMsg = runPrototypePoll(cwd, repoRoot, env);
    if (protoMsg) {
      messages.push(protoMsg);
    }
  }

  return buildInjectResult(messages);
}

const MODE_HANDLERS = {
  "session-start-guard-stack": handleSessionStartGuardStack,
  "session-start-prototype": handleSessionStartPrototype,
  "session-start-chores": handleSessionStartChores,
  "session-start-bd-prime": handleSessionStartBdPrime,
  "session-start-worktree-reap": handleSessionStartWorktreeReap,
  "post-tool-ui-reminder": handlePostToolUiReminder,
  "pre-invocation": handlePreInvocation,
};

function handleRawInput(mode, rawInput, options = {}) {
  try {
    const handler = MODE_HANDLERS[mode];
    if (!handler) {
      return {};
    }
    let payload = {};
    if (typeof rawInput === "string" && rawInput.trim().length > 0) {
      const parsed = JSON.parse(rawInput);
      if (isPlainObject(parsed)) {
        payload = parsed;
      }
    }
    return handler(payload, options);
  } catch {
    return {};
  }
}

if (require.main === module) {
  const mode = process.argv[2] || "";
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
  });
  process.stdin.on("end", () => {
    const result = handleRawInput(mode, input);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  });
  process.stdin.on("error", () => {
    process.stdout.write("{}\n");
  });
}

module.exports = {
  MODE_HANDLERS,
  buildInjectResult,
  handlePostToolUiReminder,
  handlePreInvocation,
  handleRawInput,
  handleSessionStartBdPrime,
  handleSessionStartChores,
  handleSessionStartGuardStack,
  handleSessionStartPrototype,
  handleSessionStartWorktreeReap,
  isSubagent,
};
