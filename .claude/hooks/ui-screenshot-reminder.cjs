#!/usr/bin/env node
// .claude/hooks/ui-screenshot-reminder.cjs
// PostToolUse hook (Bash): non-blocking reminder to get Tim's UI approval.
//
// Fires on `git commit`. If the branch's cumulative diff vs origin/main touches
// a UI glob, returns one reminder as additionalContext. Always exits 0 — this is a
// nudge, not a gate. No network calls beyond the already-local `git diff`
// (which reads git's local knowledge of origin/main — it does not fetch).
//
// UI-touching changes need Tim's visual sign-off before E2E work: capture local
// screenshots, send them to him in chat, and the PR's "pinpoint-gate" check waits
// for his native GitHub Approve review (see pinpoint-pr-workflow skill).

const path = require("node:path");
const {
  UI_REMINDER_MESSAGE,
  branchTouchesUi,
  findGitCommitDir,
} = require(path.join(__dirname, "..", "..", "scripts", "hooks", "ui-paths.cjs"));

let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    process.exit(0);
  }

  const tool = payload.tool_name || "";
  if (tool !== "Bash") {
    process.exit(0);
  }

  const cmd = String((payload.tool_input && payload.tool_input.command) || "");
  // Determine cwd for the git call — prefer the payload's cwd (worktree-aware).
  const cwd = payload.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const commitDir = findGitCommitDir(cmd, cwd);
  if (!commitDir) {
    process.exit(0);
  }

  if (!branchTouchesUi(commitDir)) {
    process.exit(0);
  }

  // PostToolUse stderr is never shown to the model; additionalContext is.
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: UI_REMINDER_MESSAGE,
      },
    })
  );
  process.exit(0);
});
