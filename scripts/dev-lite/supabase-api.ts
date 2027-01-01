import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import type { DatabaseLock } from "./pg-bridge";

/**
 * The Supabase HTTP endpoints PinPoint calls: password auth, the admin user
 * API, the Vault-backed RPCs, and one table read. Anything else (sign-up,
 * OAuth, password reset, account linking) fails and says so in the console.
 *
 * Local development only. The keys below are public constants, and tokens
 * cannot be revoked before they expire.
 */

export const PUBLISHABLE_KEY = "dev-lite-publishable-key";
export const SERVICE_KEY = "dev-lite-service-key";
const JWT_SECRET = "dev-lite-only";
const ACCESS_TOKEN_SECONDS = 3600;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 3600;

interface UserRow {
  id: string;
  email: string;
  email_confirmed_at: Date | null;
  last_sign_in_at: Date | null;
  raw_app_meta_data: Record<string, unknown> | null;
  raw_user_meta_data: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

const metadata = z.record(z.string(), z.unknown());
const userInput = z.object({
  id: z.string().optional(),
  email: z.string().optional(),
  password: z.string().optional(),
  email_confirm: z.boolean().optional(),
  data: metadata.nullish(),
  user_metadata: metadata.nullish(),
  app_metadata: metadata.nullish(),
});
type UserInput = z.infer<typeof userInput>;
const tokenInput = z.object({
  email: z.string().optional(),
  password: z.string().optional(),
  refresh_token: z.string().optional(),
});
const claimsSchema = z.looseObject({
  sub: z.string(),
  exp: z.number(),
  typ: z.string().optional(),
  role: z.string().optional(),
});
type Claims = z.infer<typeof claimsSchema>;

const encode = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const signature = (input: string): Buffer =>
  createHmac("sha256", JWT_SECRET).update(input).digest();

function signToken(payload: Record<string, unknown>): string {
  const input = `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}`;
  return `${input}.${signature(input).toString("base64url")}`;
}

function verifyToken(token: string | undefined): Claims | null {
  const [header, payload, given] = (token ?? "").split(".");
  if (!header || !payload || !given) return null;
  const expected = signature(`${header}.${payload}`);
  const actual = Buffer.from(given, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  const claims = claimsSchema.safeParse(
    JSON.parse(Buffer.from(payload, "base64url").toString())
  );
  return claims.success && claims.data.exp > Date.now() / 1000
    ? claims.data
    : null;
}

function toUser(row: UserRow): Record<string, unknown> {
  return {
    id: row.id,
    aud: "authenticated",
    role: "authenticated",
    email: row.email,
    email_confirmed_at: row.email_confirmed_at,
    confirmed_at: row.email_confirmed_at,
    last_sign_in_at: row.last_sign_in_at,
    app_metadata: {
      provider: "email",
      providers: ["email"],
      ...row.raw_app_meta_data,
    },
    user_metadata: row.raw_user_meta_data ?? {},
    identities: [
      {
        id: row.id,
        identity_id: row.id,
        user_id: row.id,
        provider: "email",
        identity_data: { email: row.email, sub: row.id },
        created_at: row.created_at,
        updated_at: row.updated_at,
        last_sign_in_at: row.last_sign_in_at,
      },
    ],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toSession(row: UserRow): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    access_token: signToken({
      sub: row.id,
      email: row.email,
      role: "authenticated",
      aud: "authenticated",
      session_id: randomUUID(),
      iat: now,
      exp: now + ACCESS_TOKEN_SECONDS,
    }),
    refresh_token: signToken({
      sub: row.id,
      typ: "refresh",
      exp: now + REFRESH_TOKEN_SECONDS,
    }),
    token_type: "bearer",
    expires_in: ACCESS_TOKEN_SECONDS,
    expires_at: now + ACCESS_TOKEN_SECONDS,
    user: toUser(row),
  };
}

class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const emailTaken = (): ApiError =>
  new ApiError(
    422,
    "email_exists",
    "A user with this email address has already been registered"
  );

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
  const text = Buffer.concat(chunks).toString();
  return text ? JSON.parse(text) : {};
}

class LiteSupabase {
  readonly #pg: PGlite;
  readonly #lock: DatabaseLock;

  constructor(pg: PGlite, lock: DatabaseLock) {
    this.#pg = pg;
    this.#lock = lock;
  }

