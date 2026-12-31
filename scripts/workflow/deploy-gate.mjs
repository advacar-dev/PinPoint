#!/usr/bin/env node
/**
 * Deploy Gate CLI & testable core helpers for `.github/workflows/deploy-gate.yml`.
 *
 * Subcommands:
 *   plan          Evaluate deploy freeze, live Vercel SHA, rollback-pause state,
 *                 docs-only skip, and migration classification; write GitHub
 *                 Actions outputs and step summary.
 *   promote       Wait for the staged Vercel production deployment of HEAD_SHA,
 *                 promote it (with retry), verify `/api/health/db` (status +
 *                 commit SHA), and execute Automatic Instant Rollback + alert
 *                 on safe-deploy verification failure (never auto-rollback on
 *                 destructive migrations).
 *   alert         Send a best-effort alert to `pinpoint-ops` `/internal/alert`
 *                 using a GCP OIDC bearer token (graceful no-op when
 *                 `PINPOINT_OPS_URL` or OIDC token is unset).
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_VERCEL_ORG_ID = "team_zzA06X2OovTRICJvumy6ECff";
export const DEFAULT_VERCEL_PROJECT_ID = "prj_1AkagxysfqNb9aP4AHs8yvg9DvIv";
export const DEFAULT_HEALTH_URL =
  "https://pinpoint.austinpinballcollective.org/api/health/db";

const VERCEL_API_BASE = "https://api.vercel.com";
const DEFAULT_WAIT_READY_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_WAIT_READY_POLL_MS = 15 * 1000;
const DEFAULT_PROMOTE_SETTLE_TIMEOUT_MS = 2 * 60 * 1000;
const DEFAULT_PROMOTE_SETTLE_POLL_MS = 5 * 1000;
const DEFAULT_HEALTH_ATTEMPTS = 6;
const DEFAULT_HEALTH_INTERVAL_MS = 5 * 1000;
const DEFAULT_HTTP_TIMEOUT_MS = 15 * 1000;

const NON_RUNTIME_PATH_PATTERNS = [
  /^docs\//,
  /^[^/]+\.md$/,
  /^\.agents\//,
  /^\.claude\//,
  /^\.github\/ISSUE_TEMPLATE\//,
  /^LICENSE$/,
];

/**
 * Returns true when `filePath` is strictly documentation / agent / template
 * metadata that cannot change production runtime behavior.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
export function isNonRuntimePath(filePath) {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  return NON_RUNTIME_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Returns true when every changed file in the list is non-runtime.
 *
 * @param {readonly string[]} changedFiles
 * @returns {boolean}
 */
export function isDocsOnlyChangeSet(changedFiles) {
  return (
    changedFiles.length > 0 &&
    changedFiles.every((file) => isNonRuntimePath(file))
  );
}

/**
 * Strips SQL comments and single-quoted string literals so conservative
 * destructive-DDL regexes do not trip on comments or string values.
 *
 * @param {string} sqlText
 * @returns {string}
 */
