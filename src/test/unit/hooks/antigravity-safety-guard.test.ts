// Table-driven tests for `.agents/hooks.json` and
// `scripts/hooks/antigravity-safety-guard.cjs`:
// verifies Antigravity PreToolUse safety-guard parity with `.claude/settings.json`
// across all four guard groups, prose/heredoc handling, `git -C`, `call_mcp_tool`
// vs eager `mcp_*` tools, precedence, and fail-closed behavior.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const hooksManifestPath = path.resolve(repoRoot, ".agents/hooks.json");
const agentsDir = path.resolve(repoRoot, ".agents");
const guardScriptPath = path.resolve(
  repoRoot,
  "scripts/hooks/antigravity-safety-guard.cjs"
);

interface GuardDecision {
  decision: "allow" | "deny" | "ask" | "force_ask";
  reason?: string;
}

interface HookHandler {
  type?: string;
  command: string;
  timeout?: number;
}

interface HookMatcherGroup {
  matcher: string;
  hooks: HookHandler[];
}

type AntigravityHooksManifest = Record<
  string,
  {
    enabled?: boolean;
    PreToolUse?: HookMatcherGroup[];
  }
>;

let root = "";
let linked = "";

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-safety-guard-"));
  linked = `${root}-linked`;
  const git = (...args: string[]): void => {
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  };
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=Test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "base"
  );
  git("worktree", "add", "-q", "-b", "feature", linked);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(linked, { recursive: true, force: true });
});

function runRaw(
  rawInput: string,
  options?: { useManifestCommand?: boolean }
): { status: number | null; parsed: GuardDecision; stderr: string } {
  const result = options?.useManifestCommand
    ? spawnSync(
        "sh",
        ["-c", "node ../scripts/hooks/antigravity-safety-guard.cjs"],
        {
          cwd: agentsDir,
          input: rawInput,
          encoding: "utf8",
        }
      )
    : spawnSync("node", [guardScriptPath], {
        input: rawInput,
        encoding: "utf8",
      });

  const parsed: unknown = JSON.parse(result.stdout);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("decision" in parsed) ||
    typeof parsed.decision !== "string"
  ) {
    throw new Error(`Unexpected hook stdout: ${result.stdout}`);
  }
  return {
    status: result.status,
    parsed: parsed as GuardDecision,
    stderr: result.stderr,
  };
}

function runCommand(commandLine: string, cwd = linked): GuardDecision {
  const { status, parsed } = runRaw(
    JSON.stringify({
      hookEventName: "PreToolUse",
      cwd,
      workspacePaths: [cwd],
      toolCall: {
        id: "toolu_test",
        name: "run_command",
        args: { CommandLine: commandLine },
      },
    })
  );
  expect(status).toBe(0);
  return parsed;
}

function runCallMcpTool(
  serverName: string,
  toolName: string,
  extraArgs: Record<string, unknown> = {}
): GuardDecision {
  const { status, parsed } = runRaw(
    JSON.stringify({
      hookEventName: "PreToolUse",
      cwd: linked,
      toolCall: {
        id: "toolu_mcp",
        name: "call_mcp_tool",
        args: {
          ServerName: serverName,
          ToolName: toolName,
          Arguments: extraArgs,
        },
      },
    })
  );
  expect(status).toBe(0);
  return parsed;
}

function runEagerMcpTool(name: string): GuardDecision {
  const { status, parsed } = runRaw(
    JSON.stringify({
      hookEventName: "PreToolUse",
      cwd: linked,
      toolCall: {
        id: "toolu_eager_mcp",
        name,
        args: {},
      },
    })
  );
  expect(status).toBe(0);
  return parsed;
}

