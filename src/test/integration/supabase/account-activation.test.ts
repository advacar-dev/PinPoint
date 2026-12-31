/**
 * Integration test: what an account holds before and after its email address is
 * confirmed (drizzle/0118).
 *
 * - Before: a plain guest. The invite, its machines, and past guest reports
 *   stay where they are.
 * - After: the invite's role and machines and the guest reports have joined the
 *   account, and only sign-in methods that belong to the address carry over.
 *
 * Real Postgres and Auth only: PGlite does not run triggers. `generateLink`
 * returns the emailed link's token, so no test reads mail or depends on whether
 * this stack auto-confirms signups.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";

import { expectLocalSupabaseUrl } from "~/test/helpers/supabase";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const databaseUrl =
  process.env.POSTGRES_URL_NON_POOLING ?? process.env.POSTGRES_URL;
if (!supabaseUrl || !publishableKey || !serviceRoleKey || !databaseUrl) {
  throw new Error("Missing Supabase / Postgres env vars for integration test");
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(supabaseUrl, serviceRoleKey, noSession);
/** A browser of its own: signing in here must not touch the admin client. */
const browser = (): SupabaseClient =>
  createClient(supabaseUrl, publishableKey, noSession);
const sql = postgres(databaseUrl);

const stamp = process.hrtime.bigint().toString();
const EARLY_PASSWORD = "Early-password-1";
let counter = 0;
const createdUserIds: string[] = [];

/** An invited person who owns a machine and once reported an issue as a guest. */
async function invitedPerson(): Promise<{ email: string; initials: string }> {
  counter += 1;
  const email = `activate-${counter}-${stamp}@example.com`;
  const initials = `${counter}A${stamp.slice(-3)}`;
  const [invite] = await sql<{ id: string }[]>`
    INSERT INTO invited_users (email, first_name, last_name, role)
    VALUES (${email}, 'Ivy', 'Invitee', 'member') RETURNING id
  `;
  if (!invite) throw new Error("invite insert failed");
  await sql`
    INSERT INTO machines (name, initials, invited_owner_id)
    VALUES ('Activation Test', ${initials}, ${invite.id})
  `;
  await sql`
    INSERT INTO issues (machine_initials, issue_number, title, reporter_name, reporter_email)
    VALUES (${initials}, 1, 'Guest report', 'Ivy', ${email})
  `;
  return { email, initials };
}

async function createUnconfirmed(email: string): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: EARLY_PASSWORD,
  });
  expect(error).toBeNull();
  const id = data.user?.id;
  if (id === undefined) throw new Error(`could not create ${email}`);
  createdUserIds.push(id);
  return id;
}

/** Opens the link Auth would email for this step. */
async function openEmailedLink(
  email: string,
  type: "signup" | "recovery"
): Promise<SupabaseClient> {
  const { data, error } = await admin.auth.admin.generateLink(
    type === "signup"
      ? { type, email, password: "Second-password-2" }
      : { type, email }
  );
  expect(error).toBeNull();
  const client = browser();
  const { error: verifyError } = await client.auth.verifyOtp({
    type,
    token_hash: data.properties?.hashed_token ?? "",
  });
  expect(verifyError).toBeNull();
  return client;
}

async function canSignIn(email: string, password: string): Promise<boolean> {
  const { error } = await browser().auth.signInWithPassword({
    email,
    password,
  });
  if (error) expect(error.code).toBe("invalid_credentials");
  return error === null;
}

async function holdings(userId: string, email: string): Promise<unknown> {
  const [row] = await sql`
    SELECT p.role,
      (SELECT count(*)::int FROM machines WHERE owner_id = p.id) AS machines,
      (SELECT count(*)::int FROM issues WHERE reported_by = p.id) AS reports,
      (SELECT count(*)::int FROM invited_users WHERE email = ${email}) AS invites
    FROM user_profiles p WHERE p.id = ${userId}
  `;
  return row;
}

const PLAIN_GUEST = { role: "guest", machines: 0, reports: 0, invites: 1 };
const ACTIVE_MEMBER = { role: "member", machines: 1, reports: 1, invites: 0 };

