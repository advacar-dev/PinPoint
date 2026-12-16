#!/usr/bin/env node
"use strict";

// Antigravity PreToolUse safety guard — enforces parity with PinPoint's
// `.claude/settings.json` guard stack across all four guard groups:
//   1. Main-worktree branch-switch blocker (deny, fail-closed)
//   2. Merge-channel & checkout denies + `.claude/settings.json` parity denies (deny, fail-closed)
//   3. Prod-Supabase confirmation gates per CORE-SEC-010 (force_ask)
//   4. Destructive Git/system confirmation gates (ask)
//
// Contract (Antigravity PreToolUse):
//   stdin:  camelCase JSON payload with `toolCall: { name, args }` and `cwd`
//   stdout: JSON `{ "decision": "allow" | "deny" | "ask" | "force_ask", "reason"?: string }`
//
// Failure posture: ALWAYS fail closed (`decision: "deny"`) on empty stdin,
// malformed JSON, missing required fields, or any internal error.

const path = require("node:path");
const { extractCommands } = require("./shell-command-parser.cjs");
const {
  findBranchSwitch,
  formatBranchSwitchBlockMessage,
  parseGitCommand,
} = require("./main-worktree-branch-switch.cjs");

const DENIED_MCP_TOOLS = new Set([
  "merge_pull_request",
  "enable_pr_auto_merge",
  "deploy_to_vercel",
]);

// Prod-mutating Supabase MCP tools (CORE-SEC-010). Per CORE-SEC-010, the 11
// non-`create_branch` tools match any MCP server name so a server rename never
// leaves a write tool unprompted; `create_branch` is scoped to Supabase/UUID
// servers so GitHub's `create_branch` stays allowed. Read-only tools (`list_*`,
// `get_*`, `search_docs`, `generate_typescript_types`) stay `allow`.
const SUPABASE_ANY_SERVER_WRITE_MCP_TOOLS = new Set([
  "execute_sql",
  "apply_migration",
  "deploy_edge_function",
  "create_edge_function_secret",
  "pause_project",
  "restore_project",
  "create_project",
  "delete_branch",
  "merge_branch",
  "rebase_branch",
  "reset_branch",
]);

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EAGER_MCP_DENY_RE =
  /^mcp_.+(?:__|_)(merge_pull_request|enable_pr_auto_merge|deploy_to_vercel)$/;
const EAGER_MCP_ANY_SERVER_WRITE_RE = new RegExp(
  `^mcp_(.+?)(?:__|_)(${[...SUPABASE_ANY_SERVER_WRITE_MCP_TOOLS].join("|")})$`
);
const EAGER_MCP_CREATE_BRANCH_RE = /^mcp_(.+?)(?:__|_)create_branch$/;

