/**
 * Integration test: the Organization account's database guarantees (PP-t64an).
 *
 * - An invited Organization account stays the Organization account after
 *   creating an account (users-list §4.6): `handle_new_user` copies
 *   `invited_users.is_organization_account` onto the new `user_profiles` row.
 * - Each account table holds at most one Organization account (users-list §1),
 *   enforced by a partial unique index.
 *
 * Real Postgres only: PGlite does not run triggers, so this lives in the
 * supabase suite (requires `pnpm supabase:start`).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

import { expectLocalSupabaseUrl } from "~/test/helpers/supabase";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const databaseUrl =
  process.env.POSTGRES_URL_NON_POOLING ?? process.env.POSTGRES_URL;
if (!supabaseUrl || !serviceRoleKey || !databaseUrl) {
  throw new Error("Missing Supabase / Postgres env vars for integration test");
}

const admin = createClient(supabaseUrl, serviceRoleKey);
const sql = postgres(databaseUrl);

const stamp = process.hrtime.bigint().toString();
/** A unique address per use, all cleaned up after each test. */
const address = (label: string): string => `org-${label}-${stamp}@example.com`;
const createdUserIds: string[] = [];

const MARK_TAKEN = /already the Organization account/;

async function signUp(email: string, firstName: string): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { first_name: firstName, last_name: "" },
  });
  expect(error).toBeNull();
  const id = data.user?.id;
  if (id === undefined) throw new Error(`signup failed for ${email}`);
  createdUserIds.push(id);
  return id;
}

async function invite(email: string, marked: boolean): Promise<void> {
  await sql`
    INSERT INTO invited_users (email, first_name, last_name, role, is_organization_account)
    VALUES (${email}, 'Org', 'Test', 'member', ${marked})
  `;
}

async function isMarked(userId: string): Promise<boolean | undefined> {
  const [row] = await sql<{ marked: boolean }[]>`
    SELECT is_organization_account AS marked FROM user_profiles WHERE id = ${userId}
  `;
  return row?.marked;
}

beforeAll(() => {
  expectLocalSupabaseUrl(supabaseUrl);
});

afterEach(async () => {
  await sql`DELETE FROM invited_users WHERE email LIKE ${`%-${stamp}@example.com`}`;
  for (const id of createdUserIds.splice(0)) {
    await admin.auth.admin.deleteUser(id);
  }
});

afterAll(async () => {
  await sql.end();
});

describe("Organization account (PP-t64an)", () => {
  it("allows only one invited Organization account", async () => {
    await invite(address("a"), true);
    await expect(invite(address("b"), true)).rejects.toThrow(
      /idx_invited_users_one_organization_account/
    );
  });

  it("keeps the mark when the invited account signs up", async () => {
    const email = address("signup");
    await invite(email, true);

    const userId = await signUp(email, "APC");

    expect(await isMarked(userId)).toBe(true);
    const leftover =
      await sql`SELECT 1 FROM invited_users WHERE email = ${email}`;
    expect(leftover).toHaveLength(0);
  });

  it("leaves an ordinary signup unmarked", async () => {
    const userId = await signUp(address("plain"), "Plain");
    expect(await isMarked(userId)).toBe(false);
  });

  it("allows only one Organization account across both tables", async () => {
    const profileEmail = address("profile");
    const userId = await signUp(profileEmail, "Profile");

    // An invite holds the mark: no profile may take it.
    await invite(address("invite-1"), true);
    await expect(
      sql`UPDATE user_profiles SET is_organization_account = true WHERE id = ${userId}`
    ).rejects.toThrow(MARK_TAKEN);

    // A profile holds the mark: no other invite may take it.
    await sql`UPDATE invited_users SET is_organization_account = false WHERE email = ${address("invite-1")}`;
    await sql`UPDATE user_profiles SET is_organization_account = true WHERE id = ${userId}`;
    await expect(invite(address("invite-2"), true)).rejects.toThrow(MARK_TAKEN);

    // An invite with the marked profile's own email is the same person.
    await invite(profileEmail, true);
  });
});