export function stripSqlCommentsAndLiterals(sqlText) {
  let out = "";
  let i = 0;
  const len = sqlText.length;

  while (i < len) {
    const ch = sqlText[i];
    const next = sqlText[i + 1];

    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && sqlText[i] !== "\n") i += 1;
      out += " ";
      continue;
    }

    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (sqlText[i] === "/" && sqlText[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sqlText[i] === "*" && sqlText[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out += " ";
      continue;
    }

    if (ch === "'") {
      i += 1;
      while (i < len) {
        if (sqlText[i] === "'" && sqlText[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sqlText[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      out += "''";
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

const CONSERVATIVE_DESTRUCTIVE_RULES = [
  {
    name: "drop-object",
    pattern:
      /\bDROP\s+(?:TABLE|COLUMN|SCHEMA|VIEW|MATERIALIZED\s+VIEW|TYPE|TRIGGER|FUNCTION|POLICY|INDEX|CONSTRAINT|SEQUENCE|EXTENSION|DOMAIN)\b/i,
  },
  {
    name: "truncate-table",
    pattern: /\bTRUNCATE\b/i,
  },
  {
    name: "delete-from",
    pattern: /\bDELETE\s+FROM\b/i,
  },
  {
    name: "update-data",
    pattern:
      /(?:^|[;)]|\b(?:BEGIN|THEN|ELSE|LOOP))\s*UPDATE\s+(?:ONLY\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)(?:\.(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*))?(?:\s+(?:AS\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*))?\s+SET\b/i,
  },
  {
    name: "alter-rename",
    pattern: /\bALTER\s+TABLE\b[^;]*\bRENAME\b/i,
  },
  {
    name: "alter-column-type",
    pattern: /\bALTER\s+TABLE\b[^;]*\bALTER\s+(?:COLUMN\s+)?[^;]*\bTYPE\b/i,
  },
  {
    name: "set-not-null",
    pattern: /\bALTER\s+TABLE\b[^;]*\bSET\s+NOT\s+NULL\b/i,
  },
  {
    name: "add-column-not-null-no-default",
    pattern:
      /\bALTER\s+TABLE\b[^;]*\bADD\s+(?:COLUMN\s+)?(?:(?!(?:\bDEFAULT\b|;))[\s\S])*\bNOT\s+NULL\b(?![^;]*\bDEFAULT\b)/i,
  },
  {
    name: "rls-policy-change",
    pattern:
      /\b(?:CREATE|ALTER)\s+POLICY\b|\b(?:ENABLE|DISABLE)\s+ROW\s+LEVEL\s+SECURITY\b/i,
  },
  {
    name: "blocking-unique-index",
    pattern: /\bCREATE\s+UNIQUE\s+INDEX\s+(?!CONCURRENTLY\b)/i,
  },
  {
    name: "blocking-constraint",
    pattern:
      /\bALTER\s+TABLE\b[^;]*\bADD\s+(?:CONSTRAINT\b[^;]*)?(?:FOREIGN\s+KEY|CHECK|UNIQUE)\b(?![^;]*\bNOT\s+VALID\b)/i,
  },
];

/**
 * Conservative fallback SQL classifier used when `scripts/classify-migrations.mjs`
 * is not yet present on the branch.
 *
 * @param {string} sqlText
 * @param {string} [fileLabel]
 * @returns {{ destructive: boolean, reasons: string[] }}
 */
export function classifySqlFallback(sqlText, fileLabel = "<inline>") {
  const cleaned = stripSqlCommentsAndLiterals(sqlText);
  const reasons = [];
  for (const rule of CONSERVATIVE_DESTRUCTIVE_RULES) {
    if (rule.pattern.test(cleaned)) {
      reasons.push(`${fileLabel}: ${rule.name}`);
    }
  }
  return { destructive: reasons.length > 0, reasons };
}

/**
 * Classify a list of migration SQL file paths. Prefers `scripts/classify-migrations.mjs`
 * when present (from #2775), falling back to `classifySqlFallback`.
 *
 * @param {readonly string[]} migrationFiles
 * @param {{
 *   cwd?: string,
 *   existsSyncImpl?: (filePath: string) => boolean,
 *   readFileSyncImpl?: (filePath: string, encoding: BufferEncoding) => string,
 *   execFileSyncImpl?: (file: string, args: readonly string[], options: Record<string, unknown>) => string | Buffer,
 * }} [deps]
 * @returns {{ hasMigrations: boolean, hasDestructiveMigrations: boolean, reasons: string[], usedCanonicalClassifier: boolean }}
 */
export function classifyChangedMigrations(migrationFiles, deps = {}) {
  const sqlFiles = migrationFiles.filter((file) => file.endsWith(".sql"));
  if (sqlFiles.length === 0) {
    return {
      hasMigrations: false,
      hasDestructiveMigrations: false,
      reasons: [],
      usedCanonicalClassifier: false,
    };
  }

  const cwd = deps.cwd ?? process.cwd();
  const exists = deps.existsSyncImpl ?? existsSync;
  const readFile = deps.readFileSyncImpl ?? readFileSync;
  const execFile = deps.execFileSyncImpl ?? execFileSync;

  const classifierPath = path.resolve(cwd, "scripts/classify-migrations.mjs");
  const existingFiles = sqlFiles.filter((file) =>
    exists(path.resolve(cwd, file))
  );
  if (existingFiles.length === 0) {
    return {
      hasMigrations: true,
      hasDestructiveMigrations: true,
      reasons: [
        `Removed migration file(s) detected: ${sqlFiles.join(", ")} (treated as destructive)`,
      ],
      usedCanonicalClassifier: false,
    };
  }

  if (exists(classifierPath)) {
    const raw = execFile(process.execPath, [classifierPath, ...existingFiles], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const parsed = JSON.parse(String(raw));
    const reasons = Array.isArray(parsed.reasons)
      ? parsed.reasons.map((reason) => {
          if (typeof reason === "string") return reason;
          if (reason && typeof reason === "object") {
            const filePrefix =
              typeof reason.file === "string" && reason.file.length > 0
                ? `${reason.file}: `
                : "";
            const rule =
              typeof reason.rule === "string" && reason.rule.length > 0
                ? reason.rule
                : "destructive";
            const message =
              typeof reason.message === "string" && reason.message.length > 0
                ? ` - ${reason.message}`
                : "";
            return `${filePrefix}${rule}${message}`;
          }
          return String(reason);
        })
      : [];
    return {
      hasMigrations: true,
      hasDestructiveMigrations: Boolean(parsed.destructive),
      reasons,
      usedCanonicalClassifier: true,
    };
  }

  // Fail closed when the canonical classifier (`scripts/classify-migrations.mjs`)
  // is absent: run the conservative fallback for diagnostic reasons AND treat
  // pending migrations as destructive so scheduled runs never blindly apply them.
  const reasons = [
    "Canonical classifier scripts/classify-migrations.mjs is absent; failing closed and treating pending migration(s) as destructive",
  ];
  for (const file of existingFiles) {
    const sqlText = String(readFile(path.resolve(cwd, file), "utf8"));
    const result = classifySqlFallback(sqlText, file);
    reasons.push(...result.reasons);
  }
  return {
    hasMigrations: true,
    hasDestructiveMigrations: true,
    reasons,
    usedCanonicalClassifier: false,
  };
}

/**
 * Default sleep helper.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Normalize a deployment record from Vercel's v6/v9/v13 APIs.
 *
 * @param {Record<string, unknown> | null | undefined} raw
 */
export function normalizeVercelDeployment(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id =
    typeof raw.id === "string"
      ? raw.id
      : typeof raw.uid === "string"
        ? raw.uid
        : null;
  if (!id) return null;
  const meta =
    raw.meta && typeof raw.meta === "object"
      ? /** @type {Record<string, unknown>} */ (raw.meta)
      : {};
  const commitSha =
    typeof meta.githubCommitSha === "string" && meta.githubCommitSha.trim()
      ? meta.githubCommitSha.trim()
      : null;
  const state =
    typeof raw.readyState === "string"
      ? raw.readyState
      : typeof raw.state === "string"
        ? raw.state
        : null;
  const readySubstate =
    typeof raw.readySubstate === "string" && raw.readySubstate.trim()
      ? raw.readySubstate.trim().toUpperCase()
      : null;
  const createdAt =
    typeof raw.createdAt === "number"
      ? raw.createdAt
      : typeof raw.created === "number"
        ? raw.created
        : null;
  const aliasAssigned = Boolean(raw.aliasAssigned);

  return {
    id,
    commitSha,
    state,
    readySubstate,
    createdAt,
    aliasAssigned,
    target: typeof raw.target === "string" ? raw.target : null,
  };
}

/**
 * Create a minimal Vercel REST API client scoped to one project + team.
 *
 * @param {{
 *   token: string,
 *   orgId?: string,
 *   projectId?: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} config
 */
export function createVercelClient(config) {
  const token = config.token?.trim();
  if (!token) {
    throw new Error("VERCEL_TOKEN is required");
  }
  const orgId = config.orgId?.trim() || DEFAULT_VERCEL_ORG_ID;
  const projectId = config.projectId?.trim() || DEFAULT_VERCEL_PROJECT_ID;
  const fetchImpl = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;

  /**
   * @param {string} pathname
   * @param {{ method?: string, query?: Record<string, string>, body?: unknown }} [opts]
   */
  async function request(pathname, opts = {}) {
    const url = new URL(`${VERCEL_API_BASE}${pathname}`);
    url.searchParams.set("teamId", orgId);
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        url.searchParams.set(k, v);
      }
    }

    const res = await fetchImpl(url.toString(), {
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text.slice(0, 300) };
      }
    }
    if (!res.ok) {
      const msg =
        json &&
        typeof json === "object" &&
        "error" in json &&
        json.error &&
        typeof json.error === "object" &&
        "message" in json.error
          ? String(json.error.message)
          : `HTTP ${res.status}`;
      throw new Error(`Vercel API ${opts.method ?? "GET"} ${pathname}: ${msg}`);
    }
    return json;
  }

  async function getProject() {
    const project = await request(
      `/v9/projects/${encodeURIComponent(projectId)}`
    );
    const targets =
      project && typeof project === "object" && project.targets
        ? project.targets
        : {};
    const liveDeployment = normalizeVercelDeployment(targets.production);
    const lastAliasRequest =
      project &&
      typeof project === "object" &&
      project.lastAliasRequest &&
      typeof project.lastAliasRequest === "object"
        ? project.lastAliasRequest
        : null;
    return {
      liveDeployment,
      lastAliasRequest,
    };
  }

  /**
   * @param {{ limit?: number, state?: string }} [opts]
   */
  async function listProductionDeployments(opts = {}) {
    /** @type {Record<string, string>} */
    const query = {
      projectId,
      target: "production",
      limit: String(opts.limit ?? 20),
    };
    if (opts.state) {
      query.state = opts.state;
    }
    const data = await request("/v6/deployments", { query });
    const rawList =
      data && typeof data === "object" && Array.isArray(data.deployments)
        ? data.deployments
        : [];
    return rawList.map(normalizeVercelDeployment).filter(Boolean);
  }

  /** @param {string} deploymentId */
  async function promoteDeployment(deploymentId) {
    return request(
      `/v10/projects/${encodeURIComponent(projectId)}/promote/${encodeURIComponent(deploymentId)}`,
      { method: "POST" }
    );
  }

  /** @param {string} deploymentId */
  async function rollbackDeployment(deploymentId) {
    return request(
      `/v9/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(deploymentId)}`,
      { method: "POST" }
    );
  }

  return {
    orgId,
    projectId,
    getProject,
    listProductionDeployments,
    promoteDeployment,
    rollbackDeployment,
  };
}

/**
 * Send a best-effort operational alert to `pinpoint-ops` `/internal/alert`.
 * Graceful no-op when `opsUrl` or `oidcToken` is absent.
 *
 * @param {{
 *   opsUrl?: string | undefined,
 *   oidcToken?: string | undefined,
 *   severity: "immediate" | "digest",
 *   title: string,
 *   message: string,
 *   fingerprint?: string,
 *   url?: string,
 *   metadata?: Record<string, unknown>,
 * }} alert
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [deps]
 * @returns {Promise<{ sent: boolean, skipped?: boolean, status?: number, error?: string }>}
 */
export async function sendOpsAlert(alert, deps = {}) {
  const baseUrl = alert.opsUrl?.trim().replace(/\/+$/, "");
  const token = alert.oidcToken?.trim();
  if (!baseUrl || !token) {
    return { sent: false, skipped: true };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 8_000;

  try {
    const res = await fetchImpl(`${baseUrl}/internal/alert`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        source: "deploy-gate",
        severity: alert.severity,
        title: alert.title,
        message: alert.message,
        ...(alert.fingerprint ? { fingerprint: alert.fingerprint } : {}),
        ...(alert.url ? { url: alert.url } : {}),
        ...(alert.metadata ? { metadata: alert.metadata } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        sent: false,
        status: res.status,
        error: `pinpoint-ops /internal/alert returned HTTP ${res.status}`,
      };
    }
    return { sent: true, status: res.status };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Check if `ancestorSha` is a git ancestor of `descendantSha`.
 *
 * @param {string} ancestorSha
 * @param {string} descendantSha
 * @param {{ execFileSyncImpl?: typeof execFileSync, cwd?: string }} [deps]
 * @returns {boolean}
 */
export function isGitAncestor(ancestorSha, descendantSha, deps = {}) {
  if (!ancestorSha || !descendantSha) return false;
  if (ancestorSha === descendantSha) return true;
  const execFile = deps.execFileSyncImpl ?? execFileSync;
  try {
    execFile(
      "git",
      ["merge-base", "--is-ancestor", ancestorSha, descendantSha],
      {
        cwd: deps.cwd ?? process.cwd(),
        stdio: ["ignore", "ignore", "ignore"],
      }
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * List changed files between `baseSha` and `headSha`, optionally scoped to a path.
 *
 * @param {string} baseSha
 * @param {string} headSha
 * @param {{ pathspec?: string, execFileSyncImpl?: typeof execFileSync, cwd?: string }} [opts]
 * @returns {string[]}
 */
export function listChangedFiles(baseSha, headSha, opts = {}) {
  const execFile = opts.execFileSyncImpl ?? execFileSync;
  const args = ["diff", "--name-only", `${baseSha}..${headSha}`];
  if (opts.pathspec) {
    args.push("--", opts.pathspec);
  }
  const output = String(
    execFile("git", args, {
      cwd: opts.cwd ?? process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  );
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Returns true when a production deployment was previously promoted to live
 * production (rather than remaining a never-promoted staged build).
 *
 * Vercel assigns automatic branch aliases to staged builds too, so
 * `aliasAssigned` is a truthy timestamp on both staged and promoted builds.
 * When `readySubstate` is present:
 * - `"STAGED"` → `false` (never promoted)
 * - `"PROMOTED"`, `"ROLLING"`, or `"ROLLBACK"` → `true`
 * - Any other non-empty string (unknown future substate) → logs a warning and
 *   returns `true` (fail-closed for rollback safety so a real rollback is not
 *   silently ignored).
 * Falls back to `Boolean(dep.aliasAssigned)` when `readySubstate` is
 * absent/null (older API responses or fixtures).
 *
 * @param {{ id?: string, readySubstate?: string | null, aliasAssigned?: boolean }} dep
 * @returns {boolean}
 */
function isPreviouslyPromotedDeployment(dep) {
  if (typeof dep.readySubstate === "string" && dep.readySubstate.trim()) {
    const substate = dep.readySubstate.trim().toUpperCase();
    if (substate === "STAGED") return false;
    if (
      substate === "PROMOTED" ||
      substate === "ROLLING" ||
      substate === "ROLLBACK"
    ) {
      return true;
    }
    console.warn(
      `Unknown Vercel deployment readySubstate "${substate}"${dep.id ? ` for ${dep.id}` : ""}; treating as previously promoted (fail-closed for rollback safety)`
    );
    return true;
  }
  return Boolean(dep.aliasAssigned);
}

/**
 * Detect whether production was rolled back (manually or automatically) so a
 * scheduled deploy gate never silently re-promotes over a rollback.
 *
 * Distinguishes previously-promoted deployments (`readySubstate` of
 * `"PROMOTED"`, `"ROLLING"`, `"ROLLBACK"`, or an unknown non-`"STAGED"`
 * substate failing closed; falling back to `aliasAssigned` when
 * `readySubstate` is absent) from never-promoted staged builds
 * (`readySubstate: "STAGED"`, even when `aliasAssigned` is truthy).
 *
 * @param {{
 *   liveDeployment: ReturnType<typeof normalizeVercelDeployment>,
 *   lastAliasRequest: Record<string, unknown> | null,
 *   recentProductionDeployments: NonNullable<ReturnType<typeof normalizeVercelDeployment>>[],
 *   isAncestor: (ancestor: string, descendant: string) => boolean,
 * }} params
 * @returns {{ rollbackDetected: boolean, reason: string | null, rolledBackFromSha: string | null }}
 */
export function detectRollbackState(params) {
  const {
    liveDeployment,
    lastAliasRequest,
    recentProductionDeployments,
    isAncestor,
  } = params;

  if (!liveDeployment) {
    return { rollbackDetected: false, reason: null, rolledBackFromSha: null };
  }

  if (
    lastAliasRequest &&
    typeof lastAliasRequest.type === "string" &&
    lastAliasRequest.type.toLowerCase() === "rollback" &&
    lastAliasRequest.jobStatus !== "FAILED"
  ) {
    const fromId =
      typeof lastAliasRequest.fromDeploymentId === "string"
        ? lastAliasRequest.fromDeploymentId
        : null;
    const fromDeployment = fromId
      ? recentProductionDeployments.find((d) => d.id === fromId)
      : null;
    return {
      rollbackDetected: true,
      reason: `Vercel last production alias operation was a rollback to ${liveDeployment.id} (${liveDeployment.commitSha?.slice(0, 7) ?? "unknown"})`,
      rolledBackFromSha: fromDeployment?.commitSha ?? null,
    };
  }

  if (!liveDeployment.commitSha) {
    return { rollbackDetected: false, reason: null, rolledBackFromSha: null };
  }

  for (const dep of recentProductionDeployments) {
    if (dep.id === liveDeployment.id) continue;
    if (dep.state !== "READY") continue;
    if (!isPreviouslyPromotedDeployment(dep)) continue;
    if (!dep.commitSha || dep.commitSha === liveDeployment.commitSha) continue;

    // If the currently live commit is a strict ancestor of a previously-promoted
    // READY production deployment, production was rolled back to an older commit.
    if (isAncestor(liveDeployment.commitSha, dep.commitSha)) {
      return {
        rollbackDetected: true,
        reason: `Live production commit ${liveDeployment.commitSha.slice(0, 7)} is strictly behind previously promoted deployment ${dep.id} (${dep.commitSha.slice(0, 7)})`,
        rolledBackFromSha: dep.commitSha,
      };
    }
  }

  return { rollbackDetected: false, reason: null, rolledBackFromSha: null };
}

/**
 * Evaluate the Plan & Guard phase.
 *
 * @param {{
 *   eventName: string,
 *   headSha: string,
 *   deployFreeze: boolean,
 *   force: boolean,
 *   allowDestructive: boolean,
 *   reason?: string,
 *   opsUrl?: string,
 *   oidcToken?: string,
 *   runUrl?: string,
 * }} input
 * @param {{
 *   vercel: ReturnType<typeof createVercelClient>,
 *   isAncestor?: (ancestor: string, descendant: string) => boolean,
 *   listChangedFiles?: (baseSha: string, headSha: string, pathspec?: string) => string[],
 *   classifyMigrations?: (files: readonly string[]) => ReturnType<typeof classifyChangedMigrations>,
 *   sendAlert?: typeof sendOpsAlert,
 * }} deps
 */
export async function evaluatePlan(input, deps) {
  const isAncestorFn = deps.isAncestor ?? ((a, b) => isGitAncestor(a, b));
  const listChangedFn =
    deps.listChangedFiles ??
    ((base, head, pathspec) =>
      listChangedFiles(base, head, pathspec ? { pathspec } : {}));
  const classifyFn =
    deps.classifyMigrations ?? ((files) => classifyChangedMigrations(files));
  const alertFn = deps.sendAlert ?? sendOpsAlert;

  const isScheduled = input.eventName === "schedule";
  const shortHead = input.headSha.slice(0, 7);

  if (input.deployFreeze && !input.force) {
    return {
      shouldDeploy: false,
      exitCode: 0,
      status: "skipped_freeze",
      summary:
        "Deploy paused: `DEPLOY_FREEZE` is enabled. Trigger workflow_dispatch with `force=true` to override.",
      liveDeploymentId: "",
      liveSha: "",
      hasMigrations: false,
      hasDestructiveMigrations: false,
      migrationReasons: [],
    };
  }

  const { liveDeployment, lastAliasRequest } = await deps.vercel.getProject();
  const recentProductionDeployments =
    await deps.vercel.listProductionDeployments({ limit: 20 });

  const liveDeploymentId = liveDeployment?.id ?? "";
  const liveSha = liveDeployment?.commitSha ?? "";
  const shortLive = liveSha ? liveSha.slice(0, 7) : "none";

  if (liveSha && liveSha === input.headSha && !input.force) {
    return {
      shouldDeploy: false,
      exitCode: 0,
      status: "already_live",
      summary: `Already live: production deployment \`${liveDeploymentId}\` is already serving \`${shortHead}\`.`,
      liveDeploymentId,
      liveSha,
      hasMigrations: false,
      hasDestructiveMigrations: false,
      migrationReasons: [],
    };
  }

  const rollback = detectRollbackState({
    liveDeployment,
    lastAliasRequest,
    recentProductionDeployments,
    isAncestor: isAncestorFn,
  });

  if (rollback.rollbackDetected && !input.force) {
    await alertFn({
      opsUrl: input.opsUrl,
      oidcToken: input.oidcToken,
      severity: "digest",
      fingerprint: `deploy-gate:rollback-pause:${shortLive}`,
      title: "Scheduled deploy paused after rollback",
      message: `${rollback.reason}. Refusing automatic promotion of ${shortHead}; trigger manual Deploy now with force=true to resume.`,
      url: input.runUrl,
      metadata: {
        liveDeploymentId,
        liveSha,
        headSha: input.headSha,
        rolledBackFromSha: rollback.rolledBackFromSha,
      },
    });
    return {
      shouldDeploy: false,
      exitCode: 0,
      status: "paused_rollback",
      summary: `Deploy paused (rollback detected): ${rollback.reason}. Re-run manually with \`force=true\` when ready to resume.`,
      liveDeploymentId,
      liveSha,
      hasMigrations: false,
      hasDestructiveMigrations: false,
      migrationReasons: [],
    };
  }

  const canDiffFromLive = Boolean(
    liveSha && isAncestorFn(liveSha, input.headSha)
  );
  if (!canDiffFromLive) {
    const unknownHistoryReason =
      "Live commit could not be diffed against HEAD (missing live SHA or non-ancestor history).";
    const allowUnknownHistory =
      !isScheduled && input.force && input.allowDestructive;
    if (!allowUnknownHistory) {
      await alertFn({
        opsUrl: input.opsUrl,
        oidcToken: input.oidcToken,
        severity: "digest",
        fingerprint: `deploy-gate:unknown-history:${shortHead}`,
        title: `Deploy gate blocked: unknown diff history (${shortHead})`,
        message: `Refused promotion of ${shortHead}: live production commit (${shortLive}) cannot be diffed against HEAD. Verify git history and trigger Deploy now with both force=true and allow_destructive=true (disables auto-rollback) if appropriate.`,
        url: input.runUrl,
        metadata: {
          headSha: input.headSha,
          liveSha: liveSha || null,
          eventName: input.eventName,
        },
      });
      return {
        shouldDeploy: false,
        exitCode: 1,
        status: "blocked_unknown_history",
        summary: `Refused promotion of \`${shortHead}\`: live production commit (\`${shortLive}\`) cannot be diffed against HEAD (missing live SHA or non-ancestor history). Verify git history and trigger \`workflow_dispatch\` with both \`force=true\` and \`allow_destructive=true\` to override.`,
        liveDeploymentId,
        liveSha,
        hasMigrations: false,
        hasDestructiveMigrations: false,
        migrationReasons: [unknownHistoryReason],
      };
    }

    return {
      shouldDeploy: true,
      exitCode: 0,
      status: "proceed",
      summary: `Proceeding to gate & promote \`${shortHead}\` with \`force=true\` and \`allow_destructive=true\` despite unknown diff against live (\`${shortLive}\`${liveDeploymentId ? ` / ${liveDeploymentId}` : ""}); pre-migration backup and idempotent \`migrate:production\` will run with automatic rollback disabled.`,
      liveDeploymentId,
      liveSha,
      hasMigrations: true,
      hasDestructiveMigrations: true,
      migrationReasons: [
        `${unknownHistoryReason} Treating as destructive (auto-rollback disabled) under manual force + allow_destructive override.`,
      ],
    };
  }

  const changedFiles = listChangedFn(liveSha, input.headSha);
  const changedMigrations = listChangedFn(liveSha, input.headSha, "drizzle/");

  if (
    changedFiles.length > 0 &&
    isDocsOnlyChangeSet(changedFiles) &&
    !input.force
  ) {
    return {
      shouldDeploy: false,
      exitCode: 0,
      status: "skipped_docs_only",
      summary: `Skipped promotion: all ${changedFiles.length} changed file(s) between \`${shortLive}\` and \`${shortHead}\` are docs/non-runtime.`,
      liveDeploymentId,
      liveSha,
      hasMigrations: false,
      hasDestructiveMigrations: false,
      migrationReasons: [],
    };
  }

  const migrationClass = classifyFn(changedMigrations);

  if (migrationClass.hasDestructiveMigrations) {
    const allowed = !isScheduled && input.allowDestructive;
    if (!allowed) {
      const reasonDetail =
        migrationClass.reasons.length > 0
          ? migrationClass.reasons.join("; ")
          : "destructive SQL detected";
      await alertFn({
        opsUrl: input.opsUrl,
        oidcToken: input.oidcToken,
        severity: "digest",
        fingerprint: `deploy-gate:destructive-blocked:${shortHead}`,
        title: `Destructive migration awaiting manual deploy (${shortHead})`,
        message: `Deploy gate refused promotion of ${shortHead} because destructive DDL was detected (${reasonDetail}). Trigger Deploy now with allow_destructive=true during waking hours.`,
        url: input.runUrl,
        metadata: {
          headSha: input.headSha,
          liveSha,
          eventName: input.eventName,
          reasons: migrationClass.reasons,
        },
      });
      return {
        shouldDeploy: false,
        exitCode: 1,
        status: "blocked_destructive",
        summary: `Refused promotion of \`${shortHead}\`: destructive migration DDL detected (${reasonDetail}). Scheduled runs always refuse destructive migrations; trigger \`workflow_dispatch\` with \`allow_destructive=true\`.`,
        liveDeploymentId,
        liveSha,
        hasMigrations: migrationClass.hasMigrations,
        hasDestructiveMigrations: true,
        migrationReasons: migrationClass.reasons,
      };
    }
  }

  return {
    shouldDeploy: true,
    exitCode: 0,
    status: "proceed",
    summary: `Proceeding to gate & promote \`${shortHead}\` (currently live: \`${shortLive}\`${liveDeploymentId ? ` / ${liveDeploymentId}` : ""}; migrations: ${migrationClass.hasMigrations ? (migrationClass.hasDestructiveMigrations ? "destructive (approved)" : "additive/safe") : "none"}).`,
    liveDeploymentId,
    liveSha,
    hasMigrations: migrationClass.hasMigrations,
    hasDestructiveMigrations: migrationClass.hasDestructiveMigrations,
    migrationReasons: migrationClass.reasons,
  };
}

/**
 * Wait for the staged Vercel production deployment matching `headSha` to reach `READY`.
 *
 * @param {{
 *   vercel: ReturnType<typeof createVercelClient>,
 *   headSha: string,
 *   timeoutMs?: number,
 *   pollIntervalMs?: number,
 *   sleep?: (ms: number) => Promise<void>,
 *   nowFn?: () => number,
 * }} params
 */
export async function waitForStagedDeployment(params) {
  const timeoutMs = params.timeoutMs ?? DEFAULT_WAIT_READY_TIMEOUT_MS;
  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_WAIT_READY_POLL_MS;
  const sleep = params.sleep ?? defaultSleep;
  const nowFn = params.nowFn ?? (() => Date.now());
  const deadline = nowFn() + timeoutMs;

  while (true) {
    const deployments = await params.vercel.listProductionDeployments({
      limit: 20,
    });
    const matching = deployments.filter((d) => d.commitSha === params.headSha);

    const ready = matching.find((d) => d.state === "READY");
    if (ready) {
      return ready;
    }

    const inFlight = matching.find(
      (d) =>
        d.state === "QUEUED" ||
        d.state === "INITIALIZING" ||
        d.state === "BUILDING"
    );
    if (!inFlight && matching.length > 0) {
      const latest = matching[0];
      throw new Error(
        `Staged Vercel deployment ${latest.id} for ${params.headSha.slice(0, 7)} ended in state "${latest.state ?? "unknown"}"`
      );
    }

    if (nowFn() >= deadline) {
      throw new Error(
        `Timed out waiting for staged Vercel production deployment of ${params.headSha.slice(0, 7)} to reach READY`
      );
    }

    await sleep(pollIntervalMs);
  }
}

/**
 * Poll Vercel until `targets.production.id === expectedDeploymentId` or fail if
 * `lastAliasRequest` reports FAILED or the timeout expires.
 *
 * @param {{
 *   vercel: ReturnType<typeof createVercelClient>,
 *   expectedDeploymentId: string,
 *   timeoutMs?: number,
 *   pollIntervalMs?: number,
 *   sleep?: (ms: number) => Promise<void>,
 *   nowFn?: () => number,
 * }} params
 */
export async function waitForProductionTarget(params) {
  const timeoutMs = params.timeoutMs ?? DEFAULT_PROMOTE_SETTLE_TIMEOUT_MS;
  const pollIntervalMs =
    params.pollIntervalMs ?? DEFAULT_PROMOTE_SETTLE_POLL_MS;
  const sleep = params.sleep ?? defaultSleep;
  const nowFn = params.nowFn ?? (() => Date.now());
  const deadline = nowFn() + timeoutMs;

  while (true) {
    const { liveDeployment, lastAliasRequest } =
      await params.vercel.getProject();
    if (liveDeployment?.id === params.expectedDeploymentId) {
      return liveDeployment;
    }
    if (
      lastAliasRequest &&
      lastAliasRequest.toDeploymentId === params.expectedDeploymentId &&
      lastAliasRequest.jobStatus === "FAILED"
    ) {
      throw new Error(
        `Vercel alias job to ${params.expectedDeploymentId} failed`
      );
    }
    if (nowFn() >= deadline) {
      throw new Error(
        `Timed out waiting for production target to settle on ${params.expectedDeploymentId} (still ${liveDeployment?.id ?? "none"})`
      );
    }
    await sleep(pollIntervalMs);
  }
}

/**
 * Verify `/api/health/db` after promotion.
 *
 * Requires HTTP 200, JSON `status === "ok"`, and (when `commit` is present in
 * the response body) a commit prefix matching `expectedSha`. Gracefully accepts
 * pre-#2775 responses that omit `commit`.
 *
 * @param {{
 *   healthUrl?: string,
 *   expectedSha: string,
 *   attempts?: number,
 *   intervalMs?: number,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 * }} params
 */
export async function verifyProductionHealth(params) {
  const healthUrl = params.healthUrl?.trim() || DEFAULT_HEALTH_URL;
  const attempts = params.attempts ?? DEFAULT_HEALTH_ATTEMPTS;
  const intervalMs = params.intervalMs ?? DEFAULT_HEALTH_INTERVAL_MS;
  const timeoutMs = params.timeoutMs ?? 10_000;
  const fetchImpl = params.fetchImpl ?? fetch;
  const sleep = params.sleep ?? defaultSleep;
  const expectedLower = params.expectedSha.toLowerCase();

  let lastReason = "no attempts made";
  let lastStatus = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetchImpl(healthUrl, {
        method: "GET",
        headers: { "Cache-Control": "no-store" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = res.status;

      if (res.status !== 200) {
        lastReason = `HTTP ${res.status}`;
      } else {
        const body = await res.json();
        if (!body || typeof body !== "object" || body.status !== "ok") {
          lastReason = `unexpected status "${String(body?.status)}"`;
        } else if (body.commit !== undefined) {
          const commit =
            typeof body.commit === "string" ? body.commit.trim() : "";
          if (
            commit.length >= 7 &&
            expectedLower.startsWith(commit.toLowerCase())
          ) {
            return {
              ok: true,
              attemptsUsed: attempt,
              commit,
              commitVerified: true,
            };
          }
          lastReason = `commit mismatch (got "${commit}", expected prefix of "${expectedLower.slice(0, 7)}")`;
        } else {
          return {
            ok: true,
            attemptsUsed: attempt,
            commit: null,
            commitVerified: false,
          };
        }
      }
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
    }

    if (attempt < attempts) {
      await sleep(intervalMs);
    }
  }

  return {
    ok: false,
    attemptsUsed: attempts,
    lastStatus,
    reason: lastReason,
  };
}

/**
 * Orchestrate promotion, post-promotion health verification, and Automatic
 * Instant Rollback on safe-deploy failure.
 *
 * @param {{
 *   headSha: string,
 *   previousDeploymentId?: string,
 *   hasDestructiveMigrations: boolean,
 *   hasMigrations: boolean,
 *   healthUrl?: string,
 *   opsUrl?: string,
 *   oidcToken?: string,
 *   runUrl?: string,
 *   waitReadyTimeoutMs?: number,
 *   waitReadyPollMs?: number,
 *   promoteSettleTimeoutMs?: number,
 *   promoteSettlePollMs?: number,
 *   healthAttempts?: number,
 *   healthIntervalMs?: number,
 * }} input
 * @param {{
 *   vercel: ReturnType<typeof createVercelClient>,
 *   fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 *   nowFn?: () => number,
 *   sendAlert?: typeof sendOpsAlert,
 * }} deps
 */
export async function executePromoteAndVerify(input, deps) {
  const sleep = deps.sleep ?? defaultSleep;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const alertFn = deps.sendAlert ?? sendOpsAlert;
  const shortHead = input.headSha.slice(0, 7);

  let stagedDeployment;
  try {
    stagedDeployment = await waitForStagedDeployment({
      vercel: deps.vercel,
      headSha: input.headSha,
      timeoutMs: input.waitReadyTimeoutMs,
      pollIntervalMs: input.waitReadyPollMs,
      sleep,
      nowFn,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await alertFn({
      opsUrl: input.opsUrl,
      oidcToken: input.oidcToken,
      severity: input.hasMigrations ? "immediate" : "digest",
      fingerprint: `deploy-gate:staged-build-failed:${shortHead}`,
      title: `Staged Vercel build unavailable for ${shortHead}`,
      message: `${reason}.${input.hasMigrations ? " Production migrations already applied — inspect immediately." : ""}`,
      url: input.runUrl,
      metadata: { headSha: input.headSha, hasMigrations: input.hasMigrations },
    });
    return {
      ok: false,
      outcome: "staged_build_failed",
      summary: `Promotion aborted: ${reason}.`,
    };
  }

  // Promote with one retry (spec §3.20)
  let promoteError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await deps.vercel.promoteDeployment(stagedDeployment.id);
      await waitForProductionTarget({
        vercel: deps.vercel,
        expectedDeploymentId: stagedDeployment.id,
        timeoutMs: input.promoteSettleTimeoutMs,
        pollIntervalMs: input.promoteSettlePollMs,
        sleep,
        nowFn,
      });
      promoteError = null;
      break;
    } catch (err) {
      promoteError = err instanceof Error ? err.message : String(err);
      if (attempt < 2) {
        await sleep(
          input.promoteSettlePollMs ?? DEFAULT_PROMOTE_SETTLE_POLL_MS
        );
      }
    }
  }

  if (promoteError) {
    await alertFn({
      opsUrl: input.opsUrl,
      oidcToken: input.oidcToken,
      severity: "immediate",
      fingerprint: `deploy-gate:promote-failed:${shortHead}`,
      title: `Vercel promotion failed for ${shortHead}`,
      message: `Failed to promote deployment ${stagedDeployment.id} after retry: ${promoteError}.`,
      url: input.runUrl,
      metadata: {
        headSha: input.headSha,
        deploymentId: stagedDeployment.id,
        hasMigrations: input.hasMigrations,
      },
    });
    return {
      ok: false,
      outcome: "promote_failed",
      deploymentId: stagedDeployment.id,
      summary: `Vercel promotion failed for \`${stagedDeployment.id}\`: ${promoteError}.`,
    };
  }

  const health = await verifyProductionHealth({
    healthUrl: input.healthUrl,
    expectedSha: input.headSha,
    attempts: input.healthAttempts,
    intervalMs: input.healthIntervalMs,
    fetchImpl: deps.fetchImpl,
    sleep,
  });

  if (health.ok) {
    return {
      ok: true,
      outcome: "promoted_healthy",
      deploymentId: stagedDeployment.id,
      health,
      summary: `Promoted \`${stagedDeployment.id}\` (\`${shortHead}\`) and verified \`/api/health/db\` OK in ${health.attemptsUsed} attempt(s)${health.commitVerified ? ` (commit \`${health.commit}\` matched)` : " (commit field absent; pre-#2775 response)"}.`,
    };
  }

  // Post-promotion health verification failed!
  if (input.hasDestructiveMigrations) {
    await alertFn({
      opsUrl: input.opsUrl,
      oidcToken: input.oidcToken,
      severity: "immediate",
      fingerprint: `deploy-gate:destructive-health-failed:${shortHead}`,
      title: `CRITICAL: Destructive deploy ${shortHead} failed /api/health/db — manual intervention required`,
      message: `Post-promotion health check failed (${health.reason}) after destructive migration deploy ${stagedDeployment.id}. Automatic rollback is disabled for destructive migrations — intervene immediately.`,
      url: input.runUrl,
      metadata: {
        headSha: input.headSha,
        deploymentId: stagedDeployment.id,
        previousDeploymentId: input.previousDeploymentId || null,
        healthReason: health.reason,
      },
    });
    return {
      ok: false,
      outcome: "destructive_health_failed_no_rollback",
      deploymentId: stagedDeployment.id,
      health,
      summary: `CRITICAL: \`/api/health/db\` failed (${health.reason}) after destructive migration deploy \`${stagedDeployment.id}\`. Automatic rollback skipped per policy — immediate manual intervention required.`,
    };
  }

  const initialPreviousId = input.previousDeploymentId?.trim() || "";
  let previousId = initialPreviousId;
  let fallbackLookupError = null;
  if (!previousId || previousId === stagedDeployment.id) {
    try {
      const recentProduction = await deps.vercel.listProductionDeployments({
        limit: 20,
        state: "READY",
      });
      const stagedCreatedAt =
        typeof stagedDeployment.createdAt === "number"
          ? stagedDeployment.createdAt
          : null;
      const olderCandidates = recentProduction
        .filter((d) => {
          if (d.id === stagedDeployment.id || d.state !== "READY") return false;
          if (stagedCreatedAt !== null) {
            return (
              typeof d.createdAt === "number" && d.createdAt < stagedCreatedAt
            );
          }
          return true;
        })
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      const distinctPrevious =
        olderCandidates.find((d) => isPreviouslyPromotedDeployment(d)) ??
        olderCandidates.find(
          (d) =>
            typeof d.readySubstate !== "string" ||
            d.readySubstate.trim().toUpperCase() !== "STAGED"
        ) ??
        null;
      previousId = distinctPrevious?.id ?? "";
    } catch (lookupErr) {
      fallbackLookupError =
        lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
      console.error(
        `Failed to query Vercel production deployments for fallback rollback target: ${fallbackLookupError}`
      );
      previousId = "";
    }
  }

  if (!previousId || previousId === stagedDeployment.id) {
    const sameDeployment = Boolean(
      initialPreviousId && initialPreviousId === stagedDeployment.id
    );
    const lookupDetail = fallbackLookupError
      ? ` Fallback deployment lookup failed (${fallbackLookupError}).`
      : "";
    await alertFn({
      opsUrl: input.opsUrl,
      oidcToken: input.oidcToken,
      severity: "immediate",
      fingerprint: `deploy-gate:health-failed-no-prev:${shortHead}`,
      title: fallbackLookupError
        ? `CRITICAL: Deploy ${shortHead} failed /api/health/db and rollback target lookup errored`
        : sameDeployment
          ? `CRITICAL: Re-promoted deploy ${shortHead} failed /api/health/db (no distinct previous deployment to roll back to)`
          : `CRITICAL: Deploy ${shortHead} failed /api/health/db (no previous deployment to roll back to)`,
      message: sameDeployment
        ? `Post-promotion health check failed (${health.reason}) for ${stagedDeployment.id}, which was already the live production deployment.${lookupDetail || " No strictly older READY production deployment was found."} Skipping no-op rollback — immediate manual intervention required.`
        : `Post-promotion health check failed (${health.reason}) for ${stagedDeployment.id}, and no previous production deployment ID was available for automatic rollback.${lookupDetail}`,
      url: input.runUrl,
      metadata: {
        headSha: input.headSha,
        deploymentId: stagedDeployment.id,
        previousDeploymentId: initialPreviousId || null,
        healthReason: health.reason,
        ...(fallbackLookupError ? { fallbackLookupError } : {}),
      },
    });
    return {
      ok: false,
      outcome: sameDeployment
        ? "health_failed_no_distinct_previous_deployment"
        : "health_failed_no_previous_deployment",
      deploymentId: stagedDeployment.id,
      health,
      ...(fallbackLookupError ? { fallbackLookupError } : {}),
      summary: sameDeployment
        ? `CRITICAL: Health check failed (${health.reason}) for \`${stagedDeployment.id}\`.${lookupDetail || " No strictly older READY deployment is available to roll back to."} Manual intervention required.`
        : `Health check failed (${health.reason}) for \`${stagedDeployment.id}\`, and no previous deployment ID is known for rollback.${lookupDetail}`,
    };
  }

  // Execute Automatic Instant Rollback
  try {
    await deps.vercel.rollbackDeployment(previousId);
    await waitForProductionTarget({
      vercel: deps.vercel,
      expectedDeploymentId: previousId,
      timeoutMs: input.promoteSettleTimeoutMs,
      pollIntervalMs: input.promoteSettlePollMs,
      sleep,
      nowFn,
    });
    await alertFn({
      opsUrl: input.opsUrl,
      oidcToken: input.oidcToken,
      severity: "immediate",
      fingerprint: `deploy-gate:auto-rollback:${shortHead}`,
      title: `Automatic rollback executed after ${shortHead} failed /api/health/db`,
      message: `Deployment ${stagedDeployment.id} (${shortHead}) failed health verification (${health.reason}). Automatically rolled back production to ${previousId} and paused future scheduled deploys.`,
      url: input.runUrl,
      metadata: {
        headSha: input.headSha,
        failedDeploymentId: stagedDeployment.id,
        rolledBackToDeploymentId: previousId,
        healthReason: health.reason,
      },
    });
    return {
      ok: false,
      outcome: "rolled_back",
      deploymentId: stagedDeployment.id,
      rolledBackToDeploymentId: previousId,
      health,
      summary: `Health check failed (${health.reason}) for \`${stagedDeployment.id}\` (\`${shortHead}\`). Automatically rolled back production to \`${previousId}\`. Future scheduled deploys will remain paused until manually resumed.`,
    };
  } catch (rollbackErr) {
    const rbError =
      rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
    await alertFn({
      opsUrl: input.opsUrl,
      oidcToken: input.oidcToken,
      severity: "immediate",
      fingerprint: `deploy-gate:rollback-failed:${shortHead}`,
      title: `CRITICAL: Automatic rollback to ${previousId} FAILED after ${shortHead} failed health check`,
      message: `Deployment ${stagedDeployment.id} failed /api/health/db (${health.reason}), and automatic rollback to ${previousId} also failed (${rbError}). Immediate manual intervention required!`,
      url: input.runUrl,
      metadata: {
        headSha: input.headSha,
        failedDeploymentId: stagedDeployment.id,
        targetRollbackDeploymentId: previousId,
        healthReason: health.reason,
        rollbackError: rbError,
      },
    });
    return {
      ok: false,
      outcome: "rollback_failed",
      deploymentId: stagedDeployment.id,
      targetRollbackDeploymentId: previousId,
      health,
      rollbackError: rbError,
      summary: `CRITICAL: Health check failed (${health.reason}) AND automatic rollback to \`${previousId}\` failed (${rbError}). Immediate manual intervention required.`,
    };
  }
}

/**
 * Write key=value outputs to `$GITHUB_OUTPUT` safely.
 *
 * @param {Record<string, string | boolean>} outputs
 * @param {string | undefined} outputFile
 */
function writeGitHubOutputs(outputs, outputFile) {
  if (!outputFile) return;
  const lines = Object.entries(outputs).map(
    ([key, value]) => `${key}=${String(value).replace(/[\r\n]/g, " ")}`
  );
  appendFileSync(outputFile, `${lines.join("\n")}\n`, "utf8");
}

/**
 * Append a Markdown line to `$GITHUB_STEP_SUMMARY`.
 *
 * @param {string} markdown
 * @param {string | undefined} summaryFile
 */
function appendStepSummary(markdown, summaryFile) {
  if (!summaryFile) return;
  appendFileSync(summaryFile, `${markdown}\n`, "utf8");
}

/**
 * Parse boolean-like env strings.
 *
 * @param {string | undefined} raw
 * @returns {boolean}
 */
function parseBool(raw) {
  return raw?.trim().toLowerCase() === "true";
}

async function runCli() {
  const command = process.argv[2];
  const env = process.env;
  const runUrl =
    env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : undefined;

  if (command === "plan") {
    const headSha = env.HEAD_SHA || env.GITHUB_SHA || "";
    if (!headSha) {
      throw new Error("HEAD_SHA or GITHUB_SHA is required");
    }
    const deployFreeze = parseBool(env.DEPLOY_FREEZE);
    const force = parseBool(env.INPUT_FORCE);
    const vercel =
      deployFreeze && !force
        ? /** @type {ReturnType<typeof createVercelClient>} */ (
            /** @type {unknown} */ (null)
          )
        : createVercelClient({
            token: env.VERCEL_TOKEN ?? "",
            orgId: env.VERCEL_ORG_ID,
            projectId: env.VERCEL_PROJECT_ID,
          });

    const plan = await evaluatePlan(
      {
        eventName: env.GITHUB_EVENT_NAME ?? "workflow_dispatch",
        headSha,
        deployFreeze,
        force,
        allowDestructive: parseBool(env.INPUT_ALLOW_DESTRUCTIVE),
        reason: env.INPUT_REASON,
        opsUrl: env.PINPOINT_OPS_URL,
        oidcToken: env.PINPOINT_OPS_OIDC_TOKEN,
        runUrl,
      },
      { vercel }
    );

    writeGitHubOutputs(
      {
        should_deploy: plan.shouldDeploy,
        status: plan.status,
        live_deployment_id: plan.liveDeploymentId,
        live_sha: plan.liveSha,
        has_migrations: plan.hasMigrations,
        has_destructive_migrations: plan.hasDestructiveMigrations,
      },
      env.GITHUB_OUTPUT
    );
    appendStepSummary(
      `### Deploy Gate Plan\n\n${plan.summary}`,
      env.GITHUB_STEP_SUMMARY
    );
    console.log(plan.summary);
    process.exit(plan.exitCode);
  }

  if (command === "promote") {
    const headSha = env.HEAD_SHA || env.GITHUB_SHA || "";
    if (!headSha) {
      throw new Error("HEAD_SHA or GITHUB_SHA is required");
    }
    const vercel = createVercelClient({
      token: env.VERCEL_TOKEN ?? "",
      orgId: env.VERCEL_ORG_ID,
      projectId: env.VERCEL_PROJECT_ID,
    });

    const result = await executePromoteAndVerify(
      {
        headSha,
        previousDeploymentId: env.LIVE_DEPLOYMENT_ID,
        hasMigrations: parseBool(env.HAS_MIGRATIONS),
        hasDestructiveMigrations: parseBool(env.HAS_DESTRUCTIVE_MIGRATIONS),
        healthUrl: env.HEALTH_CHECK_URL,
        opsUrl: env.PINPOINT_OPS_URL,
        oidcToken: env.PINPOINT_OPS_OIDC_TOKEN,
        runUrl,
      },
      { vercel }
    );

    appendStepSummary(
      `### Production Promotion\n\n${result.summary}`,
      env.GITHUB_STEP_SUMMARY
    );
    console.log(result.summary);
    process.exit(result.ok ? 0 : 1);
  }

  if (command === "alert") {
    const severity =
      env.ALERT_SEVERITY === "immediate" ? "immediate" : "digest";
    const title = env.ALERT_TITLE?.trim() || "Deploy gate notification";
    const message = env.ALERT_MESSAGE?.trim() || title;
    const outcome = await sendOpsAlert({
      opsUrl: env.PINPOINT_OPS_URL,
      oidcToken: env.PINPOINT_OPS_OIDC_TOKEN,
      severity,
      title,
      message,
      fingerprint: env.ALERT_FINGERPRINT?.trim() || undefined,
      url: runUrl,
      metadata: {
        headSha: env.HEAD_SHA || env.GITHUB_SHA || null,
        eventName: env.GITHUB_EVENT_NAME || null,
      },
    });
    if (outcome.skipped) {
      console.log(
        "pinpoint-ops alert skipped (PINPOINT_OPS_URL or OIDC token not configured)."
      );
    } else if (!outcome.sent) {
      console.warn(
        `::warning::Failed to send pinpoint-ops alert: ${outcome.error ?? "unknown error"}`
      );
    } else {
      console.log(
        `Sent ${severity} alert to pinpoint-ops (${outcome.status}).`
      );
    }
    process.exit(0);
  }

  console.error(
    "Usage: node scripts/workflow/deploy-gate.mjs <plan|promote|alert>"
  );
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