  /** One statement in its own transaction, as `claims` when given. */
  async #query<T>(
    text: string,
    params: unknown[] = [],
    claims?: { role?: string | undefined; sub?: string }
  ): Promise<T[]> {
    const release = await this.#lock.acquire();
    try {
      return await this.#pg.transaction(async (tx) => {
        if (claims) {
          await tx.query(
            `select set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.role', $2, true),
                    set_config('request.jwt.claim.sub', $3, true)`,
            [JSON.stringify(claims), claims.role ?? "anon", claims.sub ?? ""]
          );
        }
        return (await tx.query<T>(text, params)).rows;
      });
    } finally {
      release();
    }
  }

  async #userById(id: string): Promise<UserRow | undefined> {
    const [row] = await this.#query<UserRow>(
      "select * from auth.users where id = $1",
      [id]
    );
    return row;
  }

  async #insertUser(input: UserInput, confirmed: boolean): Promise<UserRow> {
    const [row] = await this.#query<UserRow>(
      `insert into auth.users
         (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data, raw_app_meta_data)
       values (coalesce($1::uuid, gen_random_uuid()), lower($2),
               crypt($3, gen_salt('bf', 4)), case when $4 then now() end, $5::jsonb, $6::jsonb)
       on conflict (email) do nothing
       returning *`,
      [
        input.id ?? null,
        input.email ?? null,
        input.password ?? randomUUID(),
        confirmed,
        JSON.stringify(input.user_metadata ?? input.data ?? {}),
        JSON.stringify(input.app_metadata ?? {}),
      ]
    );
    if (!row) {
      throw emailTaken();
    }
    return row;
  }

  async #updateUser(
    id: string,
    input: UserInput
  ): Promise<UserRow | undefined> {
    const [row] = await this.#query<UserRow>(
      `update auth.users set
         email = coalesce(lower($2), email),
         encrypted_password = case when $3::text is null then encrypted_password
                                   else crypt($3, gen_salt('bf', 4)) end,
         raw_user_meta_data = raw_user_meta_data || $4::jsonb,
         raw_app_meta_data = raw_app_meta_data || $5::jsonb,
         updated_at = now()
       where id = $1 returning *`,
      [
        id,
        input.email ?? null,
        input.password ?? null,
        JSON.stringify(input.user_metadata ?? input.data ?? {}),
        JSON.stringify(input.app_metadata ?? {}),
      ]
    ).catch((error: unknown) => {
      const isDuplicate =
        error instanceof Error && "code" in error && error.code === "23505";
      throw isDuplicate ? emailTaken() : error;
    });
    return row;
  }

  async #token(grantType: string | null, body: unknown): Promise<unknown> {
    const input = tokenInput.parse(body);
    if (grantType === "refresh_token") {
      const claims = verifyToken(input.refresh_token);
      const row =
        claims?.typ === "refresh"
          ? await this.#userById(claims.sub)
          : undefined;
      if (row) return toSession(row);
      throw new ApiError(
        400,
        "refresh_token_not_found",
        "Invalid Refresh Token: Refresh Token Not Found"
      );
    }
    if (grantType === "password") {
      const [row] = await this.#query<UserRow>(
        `update auth.users set last_sign_in_at = now()
         where email = lower($1) and encrypted_password = crypt($2, encrypted_password)
         returning *`,
        [input.email ?? null, input.password ?? null]
      );
      if (row) return toSession(row);
      throw new ApiError(
        400,
        "invalid_credentials",
        "Invalid login credentials"
      );
    }
    return undefined;
  }

  async #adminUsers(
    method: string,
    id: string | undefined,
    url: URL,
    readInput: () => Promise<UserInput>
  ): Promise<unknown> {
    if (!id) {
      if (method === "POST") {
        const input = await readInput();
        const confirmed = input.email_confirm === true;
        return toUser(await this.#insertUser(input, confirmed));
      }
      if (method !== "GET") return undefined;
      const perPage = Number(url.searchParams.get("per_page")) || 50;
      const page = Number(url.searchParams.get("page")) || 1;
      const rows = await this.#query<UserRow>(
        "select * from auth.users order by created_at desc, id limit $1 offset $2",
        [perPage, (page - 1) * perPage]
      );
      return { users: rows.map(toUser), aud: "authenticated" };
    }
    if (method === "DELETE") {
      await this.#query("delete from auth.users where id = $1", [id]);
      return {};
    }
    if (method !== "GET" && method !== "PUT") return undefined;
    const row =
      method === "GET"
        ? await this.#userById(id)
        : await this.#updateUser(id, await readInput());
    if (!row) throw new ApiError(404, "user_not_found", "User not found");
    return toUser(row);
  }

  /** Returns the JSON to send, null for an empty 204, undefined if unsupported. */
  async handle(req: IncomingMessage, url: URL): Promise<unknown> {
    const method = req.method ?? "GET";
    const path = url.pathname;
    const bearer = req.headers.authorization?.replace(/^Bearer /, "");
    const isService = req.headers["apikey"] === SERVICE_KEY;
    const readInput = async (): Promise<UserInput> =>
      userInput.parse(await readBody(req));

    if (path === "/auth/v1/health") return { name: "dev-lite" };
    if (path === "/auth/v1/token") {
      return this.#token(
        url.searchParams.get("grant_type"),
        await readBody(req)
      );
    }
    if (path === "/auth/v1/logout") return null;
    if (path === "/auth/v1/user/identities/authorize") {
      return {
        url: `http://${req.headers.host ?? ""}/auth/v1/authorize${url.search}`,
      };
    }
    if (path === "/auth/v1/user") {
      const claims = verifyToken(bearer);
      if (claims?.role !== "authenticated") {
        throw new ApiError(403, "bad_jwt", "invalid JWT");
      }
      const input = method === "PUT" ? await readInput() : null;
      const row = input
        ? await this.#updateUser(claims.sub, {
            email: input.email,
            password: input.password,
            data: input.data,
          })
        : await this.#userById(claims.sub);
      if (row) return toUser(row);
      throw new ApiError(
        403,
        "user_not_found",
        "User from sub claim in JWT does not exist"
      );
    }

    const admin = /^\/auth\/v1\/admin\/users(?:\/([0-9a-f-]{36}))?$/.exec(path);
    const rpc = /^\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(path);
    const isDiscordRead =
      method === "GET" && path === "/rest/v1/discord_integration_config";
    if ((admin || isDiscordRead) && !isService) {
      throw new ApiError(401, "no_authorization", "Service key required");
    }
    if (admin) return this.#adminUsers(method, admin[1], url, readInput);
    if (isDiscordRead) {
      // The only `.from()` read in the app: isDiscordIntegrationConfigured().
      return this.#query(
        "select guild_id, bot_token_vault_id from public.discord_integration_config where id = 'singleton'"
      );
    }
    if (rpc) {
      const args = metadata.parse(await readBody(req));
      const names = Object.keys(args);
      if (!names.every((name) => /^[a-z0-9_]+$/.test(name))) {
        throw new ApiError(400, "bad_argument", "Bad argument name");
      }
      const list = names.map((name, i) => `${name} => $${String(i + 1)}`);
      return this.#query(
        `select * from public.${rpc[1] ?? ""}(${list.join(", ")})`,
        Object.values(args),
        isService
          ? { role: "service_role" }
          : (verifyToken(bearer) ?? { role: "anon" })
      );
    }
    return undefined;
  }
}

