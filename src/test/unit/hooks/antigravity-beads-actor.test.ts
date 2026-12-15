// Unit tests for `scripts/hooks/antigravity-beads-actor.cjs` — the Antigravity
// PreToolUse hook that deterministically attributes `bd` calls to the session's
// registered Huddle name (fallback: "Antigravity", never Tim's git name).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const agentsDir = path.resolve(repoRoot, ".agents");
const hookScriptPath = path.resolve(
  repoRoot,
  "scripts/hooks/antigravity-beads-actor.cjs"
);

interface HookOutput {
  decision: string;
  overwrite?: {
    CommandLine?: string;
  };
}

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeWhoamiStub(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-beads-actor-"));
  tmpDirs.push(dir);
  const scriptPath = path.join(dir, "huddle-whoami.sh");
  fs.writeFileSync(scriptPath, `#!/usr/bin/env bash\n${body}\n`, {
    mode: 0o755,
  });
  return scriptPath;
}

function parseHookOutput(stdout: string): HookOutput {
  const parsed: unknown = JSON.parse(stdout);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("decision" in parsed) ||
    typeof parsed.decision !== "string"
  ) {
    throw new Error(`Unexpected hook stdout: ${stdout}`);
  }
  const output: HookOutput = { decision: parsed.decision };
  if ("overwrite" in parsed && parsed.overwrite !== undefined) {
    if (typeof parsed.overwrite !== "object" || parsed.overwrite === null) {
      throw new Error(`Unexpected overwrite field: ${stdout}`);
    }
    const overwrite: { CommandLine?: string } = {};
    if ("CommandLine" in parsed.overwrite) {
      if (typeof parsed.overwrite.CommandLine !== "string") {
        throw new Error(`Unexpected overwrite.CommandLine: ${stdout}`);
      }
      overwrite.CommandLine = parsed.overwrite.CommandLine;
    }
    output.overwrite = overwrite;
  }
  return output;
}

function runHook(
  payload: unknown,
  options?: { whoamiScript?: string; useManifestCommand?: boolean }
): { status: number | null; parsed: HookOutput } {
  const rawInput =
    typeof payload === "string" ? payload : JSON.stringify(payload);
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options?.whoamiScript !== undefined) {
    env.PINPOINT_HUDDLE_WHOAMI = options.whoamiScript;
  }

  const result = options?.useManifestCommand
    ? spawnSync(
        "sh",
        ["-c", "node ../scripts/hooks/antigravity-beads-actor.cjs"],
        {
          cwd: agentsDir,
          input: rawInput,
          encoding: "utf8",
          env,
        }
      )
    : spawnSync("node", [hookScriptPath], {
        input: rawInput,
        encoding: "utf8",
        env,
      });

  return { status: result.status, parsed: parseHookOutput(result.stdout) };
}

function makePayload(
  commandLine: string,
  conversationId = "b9867b2d-315c-4828-88b8-502fc168c7d4"
): Record<string, unknown> {
  return {
    hookEventName: "PreToolUse",
    conversationId,
    cwd: repoRoot,
    workspacePaths: [repoRoot],
    toolCall: {
      id: "toolu_bd_1",
      name: "run_command",
      args: { CommandLine: commandLine },
    },
  };
}

