#!/usr/bin/env node
// scripts/workflow/pr-screenshots.mjs — local desktop + two mobile screenshots.
//
// Captures the pages in ui-screenshot-manifest.json at the three review
// viewports, for the reviewer of a visible change. Nothing is uploaded to
// GitHub: no screenshot branch, no PR comment. The PNGs stay on this machine
// under tmp/. Attach them to the PR, or show them to Tim in chat.
//
// Usage:
//   node scripts/workflow/pr-screenshots.mjs [--pages=a,b,c] [--out=<dir>] [--force-auth]
//
//   --pages=a,b,c Optional comma-separated list of manifest page ids to shoot.
//                 Default: every page in ui-screenshot-manifest.json.
//                 Must use the EQUALS form — `--pages machine-edit` (space)
//                 fails with "Unrecognized argument".
//   --out=<dir>   Output directory (created if missing). Default:
//                 tmp/pr-screenshots/<current git short SHA>/ under the repo root.
//   --force-auth  Full stack only: regenerate e2e/.auth/*.json storage state
//                 even if present (use when a previous session looks stale).
//
// Output: files are named `<viewport>-<page-id>.png` (viewports: desktop,
// mobile-large, mobile-small). On success stdout is exactly one absolute path
// per PNG written and nothing else, so an agent can hand the list straight to
// its file-sending tool. All progress and warnings go to stderr.
//
// Browser selection (env var):
//   PR_SHOTS_BROWSER=chromium|firefox  Force a specific renderer. When unset,
//   the default is Chromium with automatic fallback to Firefox if Chromium's
//   renderer crashes. Playwright's bundled Chromium can segfault mid-render on
//   Linux distributions it doesn't officially target (e.g. Fedora Atomic —
//   top-level libs resolve so it launches, but an ABI mismatch SIGSEGVs the
//   renderer on complex pages); Firefox is tolerant there. CI (Ubuntu) keeps
//   Chromium. (PP-rsy3.)
//
// Server (must already be running; screenshot-server.mjs picks it):
//   1. PORT=<n> in the shell, if set.
//   2. This checkout's `pnpm run dev:lite`. No Docker or .env.local needed.
//      Signs in fresh as each role, and never runs auth-setup or touches a
//      Supabase stack.
//   3. This checkout's `pnpm run dev` at PORT from .env.local (default 3000),
//      with Supabase running (`pnpm supabase:start`).
//   Always localhost (CORE-SEC-008).
//
// Full stack only: the first run (or any run with missing/stale storage state)
// invokes `pnpm exec playwright test --project=auth-setup`, which — via
// e2e/global-setup.ts — resets and reseeds the local dev database. This is
// the same reset the E2E suite already does locally; it is NOT run against
// production. Subsequent runs reuse the saved storage state and do not reset
// the DB, unless it's missing or --force-auth is passed.
//
// Session staleness is detected automatically: before reusing e2e/.auth/*.json
// the saved Supabase session's expiry is decoded, and an expired/near-expired or
// unparseable session is regenerated just like a missing file (PP-chhn.1). See
// ensureAuthStorageState + auth-storage-state.mjs.
//
// Hardening follow-ups (deferred):
//   - No retry/backoff on flaky navigation (single attempt per page).

import { chromium, firefox } from "@playwright/test";
import nextEnv from "@next/env";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { findRunning } from "../dev-lite/run-state.mjs";
import { evaluateStorageState } from "./auth-storage-state.mjs";
import {
  chooseServer,
  identifyBackend,
  isServerReachable,
  signInToLite,
  waitForServer,
} from "./screenshot-server.mjs";

const { loadEnvConfig } = nextEnv;

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..", "..");

const MANIFEST_PATH = join(
  REPO_ROOT,
  "scripts/workflow/ui-screenshot-manifest.json"
);
const STORAGE_STATE = {
  admin: join(REPO_ROOT, "e2e/.auth/admin.json"),
  member: join(REPO_ROOT, "e2e/.auth/member.json"),
  technician: join(REPO_ROOT, "e2e/.auth/technician.json"),
};