const GH_API_PULLS_MERGE_RE = /pulls\/[^/\s]+\/merge(?:\b|$|[?#])/i;

const GH_OPTS_WITH_ARG = new Set(["-R", "--repo", "--hostname"]);
const VERCEL_OPTS_WITH_ARG = new Set([
  "-t",
  "--token",
  "-S",
  "--scope",
  "-A",
  "--local-config",
  "-Q",
  "--global-config",
  "--cwd",
  "-b",
  "--build-env",
  "-e",
  "--env",
  "-m",
  "--meta",
  "--regions",
  "--target",
]);
const PROD_MIGRATION_SCRIPT_RE =
  /(?:^|\/)scripts\/(?:migrate-production|mark-migration-applied)\.ts$/;
const SUPABASE_OPTS_WITH_ARG = new Set([
  "--workdir",
  "--profile",
  "--dns-resolver",
  "--network-id",
]);
const DOCKER_OPTS_WITH_ARG = new Set([
  "-H",
  "--host",
  "-c",
  "--context",
  "--config",
  "-l",
  "--log-level",
  "--tlscacert",
  "--tlscert",
  "--tlskey",
]);
const XARGS_OPTS_WITH_ARG = new Set([
  "-a",
  "-d",
  "-E",
  "-I",
  "-J",
  "-L",
  "-l",
  "-n",
  "-P",
  "-s",
  "--arg-file",
  "--delimiter",
  "--eof",
  "--replace",
  "--max-lines",
  "--max-args",
  "--max-procs",
  "--max-chars",
]);
const GIT_PUSH_OPTS_WITH_ARG = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSupabaseServer(serverName) {
  if (typeof serverName !== "string" || serverName.length === 0) return false;
  const cleaned = serverName.replace(/^_+/, "");
  return /supabase/i.test(cleaned) || UUID_RE.test(cleaned);
}

/**
 * Extract positional subcommands from a CLI invocation while skipping leading
 * options (some of which take a separate argument).
 */
function extractSubcommands(argv, optsWithArg, count) {
  const subs = [];
  let i = 1;
  while (i < argv.length && subs.length < count) {
    const arg = argv[i];
    if (arg === "--") break;
    if (optsWithArg.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith("-")) {
      i += 1;
      continue;
    }
    subs.push({ value: arg, index: i });
    i += 1;
  }
  return subs;
}

function hasRmRecursiveAndForce(args) {
  let hasRecursive = false;
  let hasForce = false;

  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--recursive") {
      hasRecursive = true;
    } else if (arg === "--force") {
      hasForce = true;
    } else if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 1) {
      const flags = arg.slice(1);
      if (flags.includes("r") || flags.includes("R")) hasRecursive = true;
      if (flags.includes("f")) hasForce = true;
    }
  }

  return hasRecursive && hasForce;
}

function checkGhCommand(argv) {
  const subs = extractSubcommands(argv, GH_OPTS_WITH_ARG, 2);
  const sub1 = subs[0]?.value;
  const sub2 = subs[1]?.value;

  if (!sub1) return null;

  if (sub1 === "co") {
    return {
      decision: "deny",
      reason:
        "`gh co` switches this worktree onto a PR branch. Use `gh pr diff` / `gh pr view`, or create a dedicated worktree with `git worktree add`.",
    };
  }

  if (sub1 === "pr") {
    if (sub2 === "checkout" || sub2 === "co") {
      return {
        decision: "deny",
        reason:
          "`gh pr checkout` / `gh pr co` switches this worktree onto a PR branch. Use `gh pr diff` / `gh pr view`, or create a dedicated worktree with `git worktree add`.",
      };
    }

    if (sub2 === "merge") {
      const rest = argv.slice(subs[1].index + 1);
      for (const arg of rest) {
        if (arg === "--") break;
        if (arg === "--admin" || arg.startsWith("--admin=")) {
          return {
            decision: "deny",
            reason:
              "`gh pr merge --admin` is blocked (AGENTS.md §2.2.6): never bypass GitHub ruleset gates with `--admin`. Fix the unmet gate instead.",
          };
        }
      }
    }

    if (sub2 === "update-branch") {
      const rest = argv.slice(subs[1].index + 1);
      for (const arg of rest) {
        if (arg === "--") break;
        if (arg === "--rebase" || arg.startsWith("--rebase=")) {
          return {
            decision: "deny",
            reason:
              "`gh pr update-branch --rebase` is blocked (AGENTS.md §2.2.4): sync branches with merge (`gh pr update-branch`), never rebase.",
          };
        }
      }
    }
  }

  if (sub1 === "api") {
    const rest = argv.slice(subs[0].index + 1);
    for (const arg of rest) {
      if (GH_API_PULLS_MERGE_RE.test(arg)) {
        return {
          decision: "deny",
          reason:
            "Raw GitHub merge API calls (`pulls/*/merge`) are blocked (AGENTS.md §2.2.6). Enqueue PRs via `github-pinpoint-mq` (`enqueue_pull_request`).",
        };
      }
      if (arg.includes("mergePullRequest")) {
        return {
          decision: "deny",
          reason:
            "Raw GitHub GraphQL merge mutation (`mergePullRequest`) is blocked (AGENTS.md §2.2.6). Enqueue PRs via `github-pinpoint-mq` (`enqueue_pull_request`).",
        };
      }
      if (arg.includes("enablePullRequestAutoMerge")) {
        return {
          decision: "deny",
          reason:
            "Raw GitHub GraphQL auto-merge mutation (`enablePullRequestAutoMerge`) is blocked (AGENTS.md §2.2.6). Use `github-pinpoint` / `github-pinpoint-mq` MCP instead.",
        };
      }
      if (arg.includes("pending_deployments")) {
        return {
          decision: "deny",
          reason:
            "Direct `pending_deployments` API calls are blocked. Approving environment deployments is an owner-only action.",
        };
      }
    }
  }

  if (sub1 === "issue" && sub2 === "delete") {
    return {
      decision: "deny",
      reason: "`gh issue delete` is blocked by PinPoint safety policy.",
    };
  }

  if (sub1 === "repo" && sub2 === "delete") {
    return {
      decision: "deny",
      reason: "`gh repo delete` is blocked by PinPoint safety policy.",
    };
  }

  return null;
}