async function linkProvider(
  userId: string,
  email: string,
  verified: boolean
): Promise<void> {
  counter += 1;
  const providerId = `${stamp}${counter}`;
  await sql`
    INSERT INTO auth.identities
      (user_id, provider, provider_id, last_sign_in_at, created_at, updated_at, identity_data)
    VALUES (${userId}, 'discord', ${providerId}, now(), now(), now(), ${sql.json(
      {
        sub: providerId,
        email,
        email_verified: verified,
      }
    )})
  `;
}

async function providers(userId: string): Promise<string[]> {
  const rows = await sql<{ provider: string }[]>`
    SELECT provider FROM auth.identities WHERE user_id = ${userId} ORDER BY 1
  `;
  return rows.map((row) => row.provider);
}

beforeAll(() => {
  expectLocalSupabaseUrl(supabaseUrl);
});

afterEach(async () => {
  await sql`DELETE FROM issues WHERE machine_initials IN
    (SELECT initials FROM machines WHERE name = 'Activation Test')`;
  await sql`DELETE FROM machines WHERE name = 'Activation Test'`;
  await sql`DELETE FROM invited_users WHERE email LIKE ${`%-${stamp}@example.com`}`;
  for (const id of createdUserIds.splice(0)) {
    await admin.auth.admin.deleteUser(id);
  }
});

afterAll(async () => {
  await sql.end();
});

describe("account activation", () => {
  it.each(["signup", "recovery"] as const)(
    "joins the invite and guest reports only once a %s link is opened",
    async (type) => {
      const { email } = await invitedPerson();
      const userId = await createUnconfirmed(email);
      expect(await holdings(userId, email)).toEqual(PLAIN_GUEST);

      await openEmailedLink(email, type);

      expect(await holdings(userId, email)).toEqual(ACTIVE_MEMBER);
    }
  );

  it.each(["signup", "recovery"] as const)(
    "takes the password chosen after a %s link, not one set before it",
    async (type) => {
      const { email } = await invitedPerson();
      await createUnconfirmed(email);

      const client = await openEmailedLink(email, type);
      expect(await canSignIn(email, EARLY_PASSWORD)).toBe(false);

      const { error } = await client.auth.updateUser({
        password: "Chosen-password-3",
      });
      expect(error).toBeNull();
      expect(await canSignIn(email, "Chosen-password-3")).toBe(true);
      expect(await canSignIn(email, EARLY_PASSWORD)).toBe(false);
    }
  );

  it("activates an account created already confirmed, keeping its password", async () => {
    const { email } = await invitedPerson();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: "Admin-password-4",
      email_confirm: true,
    });
    expect(error).toBeNull();
    const userId = data.user?.id ?? "";
    createdUserIds.push(userId);

    expect(await holdings(userId, email)).toEqual(ACTIVE_MEMBER);
    expect(await canSignIn(email, "Admin-password-4")).toBe(true);
  });

  it("carries over a provider login only if the provider verified its email", async () => {
    const { email: unverified } = await invitedPerson();
    const unverifiedId = await createUnconfirmed(unverified);
    await linkProvider(unverifiedId, unverified, false);
    await openEmailedLink(unverified, "signup");
    expect(await providers(unverifiedId)).not.toContain("discord");

    const { email: verified } = await invitedPerson();
    const verifiedId = await createUnconfirmed(verified);
    await linkProvider(verifiedId, verified, true);
    await openEmailedLink(verified, "signup");
    expect(await providers(verifiedId)).toContain("discord");
  });

  it("does not activate on a provider email other than the account's", async () => {
    const { email } = await invitedPerson();
    const userId = await createUnconfirmed(email);
    await linkProvider(userId, `other-${stamp}@example.com`, true);

    await expect(
      sql`UPDATE auth.users SET email_confirmed_at = now() WHERE id = ${userId}`
    ).rejects.toThrow(/provider email does not match/);

    expect(await holdings(userId, email)).toEqual(PLAIN_GUEST);
  });
});