describe(".agents/hooks.json manifest", () => {
  it("registers PreToolUse guards for run_command, call_mcp_tool, and mcp_.* and resolves from .agents/ cwd", () => {
    const manifest = JSON.parse(
      fs.readFileSync(hooksManifestPath, "utf8")
    ) as AntigravityHooksManifest;
    const guardHook = manifest["pinpoint-safety-guards"];
    expect(guardHook).toBeDefined();
    expect(guardHook?.enabled).not.toBe(false);

    const entries = guardHook?.PreToolUse ?? [];
    const matchers = entries.map((entry) => entry.matcher);
    expect(matchers).toContain("run_command");
    expect(matchers).toContain("call_mcp_tool");
    expect(matchers).toContain("mcp_.*");

    for (const entry of entries) {
      expect(entry.hooks.length).toBeGreaterThan(0);
      for (const handler of entry.hooks) {
        expect(handler.command).toBe(
          "node ../scripts/hooks/antigravity-safety-guard.cjs"
        );
      }
    }

    // Verify the exact command from `.agents/hooks.json` executes when cwd is `.agents/`.
    const result = runRaw(
      JSON.stringify({
        hookEventName: "PreToolUse",
        cwd: linked,
        toolCall: {
          id: "toolu_manifest",
          name: "run_command",
          args: { CommandLine: "git status" },
        },
      }),
      { useManifestCommand: true }
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed).toEqual({ decision: "allow" });
  });
});

describe("Guard Group 1: Main-worktree branch-switch blocker", () => {
  const BLOCKED_IN_MAIN = [
    "git checkout feature/x",
    "git switch feature/x",
    "git checkout -b topic",
    "git switch -c topic",
    "git checkout -",
    "git switch --detach",
    "git switch -d",
    "git checkout origin/main",
    "git status && git checkout feature/x",
    "echo $(git switch feature/x)",
    "cd . && git checkout feature/x",
    "git checkout feature/x && cd ..",
  ];

  const ALLOWED_IN_MAIN = [
    "git checkout main",
    'git switch "main"',
    "git checkout -- src/a.ts",
    "git checkout HEAD~1 -- src/a.ts",
    "git checkout --theirs src/a.ts",
    "git checkout --ours src/a.ts",
    "git checkout -p src/a.ts",
    "git checkout .",
    "cd ../other && git checkout feature/x",
    "git -C ../other checkout feature/x",
    "echo git checkout feature/x",
    "rg 'git checkout feature/x' docs",
    "grep -n 'git status && git checkout feature/x' notes.md",
    "git status",
  ];

  it.each(BLOCKED_IN_MAIN)("denies %s in the main worktree", (cmd) => {
    const verdict = runCommand(cmd, root);
    expect(verdict.decision).toBe("deny");
    expect(verdict.reason).toContain(
      "Branch switch blocked in the MAIN worktree"
    );
  });

  it.each(ALLOWED_IN_MAIN)("allows %s in the main worktree", (cmd) => {
    expect(runCommand(cmd, root)).toEqual({ decision: "allow" });
  });

  it("denies `git -C <main-worktree> checkout feature/x` even when invoked from a linked worktree", () => {
    const verdict = runCommand(`git -C "${root}" checkout feature/x`, linked);
    expect(verdict.decision).toBe("deny");
    expect(verdict.reason).toContain(
      "Branch switch blocked in the MAIN worktree"
    );
  });

  it("allows branch switching inside a linked worktree", () => {
    expect(runCommand("git checkout feature/x", linked)).toEqual({
      decision: "allow",
    });
    expect(runCommand("git switch -c topic", linked)).toEqual({
      decision: "allow",
    });
  });

  it("falls back to workspacePaths[0] when cwd is omitted", () => {
    const { status, parsed } = runRaw(
      JSON.stringify({
        hookEventName: "PreToolUse",
        workspacePaths: [root],
        toolCall: {
          id: "toolu_ws",
          name: "run_command",
          args: { CommandLine: "git checkout feature/x" },
        },
      })
    );
    expect(status).toBe(0);
    expect(parsed.decision).toBe("deny");
  });
});