function send(resp: ServerResponse, status: number, data: unknown): void {
  resp.writeHead(status, {
    "content-type": "application/json",
    "x-supabase-api-version": "2024-01-01",
  });
  resp.end(status === 204 ? undefined : JSON.stringify(data));
}

function sendError(resp: ServerResponse, error: ApiError): void {
  const { status, code, message } = error;
  send(resp, status, { code, message, msg: message, error_code: code });
}

export function createSupabaseApi(
  pg: PGlite,
  lock: DatabaseLock,
  onStop: () => void
): Server {
  const supabase = new LiteSupabase(pg, lock);

  const respond = async (
    req: IncomingMessage,
    resp: ServerResponse
  ): Promise<void> => {
    let label = `${req.method ?? ""} ${req.url ?? ""}`;
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      label = `${req.method ?? ""} ${url.pathname}`;
      if (
        label === "POST /dev-lite/stop" &&
        req.headers["apikey"] === SERVICE_KEY
      ) {
        send(resp, 200, {});
        onStop();
        return;
      }
      const returnTo = url.searchParams.get("redirect_to");
      if (label === "GET /auth/v1/authorize" && returnTo) {
        // The browser is on this URL, so send it back to the app the way
        // Supabase does when a provider refuses.
        console.warn(`[dev:lite] not supported here: ${label}`);
        const back = new URL(returnTo);
        back.searchParams.set("error", "not_supported_in_dev_lite");
        resp.writeHead(302, { location: back.href }).end();
        return;
      }
      const data = await supabase.handle(req, url);
      if (data === undefined) {
        console.warn(`[dev:lite] not supported here: ${label}`);
        // Not a 5xx: supabase-js would treat that as a network fault.
        throw new ApiError(
          400,
          "not_supported_in_dev_lite",
          `dev:lite does not support ${label}. Use the full Supabase stack (pnpm run dev).`
        );
      }
      send(resp, data === null ? 204 : 200, data);
    } catch (error) {
      if (error instanceof ApiError) {
        sendError(resp, error);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[dev:lite] ${label} failed: ${message}`);
      sendError(resp, new ApiError(500, "unexpected_failure", message));
    }
  };

  return createServer((req, resp) => {
    void respond(req, resp);
  });
}
