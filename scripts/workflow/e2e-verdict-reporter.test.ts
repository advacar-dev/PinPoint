import type {
  FullConfig,
  FullResult,
  Suite,
  TestCase,
} from "@playwright/test/reporter";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import E2EVerdictReporter from "./e2e-verdict-reporter";

interface FakeTestInput {
  project: string;
  file: string;
  line?: number;
  title: string;
  outcome: "skipped" | "expected" | "unexpected" | "flaky";
}

function makeSuite(rootDir: string, inputs: readonly FakeTestInput[]): Suite {
  const tests = inputs.map((input) => {
    const testCase = {
      title: input.title,
      location: {
        file: path.join(rootDir, input.file),
        line: input.line ?? 10,
        column: 1,
      },
      outcome: () => input.outcome,
      parent: {
        project: () => ({ name: input.project }),
      },
    };
    return testCase as unknown as TestCase;
  });
  return { allTests: () => tests } as unknown as Suite;
}

function makeConfig(rootDir: string): FullConfig {
  return { rootDir } as unknown as FullConfig;
}

const PASSING_RESULT: FullResult = {
  status: "passed",
  startTime: new Date(),
  duration: 1000,
};

const FAILED_RESULT: FullResult = {
  status: "failed",
  startTime: new Date(),
  duration: 1000,
};

