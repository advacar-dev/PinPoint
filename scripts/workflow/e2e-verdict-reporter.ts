import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestError,
} from "@playwright/test/reporter";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface VerdictReporterOptions {
  label?: string;
  nonGatingProjects?: readonly string[];
  setupProjects?: readonly string[];
  expectedTestListPath?: string;
  summaryPath?: string;
  nonGatingOutputPath?: string;
}

function normalizeSpecPath(rootDir: string, filePath: string): string {
  const rel = path.isAbsolute(filePath)
    ? path.relative(rootDir, filePath)
    : filePath;
  return rel
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^e2e\//, "");
}

function loadExpectedFiles(listPath: string): {
  files: string[];
  error?: string;
} {
  let raw: string;
  try {
    raw = readFileSync(listPath, "utf8");
  } catch {
    return {
      files: [],
      error: `expected test list \`${listPath}\` is missing`,
    };
  }
  const files = [
    ...new Set(
      raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("#"))
        .map((line) => line.replace(/^\.\//, "").replace(/^e2e\//, ""))
    ),
  ];
  if (files.length === 0) {
    return {
      files: [],
      error: `expected test list \`${listPath}\` names no files`,
    };
  }
  return { files };
}

export default class E2EVerdictReporter implements Reporter {
  private readonly label: string;
  private readonly nonGating: ReadonlySet<string>;
  private readonly setupProjects: ReadonlySet<string>;
  private readonly expectedTestListPath: string | undefined;
  private readonly summaryPath: string | undefined;
  private readonly nonGatingOutputPath: string | undefined;
  private rootDir = process.cwd();
  private rootSuite: Suite | undefined;
  private readonly runErrors: string[] = [];

  constructor(options: VerdictReporterOptions = {}) {
    this.label =
      options.label ?? process.env["PLAYWRIGHT_VERDICT_LABEL"] ?? "E2E";
    this.nonGating = new Set(options.nonGatingProjects ?? ["Mobile Safari"]);
    this.setupProjects = new Set(options.setupProjects ?? ["auth-setup"]);
    this.expectedTestListPath =
      options.expectedTestListPath ??
      process.env["PLAYWRIGHT_EXPECTED_TEST_LIST"];
    this.summaryPath =
      options.summaryPath ?? process.env["GITHUB_STEP_SUMMARY"];
    this.nonGatingOutputPath =
      options.nonGatingOutputPath ??
      process.env["PLAYWRIGHT_NON_GATING_SUMMARY_FILE"];
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.rootDir = config.rootDir;
    this.rootSuite = suite;
  }

  onError(error: TestError): void {
    this.runErrors.push(error.message ?? error.value ?? "Unknown run error");
  }

  onEnd(result: FullResult): Promise<{ status: FullResult["status"] }> {
    return Promise.resolve(this.evaluate(result));
  }

  private evaluate(result: FullResult): { status: FullResult["status"] } {
    if (result.status === "timedout" || result.status === "interrupted") {
      return this.fail(`Playwright run did not complete (${result.status}).`);
    }

    const tests = this.rootSuite?.allTests() ?? [];
    const gatingFailures: string[] = [];
    const nonGatingFailures: string[] = [];
    const observedFiles = new Set<string>();
    let executedTests = 0;
    let gatingExecutedTests = 0;

    for (const test of tests) {
      const project = test.parent.project()?.name ?? "unknown";
      const file = normalizeSpecPath(this.rootDir, test.location.file);
      observedFiles.add(file);
      const outcome = test.outcome();
      if (outcome !== "skipped") {
        executedTests += 1;
        if (!this.setupProjects.has(project) && !this.nonGating.has(project)) {
          gatingExecutedTests += 1;
        }
      }
      if (outcome === "unexpected") {
        const entry = `[${project}] ${file}:${String(test.location.line)} ${test.title}`;
        if (this.nonGating.has(project)) nonGatingFailures.push(entry);
        else gatingFailures.push(entry);
      }
    }

    if (nonGatingFailures.length > 0 && this.nonGatingOutputPath) {
      writeFileSync(
        this.nonGatingOutputPath,
        `${nonGatingFailures.join("\n")}\n`,
        "utf8"
      );
    }

    if (this.runErrors.length > 0) {
      return this.fail(
        `${String(this.runErrors.length)} run-level error(s) outside any spec`,
        this.runErrors,
        nonGatingFailures
      );
    }
    if (gatingFailures.length > 0) {
      return this.fail(
        `${String(gatingFailures.length)} gating browser failure(s) across ${String(tests.length)} tests`,
        gatingFailures,
        nonGatingFailures
      );
    }
    if (tests.length === 0) {
      return this.fail("0 tests collected — nothing ran.");
    }
    if (executedTests === 0) {
      return this.fail(
        `0 of ${String(tests.length)} tests executed — the entire suite was skipped.`
      );
    }
    if (this.expectedTestListPath) {
      const loaded = loadExpectedFiles(this.expectedTestListPath);
      if (loaded.error) return this.fail(loaded.error, [], nonGatingFailures);
      const missing = loaded.files.filter((f) => !observedFiles.has(f));
      if (missing.length > 0) {
        return this.fail(
          `${String(missing.length)} assigned spec file(s) absent from run`,
          missing,
          nonGatingFailures
        );
      }
    }
    if (gatingExecutedTests === 0) {
      return this.fail(
        "0 gating browser tests executed (only setup or non-gating projects ran).",
        [],
        nonGatingFailures
      );
    }

    const lines = [
      `## E2E ${this.label}: gating browsers green`,
      "",
      `- ${String(tests.length)} tests collected, ${String(executedTests)} executed (${String(gatingExecutedTests)} gating)`,
      `- ${String(nonGatingFailures.length)} non-gating failure(s)`,
      ...formatBlock("Non-gating failures", nonGatingFailures),
    ];
    this.emitSummary(lines);
    if (nonGatingFailures.length > 0) {
      console.log(
        `Non-gating failures (${this.label}):\n${nonGatingFailures.join("\n")}`
      );
    }
    console.log(
      `Gating browsers green (${this.label}): ${String(executedTests)}/${String(tests.length)} tests executed.`
    );
    return { status: "passed" };
  }

  private fail(
    reason: string,
    details: readonly string[] = [],
    nonGatingFailures: readonly string[] = []
  ): { status: "failed" } {
    console.error(`::error::E2E ${this.label}: ${reason}`);
    if (details.length > 0) console.error(details.join("\n"));
    this.emitSummary([
      `## E2E ${this.label}: failed`,
      "",
      reason,
      ...formatBlock("Failures", details),
      ...formatBlock("Non-gating failures", nonGatingFailures),
    ]);
    return { status: "failed" };
  }

  private emitSummary(lines: readonly string[]): void {
    if (!this.summaryPath) return;
    appendFileSync(this.summaryPath, `${lines.join("\n")}\n`, "utf8");
  }
}

function formatBlock(heading: string, items: readonly string[]): string[] {
  if (items.length === 0) return [];
  return [
    "",
    `### ${heading} (${String(items.length)})`,
    "",
    "```",
    ...items,
    "```",
  ];
}
