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

function writeUiState(stateFile, state) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch {
    // Fail open: a write failure never breaks a hook.
  }
}

function runPrototypePoll(cwd, repoRoot, env) {
  const markerPath = path.join(cwd, ".prototype-mode");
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
    cwd,
    env: { ...env, CLAUDE_PROJECT_DIR: cwd },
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
    cwd,
    env: { ...env, CLAUDE_PROJECT_DIR: cwd },
    timeout: typeof options.timeoutMs === "number" ? options.timeoutMs : 24000,
    input: "",
  });
  return buildInjectResult([out]);
}

function handlePostToolUiReminder(payload, options = {}) {
  try {
    if (!isPlainObject(payload)) return {};
    if (typeof payload.error === "string" && payload.error.trim().length > 0) {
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

    const uiPathsFile =
      options.uiPathsFile ||
      path.join(repoRoot, "scripts", "workflow", "ui-paths.txt");
    if (!branchTouchesUi(commitDir, { uiPathsFile })) {
      return {};
    }

    const stateFile = resolveUiStateFile(payload, options);
    const key = resolveConversationKey(payload, commitDir);
    const state = readUiState(stateFile);
    state[key] = {
      pending: true,
      headSha: getHeadSha(commitDir),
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
    const key = resolveConversationKey(payload, cwd);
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