describe("E2EVerdictReporter", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "e2e-verdict-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes when gating browsers execute and succeed", async () => {
    const dir = makeTempDir();
    const summaryPath = path.join(dir, "summary.md");
    const reporter = new E2EVerdictReporter({ label: "PR", summaryPath });
    reporter.onBegin(
      makeConfig(path.join(dir, "e2e")),
      makeSuite(path.join(dir, "e2e"), [
        {
          project: "auth-setup",
          file: "auth.setup.ts",
          title: "authenticate",
          outcome: "expected",
        },
        {
          project: "chromium",
          file: "smoke/auth-flows.spec.ts",
          title: "logs in",
          outcome: "expected",
        },
        {
          project: "Mobile Chrome",
          file: "smoke/auth-flows.spec.ts",
          title: "logs in",
          outcome: "flaky",
        },
      ])
    );

    expect(await reporter.onEnd(PASSING_RESULT)).toEqual({ status: "passed" });
    const summary = readFileSync(summaryPath, "utf8");
    expect(summary).toContain("E2E PR: gating browsers green");
    expect(summary).toContain("3 tests collected, 3 executed (2 gating)");
  });

  it("overrides failed Playwright status to passed when only Mobile Safari failed", async () => {
    const dir = makeTempDir();
    const summaryPath = path.join(dir, "summary.md");
    const nonGatingOutputPath = path.join(dir, "safari.txt");
    const reporter = new E2EVerdictReporter({
      label: "Nightly",
      summaryPath,
      nonGatingOutputPath,
    });
    reporter.onBegin(
      makeConfig(path.join(dir, "e2e")),
      makeSuite(path.join(dir, "e2e"), [
        {
          project: "chromium",
          file: "smoke/navigation.spec.ts",
          title: "navigates",
          outcome: "expected",
        },
        {
          project: "Mobile Safari",
          file: "smoke/navigation.spec.ts",
          line: 42,
          title: "navigates",
          outcome: "unexpected",
        },
      ])
    );

    expect(await reporter.onEnd(FAILED_RESULT)).toEqual({ status: "passed" });
    expect(readFileSync(nonGatingOutputPath, "utf8")).toContain(
      "[Mobile Safari] smoke/navigation.spec.ts:42 navigates"
    );
    expect(readFileSync(summaryPath, "utf8")).toContain(
      "### Non-gating failures (1)"
    );
  });

  it("fails when a gating browser has an unexpected failure", async () => {
    const dir = makeTempDir();
    const summaryPath = path.join(dir, "summary.md");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const reporter = new E2EVerdictReporter({ label: "PR", summaryPath });
    reporter.onBegin(
      makeConfig(path.join(dir, "e2e")),
      makeSuite(path.join(dir, "e2e"), [
        {
          project: "chromium",
          file: "smoke/issues-crud.spec.ts",
          line: 25,
          title: "creates issue",
          outcome: "unexpected",
        },
      ])
    );

    expect(await reporter.onEnd(FAILED_RESULT)).toEqual({ status: "failed" });
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("1 gating browser failure(s)")
    );
    expect(readFileSync(summaryPath, "utf8")).toContain(
      "[chromium] smoke/issues-crud.spec.ts:25 creates issue"
    );
  });

  it("fails when zero tests are collected", async () => {
    const dir = makeTempDir();
    const reporter = new E2EVerdictReporter({ label: "PR" });
    reporter.onBegin(makeConfig(dir), makeSuite(dir, []));

    expect(await reporter.onEnd(PASSING_RESULT)).toEqual({ status: "failed" });
  });

  it("fails when every test is skipped (zero-skip guard)", async () => {
    const dir = makeTempDir();
    const reporter = new E2EVerdictReporter({ label: "PR" });
    reporter.onBegin(
      makeConfig(dir),
      makeSuite(dir, [
        {
          project: "chromium",
          file: "smoke/navigation.spec.ts",
          title: "skipped test",
          outcome: "skipped",
        },
      ])
    );

    expect(await reporter.onEnd(PASSING_RESULT)).toEqual({ status: "failed" });
  });

  it("fails when only auth-setup and non-gating tests execute (all gating skipped)", async () => {
    const dir = makeTempDir();
    const reporter = new E2EVerdictReporter({ label: "Nightly" });
    reporter.onBegin(
      makeConfig(dir),
      makeSuite(dir, [
        {
          project: "auth-setup",
          file: "auth.setup.ts",
          title: "setup",
          outcome: "expected",
        },
        {
          project: "chromium",
          file: "smoke/navigation.spec.ts",
          title: "skipped",
          outcome: "skipped",
        },
        {
          project: "Mobile Safari",
          file: "smoke/navigation.spec.ts",
          title: "runs on safari",
          outcome: "expected",
        },
      ])
    );

    expect(await reporter.onEnd(PASSING_RESULT)).toEqual({ status: "failed" });
  });

  it("fails on run-level errors even when all collected tests passed", async () => {
    const dir = makeTempDir();
    const reporter = new E2EVerdictReporter({ label: "PR" });
    reporter.onBegin(
      makeConfig(dir),
      makeSuite(dir, [
        {
          project: "chromium",
          file: "smoke/navigation.spec.ts",
          title: "passes",
          outcome: "expected",
        },
      ])
    );
    reporter.onError({ message: "Worker process exited unexpectedly" });

    expect(await reporter.onEnd(PASSING_RESULT)).toEqual({ status: "failed" });
  });

  it("fails when the run timed out or was interrupted", async () => {
    const dir = makeTempDir();
    const reporter = new E2EVerdictReporter({ label: "PR" });
    reporter.onBegin(
      makeConfig(dir),
      makeSuite(dir, [
        {
          project: "chromium",
          file: "smoke/navigation.spec.ts",
          title: "passes",
          outcome: "expected",
        },
      ])
    );

    expect(
      await reporter.onEnd({ ...PASSING_RESULT, status: "timedout" })
    ).toEqual({ status: "failed" });
    expect(
      await reporter.onEnd({ ...PASSING_RESULT, status: "interrupted" })
    ).toEqual({ status: "failed" });
  });

  it("enforces expectedTestListPath completeness for sharded runs", async () => {
    const dir = makeTempDir();
    const listPath = path.join(dir, "shard.txt");
    writeFileSync(
      listPath,
      "# shard 1\nsmoke/navigation.spec.ts\nfull/dashboard.spec.ts\n",
      "utf8"
    );
    const reporter = new E2EVerdictReporter({
      label: "Shard 1",
      expectedTestListPath: listPath,
    });
    reporter.onBegin(
      makeConfig(path.join(dir, "e2e")),
      makeSuite(path.join(dir, "e2e"), [
        {
          project: "chromium",
          file: "smoke/navigation.spec.ts",
          title: "navigates",
          outcome: "expected",
        },
      ])
    );

    expect(await reporter.onEnd(PASSING_RESULT)).toEqual({ status: "failed" });
  });

  it("passes when every file in expectedTestListPath appears in the run", async () => {
    const dir = makeTempDir();
    const listPath = path.join(dir, "shard.txt");
    writeFileSync(
      listPath,
      "smoke/navigation.spec.ts\nfull/dashboard.spec.ts\n",
      "utf8"
    );
    const reporter = new E2EVerdictReporter({
      label: "Shard 1",
      expectedTestListPath: listPath,
    });
    reporter.onBegin(
      makeConfig(path.join(dir, "e2e")),
      makeSuite(path.join(dir, "e2e"), [
        {
          project: "chromium",
          file: "smoke/navigation.spec.ts",
          title: "navigates",
          outcome: "expected",
        },
        {
          project: "chromium",
          file: "full/dashboard.spec.ts",
          title: "loads dashboard",
          outcome: "expected",
        },
      ])
    );

    expect(await reporter.onEnd(PASSING_RESULT)).toEqual({ status: "passed" });
  });
});
