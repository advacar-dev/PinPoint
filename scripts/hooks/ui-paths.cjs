"use strict";

// Shared UI-path detection and reminder text used by both:
// - `.claude/hooks/ui-screenshot-reminder.cjs` (Claude Code PostToolUse)
// - `scripts/hooks/antigravity-nudges.cjs` (Antigravity PostToolUse + PreInvocation)
//
// Reads `scripts/workflow/ui-paths.txt` (one extended regex per line) — the same
// source of truth used by the `pinpoint-gate` GitHub App check (§7.4).

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { extractCommands } = require("./shell-command-parser.cjs");
const { parseGitCommand } = require("./main-worktree-branch-switch.cjs");

const DEFAULT_UI_PATHS_FILE = path.resolve(
  __dirname,
  "..",
  "workflow",
  "ui-paths.txt"
);

const UI_REMINDER_MESSAGE =
  "UI-touching change — before updating E2E tests, capture screenshots with " +
  "`node scripts/workflow/pr-screenshots.mjs`, send the PNGs to Tim in chat " +
  "(and offer to start the dev server so he can look live), and get his UI " +
  'approval via a GitHub PR Approve review. The PR\'s "pinpoint-gate" check waits for it. ' +
  "Request his review only once the PR is ready (pinpoint-pr-workflow skill §3.5).";

function loadUiGlobs(uiPathsFile = DEFAULT_UI_PATHS_FILE) {
  return fs
    .readFileSync(uiPathsFile, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => new RegExp(line, "i"));
}

/**
 * Return the effective directory of the last `git commit` command segment in
 * `commandLine` (skipping `--dry-run`), or `null` if no `git commit` runs.
 */
function findGitCommitDir(commandLine, cwd) {
  if (typeof commandLine !== "string" || commandLine.trim().length === 0) {
    return null;
  }

  let commitDir = null;
  for (const segment of extractCommands(commandLine, cwd)) {
    if (segment.cmdName !== "git") continue;
    const { subcommand, subArgs, effectiveDir } = parseGitCommand(
      segment.tokens,
      segment.cwd
    );
    if (subcommand !== "commit") continue;
    if (subArgs.includes("--dry-run")) continue;
    commitDir = effectiveDir || cwd;
  }
  return commitDir;
}

/**
 * Return true if `git diff --name-only origin/main...HEAD` in `cwd` touches
 * any pattern listed in `uiPathsFile`. Fails open (`false`) on any git or IO error.
 */
function branchTouchesUi(cwd, options = {}) {
  const uiPathsFile = options.uiPathsFile || DEFAULT_UI_PATHS_FILE;
  const timeout =
    typeof options.timeoutMs === "number" ? options.timeoutMs : 5000;

  let changedFiles;
  try {
    const out = execFileSync(
      "git",
      ["diff", "--name-only", "origin/main...HEAD"],
      {
        cwd,
        encoding: "utf8",
        timeout,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    changedFiles = out.split("\n").filter(Boolean);
  } catch {
    return false;
  }

  let globs;
  try {
    globs = loadUiGlobs(uiPathsFile);
  } catch {
    return false;
  }

  return changedFiles.some((file) => globs.some((re) => re.test(file)));
}

function getHeadSha(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}

module.exports = {
  DEFAULT_UI_PATHS_FILE,
  UI_REMINDER_MESSAGE,
  branchTouchesUi,
  findGitCommitDir,
  getHeadSha,
  loadUiGlobs,
};
