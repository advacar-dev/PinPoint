// Unit tests for `scripts/hooks/antigravity-nudges.cjs` and `.agents/hooks.json`
// — verifies all Antigravity SessionStart, PreInvocation, and PostToolUse nudge
// wrappers, strict protojson `systemMessage` output (no deprecated
// `ephemeralMessage`), subagent skipping, invocationNum gating, post-commit UI
// screenshot reminder flow, and fail-open behavior.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const hooksManifestPath = path.resolve(repoRoot, ".agents/hooks.json");
const nudgesScriptPath = path.resolve(
  repoRoot,
  "scripts/hooks/antigravity-nudges.cjs"
);

interface InjectStep {
  systemMessage?: {
    systemMessage: string;
  };
  ephemeralMessage?: unknown;
}

interface NudgeOutput {
  injectSteps?: InjectStep[];
}

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseNudgeOutput(stdout: string): NudgeOutput {
  const raw: unknown = JSON.parse(stdout);
  if (!isRecord(raw)) {
    throw new Error(`Unexpected nudge stdout: ${stdout}`);
  }
  const output: NudgeOutput = {};
  if ("injectSteps" in raw && raw.injectSteps !== undefined) {
    if (!Array.isArray(raw.injectSteps)) {
      throw new Error(`Expected injectSteps array: ${stdout}`);
    }
    output.injectSteps = raw.injectSteps.map((entry): InjectStep => {
      if (!isRecord(entry)) {
        throw new Error(`Expected injectStep object: ${stdout}`);
      }
      const step: InjectStep = {};
      if ("ephemeralMessage" in entry) {
        step.ephemeralMessage = entry.ephemeralMessage;
      }
      if ("systemMessage" in entry && isRecord(entry.systemMessage)) {
        const msg = entry.systemMessage.systemMessage;
        if (typeof msg !== "string") {
          throw new Error(
            `Expected systemMessage.systemMessage string: ${stdout}`
          );
        }
        step.systemMessage = { systemMessage: msg };
      }
      return step;
    });
  }
  return output;
}

function runNudge(
  mode: string,
  payload: unknown,
  envOverrides?: Record<string, string>
): { status: number | null; parsed: NudgeOutput; stdout: string } {
  const rawInput =
    typeof payload === "string" ? payload : JSON.stringify(payload);
  const result = spawnSync("node", [nudgesScriptPath, mode], {
    input: rawInput,
    encoding: "utf8",
    env: { ...process.env, ...envOverrides },
  });
  return {
    status: result.status,
    parsed: parseNudgeOutput(result.stdout),
    stdout: result.stdout,
  };
}

function makeFakeBin(name: string, body: string): { dir: string; bin: string } {
  const dir = makeTempDir("agy-nudge-bin-");
  const bin = path.join(dir, name);
  fs.writeFileSync(bin, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return { dir, bin };
}

function makeGitRepo(): string {
  const dir = makeTempDir("agy-ui-nudge-repo-");
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });

  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");

  fs.writeFileSync(path.join(dir, "README.md"), "base\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "base");
  const baseSha = git("rev-parse", "HEAD").trim();
  git("update-ref", "refs/remotes/origin/main", baseSha);

  git("checkout", "-q", "-b", "feature");
  return dir;
}

