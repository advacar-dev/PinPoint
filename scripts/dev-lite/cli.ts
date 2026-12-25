import { spawn } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { startLiteBackend } from "./backend";
import type { ReceivedMail } from "./mail-sink";
import { SERVICE_KEY } from "./supabase-api";

const USAGE = `Usage: pnpm run dev:lite [--port N] [--reset] | --stop

Runs the site with no Docker, no Supabase stack and no .env.local.
  --port N   Port for the site (default: first free port from 4000)
  --reset    Delete this checkout's lite database and seed a new one
  --stop     Stop the dev:lite running in this checkout`;

const FIRST_PORT = 4000;
const root = fileURLToPath(new URL("../..", import.meta.url));
const home = join(root, "tmp", "dev-lite");
const dataDir = join(home, "db");
/** Written after a complete seed; a database without it is started over. */
const seededMarker = join(home, "seeded");
const stateFile = join(home, "running.json");
const mailDir = join(home, "mail");
/** Only a start that never finished can be mistaken for another process. */
const STALE_HINT = `If it is not running, delete ${stateFile}`;

const stateSchema = z.object({
  pid: z.number(),
  apiUrl: z.string().optional(),
  siteUrl: z.string().optional(),
});
type RunState = z.infer<typeof stateSchema>;

// Read at runtime: src/test is outside the TypeScript project scripts belong to.
const { admin } = z
  .object({ admin: z.object({ email: z.string(), password: z.string() }) })
  .parse(
    JSON.parse(readFileSync(join(root, "src/test/data/users.json"), "utf8"))
  );

class UsageError extends Error {}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The dev:lite running in this checkout. Leftovers from a crash don't count. */
async function findRunning(): Promise<RunState | null> {
  if (!existsSync(stateFile)) return null;
  const state = stateSchema.parse(JSON.parse(readFileSync(stateFile, "utf8")));
  if (!processExists(state.pid)) return null;
  if (!state.apiUrl) return state; // still starting
  try {
    // A recycled pid would not also answer on the recorded port.
    return (await fetch(`${state.apiUrl}/auth/v1/health`)).ok ? state : null;
  } catch {
    return null;
  }
}