// The review viewports from pinpoint-design-bible §4. Small mobile (320px) is
// the layout floor: a member runs their phone zoomed in.
const VIEWPORTS = {
  desktop: { width: 1440, height: 900, label: "Desktop (1440×900)" },
  "mobile-large": { width: 430, height: 932, label: "Large mobile (430×932)" },
  "mobile-small": { width: 320, height: 568, label: "Small mobile (320×568)" },
};

function parseArgs(argv) {
  let pagesFilter;
  let outDir;
  let forceAuth = false;

  for (const arg of argv) {
    if (arg === "--force-auth") {
      forceAuth = true;
    } else if (arg.startsWith("--out=")) {
      outDir = arg.slice("--out=".length).trim();
      if (!outDir) throw new Error("--out requires a directory");
    } else if (arg.startsWith("--pages")) {
      const value = arg.includes("=") ? arg.split("=")[1] : "";
      pagesFilter = value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      throw new Error(
        `Unrecognized argument: ${arg}\n` +
          "Usage: node scripts/workflow/pr-screenshots.mjs [--pages=a,b,c] [--out=<dir>] [--force-auth]"
      );
    }
  }

  return { pagesFilter, outDir, forceAuth };
}

function loadManifest(pagesFilter) {
  const raw = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const entries = Object.entries(raw).filter(([id]) => !id.startsWith("_"));
  const selected = pagesFilter
    ? entries.filter(([id]) => pagesFilter.includes(id))
    : entries;

  if (selected.length === 0) {
    throw new Error(
      pagesFilter
        ? `No manifest pages matched --pages=${pagesFilter.join(",")}`
        : "ui-screenshot-manifest.json has no pages defined"
    );
  }

  for (const [id, page] of selected) {
    if (!STORAGE_STATE[page.authRole]) {
      throw new Error(
        `Manifest page "${id}" has unknown authRole "${page.authRole}" (expected one of ${Object.keys(STORAGE_STATE).join(", ")})`
      );
    }
  }

  return selected.map(([id, page]) => ({ id, ...page }));
}

/** Find the running server and say which one was picked. */
async function findServer() {
  // Read before loadEnvConfig, which fills PORT in from .env.local.
  const shellPort = process.env.PORT;
  loadEnvConfig(REPO_ROOT, true);
  const { baseUrl, reason, otherUrl } = chooseServer({
    shellPort,
    lite: await findRunning(),
    envPort: process.env.PORT,
  });
  await waitForServer(baseUrl, otherUrl ? 60_000 : 0);
  const backend = await identifyBackend(
    baseUrl,
    process.env.NEXT_PUBLIC_SUPABASE_URL
  );
  console.error(
    `🌐 Using ${backend.kind === "lite" ? "dev:lite" : "the full stack"} at ${baseUrl} (${reason})`
  );
  if (otherUrl && (await isServerReachable(otherUrl))) {
    const { port } = new URL(otherUrl);
    console.error(
      `   Another server is running at ${otherUrl}. To shoot that one instead, set PORT=${port}.`
    );
  }
  return { baseUrl, backend };
}

/**
 * Playwright storage state per role: signed in just now on dev:lite, or the
 * saved e2e/.auth/ files on the full stack.
 */
async function getStorageStates({ baseUrl, backend }, roles, forceAuth) {
  if (backend.kind === "full") {
    ensureAuthStorageState(roles, forceAuth);
    return Object.fromEntries(roles.map((role) => [role, STORAGE_STATE[role]]));
  }
  const states = {};
  for (const role of roles) {
    states[role] = await signInToLite({
      apiUrl: backend.apiUrl,
      baseUrl,
      role,
    });
  }
  console.error(`✅ Signed in to dev:lite as: ${roles.join(", ")}`);
  return states;
}

