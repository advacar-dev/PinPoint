"use strict";

// Lightweight POSIX-ish shell command segmenter shared by PinPoint's Claude
// Code and Antigravity PreToolUse safety guards.
//
// Goals:
// - Split shell command strings into executable simple-command segments with
//   their resolved argv tokens, raw text, and tracked working directory (`cd`).
// - Strip heredoc bodies (including inside `"$(cat <<'EOF' ... EOF)"`) and
//   unquoted comments so prose never causes false positives.
// - Recursively extract `$(...)` and `` `...` `` command substitutions (even
//   inside double quotes) so embedded commands are still inspected.
// - Keep single-quoted and double-quoted argument literals intact as arguments
//   to their owning command rather than matching substrings across prose.

const path = require("node:path");

const SHELL_KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "do",
  "done",
  "while",
  "until",
  "for",
  "case",
  "in",
  "time",
  "!",
  "{",
  "}",
]);

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const REDIR_PREFIX_RE = /^\d*(?:<<-|<<<|<<|>>|<>|>&|<&|>|<)/;
const STANDALONE_REDIR_RE = /^\d*(?:<<-|<<<|<<|>>|<>|>&|<&|>|<)$/;

/**
 * Strip heredoc bodies while preserving the command lines that declare them.
 * Tracks single quotes, double quotes, and `$(...)` command substitutions so
 * `<<EOF` inside `"$(cat <<'EOF' ...)"` IS recognized while `echo "<<EOF"` is
 * ignored.
 */
function stripHeredocs(command) {
  const lines = command.split("\n");
  const output = [];
  const pending = [];
  // Mode stack: "root" | "dquote" | "cmdsub"
  const stack = ["root"];
  let inSingleQuote = false;

  for (const line of lines) {
    if (pending.length > 0) {
      const current = pending[0];
      const candidate = current.stripTabs ? line.replace(/^\t+/, "") : line;
      if (candidate === current.delim) {
        pending.shift();
      }
      output.push("");
      continue;
    }

    output.push(line);

    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      const mode = stack[stack.length - 1];

      if (inSingleQuote) {
        if (ch === "'") inSingleQuote = false;
        i += 1;
        continue;
      }

      if (ch === "\\") {
        i += 2;
        continue;
      }

      if (mode === "dquote") {
        if (ch === '"') {
          stack.pop();
          i += 1;
          continue;
        }
        if (ch === "$" && line[i + 1] === "(") {
          stack.push("cmdsub");
          i += 2;
          continue;
        }
        i += 1;
        continue;
      }

      // mode is "root" or "cmdsub"
      if (ch === "'") {
        inSingleQuote = true;
        i += 1;
        continue;
      }
      if (ch === '"') {
        stack.push("dquote");
        i += 1;
        continue;
      }
      if (ch === "$" && line[i + 1] === "(") {
        stack.push("cmdsub");
        i += 2;
        continue;
      }
      if (ch === ")" && mode === "cmdsub") {
        stack.pop();
        i += 1;
        continue;
      }
      if (ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) {
        break;
      }

      if (ch === "<" && line[i + 1] === "<" && line[i + 2] !== "<") {
        let j = i + 2;
        let stripTabs = false;
        if (line[j] === "-") {
          stripTabs = true;
          j += 1;
        }
        while (j < line.length && (line[j] === " " || line[j] === "\t")) {
          j += 1;
        }
        let delim;
        if (line[j] === "'" || line[j] === '"') {
          const quote = line[j];
          j += 1;
          const start = j;
          while (j < line.length && line[j] !== quote) j += 1;
          delim = line.slice(start, j);
          if (line[j] === quote) j += 1;
        } else {
          if (line[j] === "\\") j += 1;
          const start = j;
          while (j < line.length && !/[\s;&|()<>]/.test(line[j])) j += 1;
          delim = line.slice(start, j).replace(/\\/g, "");
        }
        if (delim.length > 0) {
          pending.push({ delim, stripTabs });
        }
        i = j;
        continue;
      }

      i += 1;
    }
  }

  return output.join("\n");
}

