#!/usr/bin/env node
"use strict";

// Antigravity PreToolUse hook: deterministically attribute agent-initiated `bd`
// (Beads) calls to the session's registered Huddle name (falling back to
// "Antigravity", never Tim's `git config user.name`).
//
// Spec: docs/feature-specs/agent-hooks-and-process.md (§9.1–9.2, §3.4–3.5).
//
// Contract (Antigravity PreToolUse):
//   stdin:  camelCase JSON payload with `toolCall: { name, args }`, `conversationId`, `cwd`
//   stdout: JSON `{ "decision": "allow", "overwrite"?: { "CommandLine": string } }`
//
// Failure posture: ALWAYS fail open (`{ "decision": "allow" }` without rewrite)
// on malformed stdin, non-`run_command` tools, or unexpected errors; fall back
// to `"Antigravity"` whenever Huddle lookup fails, times out, or returns an
// empty/unsafe name.

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { extractCommands } = require("./shell-command-parser.cjs");

const FALLBACK_ACTOR = "Antigravity";
const SAFE_NAME_RE = /^[A-Za-z0-9_-]+$/;
const WHOAMI_TIMEOUT_MS = 2500;

const SHELL_KEYWORD_PREFIX_RE =
  /^(?:(?:if|then|elif|else|fi|do|done|while|until|for|case|in|time)\b|[!{}](?:\s|$))/;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Resolve the Huddle actor name for `conversationId`, falling back to
 * `"Antigravity"` if unregistered, invalid, missing, or slow.
 */
function resolveActor(conversationId, cwd, options = {}) {
  if (
    typeof conversationId !== "string" ||
    !SAFE_NAME_RE.test(conversationId)
  ) {
    return FALLBACK_ACTOR;
  }

  const whoamiScript =
    options.whoamiScript ||
    process.env.PINPOINT_HUDDLE_WHOAMI ||
    path.join(os.homedir(), "Code", "huddle", "lib", "huddle-whoami.sh");

  if (!fs.existsSync(whoamiScript)) {
    return FALLBACK_ACTOR;
  }

  const timeout =
    typeof options.timeoutMs === "number"
      ? options.timeoutMs
      : WHOAMI_TIMEOUT_MS;

  try {
    const out = execFileSync("bash", [whoamiScript, "whoami", conversationId], {
      cwd,
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const candidate = out.trim();
    if (SAFE_NAME_RE.test(candidate)) {
      return candidate;
    }
  } catch {
    // Fail open to FALLBACK_ACTOR (never Tim's git config user.name).
  }

  return FALLBACK_ACTOR;
}

function hasActorFlag(argv) {
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") break;
    if (arg === "--actor" || arg.startsWith("--actor=")) {
      return true;
    }
  }
  return false;
}

/**
 * Return true if the raw simple-command segment already assigns `BEADS_ACTOR=`
 * before invoking `bd` (either as a shell env prefix or via `env BEADS_ACTOR=…`).
 */
function segmentHasBeadsActorEnv(raw) {
  if (typeof raw !== "string") return false;
  // Match `BEADS_ACTOR=` in leading assignment or `env ... BEADS_ACTOR=...` position
  // before the `bd` binary token.
  const match = raw.match(
    /^(?:[\s]*[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"(?:\\.|[^"\\])*"|\S*)\s+|[\s]*(?:[^\s/]+\/)?env(?:\s+(?:-\S+|[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"(?:\\.|[^"\\])*"|\S*)))*\s+)+/
  );
  if (!match) return false;
  return /(?:^|\s)BEADS_ACTOR=/.test(match[0]);
}

function segmentExportsBeadsActor(segment) {
  if (segment.cmdName !== "export") return false;
  for (let i = 1; i < segment.argv.length; i += 1) {
    const arg = segment.argv[i];
    if (arg === "--") continue;
    if (arg.startsWith("-")) continue;
    if (/^BEADS_ACTOR=/.test(arg)) return true;
  }
  return false;
}

/**
 * Determine whether `commandLine` invokes `bd` in at least one executable
 * segment that lacks both `--actor` and `BEADS_ACTOR=`.
 */
