import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Server } from "node:net";
import { fileURLToPath } from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import {
  runMigrations,
  type MigrationSqlExecutor,
  type MigrationTxExecutor,
} from "../lib/migration-runner";
import { loadSeedSteps } from "../lib/seed-steps.mjs";
import { createMailSink, type ReceivedMail } from "./mail-sink";
import { createPgBridge, DatabaseLock } from "./pg-bridge";
import {
  createSupabaseApi,
  PUBLISHABLE_KEY,
  SERVICE_KEY,
} from "./supabase-api";

/**
 * One in-process stand-in for the local Supabase stack: PGlite behind the
 * Postgres protocol, the few Supabase HTTP endpoints the app calls, and a mail
 * sink. The app itself is unchanged; it only gets different connection env.
 */

// Not `localhost`: the servers bind IPv4 only, and browsers never see this host.
const HOST = "127.0.0.1";
const repoPath = (path: string): string =>
  fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** seed.sql is applied directly, so this step does not need `psql`. */
const SQL_SEED_STEP = "db:_seed";

export interface LiteBackendOptions {
  /** Where the database lives. Omit for an in-memory database. */
  dataDir?: string;
  /** Preferred ports start here; the next free one is taken. Omit for any. */
  basePort?: number;
  onMail?: (mail: ReceivedMail) => void;
  onStop?: () => void;
}

export interface LiteBackend {
  /** Connection env for the app and the seed scripts. */
  env: Record<string, string>;
  apiUrl: string;
  seed: () => Promise<void>;
  close: () => Promise<void>;
}

/** Listens on the first free port at or after `port`; 0 means any port. */
export async function listen(server: Server, port: number): Promise<number> {
  for (let candidate = port; ; candidate++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(candidate, HOST, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address();
      if (address === null || typeof address === "string") {
        throw new Error("Expected a TCP address");
      }
      return address.port;
    } catch (error) {
      const inUse =
        error instanceof Error &&
        "code" in error &&
        error.code === "EADDRINUSE";
      if (!inUse || candidate >= port + 100) throw error;
    }
  }
}

function migrationExecutor(pg: PGlite): MigrationSqlExecutor {
  const wrap = (runner: PGlite | Transaction): MigrationTxExecutor => ({
    query: async (statement, params = []) =>
      (await runner.query<Record<string, unknown>>(statement, params)).rows,
    executeUnsafe: async (statement) => {
      await runner.exec(statement);
    },
  });
  return {
    ...wrap(pg),
    inTransaction: async (fn) => {
      await pg.transaction((tx) => fn(wrap(tx)));
    },
  };
}

/** Async on purpose: the child talks to servers running in this process. */
async function runSeedScript(
  script: string,
  env: Record<string, string>
): Promise<void> {
  const child = spawn("pnpm", ["run", script], {
    cwd: repoPath("."),
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const collect = (chunk: Buffer): void => {
    output += chunk.toString();
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (exitCode !== 0) {
    throw new Error(`Seed step ${script} failed:\n${output.slice(-4_000)}`);
  }
}

export async function startLiteBackend(
  options: LiteBackendOptions = {}
): Promise<LiteBackend> {
  const pg = await PGlite.create({
    ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
    extensions: { citext, pg_trgm, pgcrypto },
  });
  const lock = new DatabaseLock(() => {
    console.warn(
      "[dev:lite] A query has waited 3s for the database. Another connection has a transaction open; a query sent through `db` instead of `tx` inside that transaction can never finish here."
    );
  });
  const servers: Server[] = [];
  const onStop = options.onStop ?? (() => undefined);
  let crashed = false;
  const onCrash = (error: unknown): void => {
    crashed = true;
    console.error("[dev:lite] The database crashed. Stopping.", error);
    onStop();
  };

  const close = async (): Promise<void> => {
    for (const server of servers) server.close();
    if (crashed) return; // calling PGlite again can hang
    // Take the turn after any running statement and keep it.
    await Promise.race([
      lock.acquire(),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
    await pg.close();
  };

  try {
    await pg.exec(
      readFileSync(repoPath("scripts/dev-lite/supabase-shim.sql"), "utf8")
    );
    await runMigrations(migrationExecutor(pg), {
      migrationsFolder: repoPath("drizzle"),
      log: () => undefined,
    });

    const { basePort } = options;
    const start = async (server: Server, offset: number): Promise<number> => {
      servers.push(server);
      return listen(server, basePort === undefined ? 0 : basePort + offset);
    };
    const pgPort = await start(createPgBridge(pg, lock, onCrash), 0);
    const apiPort = await start(createSupabaseApi(pg, lock, onStop), 1_000);
    const mailPort = await start(
      createMailSink(options.onMail ?? (() => undefined)),
      2_000
    );

    const postgresUrl = `postgresql://postgres:postgres@${HOST}:${String(pgPort)}/postgres`;
    // The first time postgres.js meets an extension type such as citext, it
    // pauses that query and looks types up on a second connection. Inside a
    // transaction that never finishes here: the second connection waits for the
    // transaction. Without the lookup, only arrays of extension types, enums or
    // domains (the schema has none) differ: they are read as text.
    const appUrl = `${postgresUrl}?fetch_types=false`;
    const apiUrl = `http://${HOST}:${String(apiPort)}`;
    // Exported values win over .env.local, so list every variable that could
    // otherwise point part of the app at a real stack or service.
    const env: Record<string, string> = {
      POSTGRES_URL: appUrl,
      // For psql and pg_dump, which refuse a URL with a postgres.js option.
      POSTGRES_URL_NON_POOLING: postgresUrl,
      POSTGRES_POOLER_URL: appUrl,
      POSTGRES_URL_READONLY: appUrl,
      SUPABASE_URL: apiUrl,
      NEXT_PUBLIC_SUPABASE_URL: apiUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: PUBLISHABLE_KEY,
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      SUPABASE_SECRET_KEY: SERVICE_KEY,
      EMAIL_TRANSPORT: "smtp",
      MAILPIT_HOST: HOST,
      MAILPIT_SMTP_PORT: String(mailPort),
      DISCORD_BOT_TOKEN: "",
      // Placeholders, so Google and Discord show as in production.
      GOOGLE_CLIENT_ID: "dev-lite-placeholder",
      DISCORD_CLIENT_ID: "dev-lite-placeholder",
      DISCORD_CLIENT_SECRET: "dev-lite-placeholder",
      MOCK_BLOB_STORAGE: "true",
    };

    const seed = async (): Promise<void> => {
      const steps = loadSeedSteps().map(({ script }) => script);
      if (!steps.includes(SQL_SEED_STEP)) {
        throw new Error(
          `supabase/seed-steps.json has no ${SQL_SEED_STEP} step`
        );
      }
      for (const script of steps) {
        if (script !== SQL_SEED_STEP) {
          await runSeedScript(script, env);
          continue;
        }
        const release = await lock.acquire();
        try {
          await pg.exec(readFileSync(repoPath("supabase/seed.sql"), "utf8"));
        } finally {
          release();
        }
      }
    };

    return { env, apiUrl, seed, close };
  } catch (error) {
    await close();
    throw error;
  }
}