/**
 * Find the matching closing `)` for a `$(` starting at `openParenIdx`.
 * Returns the index of the closing `)` or `str.length` if unclosed.
 */
function findMatchingParen(str, openParenIdx) {
  let depth = 1;
  let i = openParenIdx + 1;
  let quote = null;

  while (i < str.length && depth > 0) {
    const ch = str[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "$" && str[i + 1] === "(") {
        const innerEnd = findMatchingParen(str, i + 1);
        i = innerEnd + 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }

  return str.length;
}

/**
 * Find the matching closing backtick for an opening `` ` `` at `openIdx`.
 */
function findMatchingBacktick(str, openIdx) {
  let i = openIdx + 1;
  while (i < str.length) {
    if (str[i] === "\\") {
      i += 2;
      continue;
    }
    if (str[i] === "`") return i;
    i += 1;
  }
  return str.length;
}

/**
 * Normalize a raw token list for a simple command:
 * strip leading shell keywords, env assignments, redirections, and transparent
 * wrappers (`env`, `command`, `npx`, `pnpm exec`, `pnpm dlx`).
 */
function normalizeTokens(rawTokens) {
  const tokens = [];
  let i = 0;

  // Strip redirections anywhere in the simple command while keeping non-redir args.
  while (i < rawTokens.length) {
    const tok = rawTokens[i];
    if (!tok.startsQuoted && STANDALONE_REDIR_RE.test(tok.value)) {
      // Skip redirection operator and its target word (if present).
      i += 2;
      continue;
    }
    if (!tok.startsQuoted && REDIR_PREFIX_RE.test(tok.value)) {
      i += 1;
      continue;
    }
    tokens.push(tok);
    i += 1;
  }

  let idx = 0;
  // Strip leading shell keywords, env assignments, and transparent wrappers.
  while (idx < tokens.length) {
    const first = tokens[idx];
    if (!first.quoted && SHELL_KEYWORDS.has(first.value)) {
      idx += 1;
      continue;
    }
    if (!first.quoted && ENV_ASSIGN_RE.test(first.value)) {
      idx += 1;
      continue;
    }
    const base = path.posix.basename(first.value);
    if (base === "env" && idx + 1 < tokens.length) {
      let j = idx + 1;
      while (j < tokens.length) {
        const arg = tokens[j].value;
        if (arg === "--") {
          j += 1;
          break;
        }
        if (
          arg === "-u" ||
          arg === "--unset" ||
          arg === "-C" ||
          arg === "--chdir"
        ) {
          j += 2;
          continue;
        }
        if (arg.startsWith("-") || ENV_ASSIGN_RE.test(arg)) {
          j += 1;
          continue;
        }
        break;
      }
      if (j < tokens.length) {
        idx = j;
        continue;
      }
    }
    if (base === "command" && idx + 1 < tokens.length) {
      let j = idx + 1;
      let isLookup = false;
      while (j < tokens.length) {
        const arg = tokens[j].value;
        if (arg === "--") {
          j += 1;
          break;
        }
        if (arg === "-v" || arg === "-V") {
          isLookup = true;
          break;
        }
        if (arg === "-p") {
          j += 1;
          continue;
        }
        break;
      }
      if (!isLookup && j < tokens.length) {
        idx = j;
        continue;
      }
    }
    if (base === "npx" && idx + 1 < tokens.length) {
      let j = idx + 1;
      while (j < tokens.length) {
        const arg = tokens[j].value;
        if (arg === "--") {
          j += 1;
          break;
        }
        if (
          arg === "-y" ||
          arg === "--yes" ||
          arg === "--no" ||
          arg === "--no-install" ||
          arg === "-q" ||
          arg === "--quiet"
        ) {
          j += 1;
          continue;
        }
        break;
      }
      if (j < tokens.length) {
        idx = j;
        continue;
      }
    }
    if (
      base === "pnpm" &&
      idx + 2 < tokens.length &&
      (tokens[idx + 1].value === "exec" || tokens[idx + 1].value === "dlx")
    ) {
      let j = idx + 2;
      if (tokens[j] && tokens[j].value === "--") j += 1;
      if (j < tokens.length) {
        idx = j;
        continue;
      }
    }
    break;
  }

  return tokens.slice(idx);
}

/**
 * Update tracked working directory for a `cd` command.
 * Returns updated cwd (or null if target is unresolvable/dynamic).
 */
function applyCd(tokens, currentDir) {
  let target = null;
  let idx = 1;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.value === "--") {
      idx += 1;
      break;
    }
    if (
      tok.value === "-L" ||
      tok.value === "-P" ||
      tok.value === "-e" ||
      tok.value === "-@"
    ) {
      idx += 1;
      continue;
    }
    break;
  }
  if (idx < tokens.length) {
    target = tokens[idx];
  }
  if (!target || target.value === "-" || target.dynamic) {
    return null;
  }
  if (path.isAbsolute(target.value)) {
    return path.resolve(target.value);
  }
  if (!currentDir) return null;
  return path.resolve(currentDir, target.value);
}