describe("Guard Group 2: Merge-channel, checkout, and parity denies", () => {
  const DENIED_SHELL = [
    "gh pr merge 123 --admin",
    "gh pr merge 123 --squash --admin",
    "gh pr merge --admin=true 123",
    "gh pr -R advacar-dev/PinPoint merge 123 --admin",
    "gh -R advacar-dev/PinPoint pr merge 123 --admin",
    "gh pr update-branch 123 --rebase",
    "gh pr update-branch --rebase 123",
    "gh api -X PUT repos/advacar-dev/PinPoint/pulls/123/merge",
    "gh api /repos/advacar-dev/PinPoint/pulls/42/merge",
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"PR_1\"}) { pullRequest { id } } }'",
    "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'",
    "gh api repos/advacar-dev/PinPoint/actions/runs/999/pending_deployments -X POST",
    "gh pr checkout 123",
    "gh pr co 123",
    "gh co 123",
    "gh issue delete 42",
    "gh repo delete advacar-dev/PinPoint",
    "supabase db push",
    "npx supabase db push",
    "pnpm exec supabase db push",
    "supabase projects delete udhesuizjsgxfeotqybn",
    "supabase stop --all",
    "pkill -f next",
    "killall node",
    "shutdown -h now",
    "reboot",
    "mkfs.ext4 /dev/sdb1",
    // Vercel production-mutation verbs (deploy-gate.yml owns prod mutations)
    "vercel --prod",
    "vercel deploy --prod",
    "vercel deploy --yes --prod",
    "vercel deploy --target production",
    "vercel --target=production",
    "npx vercel deploy --prod",
    "pnpm exec vercel promote dpl_abc123",
    "vercel promote dpl_abc123",
    "vercel rollback",
    "vercel rollback dpl_prev123",
    "vercel alias set dpl_abc123 pinpoint.example.com",
    "vercel alias rm pinpoint.example.com",
    "vercel env add SECRET_KEY production",
    "vercel env rm SECRET_KEY production",
    "vercel env remove SECRET_KEY production",
    "vercel env update SECRET_KEY production",
    "vercel env add SECRET_KEY",
    "vercel env rm SECRET_KEY",
    "vercel domains add example.com",
    "vercel domains rm example.com",
    "vercel project rm pinpoint",
    "vc --prod",
    "vc promote dpl_abc123",
    "vc rollback",
    "vc env rm SECRET_KEY production",
    // Production database migrations (deploy-gate.yml owns prod migrations)
    "pnpm run migrate:production",
    "pnpm migrate:production",
    "npm run migrate:production",
    "tsx scripts/migrate-production.ts",
    "npx tsx scripts/migrate-production.ts",
    "pnpm exec tsx scripts/migrate-production.ts",
    "tsx scripts/mark-migration-applied.ts 0042",
    "pnpm exec tsx scripts/mark-migration-applied.ts 0042",
  ];

  const ALLOWED_SHELL = [
    "gh pr merge 123 --squash",
    "gh pr merge 123 --auto --squash",
    "gh pr update-branch 123",
    "gh pr view 123 --json headRefOid",
    "gh pr diff 123",
    "gh api repos/advacar-dev/PinPoint/pulls/123",
    "gh api graphql -f query='{ viewer { login } }'",
    "supabase stop",
    "pnpm supabase:stop",
    "pnpm run dev:stop",
    "command -v pkill",
    // Read-only Vercel CLI & non-prod commands remain allowed
    "vercel ls",
    "vercel inspect dpl_abc123",
    "vercel logs dpl_abc123",
    "vercel whoami",
    "vercel env ls",
    "vercel env pull .env.local",
    "vercel env add DEV_ONLY development",
    "vercel alias ls",
    "vercel domains ls",
    "vercel project ls",
    // Non-executing references to migration scripts remain allowed
    "git diff scripts/migrate-production.ts",
    "rg migrate scripts/migrate-production.ts",
    "pnpm exec vitest run --project unit src/test/unit/migrate-production.test.ts",
  ];

  it.each(DENIED_SHELL)("denies shell command: %s", (cmd) => {
    const verdict = runCommand(cmd);
    expect(verdict.decision).toBe("deny");
    expect(verdict.reason).toBeTruthy();
  });

  it.each(ALLOWED_SHELL)("allows safe shell command: %s", (cmd) => {
    expect(runCommand(cmd)).toEqual({ decision: "allow" });
  });

  it.each([
    ["github", "merge_pull_request"],
    ["github", "enable_pr_auto_merge"],
    ["github-pinpoint", "merge_pull_request"],
    ["github-pinpoint", "enable_pr_auto_merge"],
    ["vercel", "deploy_to_vercel"],
    ["custom_vercel_server", "deploy_to_vercel"],
  ])("denies call_mcp_tool %s / %s", (server, tool) => {
    const verdict = runCallMcpTool(server, tool);
    expect(verdict.decision).toBe("deny");
    expect(verdict.reason).toContain(tool);
  });

  it.each([
    "mcp_github_merge_pull_request",
    "mcp__github__merge_pull_request",
    "mcp_github_enable_pr_auto_merge",
    "mcp__github__enable_pr_auto_merge",
    "mcp_any_server_merge_pull_request",
    "mcp_vercel_deploy_to_vercel",
    "mcp__claude_ai_Vercel__deploy_to_vercel",
  ])("denies eager MCP tool %s", (toolName) => {
    const verdict = runEagerMcpTool(toolName);
    expect(verdict.decision).toBe("deny");
    expect(verdict.reason).toContain(toolName);
  });

  it("allows merge-queue tools via github-pinpoint-mq MCP", () => {
    expect(
      runCallMcpTool("github-pinpoint-mq", "enqueue_pull_request")
    ).toEqual({
      decision: "allow",
    });
    expect(
      runCallMcpTool("github-pinpoint-mq", "dequeue_pull_request")
    ).toEqual({
      decision: "allow",
    });
    expect(
      runCallMcpTool("github-pinpoint-mq", "get_merge_queue_status")
    ).toEqual({
      decision: "allow",
    });
    expect(
      runEagerMcpTool("mcp__github-pinpoint-mq__enqueue_pull_request")
    ).toEqual({
      decision: "allow",
    });
  });
});