function checkSupabaseCommand(argv) {
  const subs = extractSubcommands(argv, SUPABASE_OPTS_WITH_ARG, 3);
  const sub1 = subs[0]?.value;
  const sub2 = subs[1]?.value;
  const sub3 = subs[2]?.value;

  if (!sub1) return null;

  if (sub1 === "db" && sub2 === "push") {
    return {
      decision: "deny",
      reason:
        "`supabase db push` is blocked (CORE-SEC-010): `pinpoint-prod` is the only Supabase project and PITR is off. Use Drizzle migrations instead.",
    };
  }

  if (sub1 === "projects" && sub2 === "delete") {
    return {
      decision: "deny",
      reason:
        "`supabase projects delete` is blocked (CORE-SEC-010): deleting the production Supabase project is unrecoverable.",
    };
  }

  if (sub1 === "stop") {
    const rest = argv.slice(subs[0].index + 1);
    if (rest.some((arg) => arg === "--all")) {
      return {
        decision: "deny",
        reason:
          "`supabase stop --all` is blocked (AGENTS.md §4 Process safety): it stops other agents' isolated stacks. Use worktree-local `pnpm supabase:stop` instead.",
      };
    }
  }

  if (sub1 === "db" && sub2 === "reset") {
    return {
      decision: "force_ask",
      reason:
        "`supabase db reset` requires confirmation (CORE-SEC-010): verify it targets the local stack and never `--linked` / production.",
    };
  }

  if (sub1 === "db" && sub2 === "remote" && sub3 === "commit") {
    return {
      decision: "force_ask",
      reason:
        "`supabase db remote commit` targets the remote production Supabase project and requires confirmation (CORE-SEC-010).",
    };
  }

  if (sub1 === "migration" && sub2 === "repair") {
    return {
      decision: "force_ask",
      reason:
        "`supabase migration repair` mutates migration history and requires confirmation (CORE-SEC-010).",
    };
  }

  if (sub1 === "branches" && sub2 === "delete") {
    return {
      decision: "force_ask",
      reason:
        "`supabase branches delete` deletes a Supabase branch and requires confirmation (CORE-SEC-010).",
    };
  }

  return null;
}

