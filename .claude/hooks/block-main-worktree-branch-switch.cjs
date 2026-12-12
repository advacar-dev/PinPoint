#!/usr/bin/env node
// PreToolUse (Bash) hook: blocks `git checkout|switch <anything but main>` in the
// MAIN worktree, which is read-only and stays on `main` (AGENTS.md §2.2.5).
// Core detection logic lives in `scripts/hooks/main-worktree-branch-switch.cjs`
// and is shared with the Antigravity PreToolUse safety guard.

const {
  findBranchSwitch,
  formatBranchSwitchBlockMessage,
} = require("../../scripts/hooks/main-worktree-branch-switch.cjs");

let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let payload = {};
  try {
    payload = JSON.parse(input) ?? {};
  } catch {
    // Malformed payload → allow (preserves existing Claude Code hook contract).
  }
  const cwd = payload.cwd || process.cwd();
  const detail =
    payload.tool_name === "Bash"
      ? findBranchSwitch(String(payload.tool_input?.command ?? ""), cwd)
      : "";
  if (!detail) return;
  console.error(formatBranchSwitchBlockMessage(detail));
  process.exitCode = 2;
});