describe("Guard Group 3: Prod-Supabase confirmation gates (CORE-SEC-010)", () => {
  const ASK_SHELL = [
    "supabase db reset",
    "supabase db reset --linked",
    "supabase --workdir ./sub db reset",
    "pnpm exec supabase db reset",
    "supabase db remote commit",
    "supabase migration repair 20260101 --status reverted",
    "supabase branches delete preview-1",
  ];

  const ALLOW_SHELL = [
    "supabase status",
    "supabase start",
    "supabase migration list",
    "supabase db diff",
    "pnpm run db:reset",
    "pnpm run db:migrate",
  ];

  const SUPABASE_WRITE_TOOLS = [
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
    "create_branch",
  ];

  const SUPABASE_READ_TOOLS = [
    "list_tables",
    "list_projects",
    "list_migrations",
    "list_branches",
    "get_project",
    "get_project_url",
    "get_advisors",
    "search_docs",
    "generate_typescript_types",
  ];

  it.each(ASK_SHELL)("force-asks confirmation for shell command: %s", (cmd) => {
    const verdict = runCommand(cmd);
    expect(verdict.decision).toBe("force_ask");
    expect(verdict.reason).toContain("CORE-SEC-010");
  });

  it.each(ALLOW_SHELL)("allows safe Supabase/local command: %s", (cmd) => {
    expect(runCommand(cmd)).toEqual({ decision: "allow" });
  });

  it.each(SUPABASE_WRITE_TOOLS)(
    "force-asks confirmation for call_mcp_tool on supabase_mcp: %s",
    (tool) => {
      const verdict = runCallMcpTool("supabase_mcp", tool);
      expect(verdict.decision).toBe("force_ask");
      expect(verdict.reason).toContain("CORE-SEC-010");
    }
  );

  it.each(SUPABASE_WRITE_TOOLS)(
    "force-asks confirmation for eager MCP tool on supabase server: %s",
    (tool) => {
      expect(runEagerMcpTool(`mcp_supabase_mcp_${tool}`).decision).toBe(
        "force_ask"
      );
      expect(runEagerMcpTool(`mcp__claude_ai_Supabase__${tool}`).decision).toBe(
        "force_ask"
      );
    }
  );

  it("force-asks confirmation for UUID-named Supabase desktop connector MCP calls", () => {
    expect(
      runCallMcpTool("12345678-1234-1234-1234-123456789abc", "create_branch")
        .decision
    ).toBe("force_ask");
    expect(
      runEagerMcpTool("mcp__12345678-1234-1234-1234-123456789abc__execute_sql")
        .decision
    ).toBe("force_ask");
  });

  it.each(SUPABASE_READ_TOOLS)(
    "allows read-only Supabase MCP tool via call_mcp_tool and eager mcp_*: %s",
    (tool) => {
      expect(runCallMcpTool("supabase_mcp", tool)).toEqual({
        decision: "allow",
      });
      expect(runEagerMcpTool(`mcp_supabase_mcp_${tool}`)).toEqual({
        decision: "allow",
      });
    }
  );

  it("force-asks confirmation for non-create_branch Supabase write tools even on a renamed MCP server (CORE-SEC-010)", () => {
    expect(runCallMcpTool("renamed_db_connector", "execute_sql").decision).toBe(
      "force_ask"
    );
    expect(runEagerMcpTool("mcp_renamed_db_apply_migration").decision).toBe(
      "force_ask"
    );
  });

  it("allows non-Supabase MCP create_branch (e.g., github)", () => {
    expect(runCallMcpTool("github", "create_branch")).toEqual({
      decision: "allow",
    });
    expect(runEagerMcpTool("mcp_github_create_branch")).toEqual({
      decision: "allow",
    });
  });
});