function commitFile(dir: string, relPath: string, contents = "x\n"): void {
  const full = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents);
  execFileSync("git", ["add", relPath], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", `add ${relPath}`], { cwd: dir });
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe(".agents/hooks.json manifest", () => {
  it("wires pinpoint-safety-guards, pinpoint-beads-actor, and pinpoint-workflow-nudges with existing scripts", () => {
    const rawManifest: unknown = JSON.parse(
      fs.readFileSync(hooksManifestPath, "utf8")
    );
    expect(isRecord(rawManifest)).toBe(true);
    if (!isRecord(rawManifest)) return;

    const extractCommands = (handlers: unknown): string[] => {
      if (!Array.isArray(handlers)) return [];
      const cmds: string[] = [];
      for (const item of handlers) {
        if (isRecord(item) && typeof item.command === "string") {
          cmds.push(item.command);
        }
      }
      return cmds;
    };

    const extractGroupedCommands = (groups: unknown): string[] => {
      if (!Array.isArray(groups)) return [];
      const cmds: string[] = [];
      for (const group of groups) {
        if (isRecord(group)) {
          cmds.push(...extractCommands(group.hooks));
        }
      }
      return cmds;
    };

    const safety = rawManifest["pinpoint-safety-guards"];
    const actor = rawManifest["pinpoint-beads-actor"];
    const nudges = rawManifest["pinpoint-workflow-nudges"];

    expect(isRecord(safety) && Array.isArray(safety.PreToolUse)).toBe(true);
    expect(isRecord(actor) && Array.isArray(actor.PreToolUse)).toBe(true);
    expect(isRecord(nudges)).toBe(true);
    if (!isRecord(safety) || !isRecord(actor) || !isRecord(nudges)) return;

    expect(safety.PreToolUse).toHaveLength(3);
    expect(actor.PreToolUse).toHaveLength(1);
    expect(nudges.SessionStart).toHaveLength(5);
    expect(nudges.PreInvocation).toHaveLength(1);
    expect(nudges.PostToolUse).toHaveLength(1);

    const sessionCommands = extractCommands(nudges.SessionStart);
    expect(sessionCommands).toEqual(
      expect.arrayContaining([
        expect.stringContaining("session-start-guard-stack"),
        expect.stringContaining("session-start-prototype"),
        expect.stringContaining("session-start-chores"),
        expect.stringContaining("session-start-bd-prime"),
        expect.stringContaining("session-start-worktree-reap"),
      ])
    );

    const allCommands = [
      ...extractGroupedCommands(safety.PreToolUse),
      ...extractGroupedCommands(actor.PreToolUse),
      ...sessionCommands,
      ...extractCommands(nudges.PreInvocation),
      ...extractGroupedCommands(nudges.PostToolUse),
    ];

    const agentsDir = path.dirname(hooksManifestPath);
    const scriptPathRe = /\.\.\/scripts\/hooks\/[\w.-]+\.cjs/;
    for (const cmd of allCommands) {
      const match = scriptPathRe.exec(cmd);
      expect(match, `expected script path in command: ${cmd}`).not.toBeNull();
      if (match) {
        expect(fs.existsSync(path.resolve(agentsDir, match[0]))).toBe(true);
      }
    }
  });
});

describe("SessionStart nudges", () => {
  it("session-start-guard-stack is silent when repo manifests are healthy", () => {
    const { status, parsed } = runNudge("session-start-guard-stack", {
      hookEventName: "SessionStart",
      cwd: repoRoot,
    });
    expect(status).toBe(0);
    expect(parsed).toEqual({});
  });

  it("session-start-prototype stays silent without .prototype-mode and injects systemMessage when present", () => {
    const wt = makeTempDir("agy-proto-");

    const inactive = runNudge("session-start-prototype", {
      hookEventName: "SessionStart",
      cwd: wt,
    });
    expect(inactive.status).toBe(0);
    expect(inactive.parsed).toEqual({});

    fs.writeFileSync(
      path.join(wt, ".prototype-mode"),
      "Design question: Should filters live in a drawer?\n"
    );
    const active = runNudge("session-start-prototype", {
      hookEventName: "SessionStart",
      cwd: wt,
    });
    expect(active.status).toBe(0);
    expect(active.parsed.injectSteps).toHaveLength(1);
    const step = active.parsed.injectSteps?.[0];
    expect(step?.ephemeralMessage).toBeUndefined();
    expect(step?.systemMessage?.systemMessage).toContain(
      "Prototype mode ACTIVE"
    );
    expect(step?.systemMessage?.systemMessage).toContain(
      "Design question: Should filters live in a drawer?"
    );
  });

  it("session-start-chores injects overdue nag for interactive sessions and skips dispatched subagents", () => {
    const pastIso = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
    const { dir: fakeBinDir } = makeFakeBin(
      "bd",
      `cat <<'JSON'\n[{"status":"open","defer_until":"${pastIso}"}]\nJSON`
    );
    const env = { PATH: `${fakeBinDir}:${process.env.PATH ?? ""}` };

    const interactive = runNudge(
      "session-start-chores",
      {
        hookEventName: "SessionStart",
        cwd: repoRoot,
        transcriptPath: "/tmp/sessions/main.jsonl",
      },
      env
    );
    expect(interactive.status).toBe(0);
    expect(interactive.parsed.injectSteps).toHaveLength(1);
    expect(
      interactive.parsed.injectSteps?.[0]?.systemMessage?.systemMessage
    ).toContain("Weekly chores are");

    for (const subagentPayload of [
      {
        hookEventName: "SessionStart",
        cwd: repoRoot,
        transcriptPath: "/tmp/sessions/abc/subagents/worker.jsonl",
      },
      {
        hookEventName: "SessionStart",
        cwd: repoRoot,
        isSubagent: true,
      },
      {
        hookEventName: "SessionStart",
        cwd: repoRoot,
        parentConversationId: "parent-123",
      },
    ]) {
      const sub = runNudge("session-start-chores", subagentPayload, env);
      expect(sub.status).toBe(0);
      expect(sub.parsed).toEqual({});
    }
  });

  it("session-start-bd-prime injects bd prime output as systemMessage and fails open on error", () => {
    const { bin: okBd } = makeFakeBin(
      "bd",
      'if [[ "$1" == "prime" ]]; then echo "# Beads workflow context"; fi'
    );
    const ok = runNudge(
      "session-start-bd-prime",
      { hookEventName: "SessionStart", cwd: repoRoot },
      { PINPOINT_BD_BIN: okBd }
    );
    expect(ok.status).toBe(0);
    expect(ok.parsed).toEqual({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: "# Beads workflow context",
          },
        },
      ],
    });

    const { bin: failBd } = makeFakeBin("bd", "exit 1");
    const failed = runNudge(
      "session-start-bd-prime",
      { hookEventName: "SessionStart", cwd: repoRoot },
      { PINPOINT_BD_BIN: failBd }
    );
    expect(failed.status).toBe(0);
    expect(failed.parsed).toEqual({});
  });

  it("session-start-worktree-reap skips dispatched subagents and fails open cleanly", () => {
    const cacheDir = makeTempDir("agy-reap-cache-");
    const sub = runNudge(
      "session-start-worktree-reap",
      {
        hookEventName: "SessionStart",
        cwd: repoRoot,
        transcriptPath: "/tmp/x/subagents/worker.jsonl",
      },
      { XDG_CACHE_HOME: cacheDir }
    );
    expect(sub.status).toBe(0);
    expect(sub.parsed).toEqual({});
    // Throttle file was never touched because subagent exited early.
    expect(
      fs.existsSync(path.join(cacheDir, "pinpoint", "last-worktree-reap"))
    ).toBe(false);
  });
});