async function stop(): Promise<void> {
  const running = await findRunning();
  if (!running) {
    console.log("dev:lite is not running in this checkout.");
    return;
  }
  if (!running.apiUrl) {
    throw new UsageError(
      `dev:lite is still starting. Try again in a moment. ${STALE_HINT}`
    );
  }
  await fetch(`${running.apiUrl}/dev-lite/stop`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY },
  });
  const deadline = Date.now() + 20_000;
  while (processExists(running.pid)) {
    if (Date.now() > deadline) {
      throw new Error(`dev:lite (pid ${String(running.pid)}) did not stop.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.log("dev:lite stopped.");
}

async function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => {
      resolve(false);
    });
    probe.listen(port, () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });
}

async function choosePort(requested: string | undefined): Promise<number> {
  if (requested !== undefined) {
    const port = Number(requested);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new UsageError(`Not a port: ${requested}`);
    }
    if (!(await isPortFree(port))) {
      throw new UsageError(`Port ${requested} is already in use.`);
    }
    return port;
  }
  for (let port = FIRST_PORT; port < FIRST_PORT + 100; port++) {
    if (await isPortFree(port)) return port;
  }
  throw new UsageError(`No free port from ${String(FIRST_PORT)}.`);
}

/** Atomic: false if the file already exists, and never leaves half a file. */
function createStateFile(): boolean {
  const draft = `${stateFile}.${String(process.pid)}`;
  writeFileSync(draft, JSON.stringify({ pid: process.pid }));
  try {
    linkSync(draft, stateFile);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    rmSync(draft, { force: true });
  }
}

/** Creates the state file, which also stops a second start in this checkout. */
async function claimCheckout(): Promise<void> {
  mkdirSync(home, { recursive: true });
  if (createStateFile()) return;

  const found = readFileSync(stateFile, "utf8");
  const running = await findRunning();
  if (!running) {
    // Left by a crash. Another start may have replaced it during the check.
    if (existsSync(stateFile) && readFileSync(stateFile, "utf8") === found) {
      rmSync(stateFile);
    }
    if (createStateFile()) return;
  }
  throw new UsageError(
    `dev:lite is already running in this checkout${running?.siteUrl ? ` at ${running.siteUrl}` : ""}. Stop it with: pnpm run dev:lite --stop${running?.apiUrl ? "" : `\n${STALE_HINT}`}`
  );
}

let mailCount = 0;
function reportMail(mail: ReceivedMail): void {
  mkdirSync(mailDir, { recursive: true });
  const file = join(
    mailDir,
    `${String(Date.now())}-${String(++mailCount)}.html`
  );
  writeFileSync(file, mail.body);
  console.log(`[email] to ${mail.to}: ${mail.subject}\n        ${file}`);
}

async function run(
  requestedPort: string | undefined,
  reset: boolean
): Promise<number> {
  const port = await choosePort(requestedPort);
  await claimCheckout();

  let requestStop: () => void = () => undefined;
  const stopRequested = new Promise<void>((resolve) => {
    requestStop = resolve;
  });
  // Ctrl-C reaches Next.js too; the handler keeps this process alive long
  // enough to close the database after it.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, requestStop);
  }

  try {
    if (reset) rmSync(mailDir, { recursive: true, force: true });
    if (reset || !existsSync(seededMarker)) {
      rmSync(seededMarker, { force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
    const siteUrl = `http://localhost:${String(port)}`;
    const backend = await startLiteBackend({
      dataDir,
      basePort: port + 10_000 <= 60_000 ? port + 10_000 : 20_000,
      onMail: reportMail,
      onStop: requestStop,
    });
    try {
      if (!existsSync(seededMarker)) {
        console.log("Creating and seeding the database (first run only)…");
        await backend.seed();
        writeFileSync(seededMarker, "");
      }
      writeFileSync(
        stateFile,
        JSON.stringify({
          pid: process.pid,
          apiUrl: backend.apiUrl,
          siteUrl,
        } satisfies RunState)
      );
      console.log(
        `\nSite:     ${siteUrl}  (signed in as ${admin.email})\nDatabase: ${backend.env["POSTGRES_URL"] ?? ""}\nEmail is printed here instead of being sent.\n`
      );

      const next = spawn(
        "bash",
        [
          "scripts/workflow/heavy-run.sh",
          "dev",
          "./node_modules/.bin/next",
          "dev",
          "--port",
          String(port),
        ],
        {
          cwd: root,
          stdio: "inherit",
          env: {
            DEV_AUTOLOGIN_ENABLED: "true",
            DEV_AUTOLOGIN_EMAIL: admin.email,
            DEV_AUTOLOGIN_PASSWORD: admin.password,
            ...process.env,
            ...backend.env,
            PORT: String(port),
            NEXT_PUBLIC_SITE_URL: siteUrl,
          },
        }
      );
      const nextExit = new Promise<number>((resolve, reject) => {
        next.once("error", reject);
        next.once("close", (exitCode) => {
          resolve(exitCode ?? 0);
        });
      });
      const stopped = await Promise.race([
        nextExit,
        stopRequested.then(() => null),
      ]);
      if (stopped === null) {
        next.kill("SIGTERM");
        await nextExit;
        return 0;
      }
      return stopped;
    } finally {
      await backend.close();
    }
  } finally {
    rmSync(stateFile, { force: true });
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      port: { type: "string" },
      reset: { type: "boolean", default: false },
      stop: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.stop) {
    await stop();
    return 0;
  }
  return run(values.port, values.reset);
}

try {
  process.exit(await main());
} catch (error) {
  if (
    error instanceof UsageError ||
    (error instanceof TypeError && "code" in error)
  ) {
    console.error(`${error.message}\n\n${USAGE}`);
  } else {
    console.error("dev:lite failed:", error);
    console.error("If the database is the problem: pnpm run dev:lite --reset");
  }
  process.exit(1);
}