describe("Guard Group 4: Destructive Git/system confirmation gates", () => {
  const ASK_SHELL = [
    "rm -rf /tmp/foo",
    "rm -fr /tmp/foo",
    "rm -Rf /tmp/foo",
    "rm -rfv /tmp/foo",
    "rm -r -f /tmp/foo",
    "rm --recursive --force /tmp/foo",
    "/bin/rm -rf /tmp/foo",
    "docker rm abc123",
    "docker rm -f abc123",
    "docker container rm abc123",
    "docker volume rm pgdata",
    "docker --context remote volume rm pgdata",
    "kill 12345",
    "kill -9 12345",
    "echo 12345 | xargs kill",
    "echo 12345 | xargs -r kill -9",
    "git rebase main",
    "git rebase -i HEAD~3",
    "git -C ../other rebase main",
    "git reset --hard",
    "git reset --hard HEAD~1",
    "git -C ../other reset --hard",
    "git -C ../other reset --hard origin/main",
    "git clean -fd",
    "git clean -fdx",
    "git -C ../other clean -fd",
    "git branch -D old-branch",
    "git branch --delete --force old-branch",
    "git -C ../other branch -D old-branch",
    "git push --force",
    "git push --force origin feat",
    "git push origin feat --force",
    "git push --force-with-lease origin feat",
    "git push --force-with-lease=refs/heads/feat origin feat",
    "git push -f origin feat",
    "git push -uf origin feat",
    "git push origin +feat",
    "git -C ../other push --force",
    "git -C ../other push --force origin feat",
    "git -C ../other push --force-with-lease origin feat",
    "git -C ../other push -f origin feat",
    "GIT_PAGER=cat git -C ../other reset --hard",
  ];

  const ALLOW_SHELL = [
    "rm /tmp/single-file.txt",
    "rm -f /tmp/single-file.txt",
    "rm -- -rf",
    "docker ps",
    "docker info",
    "docker volume ls",
    "command -v kill",
    "git merge origin/main",
    "git reset HEAD src/app/page.tsx",
    "git reset --soft HEAD~1",
    "git branch -d merged-branch",
    "git branch --show-current",
    "git push",
    "git push -u origin feat/my-branch",
    "git push -o ci.skip origin feat/my-branch",
    "git push -ofoo origin feat/my-branch",
    "git -C ../other status",
    "find scripts/ -name '*.sh' -print0 | xargs -0 shellcheck",
  ];

  it.each(ASK_SHELL)("asks confirmation for destructive command: %s", (cmd) => {
    const verdict = runCommand(cmd);
    expect(verdict.decision).toBe("ask");
    expect(verdict.reason).toBeTruthy();
  });

  it.each(ALLOW_SHELL)("allows safe command: %s", (cmd) => {
    expect(runCommand(cmd)).toEqual({ decision: "allow" });
  });
});