/**
 * Parse a heredoc-stripped shell string into an array of simple command objects:
 * `{ cmdName, argv, tokens, raw, cwd }`.
 */
function parseSegments(src, initialCwd, results) {
  let currentDir = initialCwd;
  const dirStack = [];

  let i = 0;
  let segStart = 0;
  let rawTokens = [];
  let curValue = "";
  let curHasContent = false;
  let curQuoted = false;
  let curStartsQuoted = false;
  let curDynamic = false;
  const pendingSubs = [];

  function finishToken() {
    if (curHasContent) {
      rawTokens.push({
        value: curValue,
        quoted: curQuoted,
        startsQuoted: curStartsQuoted,
        dynamic: curDynamic,
      });
      curValue = "";
      curHasContent = false;
      curQuoted = false;
      curStartsQuoted = false;
      curDynamic = false;
    }
  }

  function finishSegment(segEnd) {
    finishToken();
    const raw = src.slice(segStart, segEnd).trim();
    const normalized = normalizeTokens(rawTokens);

    // Parse any command substitutions found in this segment in a subshell
    // snapshot of `currentDir` so `cd` inside `$(...)` cannot leak out.
    if (pendingSubs.length > 0) {
      const subs = pendingSubs.splice(0, pendingSubs.length);
      for (const sub of subs) {
        parseSegments(sub, currentDir, results);
      }
    }

    if (normalized.length > 0) {
      const cmdName = path.posix.basename(normalized[0].value);
      const argv = normalized.map((t) => t.value);
      results.push({
        cmdName,
        argv,
        tokens: normalized,
        raw,
        cwd: currentDir,
      });
      if (cmdName === "cd") {
        currentDir = applyCd(normalized, currentDir);
      }
    }

    rawTokens = [];
    segStart = segEnd;
  }

  while (i < src.length) {
    const ch = src[i];

    // Whitespace (except newline which is a command separator)
    if (ch === " " || ch === "\t" || ch === "\r") {
      finishToken();
      i += 1;
      continue;
    }

    // Comment at start of a token
    if (ch === "#" && !curHasContent) {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }

    // Command separators
    if (ch === "\n" || ch === ";") {
      finishSegment(i);
      i += 1;
      segStart = i;
      continue;
    }
    if (
      (ch === "&" && src[i + 1] === "&") ||
      (ch === "|" && (src[i + 1] === "|" || src[i + 1] === "&"))
    ) {
      finishSegment(i);
      i += 2;
      segStart = i;
      continue;
    }
    if (ch === "|" || ch === "&") {
      // Do not split on redirections like `2>&1`, `>&2`, `<&0`
      if (
        ch === "&" &&
        curHasContent &&
        !curQuoted &&
        /(?:>|<)$/.test(curValue)
      ) {
        curValue += ch;
        i += 1;
        continue;
      }
      finishSegment(i);
      i += 1;
      segStart = i;
      continue;
    }
    if (ch === "(") {
      finishSegment(i);
      dirStack.push(currentDir);
      i += 1;
      segStart = i;
      continue;
    }
    if (ch === ")") {
      finishSegment(i);
      if (dirStack.length > 0) {
        currentDir = dirStack.pop();
      }
      i += 1;
      segStart = i;
      continue;
    }

    // Single-quoted literal
    if (ch === "'") {
      if (!curHasContent) curStartsQuoted = true;
      curHasContent = true;
      curQuoted = true;
      i += 1;
      while (i < src.length && src[i] !== "'") {
        curValue += src[i];
        i += 1;
      }
      if (src[i] === "'") i += 1;
      continue;
    }

    // Double-quoted string (allows $() and `` command substitutions)
    if (ch === '"') {
      if (!curHasContent) curStartsQuoted = true;
      curHasContent = true;
      curQuoted = true;
      i += 1;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\") {
          const next = src[i + 1];
          if (next === "\n") {
            i += 2;
            continue;
          }
          if (next !== undefined && /[$`"\\]/.test(next)) {
            curValue += next;
            i += 2;
            continue;
          }
          curValue += "\\";
          i += 1;
          continue;
        }
        if (src[i] === "$" && src[i + 1] === "(") {
          curDynamic = true;
          const closeIdx = findMatchingParen(src, i + 1);
          pendingSubs.push(src.slice(i + 2, closeIdx));
          i = closeIdx + 1;
          continue;
        }
        if (src[i] === "`") {
          curDynamic = true;
          const closeIdx = findMatchingBacktick(src, i);
          pendingSubs.push(src.slice(i + 1, closeIdx));
          i = closeIdx + 1;
          continue;
        }
        if (src[i] === "$") {
          curDynamic = true;
        }
        curValue += src[i];
        i += 1;
      }
      if (src[i] === '"') i += 1;
      continue;
    }

    // Backslash escape outside quotes
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === "\n") {
        i += 2;
        continue;
      }
      if (next !== undefined) {
        curHasContent = true;
        curValue += next;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    // Unquoted $(...) command substitution
    if (ch === "$" && src[i + 1] === "(") {
      curHasContent = true;
      curDynamic = true;
      const closeIdx = findMatchingParen(src, i + 1);
      pendingSubs.push(src.slice(i + 2, closeIdx));
      i = closeIdx + 1;
      continue;
    }

    // Unquoted `...` command substitution
    if (ch === "`") {
      curHasContent = true;
      curDynamic = true;
      const closeIdx = findMatchingBacktick(src, i);
      pendingSubs.push(src.slice(i + 1, closeIdx));
      i = closeIdx + 1;
      continue;
    }

    // Track unquoted variable or tilde expansions
    if (ch === "$" || (ch === "~" && !curHasContent)) {
      curDynamic = true;
    }

    curHasContent = true;
    curValue += ch;
    i += 1;
  }

  finishSegment(src.length);
}

/**
 * Extract all executable simple commands from a shell command string.
 *
 * @param {string} command
 * @param {string} initialCwd
 * @returns {Array<{ cmdName: string, argv: string[], tokens: Array<{ value: string, quoted: boolean, dynamic: boolean }>, raw: string, cwd: string | null }>}
 */
function extractCommands(command, initialCwd) {
  const stripped = stripHeredocs(command);
  const results = [];
  parseSegments(stripped, initialCwd, results);
  return results;
}

module.exports = {
  extractCommands,
  stripHeredocs,
};
