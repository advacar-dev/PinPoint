#!/usr/bin/env node
"use strict";
// SessionStart hook: guard-stack canary. On 2026-07-05 a settings.json rewrite
// silently dropped the guard hooks and permission rules, and the session ran
// guardless for ~1.5h. This reads BOTH `.claude/settings.json` and
// `.agents/hooks.json` and prints a warning to STDOUT (SessionStart adds stdout
// to context; stderr is never seen) when:
//   - a wired hook script in either manifest is missing from disk,
//   - a merge deny rule is missing from Claude's `permissions.deny`,
//   - a Supabase write-tool rule is missing from Claude's `permissions.ask`, or
//   - a required Antigravity safety-guard matcher (`run_command`,
//     `call_mcp_tool`, `mcp_.*`) is dropped or disabled in `.agents/hooks.json`.
// Silent when healthy; always exits 0.
//
// It cannot detect its own removal from settings.json / hooks.json.

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");

// The high-risk channels agents must never use: ruleset/queue bypasses, raw
// API/MCP merges, direct Vercel production mutations, and local production
// migration execution. Keep in step with permissions.deny in .claude/settings.json.
const REQUIRED_DENY = [
  "Bash(gh pr merge *--admin*)",
  "Bash(gh api *pulls/*/merge*)",
  "Bash(gh api *mergePullRequest*)",
  "Bash(gh api *enablePullRequestAutoMerge*)",
  "Bash(vercel --prod*)",
  "Bash(vercel deploy *--prod*)",
  "Bash(vercel promote*)",
  "Bash(vercel rollback*)",
  "Bash(vercel env add *production*)",
  "Bash(vercel env rm *production*)",
  "Bash(pnpm run migrate:production*)",
  "mcp__*__merge_pull_request",
  "mcp__*__enable_pr_auto_merge",
  "mcp__*__deploy_to_vercel",
];

// The prod-mutating Supabase MCP tools (CORE-SEC-010). The server segment is a
// glob because the server's name differs per surface (CLI connector, cloud,
// plugin, and a per-connector UUID in the desktop app); a rule naming one
// surface leaves the others unprompted. Keep in step with permissions.ask.
const REQUIRED_ASK = [
  "mcp__*__execute_sql",
  "mcp__*__apply_migration",
  "mcp__*__deploy_edge_function",
  "mcp__*__create_edge_function_secret",
  "mcp__*__pause_project",
  "mcp__*__restore_project",
  "mcp__*__create_project",
  "mcp__*__delete_branch",
  "mcp__*__merge_branch",
  "mcp__*__rebase_branch",
  "mcp__*__reset_branch",
  "mcp__*-*-*-*-*__create_branch",
];

const REQUIRED_ANTIGRAVITY_GUARD_SCRIPT =
  "scripts/hooks/antigravity-safety-guard.cjs";
const REQUIRED_ANTIGRAVITY_GUARD_PROBES = [
  { label: "run_command", samples: ["run_command"] },
  { label: "call_mcp_tool", samples: ["call_mcp_tool"] },
  {
    label: "mcp_.*",
    samples: [
      "mcp_supabase__execute_sql",
      "mcp_github__merge_pull_request",
      "mcp_vercel__deploy_to_vercel",
    ],
  },
];
const REQUIRED_ANTIGRAVITY_GUARD_MATCHERS =
  REQUIRED_ANTIGRAVITY_GUARD_PROBES.map((probe) => probe.label);

function matcherCoversSample(matcher, sample) {
  if (matcher === "" || matcher === "*") {
    return true;
  }
  try {
    return new RegExp(`^(?:${matcher})$`).test(sample);
  } catch {
    return false;
  }
}

const ANTIGRAVITY_FLAT_EVENTS = [
  "SessionStart",
  "PreInvocation",
  "PostInvocation",
  "Stop",
];
const ANTIGRAVITY_GROUPED_EVENTS = ["PreToolUse", "PostToolUse"];

// Repo-relative scripts a hook command runs, e.g.:
//   `node "${CLAUDE_PROJECT_DIR:-.}"/.claude/hooks/x.cjs`
//   `node ../scripts/hooks/antigravity-safety-guard.cjs`
const CLAUDE_SCRIPT_RE = /(?:\.claude|scripts)\/[\w./-]+\.(?:cjs|mjs|js|sh|py)\b/g;
const ANTIGRAVITY_SCRIPT_RE =
  /(?:\.\.\/)?(?:\.claude|scripts)\/[\w./-]+\.(?:cjs|mjs|js|sh|py)\b/g;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeAntigravityScript(rawScript, rootDir) {
  const agentsDir = path.join(rootDir, ".agents");
  const resolved = rawScript.startsWith("../")
    ? path.resolve(agentsDir, rawScript)
    : path.resolve(rootDir, rawScript);
  return {
    resolved,
    repoRel: path.relative(rootDir, resolved).split(path.sep).join("/"),
  };
}