describe("antigravity-beads-actor.cjs", () => {
  it("injects the registered Huddle name via overwrite on a simple bd command", () => {
    const stub = makeWhoamiStub(
      'if [[ "$1" == "whoami" && "$2" == "sess-123" ]]; then echo "Antigravity-HarnessParity"; fi'
    );
    const { status, parsed } = runHook(
      makePayload('bd create --title "Ship parity"', "sess-123"),
      { whoamiScript: stub }
    );
    expect(status).toBe(0);
    expect(parsed).toEqual({
      decision: "allow",
      overwrite: {
        CommandLine:
          'BEADS_ACTOR=Antigravity-HarnessParity bd create --title "Ship parity"',
      },
    });
  });

  it("works when invoked via the .agents/hooks.json manifest command from .agents/", () => {
    const stub = makeWhoamiStub('echo "Antigravity-ManifestCheck"');
    const { status, parsed } = runHook(makePayload("bd ready"), {
      whoamiScript: stub,
      useManifestCommand: true,
    });
    expect(status).toBe(0);
    expect(parsed).toEqual({
      decision: "allow",
      overwrite: {
        CommandLine: "BEADS_ACTOR=Antigravity-ManifestCheck bd ready",
      },
    });
  });

  it("wraps compound and pipelined bd commands in a subshell so BEADS_ACTOR does not leak", () => {
    const stub = makeWhoamiStub('echo "Antigravity-Compound"');
    const cmd = "cd ~/beads && bd update PP-123 --status in_progress";
    const { status, parsed } = runHook(makePayload(cmd), {
      whoamiScript: stub,
    });
    expect(status).toBe(0);
    expect(parsed).toEqual({
      decision: "allow",
      overwrite: {
        CommandLine: `(export BEADS_ACTOR=Antigravity-Compound; ${cmd})`,
      },
    });
  });

  it("wraps command substitutions, leading negation (! bd), and brace groups in a subshell", () => {
    const stub = makeWhoamiStub('echo "Antigravity-Sub"');
    const subCmd = 'id=$(bd create --title "x" --json) && echo "$id"';
    expect(runHook(makePayload(subCmd), { whoamiScript: stub }).parsed).toEqual(
      {
        decision: "allow",
        overwrite: {
          CommandLine: `(export BEADS_ACTOR=Antigravity-Sub; ${subCmd})`,
        },
      }
    );

    const negCmd = "! bd show PP-missing";
    expect(runHook(makePayload(negCmd), { whoamiScript: stub }).parsed).toEqual(
      {
        decision: "allow",
        overwrite: {
          CommandLine: `(export BEADS_ACTOR=Antigravity-Sub; ${negCmd})`,
        },
      }
    );

    const commentCmd = "cd /tmp && bd list # show open beads";
    expect(
      runHook(makePayload(commentCmd), { whoamiScript: stub }).parsed
    ).toEqual({
      decision: "allow",
      overwrite: {
        CommandLine: `(export BEADS_ACTOR=Antigravity-Sub;\n${commentCmd}\n)`,
      },
    });

    // Verify subshell scoping does not leak BEADS_ACTOR into subsequent shell statements.
    const check = spawnSync(
      "sh",
      [
        "-c",
        'unset BEADS_ACTOR; (export BEADS_ACTOR=Antigravity-Sub; ! false); printf "after=%s" "${BEADS_ACTOR:-unset}"',
      ],
      { encoding: "utf8" }
    );
    expect(check.status).toBe(0);
    expect(check.stdout).toBe("after=unset");
  });

  it("falls back to Antigravity when session is unregistered, lookup fails, script is missing, or name is unsafe", () => {
    const unregistered = makeWhoamiStub("echo ''");
    const failing = makeWhoamiStub("exit 1");
    const unsafe = makeWhoamiStub('echo "Tim; rm -rf /"');
    const missing = path.join(os.tmpdir(), "nonexistent-huddle-whoami-xyz.sh");

    for (const whoamiScript of [unregistered, failing, unsafe, missing]) {
      const { status, parsed } = runHook(
        makePayload("bd close PP-123 --reason done"),
        { whoamiScript }
      );
      expect(status).toBe(0);
      expect(parsed).toEqual({
        decision: "allow",
        overwrite: {
          CommandLine: "BEADS_ACTOR=Antigravity bd close PP-123 --reason done",
        },
      });
    }
  });

  it("falls back to Antigravity when conversationId is absent or invalid", () => {
    const stub = makeWhoamiStub('echo "ShouldNotBeCalled"');
    const { parsed } = runHook(
      makePayload("bd update PP-1 --status closed", "bad id; rm -rf /"),
      { whoamiScript: stub }
    );
    expect(parsed).toEqual({
      decision: "allow",
      overwrite: {
        CommandLine: "BEADS_ACTOR=Antigravity bd update PP-1 --status closed",
      },
    });
  });

  it.each([
    ["--actor flag", "bd --actor Codex update PP-123 --status closed"],
    ["--actor= flag", "bd update PP-123 --actor=Codex --status closed"],
    ["inline BEADS_ACTOR=", "BEADS_ACTOR=Custom bd create --title foo"],
    ["env BEADS_ACTOR=", "env BEADS_ACTOR=Custom bd create --title foo"],
    [
      "exported BEADS_ACTOR=",
      "export BEADS_ACTOR=Custom && bd create --title foo",
    ],
  ])("does not rewrite when %s is already set", (_label, cmd) => {
    const stub = makeWhoamiStub('echo "Antigravity-ShouldSkip"');
    const { status, parsed } = runHook(makePayload(cmd), {
      whoamiScript: stub,
    });
    expect(status).toBe(0);
    expect(parsed).toEqual({ decision: "allow" });
  });

  it.each([
    ["plain git command", "git status"],
    ["quoted mention of bd", 'git commit -m "bd update PP-123"'],
    ["heredoc mentioning bd", "cat <<'EOF'\nbd close PP-123\nEOF"],
    ["command -v bd lookup", "command -v bd"],
    ["which bd lookup", "which bd"],
    ["rg searching for bd", "rg 'bd close' scripts/"],
  ])("does not rewrite non-bd commands (%s)", (_label, cmd) => {
    const stub = makeWhoamiStub('echo "Antigravity-ShouldNotRun"');
    const { status, parsed } = runHook(makePayload(cmd), {
      whoamiScript: stub,
    });
    expect(status).toBe(0);
    expect(parsed).toEqual({ decision: "allow" });
  });

  it("still injects when one bd segment has BEADS_ACTOR= and a second bd segment does not", () => {
    const stub = makeWhoamiStub('echo "Antigravity-Mixed"');
    const cmd = "BEADS_ACTOR=Other bd create --title a && bd close PP-2";
    const { parsed } = runHook(makePayload(cmd), { whoamiScript: stub });
    expect(parsed).toEqual({
      decision: "allow",
      overwrite: {
        CommandLine: `(export BEADS_ACTOR=Antigravity-Mixed; ${cmd})`,
      },
    });
  });

  it("fails open with allow (no overwrite) on malformed JSON, empty stdin, or non-run_command tools", () => {
    for (const input of [
      "",
      "{not json",
      JSON.stringify({ toolCall: { name: "read_file", args: { Path: "/a" } } }),
      JSON.stringify({ toolCall: { name: "run_command", args: {} } }),
    ]) {
      const { status, parsed } = runHook(input);
      expect(status).toBe(0);
      expect(parsed).toEqual({ decision: "allow" });
    }
  });
});