function checkVercelCommand(argv) {
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") break;
    if (arg === "--prod" || arg === "--target=production") {
      return {
        decision: "deny",
        reason:
          "`vercel --prod` / `--target production` is blocked: `deploy-gate.yml` owns production Vercel deployments.",
      };
    }
    if (arg === "--target" && argv[i + 1] === "production") {
      return {
        decision: "deny",
        reason:
          "`vercel --target production` is blocked: `deploy-gate.yml` owns production Vercel deployments.",
      };
    }
  }

  const subs = extractSubcommands(argv, VERCEL_OPTS_WITH_ARG, 2);
  const sub1 = subs[0]?.value;
  const sub2 = subs[1]?.value;

  if (!sub1) return null;

  if (sub1 === "promote") {
    return {
      decision: "deny",
      reason:
        "`vercel promote` is blocked: `deploy-gate.yml` owns production promotions.",
    };
  }

  if (sub1 === "rollback") {
    return {
      decision: "deny",
      reason:
        "`vercel rollback` is blocked: production rollbacks are owned by `deploy-gate.yml` or Tim directly.",
    };
  }

  if (sub1 === "alias" && sub2 !== "ls" && sub2 !== "list") {
    return {
      decision: "deny",
      reason:
        "`vercel alias` mutations are blocked: `deploy-gate.yml` owns production domain assignments.",
    };
  }

  if (
    sub1 === "env" &&
    (sub2 === "add" || sub2 === "rm" || sub2 === "remove" || sub2 === "update")
  ) {
    const rest = argv.slice(subs[1].index + 1).map((a) => a.toLowerCase());
    const targetsProd = rest.includes("production");
    const targetsNonProdOnly =
      !targetsProd &&
      (rest.includes("development") || rest.includes("preview"));
    if (targetsProd || !targetsNonProdOnly) {
      return {
        decision: "deny",
        reason: `\`vercel env ${sub2}\` targeting production (or unspecified environment) is blocked: agents must not mutate production Vercel configuration.`,
      };
    }
  }

  if (
    sub1 === "domains" &&
    (sub2 === "add" ||
      sub2 === "rm" ||
      sub2 === "remove" ||
      sub2 === "buy" ||
      sub2 === "move" ||
      sub2 === "transfer-in")
  ) {
    return {
      decision: "deny",
      reason: `\`vercel domains ${sub2}\` is blocked: agents must not mutate production Vercel domains.`,
    };
  }

  if (sub1 === "project" && (sub2 === "rm" || sub2 === "remove")) {
    return {
      decision: "deny",
      reason: `\`vercel project ${sub2}\` is blocked: agents must not delete Vercel projects.`,
    };
  }

  return null;
}

function checkProductionMigrationCommand(cmdName, argv) {
  if (cmdName === "pnpm" || cmdName === "npm") {
    const subs = extractSubcommands(
      argv,
      new Set(["-C", "--dir", "--filter"]),
      2
    );
    const sub1 = subs[0]?.value;
    const sub2 = subs[1]?.value;
    if (
      sub1 === "migrate:production" ||
      (sub1 === "run" && sub2 === "migrate:production")
    ) {
      return {
        decision: "deny",
        reason:
          "`migrate:production` is blocked locally: `deploy-gate.yml` owns production database migrations.",
      };
    }
  }

  if (cmdName === "tsx" || cmdName === "node") {
    for (const arg of argv.slice(1)) {
      if (arg === "--") break;
      if (PROD_MIGRATION_SCRIPT_RE.test(arg)) {
        return {
          decision: "deny",
          reason: `Direct execution of \`${arg}\` is blocked: \`deploy-gate.yml\` owns production database migrations.`,
        };
      }
    }
  }

  return null;
}

function checkDockerCommand(argv) {
  const subs = extractSubcommands(argv, DOCKER_OPTS_WITH_ARG, 2);
  const sub1 = subs[0]?.value;
  const sub2 = subs[1]?.value;

  if (sub1 === "rm" || (sub1 === "container" && sub2 === "rm")) {
    return {
      decision: "ask",
      reason:
        "`docker rm` removes containers (which may belong to another worktree or agent) and requires confirmation (AGENTS.md §4).",
    };
  }

  if (sub1 === "volume" && sub2 === "rm") {
    return {
      decision: "ask",
      reason:
        "`docker volume rm` permanently deletes Docker volumes and requires confirmation (AGENTS.md §4).",
    };
  }

  return null;
}

function checkXargsCommand(argv) {
  let i = 1;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "--") {
      i += 1;
      break;
    }
    if (XARGS_OPTS_WITH_ARG.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }

  if (i >= argv.length) return null;
  const utilName = path.posix.basename(argv[i]);
  const utilArgs = argv.slice(i + 1);

  if (utilName === "pkill" || utilName === "killall") {
    return {
      decision: "deny",
      reason: `\`xargs ${utilName}\` is blocked (AGENTS.md §4 Process safety): broad process kills affect parallel agent sessions.`,
    };
  }

  if (utilName === "kill") {
    return {
      decision: "ask",
      reason:
        "`xargs kill` terminates processes and requires confirmation (AGENTS.md §4 Process safety; use `pnpm run dev:stop` for worktree Next.js servers).",
    };
  }

  if (utilName === "rm" && hasRmRecursiveAndForce(utilArgs)) {
    return {
      decision: "ask",
      reason:
        "`xargs rm -rf` recursively force-deletes files and requires confirmation.",
    };
  }

  return null;
}