describe("PreInvocation & PostToolUse UI screenshot + prototype nudges", () => {
  it("arms UI reminder after UI-touching git commit and delivers once on next PreInvocation (any invocationNum)", () => {
    const repo = makeGitRepo();
    const artifactDir = makeTempDir("agy-artifacts-");
    commitFile(repo, "src/components/Widget.tsx", "export const W = 1;\n");

    const post = runNudge("post-tool-ui-reminder", {
      hookEventName: "PostToolUse",
      conversationId: "conv-ui-1",
      artifactDirectoryPath: artifactDir,
      cwd: repo,
      toolCall: {
        id: "toolu_commit",
        name: "run_command",
        args: { CommandLine: 'git commit -m "add widget"' },
      },
    });
    expect(post.status).toBe(0);
    expect(post.parsed).toEqual({});

    // Immediate next model call (mid-turn invocationNum = 1) receives the nudge.
    const firstInvoke = runNudge("pre-invocation", {
      hookEventName: "PreInvocation",
      conversationId: "conv-ui-1",
      artifactDirectoryPath: artifactDir,
      cwd: repo,
      invocationNum: 1,
    });
    expect(firstInvoke.status).toBe(0);
    expect(firstInvoke.parsed.injectSteps).toHaveLength(1);
    const msg =
      firstInvoke.parsed.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";
    expect(msg).toContain("UI-touching change");
    expect(msg).toContain("pr-screenshots.mjs");
    expect(msg).toContain("pinpoint-gate");
    expect(
      firstInvoke.parsed.injectSteps?.[0]?.ephemeralMessage
    ).toBeUndefined();

    // Subsequent model call in the same turn does not repeat the reminder.
    const secondInvoke = runNudge("pre-invocation", {
      hookEventName: "PreInvocation",
      conversationId: "conv-ui-1",
      artifactDirectoryPath: artifactDir,
      cwd: repo,
      invocationNum: 2,
    });
    expect(secondInvoke.status).toBe(0);
    expect(secondInvoke.parsed).toEqual({});
  });

  it("does not arm UI reminder for non-UI commits, failed commits, dry-run commits, or non-commit commands", () => {
    const repo = makeGitRepo();
    const artifactDir = makeTempDir("agy-artifacts-");
    commitFile(repo, "scripts/workflow/helper.sh", "#!/usr/bin/env bash\n");

    // Non-UI commit
    runNudge("post-tool-ui-reminder", {
      hookEventName: "PostToolUse",
      conversationId: "conv-no-ui",
      artifactDirectoryPath: artifactDir,
      cwd: repo,
      toolCall: {
        name: "run_command",
        args: { CommandLine: 'git commit -m "non ui"' },
      },
    });

    // Now add a UI file, then test error / dry-run / non-commit
    commitFile(repo, "src/app/page.tsx", "export default function P(){}\n");

    for (const payload of [
      {
        hookEventName: "PostToolUse",
        conversationId: "conv-no-ui",
        artifactDirectoryPath: artifactDir,
        cwd: repo,
        error: "exit status 1",
        toolCall: {
          name: "run_command",
          args: { CommandLine: 'git commit -m "failed"' },
        },
      },
      {
        hookEventName: "PostToolUse",
        conversationId: "conv-no-ui",
        artifactDirectoryPath: artifactDir,
        cwd: repo,
        exitCode: 1,
        toolCall: {
          name: "run_command",
          args: { CommandLine: 'git commit -m "failed exitCode"' },
        },
      },
      {
        hookEventName: "PostToolUse",
        conversationId: "conv-no-ui",
        artifactDirectoryPath: artifactDir,
        cwd: repo,
        toolResponse: { exitCode: 128 },
        toolCall: {
          name: "run_command",
          args: { CommandLine: 'git commit -m "failed toolResponse"' },
        },
      },
      {
        hookEventName: "PostToolUse",
        conversationId: "conv-no-ui",
        artifactDirectoryPath: artifactDir,
        cwd: repo,
        toolCall: {
          name: "run_command",
          args: { CommandLine: 'git commit --dry-run -m "preview"' },
        },
      },
      {
        hookEventName: "PostToolUse",
        conversationId: "conv-no-ui",
        artifactDirectoryPath: artifactDir,
        cwd: repo,
        toolCall: {
          name: "run_command",
          args: { CommandLine: 'echo "git commit"' },
        },
      },
    ]) {
      runNudge("post-tool-ui-reminder", payload);
    }

    const invoke = runNudge("pre-invocation", {
      hookEventName: "PreInvocation",
      conversationId: "conv-no-ui",
      artifactDirectoryPath: artifactDir,
      cwd: repo,
      invocationNum: 1,
    });
    expect(invoke.status).toBe(0);
    expect(invoke.parsed).toEqual({});
  });

  it("gates prototype-mode reminder in PreInvocation to invocationNum === 0", () => {
    const wt = makeTempDir("agy-proto-pre-");
    const artifactDir = makeTempDir("agy-artifacts-");
    fs.writeFileSync(
      path.join(wt, ".prototype-mode"),
      "Design question: Compact card density?\n"
    );

    const turnStart = runNudge("pre-invocation", {
      hookEventName: "PreInvocation",
      conversationId: "conv-proto",
      artifactDirectoryPath: artifactDir,
      cwd: wt,
      invocationNum: 0,
    });
    expect(turnStart.status).toBe(0);
    expect(turnStart.parsed.injectSteps).toHaveLength(1);
    expect(
      turnStart.parsed.injectSteps?.[0]?.systemMessage?.systemMessage
    ).toContain("Prototype mode ACTIVE");

    const followUp = runNudge("pre-invocation", {
      hookEventName: "PreInvocation",
      conversationId: "conv-proto",
      artifactDirectoryPath: artifactDir,
      cwd: wt,
      invocationNum: 1,
    });
    expect(followUp.status).toBe(0);
    expect(followUp.parsed).toEqual({});
  });

  it("resolves worktree root from subdirectory cwd for .prototype-mode and consistent UI state keys, and prunes stale state atomically", () => {
    const repo = makeGitRepo();
    const subDir = path.join(repo, "src", "components");
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(repo, ".prototype-mode"),
      "Design question: Subdir root check?\n"
    );
    commitFile(repo, "src/components/Panel.tsx", "export const P = 1;\n");

    const artifactDir = makeTempDir("agy-subdir-artifacts-");
    const scratchDir = path.join(artifactDir, "scratch");
    fs.mkdirSync(scratchDir, { recursive: true });
    const stateFile = path.join(scratchDir, "pinpoint-ui-reminder.json");
    // Seed a stale entry (>24h old) to verify pruning on atomic write.
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        "stale-conv": {
          pending: false,
          headSha: "deadbeef",
          updatedAt: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
        },
      })
    );

    // Without conversationId, PostToolUse (`git -C <repo>`) and PreInvocation
    // (from subdir cwd) must resolve to the exact same canonical fallback key.
    runNudge("post-tool-ui-reminder", {
      hookEventName: "PostToolUse",
      artifactDirectoryPath: artifactDir,
      cwd: subDir,
      toolCall: {
        name: "run_command",
        args: { CommandLine: `git -C "${repo}" commit -m "add panel"` },
      },
    });

    const invoke = runNudge("pre-invocation", {
      hookEventName: "PreInvocation",
      artifactDirectoryPath: artifactDir,
      cwd: subDir,
      invocationNum: 0,
    });
    expect(invoke.status).toBe(0);
    expect(invoke.parsed.injectSteps).toHaveLength(2);
    expect(
      invoke.parsed.injectSteps?.[0]?.systemMessage?.systemMessage
    ).toContain("UI-touching change");
    expect(
      invoke.parsed.injectSteps?.[1]?.systemMessage?.systemMessage
    ).toContain("Design question: Subdir root check?");

    // Re-running PostToolUse on the same HEAD (e.g., aborted commit) must not re-arm.
    runNudge("post-tool-ui-reminder", {
      hookEventName: "PostToolUse",
      artifactDirectoryPath: artifactDir,
      cwd: subDir,
      toolCall: {
        name: "run_command",
        args: { CommandLine: 'git commit -m "no-op"' },
      },
    });
    const followUp = runNudge("pre-invocation", {
      hookEventName: "PreInvocation",
      artifactDirectoryPath: artifactDir,
      cwd: subDir,
      invocationNum: 1,
    });
    expect(followUp.parsed).toEqual({});

    // Verify stale entry was pruned and no temp files remain.
    const savedRaw: unknown = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    expect(isRecord(savedRaw) && !("stale-conv" in savedRaw)).toBe(true);
    const scratchEntries = fs.readdirSync(scratchDir);
    expect(scratchEntries.filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("fails open with {} on malformed JSON, empty stdin, or unknown mode", () => {
    for (const [mode, input] of [
      ["pre-invocation", "{not json"],
      ["session-start-chores", "{not json"],
      ["unknown-mode", "{}"],
      ["post-tool-ui-reminder", ""],
    ]) {
      const { status, parsed } = runNudge(mode, input);
      expect(status).toBe(0);
      expect(parsed).toEqual({});
    }
  });
});
