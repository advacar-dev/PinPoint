#!/usr/bin/env node
/**
 * Pure PostgreSQL migration classifier & linter.
 *
 * Dual-purpose module:
 *  1. Exported API (`classifyMigrationSql`, `classifyMigrationFiles`,
 *     `hasNonTransactionalPragma`, `extractConcurrentIndexTargets`,
 *     `lintMigrationFiles`) so both `scripts/migrate-production.ts` and
 *     `pinpoint-ops` (the `pinpoint-gate` PR bouncer) share one source of truth.
 *  2. CLI:
 *     - `node scripts/classify-migrations.mjs <file1.sql> [file2.sql ...]`
 *       Emits JSON `{ destructive, nonTransactional, reasons, files }`.
 *     - `node scripts/classify-migrations.mjs --check [dir-or-files...]`
 *       Validates non-baseline migrations with Squawk + non-transactional
 *       pragma/idempotency rules (wired into `pnpm run check`).
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const NON_TRANSACTIONAL_PRAGMA = "-- pinpoint:non-transactional";
export const DRIZZLE_STATEMENT_BREAKPOINT = "--> statement-breakpoint";

/**
 * Historical migrations through 0117 are already applied in production and are
 * immutable (editing them changes their Drizzle sha256 hash). Squawk and
 * pragma enforcement apply strictly to every migration after this baseline.
 */
export const BASELINE_MAX_MIGRATION_NUMBER = 117;

const NON_TRANSACTIONAL_PRAGMA_RE = /^--\s*pinpoint:non-transactional(?:\s|$)/i;

/**
 * Returns true if the leading comment header of `sqlText` declares
 * `-- pinpoint:non-transactional`.
 *
 * @param {string} sqlText
 * @returns {boolean}
 */
export function hasNonTransactionalPragma(sqlText) {
  const lines = sqlText.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (NON_TRANSACTIONAL_PRAGMA_RE.test(line)) return true;
    if (line.startsWith("--")) continue;
    // Stop at the first non-comment SQL token so a comment buried mid-file
    // cannot accidentally flip the entire file out of a transaction.
    break;
  }
  return false;
}

/**
 * Parse a dollar-quote tag (`$$` or `$tag$`) starting at `index`.
 * Returns the full delimiter string or null.
 *
 * @param {string} text
 * @param {number} index
 * @returns {string | null}
 */
function readDollarTag(text, index) {
  if (text[index] !== "$") return null;
  let end = index + 1;
  if (end < text.length && text[end] === "$") return "$$";
  if (end >= text.length || !/[A-Za-z_]/.test(text[end])) return null;
  end += 1;
  while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) {
    end += 1;
  }
  if (end < text.length && text[end] === "$") {
    return text.slice(index, end + 1);
  }
  return null;
}