function checkGitDestructiveCommand(segment) {
  const { subcommand, subArgs } = parseGitCommand(segment.tokens, segment.cwd);
  if (!subcommand) return null;

  if (subcommand === "rebase") {
    return {
      decision: "ask",
      reason:
        "`git rebase` rewrites history (AGENTS.md §2.2.4 prefers merge over rebase) and requires confirmation.",
    };
  }

  if (subcommand === "reset") {
    for (const arg of subArgs) {
      if (arg === "--") break;
      if (arg === "--hard") {
        return {
          decision: "ask",
          reason:
            "`git reset --hard` permanently discards uncommitted changes and requires confirmation.",
        };
      }
    }
  }

  if (subcommand === "clean") {
    return {
      decision: "ask",
      reason:
        "`git clean` permanently removes untracked files and requires confirmation.",
    };
  }

  if (subcommand === "branch") {
    let hasDelete = false;
    let hasForce = false;
    for (const arg of subArgs) {
      if (arg === "--") break;
      if (
        arg === "-D" ||
        (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("D"))
      ) {
        return {
          decision: "ask",
          reason:
            "`git branch -D` force-deletes a branch and requires confirmation.",
        };
      }
      if (arg === "-d" || arg === "--delete") hasDelete = true;
      if (arg === "-f" || arg === "--force") hasForce = true;
    }
    if (hasDelete && hasForce) {
      return {
        decision: "ask",
        reason:
          "`git branch --delete --force` force-deletes a branch and requires confirmation.",
      };
    }
  }

  if (subcommand === "push") {
    let positionalCount = 0;
    for (let i = 0; i < subArgs.length; i += 1) {
      const arg = subArgs[i];
      if (arg === "--") break;
      if (GIT_PUSH_OPTS_WITH_ARG.has(arg)) {
        i += 1;
        continue;
      }
      if (
        arg === "--force" ||
        arg === "--force-with-lease" ||
        arg.startsWith("--force-with-lease=")
      ) {
        return {
          decision: "ask",
          reason:
            "`git push --force` / `--force-with-lease` rewrites remote history and requires confirmation.",
        };
      }
      if (
        arg.startsWith("-") &&
        !arg.startsWith("--") &&
        !arg.startsWith("-o") &&
        /^-[a-zA-Z]*f[a-zA-Z]*$/.test(arg)
      ) {
        return {
          decision: "ask",
          reason:
            "`git push -f` force-pushes remote history and requires confirmation.",
        };
      }
      if (!arg.startsWith("-")) {
        positionalCount += 1;
        if (positionalCount >= 2 && arg.startsWith("+")) {
          return {
            decision: "ask",
            reason:
              "`git push` with a `+` refspec force-updates remote history and requires confirmation.",
          };
        }
      }
    }
  }

  return null;
}