function needsBeadsActor(commandLine, cwd) {
  if (typeof commandLine !== "string" || commandLine.trim().length === 0) {
    return false;
  }

  const segments = extractCommands(commandLine, cwd);
  let exportedActor = false;

  for (const segment of segments) {
    if (segmentExportsBeadsActor(segment)) {
      exportedActor = true;
      continue;
    }
    if (segment.cmdName !== "bd") continue;
    if (exportedActor) continue;
    if (hasActorFlag(segment.argv)) continue;
    if (segmentHasBeadsActorEnv(segment.raw)) continue;
    return true;
  }

  return false;
}

/**
 * Check whether `commandLine` is a single simple command where prepending
 * `BEADS_ACTOR=<actor> ` directly applies to the `bd` invocation.
 */
function isSimpleSingleBdCommand(commandLine, segments) {
  if (segments.length !== 1) return false;
  if (segments[0].cmdName !== "bd") return false;
  const trimmed = commandLine.trimStart();
  if (trimmed.startsWith("#") || trimmed.startsWith("(")) return false;
  if (SHELL_KEYWORD_PREFIX_RE.test(trimmed)) return false;
  if (/[\n;&|]/.test(trimmed)) return false;
  if (/\$\(|`/.test(trimmed)) return false;
  return true;
}

/**
 * Return a rewritten CommandLine that sets `BEADS_ACTOR=<actor>` for all
 * unattributed `bd` invocations in `commandLine`.
 */
function injectBeadsActor(commandLine, actor, cwd) {
  const safeActor = SAFE_NAME_RE.test(actor) ? actor : FALLBACK_ACTOR;
  const segments = extractCommands(commandLine, cwd);
  if (isSimpleSingleBdCommand(commandLine, segments)) {
    return `BEADS_ACTOR=${safeActor} ${commandLine.trimStart()}`;
  }
  if (/[\n#]/.test(commandLine)) {
    return `(export BEADS_ACTOR=${safeActor};\n${commandLine}\n)`;
  }
  return `(export BEADS_ACTOR=${safeActor}; ${commandLine})`;
}

function evaluateBeadsActor(payload, options = {}) {
  try {
    if (!isPlainObject(payload)) {
      return { decision: "allow" };
    }

    const toolCall = payload.toolCall;
    if (!isPlainObject(toolCall) || toolCall.name !== "run_command") {
      return { decision: "allow" };
    }

    const args = toolCall.args;
    if (!isPlainObject(args) || typeof args.CommandLine !== "string") {
      return { decision: "allow" };
    }

    const cwd =
      typeof payload.cwd === "string" && payload.cwd.length > 0
        ? payload.cwd
        : Array.isArray(payload.workspacePaths) &&
            typeof payload.workspacePaths[0] === "string" &&
            payload.workspacePaths[0].length > 0
          ? payload.workspacePaths[0]
          : process.cwd();

    if (!needsBeadsActor(args.CommandLine, cwd)) {
      return { decision: "allow" };
    }

    const actor = resolveActor(payload.conversationId, cwd, options);
    const rewritten = injectBeadsActor(args.CommandLine, actor, cwd);
    return {
      decision: "allow",
      overwrite: {
        CommandLine: rewritten,
      },
    };
  } catch {
    return { decision: "allow" };
  }
}

function handleRawInput(rawInput, options = {}) {
  if (typeof rawInput !== "string" || rawInput.trim().length === 0) {
    return { decision: "allow" };
  }

  let payload;
  try {
    payload = JSON.parse(rawInput);
  } catch {
    return { decision: "allow" };
  }

  return evaluateBeadsActor(payload, options);
}

if (require.main === module) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
  });
  process.stdin.on("end", () => {
    const result = handleRawInput(input);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  });
  process.stdin.on("error", () => {
    process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
  });
}

module.exports = {
  FALLBACK_ACTOR,
  evaluateBeadsActor,
  handleRawInput,
  injectBeadsActor,
  needsBeadsActor,
  resolveActor,
};