function ensureAuthStorageState(rolesNeeded, forceAuth) {
  // A file that merely EXISTS is not enough: an expired session passes an
  // existence check but hands the browser a dead cookie, so the capture is of a
  // logged-out / redirected page rather than the real one (PP-chhn.1). Treat a
  // missing file, a corrupt one, and an expired-or-about-to-expire session all
  // as "regenerate", and say which it is.
  const needsRegen = [];
  for (const role of rolesNeeded) {
    if (forceAuth) {
      needsRegen.push({ role, reason: "--force-auth" });
      continue;
    }
    const { fresh, reason } = evaluateStorageState(STORAGE_STATE[role]);
    if (!fresh) needsRegen.push({ role, reason });
  }

  if (needsRegen.length === 0) {
    console.error(
      `✅ Auth storage state present and unexpired for: ${rolesNeeded.join(", ")}`
    );
    return;
  }

  console.error(
    "🔐 Auth storage state needs regeneration:\n" +
      needsRegen
        .map(({ role, reason }) => `   • ${role} — ${reason}`)
        .join("\n") +
      "\nRegenerating via `pnpm exec playwright test --project=auth-setup` " +
      "(this resets + reseeds the local dev DB — same as running E2E tests locally)."
  );
  const result = spawnSync(
    "pnpm",
    ["exec", "playwright", "test", "--project=auth-setup"],
    { cwd: REPO_ROOT, stdio: ["ignore", 2, 2], env: process.env }
  );
  if (result.status !== 0) {
    throw new Error(
      "auth-setup failed — see output above. Ensure the dev server + Supabase " +
        "can start locally (pnpm run dev / pnpm supabase:start)."
    );
  }
}

const BROWSERS = { chromium, firefox };

function assertBrowserInstalled(name) {
  if (!existsSync(BROWSERS[name].executablePath())) {
    throw new Error(
      `Playwright's ${name} is not installed. Run: pnpm exec playwright install ${name}`
    );
  }
}

/** Browsers to try, in order. PR_SHOTS_BROWSER forces one, with no fallback. */
function browserOrder() {
  const forced = process.env.PR_SHOTS_BROWSER;
  if (forced && !BROWSERS[forced]) {
    throw new Error(
      `PR_SHOTS_BROWSER="${forced}" is invalid — expected one of: ${Object.keys(BROWSERS).join(", ")}`
    );
  }
  return forced ? [forced] : ["chromium", "firefox"];
}

/**
 * Capture every page×viewport with the given browser type. Returns the captured
 * shots plus a `crashed` flag — the renderer segfaulting (Playwright's bundled
 * Chromium can do this on Linux distributions it doesn't officially target,
 * e.g. Fedora Atomic) surfaces as a page "crash" event or a "crash"-worded
 * goto error, which the caller uses to decide whether to fall back to Firefox.
 */
async function captureScreenshots(
  browserType,
  { baseUrl, storageStates },
  pages,
  workDir
) {
  const rolesNeeded = [...new Set(pages.map((p) => p.authRole))];
  const browser = await browserType.launch();
  /** @type {Map<string, import("@playwright/test").BrowserContext>} */
  const contexts = new Map();
  const captured = [];
  let crashed = false;

  try {
    for (const role of rolesNeeded) {
      for (const [vpName, { width, height }] of Object.entries(VIEWPORTS)) {
        const ctx = await browser.newContext({
          storageState: storageStates[role],
          viewport: { width, height },
          baseURL: baseUrl,
        });
        contexts.set(`${role}:${vpName}`, ctx);
      }
    }

    for (const page of pages) {
      for (const vpName of Object.keys(VIEWPORTS)) {
        const ctx = contexts.get(`${page.authRole}:${vpName}`);
        const pw = await ctx.newPage();
        pw.on("crash", () => {
          crashed = true;
        });
        console.error(`📸 ${vpName} — ${page.label} (${page.route})`);
        try {
          await pw.goto(page.route, {
            waitUntil: "networkidle",
            timeout: 15000,
          });
          const fileName = `${vpName}-${page.id}.png`;
          const outPath = join(workDir, fileName);
          await pw.screenshot({ path: outPath });
          captured.push({
            id: page.id,
            label: page.label,
            vpName,
            fileName,
            outPath,
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          if (/crash/i.test(message)) crashed = true;
          console.error(
            `⚠️  Failed to capture ${vpName}/${page.id}: ${message}`
          );
        } finally {
          await pw.close().catch(() => {});
        }
      }
    }
  } finally {
    for (const ctx of contexts.values()) {
      await ctx.close().catch(() => {});
    }
    await browser.close().catch(() => {});
  }

  return { captured, crashed };
}

/**
 * Run the capture with the first browser, falling back to the next if its
 * renderer crashes. (PP-rsy3.)
 */
async function captureWithFallback(order, site, pages, workDir) {
  for (let i = 0; i < order.length; i++) {
    const name = order[i];
    assertBrowserInstalled(name);
    console.error(
      `🖥️  Capturing with ${name}${order.length === 1 ? " (forced)" : ""}`
    );
    const { captured, crashed } = await captureScreenshots(
      BROWSERS[name],
      site,
      pages,
      workDir
    );
    const hasNext = i < order.length - 1;
    if (crashed && hasNext) {
      console.error(
        `⚠️  ${name} renderer crashed (known on Linux distributions Playwright doesn't ` +
          `officially target, e.g. Fedora Atomic) — retrying with ${order[i + 1]}.`
      );
      continue;
    }
    return captured;
  }
  return [];
}

function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: "utf8", ...opts }).trim();
}