function checkSegment(segment) {
  const { cmdName, argv } = segment;

  // Hard system/process denies (`.claude/settings.json` parity)
  if (cmdName === "pkill" || cmdName === "killall") {
    return {
      decision: "deny",
      reason: `\`${cmdName}\` is blocked (AGENTS.md §4 Process safety): broad process kills affect parallel agent sessions.`,
    };
  }
  if (cmdName === "shutdown" || cmdName === "reboot") {
    return {
      decision: "deny",
      reason: `\`${cmdName}\` is blocked by PinPoint safety policy.`,
    };
  }
  if (cmdName === "mkfs" || cmdName.startsWith("mkfs.")) {
    return {
      decision: "deny",
      reason: `\`${cmdName}\` is blocked by PinPoint safety policy.`,
    };
  }

  if (cmdName === "gh") return checkGhCommand(argv);
  if (cmdName === "supabase") return checkSupabaseCommand(argv);
  if (cmdName === "vercel" || cmdName === "vc") return checkVercelCommand(argv);
  if (
    cmdName === "pnpm" ||
    cmdName === "npm" ||
    cmdName === "tsx" ||
    cmdName === "node"
  ) {
    const migrationVerdict = checkProductionMigrationCommand(cmdName, argv);
    if (migrationVerdict) return migrationVerdict;
  }
  if (cmdName === "docker") return checkDockerCommand(argv);
  if (cmdName === "xargs") return checkXargsCommand(argv);
  if (cmdName === "git") return checkGitDestructiveCommand(segment);

  if (cmdName === "rm" && hasRmRecursiveAndForce(argv.slice(1))) {
    return {
      decision: "ask",
      reason:
        "`rm -rf` / `rm -fr` recursively force-deletes paths and requires confirmation.",
    };
  }

  if (cmdName === "kill") {
    return {
      decision: "ask",
      reason:
        "`kill` terminates processes and requires confirmation (AGENTS.md §4 Process safety; use `pnpm run dev:stop` for worktree Next.js servers).",
    };
  }

  return null;
}

function evaluateRunCommand(commandLine, cwd) {
  // Guard Group 1: Main-worktree branch-switch blocker (deny).
  const branchSwitch = findBranchSwitch(commandLine, cwd);
  if (branchSwitch) {
    return {
      decision: "deny",
      reason: formatBranchSwitchBlockMessage(branchSwitch),
    };
  }

  // Guard Groups 2, 3, 4: evaluate every executable segment;
  // precedence is `deny > force_ask > ask > allow`.
  let firstForceAsk = null;
  let firstAsk = null;
  for (const segment of extractCommands(commandLine, cwd)) {
    const verdict = checkSegment(segment);
    if (!verdict) continue;
    if (verdict.decision === "deny") return verdict;
    if (verdict.decision === "force_ask" && !firstForceAsk) {
      firstForceAsk = verdict;
    } else if (verdict.decision === "ask" && !firstAsk) {
      firstAsk = verdict;
    }
  }

  return firstForceAsk ?? firstAsk ?? { decision: "allow" };
}

function evaluateCallMcpTool(args) {
  if (!isPlainObject(args)) {
    return {
      decision: "deny",
      reason:
        "PinPoint safety guard failed closed: missing `call_mcp_tool` args object.",
    };
  }

  const toolName = args.ToolName ?? args.toolName;
  const serverName = args.ServerName ?? args.serverName;

  if (typeof toolName !== "string" || toolName.trim().length === 0) {
    return {
      decision: "deny",
      reason:
        "PinPoint safety guard failed closed: missing `call_mcp_tool` `ToolName`.",
    };
  }
  if (typeof serverName !== "string" || serverName.trim().length === 0) {
    return {
      decision: "deny",
      reason:
        "PinPoint safety guard failed closed: missing or invalid `call_mcp_tool` `ServerName`.",
    };
  }

  if (DENIED_MCP_TOOLS.has(toolName)) {
    const detail =
      toolName === "deploy_to_vercel"
        ? "direct Vercel production deployments via MCP are blocked (`deploy-gate.yml` owns prod deploys)."
        : "raw MCP merge channels stay denied (AGENTS.md §2.2.6). Use `github-pinpoint-mq` (`enqueue_pull_request`) instead.";
    return {
      decision: "deny",
      reason: `MCP tool \`${toolName}\` is blocked: ${detail}`,
    };
  }

  if (
    SUPABASE_ANY_SERVER_WRITE_MCP_TOOLS.has(toolName) ||
    (toolName === "create_branch" && isSupabaseServer(serverName))
  ) {
    return {
      decision: "force_ask",
      reason: `Supabase MCP write tool \`${toolName}\` on \`${serverName}\` targets live production data (CORE-SEC-010, PITR off) and requires confirmation.`,
    };
  }

  return { decision: "allow" };
}