function findClaudeProblems(settings, rootDir = ROOT) {
  if (!isPlainObject(settings)) {
    return ["cannot check .claude/settings.json (root value must be an object)"];
  }

  const commands = Object.values(settings.hooks ?? {})
    .flat()
    .flatMap((entry) => entry?.hooks ?? [])
    .map((hook) => String(hook?.command ?? ""));
  const scripts = new Set(
    commands.flatMap((command) => command.match(CLAUDE_SCRIPT_RE) ?? [])
  );
  const missing = [...scripts].filter(
    (script) => !fs.existsSync(path.join(rootDir, script))
  );
  const deny = settings.permissions?.deny ?? [];
  const absent = REQUIRED_DENY.filter((rule) => !deny.includes(rule));
  const ask = settings.permissions?.ask ?? [];
  const unasked = REQUIRED_ASK.filter((rule) => !ask.includes(rule));

  const problems = [];
  if (missing.length > 0) {
    problems.push(`hook scripts missing from disk: ${missing.join(", ")}`);
  }
  if (absent.length > 0) {
    problems.push(
      `required deny rules missing from permissions.deny: ${absent.join(", ")}`
    );
  }
  if (unasked.length > 0) {
    problems.push(
      `Supabase write-tool rules missing from permissions.ask: ${unasked.join(", ")}`
    );
  }
  return problems;
}

function findAntigravityProblems(hooksManifest, rootDir = ROOT) {
  if (!isPlainObject(hooksManifest)) {
    return ["cannot check .agents/hooks.json (root value must be an object)"];
  }

  const commands = [];
  const coveredSamples = new Set();

  for (const spec of Object.values(hooksManifest)) {
    if (!isPlainObject(spec)) continue;
    const isEnabled = spec.enabled !== false;

    for (const eventName of ANTIGRAVITY_FLAT_EVENTS) {
      const handlers = spec[eventName];
      if (!Array.isArray(handlers)) continue;
      for (const handler of handlers) {
        if (isPlainObject(handler) && typeof handler.command === "string") {
          commands.push(handler.command);
        }
      }
    }

    for (const eventName of ANTIGRAVITY_GROUPED_EVENTS) {
      const groups = spec[eventName];
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        if (!isPlainObject(group) || !Array.isArray(group.hooks)) continue;
        const matcher = typeof group.matcher === "string" ? group.matcher : "";
        for (const handler of group.hooks) {
          if (!isPlainObject(handler) || typeof handler.command !== "string") {
            continue;
          }
          commands.push(handler.command);
          if (isEnabled && eventName === "PreToolUse") {
            const matchedScripts =
              handler.command.match(ANTIGRAVITY_SCRIPT_RE) ?? [];
            const runsSafetyGuard = matchedScripts.some(
              (script) =>
                normalizeAntigravityScript(script, rootDir).repoRel ===
                REQUIRED_ANTIGRAVITY_GUARD_SCRIPT
            );
            if (runsSafetyGuard) {
              for (const probe of REQUIRED_ANTIGRAVITY_GUARD_PROBES) {
                for (const sample of probe.samples) {
                  if (matcherCoversSample(matcher, sample)) {
                    coveredSamples.add(sample);
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  const missingScripts = new Set();
  for (const command of commands) {
    for (const rawScript of command.match(ANTIGRAVITY_SCRIPT_RE) ?? []) {
      const { resolved, repoRel } = normalizeAntigravityScript(
        rawScript,
        rootDir
      );
      if (!fs.existsSync(resolved)) {
        missingScripts.add(repoRel);
      }
    }
  }

  const missingMatchers = REQUIRED_ANTIGRAVITY_GUARD_PROBES.filter(
    (probe) => !probe.samples.every((sample) => coveredSamples.has(sample))
  ).map((probe) => probe.label);

  const problems = [];
  if (missingScripts.size > 0) {
    problems.push(
      `Antigravity hook scripts missing from disk: ${[...missingScripts].join(", ")}`
    );
  }
  if (missingMatchers.length > 0) {
    problems.push(
      `Antigravity safety guards missing from .agents/hooks.json: ${missingMatchers.join(", ")}`
    );
  }
  return problems;
}

function findAllProblems(rootDir = ROOT) {
  const problems = [];

  try {
    const claudeSettings = JSON.parse(
      fs.readFileSync(path.join(rootDir, ".claude", "settings.json"), "utf8")
    );
    problems.push(...findClaudeProblems(claudeSettings, rootDir));
  } catch (err) {
    problems.push(
      `cannot check .claude/settings.json (${err instanceof Error ? err.message : String(err)})`
    );
  }

  try {
    const antigravityHooks = JSON.parse(
      fs.readFileSync(path.join(rootDir, ".agents", "hooks.json"), "utf8")
    );
    problems.push(...findAntigravityProblems(antigravityHooks, rootDir));
  } catch (err) {
    problems.push(
      `cannot check .agents/hooks.json (${err instanceof Error ? err.message : String(err)})`
    );
  }

  return problems;
}

if (require.main === module) {
  const problems = findAllProblems(ROOT);
  if (problems.length > 0) {
    process.stdout.write(
      `⚠️ GUARD STACK DEGRADED — ${problems.join("; ")}. Restore .claude/settings.json or .agents/hooks.json from git before continuing.\n`
    );
  }
}

module.exports = {
  REQUIRED_ANTIGRAVITY_GUARD_MATCHERS,
  REQUIRED_ANTIGRAVITY_GUARD_SCRIPT,
  REQUIRED_ASK,
  REQUIRED_DENY,
  findAllProblems,
  findAntigravityProblems,
  findClaudeProblems,
};