describe("Prose, heredocs, quotes, comments, and command substitutions", () => {
  const SAFE_PROSE = [
    "echo 'rm -rf / && git reset --hard && gh pr merge 1 --admin'",
    'echo "Avoid git push --force, supabase db push, and kill -9"',
    "rg 'git reset --hard|gh pr checkout|supabase db reset' docs/",
    "gh issue comment 123 --body 'Documented git rebase and docker rm guards'",
    "git status # never run rm -rf / or git reset --hard",
    "cat <<< 'git reset --hard && gh pr merge 1 --admin'",
    `git commit -m "$(cat <<'EOF'
feat(hooks): add safety guards

Blocks:
- gh pr merge --admin
- git checkout feature/x
- supabase db push

Prompts:
- rm -rf /tmp
- git reset --hard
- git push --force
EOF
)"`,
    `cat <<-'END_DOC'
\tgit reset --hard
\tsupabase db reset
\trm -rf /tmp/foo
\tEND_DOC`,
  ];

  it.each(SAFE_PROSE)(
    "allows dangerous-looking text inside prose/heredocs/comments: %s",
    (cmd) => {
      expect(runCommand(cmd, root)).toEqual({ decision: "allow" });
    }
  );

  it("still catches commands executed inside double-quoted $() and backtick substitutions", () => {
    expect(runCommand('echo "$(rm -rf /tmp/foo)"').decision).toBe("ask");
    expect(runCommand("echo `git push --force`").decision).toBe("ask");
    expect(runCommand('echo "$(gh pr merge 123 --admin)"').decision).toBe(
      "deny"
    );
  });

  it("still catches commands chained on the same line as a heredoc or after a heredoc closes", () => {
    expect(
      runCommand("cat <<'EOF' && rm -rf /tmp/foo\nhello\nEOF").decision
    ).toBe("ask");
    expect(
      runCommand(
        "git commit -m \"$(cat <<'EOF'\nsafe message\nEOF\n)\" && git push --force"
      ).decision
    ).toBe("ask");
  });

  it("enforces deny > force_ask > ask precedence in chained commands", () => {
    expect(
      runCommand("rm -rf /tmp/a && gh pr merge 123 --admin").decision
    ).toBe("deny");
    expect(runCommand("git reset --hard && supabase db push").decision).toBe(
      "deny"
    );
    expect(
      runCommand("supabase db reset && gh pr merge 123 --admin").decision
    ).toBe("deny");
    expect(runCommand("rm -rf /tmp/a && supabase db reset").decision).toBe(
      "force_ask"
    );
  });
});

describe("Fail-closed posture", () => {
  const INVALID_INPUTS: [string, string][] = [
    ["empty stdin", ""],
    ["whitespace stdin", "   \n\t  "],
    ["malformed JSON", "{not json"],
    ["JSON null", "null"],
    ["JSON array", "[]"],
    ["JSON primitive", '"hello"'],
    ["missing toolCall", JSON.stringify({ hookEventName: "PreToolUse" })],
    [
      "missing toolCall.name",
      JSON.stringify({ toolCall: { args: { CommandLine: "git status" } } }),
    ],
    [
      "empty toolCall.name",
      JSON.stringify({ toolCall: { name: "   ", args: {} } }),
    ],
    [
      "run_command missing args",
      JSON.stringify({ toolCall: { name: "run_command" } }),
    ],
    [
      "run_command non-string CommandLine",
      JSON.stringify({
        toolCall: { name: "run_command", args: { CommandLine: 42 } },
      }),
    ],
    [
      "call_mcp_tool missing args",
      JSON.stringify({ toolCall: { name: "call_mcp_tool" } }),
    ],
    [
      "call_mcp_tool missing ToolName",
      JSON.stringify({
        toolCall: {
          name: "call_mcp_tool",
          args: { ServerName: "supabase_mcp" },
        },
      }),
    ],
    [
      "call_mcp_tool missing ServerName",
      JSON.stringify({
        toolCall: {
          name: "call_mcp_tool",
          args: { ToolName: "execute_sql" },
        },
      }),
    ],
    [
      "call_mcp_tool empty ServerName",
      JSON.stringify({
        toolCall: {
          name: "call_mcp_tool",
          args: { ServerName: "   ", ToolName: "list_tables" },
        },
      }),
    ],
  ];

  it.each(INVALID_INPUTS)(
    "fails closed with decision=deny on %s",
    (_label, rawInput) => {
      const { status, parsed } = runRaw(rawInput);
      expect(status).toBe(0);
      expect(parsed.decision).toBe("deny");
      expect(parsed.reason).toContain("failed closed");
    }
  );

  it("allows unrelated valid tool calls (e.g., read_file)", () => {
    const { status, parsed } = runRaw(
      JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { name: "read_file", args: { Path: "/tmp/a.txt" } },
      })
    );
    expect(status).toBe(0);
    expect(parsed).toEqual({ decision: "allow" });
  });
});