function evaluateEagerMcpTool(fullToolName) {
  const denyMatch = fullToolName.match(EAGER_MCP_DENY_RE);
  if (denyMatch) {
    const detail =
      denyMatch[1] === "deploy_to_vercel"
        ? "direct Vercel production deployments via MCP are blocked (`deploy-gate.yml` owns prod deploys)."
        : "raw MCP merge channels stay denied (AGENTS.md §2.2.6). Use `github-pinpoint-mq` (`enqueue_pull_request`) instead.";
    return {
      decision: "deny",
      reason: `MCP tool \`${fullToolName}\` is blocked: ${detail}`,
    };
  }

  const anyServerWriteMatch = fullToolName.match(EAGER_MCP_ANY_SERVER_WRITE_RE);
  if (anyServerWriteMatch) {
    const [, , toolName] = anyServerWriteMatch;
    return {
      decision: "force_ask",
      reason: `Supabase MCP write tool \`${toolName}\` (\`${fullToolName}\`) targets live production data (CORE-SEC-010, PITR off) and requires confirmation.`,
    };
  }

  const createBranchMatch = fullToolName.match(EAGER_MCP_CREATE_BRANCH_RE);
  if (createBranchMatch) {
    const [, serverPart] = createBranchMatch;
    if (isSupabaseServer(serverPart)) {
      return {
        decision: "force_ask",
        reason: `Supabase MCP write tool \`create_branch\` (\`${fullToolName}\`) targets live production data (CORE-SEC-010, PITR off) and requires confirmation.`,
      };
    }
  }

  return { decision: "allow" };
}

/**
 * Evaluate a parsed Antigravity PreToolUse payload.
 * Never throws: any unexpected internal error fails closed with `deny`.
 */
function evaluatePreToolUse(payload) {
  try {
    if (!isPlainObject(payload)) {
      return {
        decision: "deny",
        reason:
          "PinPoint safety guard failed closed: payload must be a JSON object.",
      };
    }

    const toolCall = payload.toolCall;
    if (!isPlainObject(toolCall)) {
      return {
        decision: "deny",
        reason:
          "PinPoint safety guard failed closed: missing `toolCall` object.",
      };
    }

    const toolName = toolCall.name;
    if (typeof toolName !== "string" || toolName.trim().length === 0) {
      return {
        decision: "deny",
        reason: "PinPoint safety guard failed closed: missing `toolCall.name`.",
      };
    }

    if (toolName === "run_command") {
      if (
        !isPlainObject(toolCall.args) ||
        typeof toolCall.args.CommandLine !== "string"
      ) {
        return {
          decision: "deny",
          reason:
            "PinPoint safety guard failed closed: missing `run_command` `args.CommandLine` string.",
        };
      }
      const cwd =
        typeof payload.cwd === "string" && payload.cwd.length > 0
          ? payload.cwd
          : Array.isArray(payload.workspacePaths) &&
              typeof payload.workspacePaths[0] === "string" &&
              payload.workspacePaths[0].length > 0
            ? payload.workspacePaths[0]
            : process.cwd();
      return evaluateRunCommand(toolCall.args.CommandLine, cwd);
    }

    if (toolName === "call_mcp_tool") {
      return evaluateCallMcpTool(toolCall.args);
    }

    if (toolName.startsWith("mcp_")) {
      return evaluateEagerMcpTool(toolName);
    }

    return { decision: "allow" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      decision: "deny",
      reason: `PinPoint safety guard failed closed: internal error (${message}).`,
    };
  }
}

function handleRawInput(rawInput) {
  if (typeof rawInput !== "string" || rawInput.trim().length === 0) {
    return {
      decision: "deny",
      reason: "PinPoint safety guard failed closed: empty hook payload.",
    };
  }

  let payload;
  try {
    payload = JSON.parse(rawInput);
  } catch {
    return {
      decision: "deny",
      reason:
        "PinPoint safety guard failed closed: malformed JSON hook payload.",
    };
  }

  return evaluatePreToolUse(payload);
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
  process.stdin.on("error", (err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(
      `${JSON.stringify({
        decision: "deny",
        reason: `PinPoint safety guard failed closed: stdin error (${message}).`,
      })}\n`
    );
  });
}

module.exports = {
  evaluatePreToolUse,
  handleRawInput,
};
