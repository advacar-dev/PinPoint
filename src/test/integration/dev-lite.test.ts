/**
 * The backend behind `pnpm run dev:lite`, driven by the clients the app uses:
 * postgres.js with the production pooler options, supabase-js, and nodemailer.
 * Starting it runs every migration, and `seed()` runs every real seed script,
 * so a migration or seed that PGlite cannot run fails here.
 */
import { get } from "node:http";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RUNTIME_POOLER_OPTIONS } from "~/server/db/pooler-options";
import users from "~/test/data/users.json";
import {
  startLiteBackend,
  type LiteBackend,
} from "../../../scripts/dev-lite/backend";
import type { ReceivedMail } from "../../../scripts/dev-lite/mail-sink";
import { signInToLite } from "../../../scripts/workflow/screenshot-server.mjs";

const mail: ReceivedMail[] = [];
let backend: LiteBackend;
let sql: postgres.Sql;

const env = (name: string): string => {
  const value = backend.env[name];
  if (value === undefined) throw new Error(`${name} is not set`);
  return value;
};
const supabase = (key: string) =>
  createClient(backend.apiUrl, env(key), { auth: { persistSession: false } });
const anon = () => supabase("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
const admin = () => supabase("SUPABASE_SERVICE_ROLE_KEY");

beforeAll(async () => {
  backend = await startLiteBackend({ onMail: (m) => mail.push(m) });
  await backend.seed();
  sql = postgres(env("POSTGRES_URL"), RUNTIME_POOLER_OPTIONS);
}, 180_000);

afterAll(async () => {
  await sql.end();
  await backend.close();
});

describe("database bridge", () => {
  it("serves many connections at once", async () => {
    // Array parameters make postgres.js look up types on a second connection
    // between Describe and Bind, which deadlocks a bridge that holds on.
    const rows = await Promise.all(
      Array.from(
        { length: 40 },
        (_, i) =>
          sql`select ${i}::int as i, count(*)::int as n from machines where initials = any(${["AFM", "TZ"]})`
      )
    );
    expect(rows.map(([row]) => row?.i)).toEqual(
      Array.from({ length: 40 }, (_, i) => i)
    );
  });

  it("accepts a fresh client's first citext value inside a transaction", async () => {
    // By default postgres.js looks up a type it does not know on a second
    // connection, which waits for this transaction while this one waits for it.
    const fresh = postgres(env("POSTGRES_URL"), RUNTIME_POOLER_OPTIONS);
    try {
      const rows = await fresh.begin(
        (tx) =>
          tx`insert into invited_users (first_name, last_name, email)
            values ('First', 'Report', ${"first.report@test.com"})
            returning email`
      );
      expect(rows[0]?.email).toBe("first.report@test.com");
    } finally {
      await fresh.end({ timeout: 0 });
    }
  });

  it("keeps an open transaction isolated from other connections", async () => {
    const other = postgres(env("POSTGRES_URL"), RUNTIME_POOLER_OPTIONS);
    try {
      let outside: Promise<postgres.RowList<postgres.Row[]>> | undefined;
      await sql.begin(async (tx) => {
        await tx`update machines set name = 'inside' where initials = 'AFM'`;
        outside = other`select name from machines where initials = 'AFM'`.then(
          (r) => r
        );
        await tx`select pg_sleep(0.1)`;
        await tx`update machines set name = 'committed' where initials = 'AFM'`;
      });
      expect((await outside)?.[0]?.name).toBe("committed");
    } finally {
      await other.end();
    }
  });

  it("recovers after a failed statement, in and out of a transaction", async () => {
    await expect(
      sql`select * from no_such_table where id = ${1}`
    ).rejects.toMatchObject({ code: "42P01" });
    await expect(sql`select 1 / ${0}::int`).rejects.toMatchObject({
      code: "22012",
    });
    await expect(
      sql.begin(async (tx) => {
        await tx`update machines set name = 'lost' where initials = 'TZ'`;
        await tx`select * from no_such_table where id = ${1}`;
      })
    ).rejects.toMatchObject({ code: "42P01" });
    const [row] = await sql`select name from machines where initials = 'TZ'`;
    expect(row?.name).not.toBe("lost");
  });

  it("rolls back when a client disconnects mid-transaction", async () => {
    const doomed = postgres(env("POSTGRES_URL"), {
      ...RUNTIME_POOLER_OPTIONS,
      max: 1,
    });
    const abandoned = doomed
      .begin(async (tx) => {
        await tx`update machines set name = 'abandoned' where initials = 'TZ'`;
        await doomed.end({ timeout: 0 });
        await tx`select 1`;
      })
      .catch(() => "disconnected");
    expect(await abandoned).toBe("disconnected");
    const [row] = await sql`select name from machines where initials = 'TZ'`;
    expect(row?.name).not.toBe("abandoned");
  });

  it("refuses COPY FROM STDIN and keeps serving", async () => {
    // PGlite exits when COPY waits for data, which used to hang the process.
    await expect(
      sql.unsafe("copy machines (name) from stdin")
    ).rejects.toMatchObject({ code: "0A000" });
    await expect(sql`copy machines (name) from stdin`).rejects.toMatchObject({
      code: "0A000",
    });
    expect((await sql`select 1 as one`)[0]?.one).toBe(1);
  });

  it("drops a client's settings when it disconnects", async () => {
    // pg_dump empties search_path, which the app's queries depend on.
    const dump = postgres(env("POSTGRES_URL"), {
      ...RUNTIME_POOLER_OPTIONS,
      max: 1,
    });
    await dump`select set_config('search_path', '', false)`;
    await dump.end();
    await expect
      .poll(() =>
        sql`select 1 from machines limit 1`.then(
          (r) => r.length,
          () => 0
        )
      )
      .toBe(1);
  });
});

describe("auth", () => {
  it("signs a seeded user in, refreshes, and rejects a wrong password", async () => {
    const client = anon();
    const { email, password } = users.member;
    const wrong = await client.auth.signInWithPassword({
      email,
      password: "nope",
    });
    expect(wrong.error?.code).toBe("invalid_credentials");

    const { data } = await client.auth.signInWithPassword({ email, password });
    expect(data.user?.email).toBe(email);
    const refreshed = await client.auth.refreshSession();
    expect(refreshed.data.user?.id).toBe(data.user?.id);
    const current = await client.auth.getUser();
    expect(current.data.user?.id).toBe(data.user?.id);
  });

  it.each(["admin", "member", "technician"] as const)(
    "gives pr-screenshots a session as the sample %s",
    async (role) => {
      const { cookies } = await signInToLite({
        apiUrl: backend.apiUrl,
        baseUrl: "http://localhost:4000",
        role,
      });
      // Read back the way the app does, through its cookie format.
      const app = createServerClient(
        backend.apiUrl,
        env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
        { cookies: { getAll: () => cookies, setAll: () => undefined } }
      );
      const { data } = await app.auth.getUser();
      expect(data.user?.email).toBe(users[role].email);
      // A lost session must show as signed out, not as the autologin admin.
      expect(cookies).toContainEqual(
        expect.objectContaining({
          name: "skip_autologin",
          value: "true",
          domain: "localhost",
        })
      );
    }
  );

  it("sends Discord sign-in and linking back to the app as refused", async () => {
    const client = anon();
    await client.auth.signInWithPassword(users.member);
    const options = {
      redirectTo: "http://localhost:4000/auth/callback?next=/m",
      skipBrowserRedirect: true,
    };
    const started = await Promise.all([
      client.auth.signInWithOAuth({ provider: "discord", options }),
      client.auth.linkIdentity({ provider: "discord", options }),
    ]);
    for (const { data } of started) {
      const resp = await fetch(data.url ?? "", { redirect: "manual" });
      expect(resp.headers.get("location")).toBe(
        "http://localhost:4000/auth/callback?next=%2Fm&error=not_supported_in_dev_lite"
      );
    }
  });

  it("creates a user with a profile, once per email", async () => {
    const credentials = {
      email: "New.Person@test.com",
      password: "TestPassword123",
      email_confirm: true,
      user_metadata: { first_name: "New", last_name: "Person" },
    };
    const { data } = await admin().auth.admin.createUser(credentials);
    const [profile] =
      await sql`select first_name, role from user_profiles where id = ${data.user?.id ?? ""}`;
    expect(profile).toMatchObject({ first_name: "New", role: "guest" });

    const again = await admin().auth.admin.createUser(credentials);
    expect(again.error?.code).toBe("email_exists");
  });

  it("changes a password", async () => {
    const client = anon();
    const { email, password } = users.guest;
    await client.auth.signInWithPassword({ email, password });
    const { error } = await client.auth.updateUser({ password: "Changed123" });
    expect(error).toBeNull();
    const old = await anon().auth.signInWithPassword({ email, password });
    expect(old.error?.code).toBe("invalid_credentials");
  });

  it("keeps the admin API and secrets behind the service key", async () => {
    const denied = await anon().auth.admin.listUsers();
    expect(denied.error?.code).toBe("no_authorization");
    expect((await anon().rpc("get_discord_config")).error).not.toBeNull();

    const listed = await admin().auth.admin.listUsers({ page: 1, perPage: 2 });
    expect(listed.data.users).toHaveLength(2);
    expect((await admin().rpc("get_discord_config")).error).toBeNull();
    const config = await admin()
      .from("discord_integration_config")
      .select("guild_id, bot_token_vault_id")
      .eq("id", "singleton")
      .maybeSingle();
    expect(config.error).toBeNull();
  });

  it("creates and deletes a user through the admin API", async () => {
    const { data } = await admin().auth.admin.createUser({
      email: "short-lived@test.com",
      password: "TestPassword123",
      email_confirm: true,
    });
    const id = data.user?.id ?? "";
    expect((await admin().auth.admin.deleteUser(id)).error).toBeNull();
    const rows = await sql`select 1 from user_profiles where id = ${id}`;
    expect(rows).toHaveLength(0);
  });

  it("rejects changing an email to one already taken", async () => {
    const client = anon();
    const { email, password } = users.member;
    await client.auth.signInWithPassword({ email, password });
    const { error } = await client.auth.updateUser({
      email: users.admin.email,
    });
    expect(error?.code).toBe("email_exists");
  });

  it("answers a malformed request instead of crashing", async () => {
    const { port } = new URL(backend.apiUrl);
    const status = await new Promise((resolve, reject) => {
      get({ host: "127.0.0.1", port, path: "//" }, (resp) => {
        resp.resume();
        resolve(resp.statusCode);
      }).once("error", reject);
    });
    expect(status).toBe(500);
  });

  it("says so when an endpoint is not supported", async () => {
    const { error } = await anon().auth.resetPasswordForEmail("a@test.com");
    expect(error?.code).toBe("not_supported_in_dev_lite");
  });
});

it("receives mail with its subject and body intact", async () => {
  const html = `<p>Flipper é stuck</p>\n.\n..dots\n<a href="https://example.com/?a=1&b=2">${"long ".repeat(40)}</a>`;
  await nodemailer
    .createTransport({
      host: env("MAILPIT_HOST"),
      port: Number(env("MAILPIT_SMTP_PORT")),
    })
    .sendMail({
      from: "a@test.com",
      to: "b@test.com",
      subject: "Müde Flipper – Attack from Mars",
      html,
    });
  const received = mail.at(-1);
  expect(received).toMatchObject({
    to: "b@test.com",
    subject: "Müde Flipper – Attack from Mars",
  });
  expect(received?.body.replaceAll("\r\n", "\n").trimEnd()).toBe(html);
});
