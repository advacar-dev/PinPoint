"use strict";

// Shared main-worktree branch-switch detector used by both:
// - `.claude/hooks/block-main-worktree-branch-switch.cjs` (Claude Code PreToolUse)
// - `scripts/hooks/antigravity-safety-guard.cjs` (Antigravity PreToolUse)
//
// Blocks `git checkout|switch <anything but main>` in the MAIN worktree, which
// is read-only and stays on `main` (AGENTS.md §2.2.5; incident 2026-05-31: a
// later `git merge` advanced the wrong branch there).
//
// Allowed: file restores (`git checkout [<ref>] -- <paths>`, `--theirs`/`--ours`/`-p`,
// `git checkout .`), staying on `main`, linked worktrees, unresolvable `cd`
// targets (`$`, `~`, backticks), heredoc/quoted prose, and git errors.

const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { extractCommands } = require("./shell-command-parser.cjs");

// Flags that leave `main` even without a positional target.
const MOVES = new Set([
  "-",
  "-b",
  "-B",
  "-c",
  "-C",
  "--create",
  "--orphan",
  "--detach",
]);
// Flags that only make sense with paths, so the command restores files.
const FILE_FLAGS = new Set([
  "--",
  "--theirs",
  "--ours",
  "-p",
  "--patch",
  "--pathspec-from-file",
]);

// Git global options before the subcommand that consume a separate argument.
const GIT_GLOBAL_OPTS_WITH_ARG = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

/**
 * Parse `git [global-opts] <subcommand> [subArgs...]` from a command's tokens.
 * Tracks `-C <path>` directories relative to `baseCwd`.
 *
 * @param {Array<{ value: string, quoted: boolean, dynamic: boolean }>} tokens
 * @param {string | null} baseCwd
 * @returns {{ subcommand: string | null, subArgs: string[], effectiveDir: string | null }}
 */
function parseGitCommand(tokens, baseCwd) {
  let effectiveDir = baseCwd;
  let i = 1;

  while (i < tokens.length) {
    const tok = tokens[i];
    const arg = tok.value;

    if (arg === "-C" && i + 1 < tokens.length) {
      const target = tokens[i + 1];
      if (target.dynamic) {
        effectiveDir = null;
      } else if (path.isAbsolute(target.value)) {
        effectiveDir = path.resolve(target.value);
      } else if (effectiveDir) {
        effectiveDir = path.resolve(effectiveDir, target.value);
      }
      i += 2;
      continue;
    }

    if (arg.startsWith("-C") && arg.length > 2) {
      const dirVal = arg.slice(2);
      if (tok.dynamic) {
        effectiveDir = null;
      } else if (path.isAbsolute(dirVal)) {
        effectiveDir = path.resolve(dirVal);
      } else if (effectiveDir) {
        effectiveDir = path.resolve(effectiveDir, dirVal);
      }
      i += 1;
      continue;
    }

    if (GIT_GLOBAL_OPTS_WITH_ARG.has(arg)) {
      i += 2;
      continue;
    }

    if (arg.startsWith("-")) {
      i += 1;
      continue;
    }

    return {
      subcommand: arg,
      subArgs: tokens.slice(i + 1).map((t) => t.value),
      effectiveDir,
    };
  }

  return { subcommand: null, subArgs: [], effectiveDir };
}

// MAIN worktree ⟺ git-dir === git-common-dir (also true from a subdirectory).
function isMainWorktree(cwd) {
  try {
    const opts = { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };
    const out = execFileSync(
      "git",
      ["rev-parse", "--git-dir", "--git-common-dir"],
      opts
    );
    const [gitDir, commonDir] = out.trim().split("\n");
    return path.resolve(cwd, gitDir) === path.resolve(cwd, commonDir);
  } catch {
    return false;
  }
}

/**
 * Return the offending `git checkout|switch ...` text if the command switches
 * branches or detaches HEAD in the MAIN worktree, or "" when allowed.
 */
function findBranchSwitch(command, cwd) {
  const mainCheckCache = new Map();
  const checkMain = (dir) => {
    if (!dir) return false;
    if (mainCheckCache.has(dir)) return mainCheckCache.get(dir);
    const result = isMainWorktree(dir);
    mainCheckCache.set(dir, result);
    return result;
  };

  for (const segment of extractCommands(command, cwd)) {
    if (segment.cmdName !== "git") continue;
    const { subcommand, subArgs, effectiveDir } = parseGitCommand(
      segment.tokens,
      segment.cwd
    );
    if (subcommand !== "checkout" && subcommand !== "switch") continue;
    if (
      subArgs.some(
        (a) => FILE_FLAGS.has(a) || a.startsWith("--pathspec-from-file=")
      )
    )
      continue;

    const target = subArgs.find((a) => !a.startsWith("-"));
    if (target === ".") continue;
    const movesOffMain =
      subArgs.some(
        (a) => MOVES.has(a) || (subcommand === "switch" && a === "-d")
      ) ||
      (target && target !== "main");
    if (!movesOffMain) continue;

    if (effectiveDir && checkMain(effectiveDir)) {
      return segment.raw;
    }
  }

  return "";
}

function formatBranchSwitchBlockMessage(detail) {
  return (
    `Branch switch blocked in the MAIN worktree: ${detail}. The root checkout is read-only and stays on \`main\` ` +
    `(AGENTS.md §2.2.5) — switching it off main lets a later \`git merge\` advance the wrong branch and clobber ` +
    `another session's state. Restoring files? Use \`git checkout -- <paths>\` or \`git restore\`. ` +
    `Do branch work in a dedicated worktree: ` +
    `\`git worktree add --no-track -b <branch> <path> origin/main\`, or dispatch an Agent(isolation:"worktree").`
  );
}

module.exports = {
  findBranchSwitch,
  formatBranchSwitchBlockMessage,
  isMainWorktree,
  parseGitCommand,
};
