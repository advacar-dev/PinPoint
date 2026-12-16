// Tests for .claude/hooks/verify-guard-stack.cjs — the SessionStart canary.
// The hook resolves `.claude/settings.json`, `.agents/hooks.json`, and hook
// scripts relative to its own file, so each case copies it into a scratch
// `.claude/hooks/` beside fixture manifests and spawns it. Warnings go to
// stdout; the hook always exits 0.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const hookPath = path.resolve(
  process.cwd(),
  ".claude/hooks/verify-guard-stack.cjs"
);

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

const SUPABASE_ASK = [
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

const HEALTHY = { deny: REQUIRED_DENY, ask: SUPABASE_ASK };

const WIRED = {
  SessionStart: [
    {
      hooks: [
        {
          type: "command",
          command:
            'node "${CLAUDE_PROJECT_DIR:-.}"/.claude/hooks/verify-guard-stack.cjs',
        },
      ],
    },
  ],
};

const HEALTHY_ANTIGRAVITY_HOOKS = {
  "pinpoint-safety-guards": {
    PreToolUse: [
      {
        matcher: "run_command",
        hooks: [
          {
            type: "command",
            command: "node ../scripts/hooks/antigravity-safety-guard.cjs",
            timeout: 10,
          },
        ],
      },
      {
        matcher: "call_mcp_tool",
        hooks: [
          {
            type: "command",
            command: "node ../scripts/hooks/antigravity-safety-guard.cjs",
            timeout: 10,
          },
        ],
      },
      {
        matcher: "mcp_.*",
        hooks: [
          {
            type: "command",
            command: "node ../scripts/hooks/antigravity-safety-guard.cjs",
            timeout: 10,
          },
        ],
      },
    ],
  },
};

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function run(hook: string): { status: number | null; stdout: string } {
  const result = spawnSync("node", [hook], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout };
}

function runWith(options: {
  claudeSettings?: string;
  antigravityHooks?: string | null;
  createGuardScript?: boolean;
}): { status: number | null; stdout: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-stack-"));
  tmpDirs.push(root);
  const hook = path.join(root, ".claude", "hooks", "verify-guard-stack.cjs");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.copyFileSync(hookPath, hook);

  const claudeSettings =
    options.claudeSettings ??
    JSON.stringify({ hooks: WIRED, permissions: HEALTHY });
  fs.writeFileSync(path.join(root, ".claude", "settings.json"), claudeSettings);

  if (options.createGuardScript !== false) {
    const guard = path.join(
      root,
      "scripts",
      "hooks",
      "antigravity-safety-guard.cjs"
    );
    fs.mkdirSync(path.dirname(guard), { recursive: true });
    fs.writeFileSync(guard, "// stub\n");
  }

  if (options.antigravityHooks !== null) {
    const agyHooksPath = path.join(root, ".agents", "hooks.json");
    fs.mkdirSync(path.dirname(agyHooksPath), { recursive: true });
    fs.writeFileSync(
      agyHooksPath,
      options.antigravityHooks ?? JSON.stringify(HEALTHY_ANTIGRAVITY_HOOKS)
    );
  }

  return run(hook);
}

describe("verify-guard-stack.cjs", () => {
  it("is silent when wired scripts exist and both manifests are healthy", () => {
    const result = runWith({});
    expect(result).toEqual({ status: 0, stdout: "" });
  });

  it("reports a Claude wired hook script missing from disk", () => {
    const hooks = {
      ...WIRED,
      PreToolUse: [
        { hooks: [{ command: "node .claude/hooks/deleted-guard.cjs" }] },
      ],
    };
    const result = runWith({
      claudeSettings: JSON.stringify({ hooks, permissions: HEALTHY }),
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "hook scripts missing from disk: .claude/hooks/deleted-guard.cjs"
    );
  });

  it("reports a missing Claude required deny rule (merge or Vercel prod)", () => {
    const deny = REQUIRED_DENY.filter(
      (rule) =>
        rule !== "Bash(gh pr merge *--admin*)" &&
        rule !== "Bash(vercel promote*)"
    );
    const result = runWith({
      claudeSettings: JSON.stringify({
        hooks: WIRED,
        permissions: { ...HEALTHY, deny },
      }),
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "required deny rules missing from permissions.deny: Bash(gh pr merge *--admin*), Bash(vercel promote*)"
    );
  });

  it("reports a missing Claude Supabase write-tool ask rule", () => {
    const ask = SUPABASE_ASK.filter(
      (rule) =>
        rule !== "mcp__*__execute_sql" &&
        rule !== "mcp__*__create_edge_function_secret"
    );
    const result = runWith({
      claudeSettings: JSON.stringify({
        hooks: WIRED,
        permissions: { ...HEALTHY, ask },
      }),
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Supabase write-tool rules missing from permissions.ask: mcp__*__execute_sql, mcp__*__create_edge_function_secret"
    );
  });

  it("reports an unreadable .claude/settings.json", () => {
    const result = runWith({ claudeSettings: "{not json" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("cannot check .claude/settings.json");
  });

  it("reports a missing .agents/hooks.json", () => {
    const result = runWith({ antigravityHooks: null });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("cannot check .agents/hooks.json");
  });

  it("reports an unreadable .agents/hooks.json", () => {
    const result = runWith({ antigravityHooks: "{not json" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("cannot check .agents/hooks.json");
  });

  it("reports an Antigravity hook script missing from disk (PreToolUse and SessionStart)", () => {
    const hooks = {
      ...HEALTHY_ANTIGRAVITY_HOOKS,
      "pinpoint-workflow-nudges": {
        SessionStart: [
          {
            type: "command",
            command: "node ../scripts/hooks/missing-nudge.cjs session-start",
          },
        ],
      },
    };
    const result = runWith({
      antigravityHooks: JSON.stringify(hooks),
      createGuardScript: false,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Antigravity hook scripts missing from disk:"
    );
    expect(result.stdout).toContain(
      "scripts/hooks/antigravity-safety-guard.cjs"
    );
    expect(result.stdout).toContain("scripts/hooks/missing-nudge.cjs");
  });

  it("reports dropped Antigravity safety-guard matchers", () => {
    const hooks = {
      "pinpoint-safety-guards": {
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [
              {
                type: "command",
                command: "node ../scripts/hooks/antigravity-safety-guard.cjs",
              },
            ],
          },
        ],
      },
    };
    const result = runWith({ antigravityHooks: JSON.stringify(hooks) });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Antigravity safety guards missing from .agents/hooks.json: call_mcp_tool, mcp_.*"
    );
  });

  it("reports when pinpoint-safety-guards is disabled in .agents/hooks.json", () => {
    const hooks = {
      "pinpoint-safety-guards": {
        enabled: false,
        ...HEALTHY_ANTIGRAVITY_HOOKS["pinpoint-safety-guards"],
      },
    };
    const result = runWith({ antigravityHooks: JSON.stringify(hooks) });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Antigravity safety guards missing from .agents/hooks.json: run_command, call_mcp_tool, mcp_.*"
    );
  });

  it("accepts combined regex matchers in .agents/hooks.json and rejects narrow or invalid regexes", () => {
    const combined = {
      "pinpoint-safety-guards": {
        PreToolUse: [
          {
            matcher: "run_command|call_mcp_tool|mcp_.*",
            hooks: [
              {
                type: "command",
                command: "node ../scripts/hooks/antigravity-safety-guard.cjs",
              },
            ],
          },
        ],
      },
    };
    expect(runWith({ antigravityHooks: JSON.stringify(combined) })).toEqual({
      status: 0,
      stdout: "",
    });

    // Narrow MCP matcher that misses GitHub MCP merge tools must still warn.
    const narrowMcp = {
      "pinpoint-safety-guards": {
        PreToolUse: [
          {
            matcher: "run_command|call_mcp_tool|mcp_supabase_.*",
            hooks: [
              {
                type: "command",
                command: "node ../scripts/hooks/antigravity-safety-guard.cjs",
              },
            ],
          },
        ],
      },
    };
    const narrowResult = runWith({
      antigravityHooks: JSON.stringify(narrowMcp),
    });
    expect(narrowResult.status).toBe(0);
    expect(narrowResult.stdout).toContain(
      "Antigravity safety guards missing from .agents/hooks.json: mcp_.*"
    );

    // Invalid regex fails safe and warns.
    const badRegex = {
      "pinpoint-safety-guards": {
        PreToolUse: [
          {
            matcher: "[unclosed",
            hooks: [
              {
                type: "command",
                command: "node ../scripts/hooks/antigravity-safety-guard.cjs",
              },
            ],
          },
        ],
      },
    };
    const badResult = runWith({ antigravityHooks: JSON.stringify(badRegex) });
    expect(badResult.status).toBe(0);
    expect(badResult.stdout).toContain(
      "Antigravity safety guards missing from .agents/hooks.json: run_command, call_mcp_tool, mcp_.*"
    );
  });

  it("finds the checked-in .claude/settings.json and .agents/hooks.json healthy", () => {
    expect(run(hookPath)).toEqual({ status: 0, stdout: "" });
  });
});