async function main() {
  const { pagesFilter, outDir, forceAuth } = parseArgs(process.argv.slice(2));
  const browsers = browserOrder();
  assertBrowserInstalled(browsers[0]);

  const headSha = git(["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT });
  // The dev server renders the working tree, so uncommitted edits would appear in
  // pictures filed under a commit that lacks them; Tim approves the pushed PR
  // head on GitHub (`pinpoint-gate`), so the directory says so.
  const dirty =
    git(["status", "--porcelain", "--untracked-files=normal"], {
      cwd: REPO_ROOT,
    }) !== "";
  if (dirty) {
    console.error(
      "⚠️  Uncommitted changes: these screenshots match no commit. Commit and push before sending them for review."
    );
  }
  // `pinpoint-gate` evaluates Tim's GitHub PR approval against the pushed head,
  // so a capture of an unpushed commit does not match what GitHub shows.
  // Warns only when HEAD is known to be ahead of its upstream; a branch with no
  // upstream configured gets no warning rather than a false one.
  const unpushed = (() => {
    try {
      return (
        git(["rev-list", "--count", "@{upstream}..HEAD"], {
          cwd: REPO_ROOT,
          stdio: ["ignore", "pipe", "ignore"],
        }) !== "0"
      );
    } catch {
      return false;
    }
  })();
  if (!dirty && unpushed) {
    console.error(
      "⚠️  HEAD is not pushed: reviewers cannot match these screenshots to the PR until it is."
    );
  }
  const shortSha = dirty ? `${headSha}-dirty` : headSha;
  const workDir = outDir
    ? isAbsolute(outDir)
      ? outDir
      : resolve(process.cwd(), outDir)
    : join(REPO_ROOT, "tmp", "pr-screenshots", shortSha);

  const pages = loadManifest(pagesFilter);
  const server = await findServer();
  const rolesNeeded = [...new Set(pages.map((p) => p.authRole))];
  const storageStates = await getStorageStates(server, rolesNeeded, forceAuth);
  const site = { baseUrl: server.baseUrl, storageStates };

  // The default directory is replaced only after a capture succeeds: shots go to a
  // fresh staging directory first, so a page that fails on a rerun cannot leave its
  // old picture beside the new ones, and a failed rerun keeps the last good set. A
  // caller's --out is written in place.
  const captureDir = outDir ? workDir : `${workDir}.partial`;
  if (!outDir) rmSync(captureDir, { recursive: true, force: true });
  mkdirSync(captureDir, { recursive: true });
  const captured = await captureWithFallback(browsers, site, pages, captureDir);
  if (captured.length === 0) {
    if (!outDir) rmSync(captureDir, { recursive: true, force: true });
    throw new Error(
      "No screenshots captured — every page failed. See errors above."
    );
  }
  if (!outDir) {
    rmSync(workDir, { recursive: true, force: true });
    renameSync(captureDir, workDir);
  }

  console.error(`✅ Captured ${captured.length} screenshot(s) in ${workDir}`);
  // stdout contract: one absolute path per PNG, nothing else.
  for (const shot of captured) {
    process.stdout.write(`${join(workDir, basename(shot.outPath))}\n`);
  }
}

main().catch((error) => {
  console.error(`❌ ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