/**
 * Strips SQL comments (`--` and nested `/* ... *\/`) and replaces single-quoted
 * string literal contents with `''` while preserving double-quoted identifiers
 * and dollar-quoted blocks (`$$...$$`).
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

    // Line comment
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && sqlText[i] !== "\n") i += 1;
      out += " ";
      continue;
    }

    // Block comment (PostgreSQL supports nested /* /* */ */)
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

    // Dollar-quoted string ($tag$...$tag$) — preserved verbatim so DO blocks
    // can still be inspected, while comments inside them remain intact.
    if (ch === "$") {
      const tag = readDollarTag(sqlText, i);
      if (tag !== null) {
        const closeIdx = sqlText.indexOf(tag, i + tag.length);
        if (closeIdx === -1) {
          out += sqlText.slice(i);
          break;
        }
        out += sqlText.slice(i, closeIdx + tag.length);
        i = closeIdx + tag.length;
        continue;
      }
    }

    // Single-quoted string literal (including E'...')
    if (ch === "'") {
      const isEscapeString =
        i > 0 &&
        (sqlText[i - 1] === "E" || sqlText[i - 1] === "e") &&
        (i === 1 || !/[A-Za-z0-9_$]/.test(sqlText[i - 2]));
      i += 1;
      while (i < len) {
        if (isEscapeString && sqlText[i] === "\\") {
          i += 2;
          continue;
        }
        if (sqlText[i] === "'") {
          if (sqlText[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += "''";
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < len) {
        out += sqlText[i];
        if (sqlText[i] === '"') {
          if (sqlText[i + 1] === '"') {
            out += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Splits stripped SQL into top-level statements separated by `;`, keeping
 * dollar-quoted blocks (`$$...$$`) and quoted identifiers intact.
 *
 * @param {string} strippedSql
 * @returns {string[]}
 */
export function splitSqlStatements(strippedSql) {
  const statements = [];
  let start = 0;
  let i = 0;
  const len = strippedSql.length;

  while (i < len) {
    const ch = strippedSql[i];

    if (ch === "$") {
      const tag = readDollarTag(strippedSql, i);
      if (tag !== null) {
        const closeIdx = strippedSql.indexOf(tag, i + tag.length);
        i = closeIdx === -1 ? len : closeIdx + tag.length;
        continue;
      }
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (strippedSql[i] === quote) {
          if (strippedSql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === ";") {
      const stmt = strippedSql.slice(start, i).trim();
      if (stmt.length > 0) statements.push(stmt);
      start = i + 1;
    }
    i += 1;
  }

  const tail = strippedSql.slice(start).trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

/**
 * Splits raw executable SQL into individual statements on top-level `;` while
 * preserving string literals, double-quoted identifiers, comments, and
 * dollar-quoted blocks verbatim. Used by the migration runner to ensure
 * non-transactional migrations never pass multiple statements in a single
 * protocol message (which PostgreSQL runs in an implicit transaction block).
 *
 * @param {string} rawSql
 * @returns {string[]}
 */
export function splitExecutableSqlStatements(rawSql) {
  const statements = [];
  let start = 0;
  let i = 0;
  const len = rawSql.length;

  const pushIfExecutable = (segment) => {
    const trimmed = segment.trim();
    if (trimmed.length === 0) return;
    if (stripSqlCommentsAndLiterals(trimmed).trim().length === 0) return;
    statements.push(trimmed);
  };

  while (i < len) {
    const ch = rawSql[i];
    const next = rawSql[i + 1];

    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && rawSql[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (rawSql[i] === "/" && rawSql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (rawSql[i] === "*" && rawSql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }

    if (ch === "$") {
      const tag = readDollarTag(rawSql, i);
      if (tag !== null) {
        const closeIdx = rawSql.indexOf(tag, i + tag.length);
        i = closeIdx === -1 ? len : closeIdx + tag.length;
        continue;
      }
    }

    if (ch === "'") {
      const isEscapeString =
        i > 0 &&
        (rawSql[i - 1] === "E" || rawSql[i - 1] === "e") &&
        (i === 1 || !/[A-Za-z0-9_$]/.test(rawSql[i - 2]));
      i += 1;
      while (i < len) {
        if (isEscapeString && rawSql[i] === "\\") {
          i += 2;
          continue;
        }
        if (rawSql[i] === "'") {
          if (rawSql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (rawSql[i] === '"') {
          if (rawSql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === ";") {
      pushIfExecutable(rawSql.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }

  pushIfExecutable(rawSql.slice(start));
  return statements;
}

/**
 * Splits a string on top-level commas (outside parentheses and quotes).
 *
 * @param {string} text
 * @returns {string[]}
 */
function splitTopLevelCommas(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        if (text[i] === quote) {
          if (text[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
    i += 1;
  }

  const tail = text.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

/**
 * Compact single-line preview of a SQL statement for diagnostic output.
 *
 * @param {string} stmt
 * @returns {string}
 */
function previewStatement(stmt) {
  const compact = stmt.replace(/\s+/g, " ").trim();
  return compact.length > 140 ? `${compact.slice(0, 137)}...` : compact;
}

/**
 * Extracts the inner body of a `DO [LANGUAGE ...] $tag$ ... $tag$` block,
 * stripped of comments/literals, or null if not a DO block.
 *
 * @param {string} stmt
 * @returns {string | null}
 */
function extractDoBlockBody(stmt) {
  if (!/^DO\b/i.test(stmt)) return null;
  const dollarIdx = stmt.indexOf("$");
  if (dollarIdx === -1) return null;
  const tag = readDollarTag(stmt, dollarIdx);
  if (tag === null) return null;
  const closeIdx = stmt.indexOf(tag, dollarIdx + tag.length);
  if (closeIdx === -1) return null;
  const rawBody = stmt.slice(dollarIdx + tag.length, closeIdx);
  return stripSqlCommentsAndLiterals(rawBody);
}

/**
 * Extracts target index names (and whether `IF NOT EXISTS` was used) from
 * `CREATE [UNIQUE] INDEX CONCURRENTLY` statements.
 *
 * Shared by both the migration linter and `scripts/lib/migration-runner.ts`
 * (which drops any `INVALID` copy of these indexes before retrying a
 * non-transactional migration).
 *
 * @param {string} sqlText
 * @returns {Array<{ schema: string | null, name: string, ifNotExists: boolean, statement: string }>}
 */
export function extractConcurrentIndexTargets(sqlText) {
  const stripped = stripSqlCommentsAndLiterals(sqlText);
  const statements = splitSqlStatements(stripped);
  const targets = [];

  const re =
    /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(?:(IF\s+NOT\s+EXISTS)\s+)?(?:(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))\s*\.\s*)?(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))\s+ON\b/i;

  for (const stmt of statements) {
    const match = re.exec(stmt);
    if (!match) continue;
    const ifNotExists = Boolean(match[1]);
    const schema = match[2] ?? match[3] ?? null;
    const name = match[4] ?? match[5];
    if (!name) continue;
    targets.push({
      schema,
      name,
      ifNotExists,
      statement: previewStatement(stmt),
    });
  }

  return targets;
}

/**
 * Extracts the clause list after `ALTER TABLE [IF EXISTS] [ONLY] <name>`.
 *
 * @param {string} stmt
 * @returns {string[] | null}
 */
function extractAlterTableClauses(stmt) {
  const headerRe =
    /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+([\s\S]+)$/i;
  const match = headerRe.exec(stmt);
  if (!match || !match[1]) return null;
  return splitTopLevelCommas(match[1]);
}

/**
 * Inspects a single SQL statement and records destructive reasons
 * and non-transactional requirements.
 *
 * @param {string} stmt
 * @param {{
 *   reasons: Array<{ rule: string, message: string, statement: string }>,
 *   requiresNonTransactional: { value: boolean },
 *   explicitTransaction: { value: boolean },
 * }} state
 * @param {boolean} [inDoBlock=false]
 */
function inspectStatement(stmt, state, inDoBlock = false) {
  const preview = previewStatement(stmt);
  const addReason = (rule, message) => {
    state.reasons.push({ rule, message, statement: preview });
  };

  // Explicit transaction control (top-level only — PL/pgSQL DO blocks use
  // BEGIN / END for block structure, not transaction boundaries).
  if (
    !inDoBlock &&
    /^(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK)\b/i.test(stmt)
  ) {
    state.explicitTransaction.value = true;
  }

  // Dynamic SQL inside DO blocks can execute arbitrary destructive DDL/DML.
  if (inDoBlock && /^EXECUTE\b/i.test(stmt)) {
    addReason(
      "dynamic-sql-execute",
      "Dynamic EXECUTE inside a DO block can perform unanalyzed destructive changes"
    );
    return;
  }

  // Non-transactional DDL detection
  if (
    /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(stmt) ||
    /^DROP\s+INDEX\s+CONCURRENTLY\b/i.test(stmt) ||
    /^REINDEX\s+(?:INDEX|TABLE|SCHEMA|DATABASE|SYSTEM)\s+CONCURRENTLY\b/i.test(
      stmt
    ) ||
    /^ALTER\s+TYPE\b[\s\S]*\bADD\s+VALUE\b/i.test(stmt)
  ) {
    state.requiresNonTransactional.value = true;
  }

  // 1. DROP & REVOKE statements
  if (/^DROP\s+TABLE\b/i.test(stmt)) {
    addReason("drop-table", "DROP TABLE permanently deletes a table");
    return;
  }
  if (/^DROP\s+SCHEMA\b/i.test(stmt)) {
    addReason("drop-schema", "DROP SCHEMA permanently deletes a schema");
    return;
  }
  if (/^DROP\s+TYPE\b/i.test(stmt)) {
    addReason("drop-type", "DROP TYPE removes a custom type");
    return;
  }
  if (/^DROP\s+INDEX\b/i.test(stmt)) {
    addReason("drop-index", "DROP INDEX removes an existing index");
    return;
  }
  if (/^DROP\s+FUNCTION\b/i.test(stmt)) {
    addReason("drop-function", "DROP FUNCTION removes a database function");
    return;
  }
  if (/^DROP\s+(?:MATERIALIZED\s+)?VIEW\b/i.test(stmt)) {
    addReason("drop-view", "DROP VIEW removes a database view");
    return;
  }
  if (/^DROP\s+TRIGGER\b/i.test(stmt)) {
    addReason("drop-trigger", "DROP TRIGGER removes a database trigger");
    return;
  }
  if (/^DROP\s+SEQUENCE\b/i.test(stmt)) {
    addReason("drop-sequence", "DROP SEQUENCE removes a database sequence");
    return;
  }
  if (/^DROP\s+EXTENSION\b/i.test(stmt)) {
    addReason("drop-extension", "DROP EXTENSION removes a database extension");
    return;
  }
  if (/^REVOKE\b/i.test(stmt)) {
    addReason("revoke", "REVOKE removes database privileges");
    return;
  }

  // 2. TRUNCATE
  if (/^TRUNCATE\b/i.test(stmt)) {
    addReason("truncate", "TRUNCATE deletes all rows from a table");
    return;
  }

  // 3. RLS policies
  if (/^CREATE\s+POLICY\b/i.test(stmt)) {
    addReason("rls-create-policy", "CREATE POLICY modifies RLS access control");
    return;
  }
  if (/^ALTER\s+POLICY\b/i.test(stmt)) {
    addReason("rls-alter-policy", "ALTER POLICY modifies RLS access control");
    return;
  }
  if (/^DROP\s+POLICY\b/i.test(stmt)) {
    addReason("rls-drop-policy", "DROP POLICY removes an RLS policy");
    return;
  }

  // 4. Blocking CREATE UNIQUE INDEX (without CONCURRENTLY)
  if (
    /^CREATE\s+UNIQUE\s+INDEX\b/i.test(stmt) &&
    !/^CREATE\s+UNIQUE\s+INDEX\s+CONCURRENTLY\b/i.test(stmt)
  ) {
    addReason(
      "blocking-unique-index",
      "CREATE UNIQUE INDEX without CONCURRENTLY locks table writes during index build"
    );
    return;
  }

  // 5. Top-level DELETE / UPDATE data rewrites (including data-modifying CTEs)
  if (/^DELETE\s+FROM\b/i.test(stmt)) {
    addReason("data-rewrite-delete", "DELETE FROM mutates production data");
    return;
  }
  if (/^UPDATE\s+(?:ONLY\s+)?(?:"[^"]+"|[A-Za-z_])/i.test(stmt)) {
    addReason("data-rewrite-update", "UPDATE mutates production data");
    return;
  }
  if (/^WITH\b/i.test(stmt)) {
    if (/\bDELETE\s+FROM\b/i.test(stmt)) {
      addReason(
        "data-rewrite-delete",
        "WITH ... DELETE FROM mutates production data"
      );
    }
    if (
      /\bUPDATE\s+(?:ONLY\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+[\s\S]*\bSET\b/i.test(
        stmt
      )
    ) {
      addReason(
        "data-rewrite-update",
        "WITH ... UPDATE mutates production data"
      );
    }
    return;
  }

  // 6. DO $$ ... $$ anonymous blocks — inspect inner statements recursively
  const doBody = extractDoBlockBody(stmt);
  if (doBody !== null) {
    const innerStatements = splitSqlStatements(doBody);
    const controlPrefixRe =
      /^(?:DECLARE\b[\s\S]*?\bBEGIN\b|BEGIN|END\s+IF|END\s+LOOP|ELSE|ELSIF\b[\s\S]*?\bTHEN|IF\b[\s\S]*?\bTHEN|(?:EXCEPTION\s+)?WHEN\b[\s\S]*?\bTHEN|FOR\b[\s\S]*?\bLOOP|LOOP)\s+/i;
    for (const inner of innerStatements) {
      let normalized = inner.trim();
      while (controlPrefixRe.test(normalized)) {
        normalized = normalized.replace(controlPrefixRe, "").trim();
      }
      if (normalized.length > 0) {
        inspectStatement(normalized, state, true);
      }
    }
    return;
  }

  // 7. Non-table ALTER ... RENAME (INDEX, TYPE, SCHEMA, VIEW, SEQUENCE, DOMAIN)
  if (
    /^ALTER\s+(?:INDEX|TYPE|SCHEMA|VIEW|MATERIALIZED\s+VIEW|SEQUENCE|DOMAIN)\b[\s\S]*\bRENAME\b/i.test(
      stmt
    )
  ) {
    addReason(
      "rename",
      "ALTER ... RENAME breaks running code referencing old names"
    );
    return;
  }

  // 8. ALTER TABLE clauses
  const clauses = extractAlterTableClauses(stmt);
  if (clauses !== null) {
    for (const clause of clauses) {
      if (/^DISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(clause)) {
        addReason(
          "rls-disable",
          "DISABLE ROW LEVEL SECURITY disables table RLS protection"
        );
        continue;
      }

      if (/^RENAME\b/i.test(clause)) {
        addReason(
          "rename",
          "ALTER TABLE ... RENAME breaks running code referencing old names"
        );
        continue;
      }

      if (/^DROP\s+CONSTRAINT\b/i.test(clause)) {
        addReason(
          "drop-constraint",
          "ALTER TABLE ... DROP CONSTRAINT removes a database constraint"
        );
        continue;
      }

      if (
        /^DROP\s+(?!\s*(?:CONSTRAINT|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)\b)(?:COLUMN\s+)?/i.test(
          clause
        )
      ) {
        addReason(
          "drop-column",
          "ALTER TABLE ... DROP COLUMN removes an existing column"
        );
        continue;
      }

      if (
        /^ALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(
          clause
        )
      ) {
        addReason(
          "alter-column-type",
          "ALTER COLUMN ... TYPE rewrites table under an ACCESS EXCLUSIVE lock"
        );
        continue;
      }

      if (
        /^ALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+SET\s+NOT\s+NULL\b/i.test(
          clause
        )
      ) {
        addReason(
          "set-not-null",
          "ALTER COLUMN ... SET NOT NULL scans the table under an ACCESS EXCLUSIVE lock"
        );
        continue;
      }

      // ADD CONSTRAINT / inline table constraint on existing table
      if (
        /^ADD\s+(?:CONSTRAINT\s+(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+)?(?:CHECK|FOREIGN\s+KEY|UNIQUE|PRIMARY\s+KEY|EXCLUDE)\b/i.test(
          clause
        )
      ) {
        const isNotValid = /\bNOT\s+VALID\b/i.test(clause);
        const usesExistingIndex = /\bUSING\s+INDEX\b/i.test(clause);
        if (!isNotValid && !usesExistingIndex) {
          addReason(
            "blocking-add-constraint",
            "ALTER TABLE ... ADD CONSTRAINT without NOT VALID or USING INDEX blocks writes during validation"
          );
        }
        continue;
      }

      // ADD [COLUMN] ... NOT NULL without DEFAULT (or GENERATED ... AS)
      if (/^ADD\s+(?:COLUMN\s+)?/i.test(clause)) {
        const hasNotNull = /\bNOT\s+NULL\b/i.test(clause);
        const hasDefault = /\bDEFAULT\b/i.test(clause);
        const hasGenerated = /\bGENERATED\b[\s\S]*\bAS\b/i.test(clause);
        if (hasNotNull && !hasDefault && !hasGenerated) {
          addReason(
            "add-column-not-null-without-default",
            "ALTER TABLE ... ADD COLUMN ... NOT NULL without DEFAULT fails on non-empty tables"
          );
        }
      }
    }
  }
}

/**
 * Classifies a migration SQL string for destructive DDL and non-transactional
 * requirements. Pure function with zero I/O so `pinpoint-ops` can reuse it on
 * GitHub PR diffs directly.
 *
 * @param {string} sqlText
 * @param {string | null} [file=null]
 */
export function classifyMigrationSql(sqlText, file = null) {
  const nonTransactional = hasNonTransactionalPragma(sqlText);
  const stripped = stripSqlCommentsAndLiterals(sqlText);
  const statements = splitSqlStatements(stripped);

  /** @type {{ reasons: Array<{ rule: string, message: string, statement: string }>, requiresNonTransactional: { value: boolean }, explicitTransaction: { value: boolean } }} */
  const state = {
    reasons: [],
    requiresNonTransactional: { value: false },
    explicitTransaction: { value: false },
  };

  for (const stmt of statements) {
    inspectStatement(stmt, state);
  }

  /** @type {Array<{ rule: string, message: string, statement: string }>} */
  const lintErrors = [];

  if (state.requiresNonTransactional.value && !nonTransactional) {
    lintErrors.push({
      rule: "require-non-transactional-pragma",
      message: `Migration uses CONCURRENTLY or ALTER TYPE ... ADD VALUE and must declare "${NON_TRANSACTIONAL_PRAGMA}" at the top of the file`,
      statement: file ?? "<sql>",
    });
  }

  if (nonTransactional && state.explicitTransaction.value) {
    lintErrors.push({
      rule: "non-transactional-forbids-explicit-tx",
      message: `Migration marked "${NON_TRANSACTIONAL_PRAGMA}" must not contain explicit BEGIN/COMMIT/ROLLBACK statements`,
      statement: file ?? "<sql>",
    });
  }

  if (nonTransactional) {
    const breakpointChunks = sqlText.split(DRIZZLE_STATEMENT_BREAKPOINT);
    const hasUnseparatedStatements = breakpointChunks.some(
      (chunk) =>
        splitSqlStatements(stripSqlCommentsAndLiterals(chunk)).length > 1
    );
    if (hasUnseparatedStatements) {
      lintErrors.push({
        rule: "non-transactional-require-statement-breakpoints",
        message: `Multi-statement migration marked "${NON_TRANSACTIONAL_PRAGMA}" must separate statements with "${DRIZZLE_STATEMENT_BREAKPOINT}" so PostgreSQL does not wrap them in an implicit transaction block`,
        statement: file ?? "<sql>",
      });
    }

    const concurrentIndexes = extractConcurrentIndexTargets(sqlText);
    for (const target of concurrentIndexes) {
      if (!target.ifNotExists) {
        lintErrors.push({
          rule: "concurrent-index-require-if-not-exists",
          message: `Non-transactional CREATE INDEX CONCURRENTLY (${target.name}) must include IF NOT EXISTS so retries are idempotent`,
          statement: target.statement,
        });
      }
    }

    for (const stmt of statements) {
      if (
        /^ALTER\s+TYPE\b[\s\S]*\bADD\s+VALUE\b/i.test(stmt) &&
        !/\bADD\s+VALUE\s+IF\s+NOT\s+EXISTS\b/i.test(stmt)
      ) {
        lintErrors.push({
          rule: "non-transactional-alter-type-require-if-not-exists",
          message:
            "Non-transactional ALTER TYPE ... ADD VALUE must include IF NOT EXISTS so retries are idempotent",
          statement: previewStatement(stmt),
        });
      }

      if (
        /^DROP\s+INDEX\s+CONCURRENTLY\b/i.test(stmt) &&
        !/^DROP\s+INDEX\s+CONCURRENTLY\s+IF\s+EXISTS\b/i.test(stmt)
      ) {
        lintErrors.push({
          rule: "non-transactional-drop-index-require-if-exists",
          message:
            "Non-transactional DROP INDEX CONCURRENTLY must include IF EXISTS so retries are idempotent",
          statement: previewStatement(stmt),
        });
      }
    }
  }

  return {
    file,
    destructive: state.reasons.length > 0,
    nonTransactional,
    requiresNonTransactional: state.requiresNonTransactional.value,
    reasons: state.reasons,
    lintErrors,
  };
}

/**
 * Classifies one or more SQL files on disk and returns the aggregated report.
 *
 * @param {string[]} filePaths
 */
export function classifyMigrationFiles(filePaths) {
  const files = filePaths.map((filePath) => {
    const sqlText = readFileSync(filePath, "utf8");
    return classifyMigrationSql(sqlText, filePath);
  });

  const reasons = files.flatMap((entry) =>
    entry.reasons.map((reason) => ({
      file: entry.file,
      ...reason,
    }))
  );

  return {
    destructive: reasons.length > 0,
    nonTransactional: files.some((entry) => entry.nonTransactional),
    reasons,
    files,
  };
}

/**
 * Returns true if `filePath` is a grandfathered historical migration
 * (`0000_*` through `0117_*`).
 *
 * @param {string} filePath
 * @returns {boolean}
 */
export function isBaselineMigrationFile(filePath) {
  const base = path.basename(filePath);
  const match = /^(\d+)_/.exec(base);
  if (!match || !match[1]) return false;
  return Number.parseInt(match[1], 10) <= BASELINE_MAX_MIGRATION_NUMBER;
}

/**
 * Resolves a list of files/directories into sorted `.sql` file paths.
 *
 * @param {string[]} inputs
 * @returns {string[]}
 */
function expandSqlInputs(inputs) {
  const resolved = [];
  for (const input of inputs) {
    const stat = statSync(input);
    if (stat.isDirectory()) {
      const entries = readdirSync(input)
        .filter((name) => name.endsWith(".sql"))
        .sort();
      for (const name of entries) {
        resolved.push(path.join(input, name));
      }
    } else if (input.endsWith(".sql")) {
      resolved.push(input);
    }
  }
  return resolved;
}

/**
 * Runs both classifier lint checks (non-transactional pragma & idempotency)
 * and Squawk on all non-baseline `.sql` files.
 *
 * @param {string[]} filePaths
 * @param {{
 *   squawkBin?: string,
 *   configPath?: string,
 *   includeBaseline?: boolean,
 * }} [options]
 * @returns {{ ok: boolean, checkedFiles: string[], skippedBaselineCount: number, errors: string[] }}
 */
export function lintMigrationFiles(filePaths, options = {}) {
  const squawkBin =
    options.squawkBin ??
    path.resolve(process.cwd(), "node_modules", ".bin", "squawk");
  const configPath =
    options.configPath ?? path.resolve(process.cwd(), ".squawk.toml");
  const includeBaseline = options.includeBaseline ?? false;

  const errors = [];
  const checkedFiles = [];
  let skippedBaselineCount = 0;

  // Always parse every file (including baseline) so classifier regressions
  // fail fast on real production SQL.
  const toLintTransactional = [];
  const toLintNonTransactional = [];

  for (const filePath of filePaths) {
    const sqlText = readFileSync(filePath, "utf8");
    const result = classifyMigrationSql(sqlText, filePath);

    if (!includeBaseline && isBaselineMigrationFile(filePath)) {
      skippedBaselineCount += 1;
      continue;
    }

    checkedFiles.push(filePath);

    for (const err of result.lintErrors) {
      errors.push(`${filePath} [${err.rule}]: ${err.message}`);
    }

    if (result.nonTransactional) {
      toLintNonTransactional.push(filePath);
    } else {
      toLintTransactional.push(filePath);
    }
  }

  const formatSquawkError = (err, context) => {
    const stdout =
      err && typeof err === "object" && "stdout" in err
        ? String(err.stdout ?? "").trim()
        : "";
    const stderr =
      err && typeof err === "object" && "stderr" in err
        ? String(err.stderr ?? "").trim()
        : "";
    const combined = [stdout, stderr].filter(Boolean).join("\n");
    if (combined) {
      return context ? `${context}: ${combined}` : combined;
    }
    const code =
      err &&
      typeof err === "object" &&
      "code" in err &&
      typeof err.code === "string"
        ? err.code
        : null;
    if (code === "ENOENT") {
      const detail = `squawk binary not found (ENOENT) — run \`pnpm install\` to install squawk-cli`;
      return context ? `${context}: ${detail}` : detail;
    }
    const detail = code
      ? `squawk failed (${code})`
      : "squawk exited with a non-zero status";
    return context ? `${context}: ${detail}` : detail;
  };

  const runSquawk = (files, extraArgs) => {
    if (files.length === 0) return;
    try {
      execFileSync(squawkBin, ["-c", configPath, ...extraArgs, ...files], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      errors.push(formatSquawkError(err, ""));
    }
  };

  if (checkedFiles.length === 0) {
    // Verify the squawk binary and .squawk.toml config load cleanly even when
    // all existing migrations are in the historical baseline.
    try {
      execFileSync(
        squawkBin,
        ["-c", configPath, "--stdin-filepath", "noop.sql"],
        {
          input: "-- noop\n",
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
        }
      );
    } catch (err) {
      errors.push(formatSquawkError(err, "squawk config check failed"));
    }
  } else {
    runSquawk(toLintTransactional, []);
    runSquawk(toLintNonTransactional, ["--no-assume-in-transaction"]);
  }

  return {
    ok: errors.length === 0,
    checkedFiles,
    skippedBaselineCount,
    errors,
  };
}

function main() {
  const args = process.argv.slice(2);

  if (args[0] === "--check") {
    const targets = args.slice(1);
    const inputs = targets.length > 0 ? targets : ["drizzle"];
    const sqlFiles = expandSqlInputs(inputs);
    const report = lintMigrationFiles(sqlFiles);

    if (!report.ok) {
      console.error("❌ Migration lint failed:");
      for (const error of report.errors) {
        console.error(error);
      }
      process.exit(1);
    }
    return;
  }

  if (args.length === 0) {
    console.error(
      "Usage:\n" +
        "  node scripts/classify-migrations.mjs <file1.sql> [file2.sql ...]\n" +
        "  node scripts/classify-migrations.mjs --check [dir-or-files...]"
    );
    process.exit(1);
  }

  const sqlFiles = expandSqlInputs(args);
  const report = classifyMigrationFiles(sqlFiles);
  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
