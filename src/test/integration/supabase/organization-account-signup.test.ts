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

import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
const email = `org-${stamp}@example.com`;
const otherEmail = `org-other-${stamp}@example.com`;
const thirdEmail = `org-third-${stamp}@example.com`;

let invitedId: string | undefined;
let newUserId: string | undefined;

beforeAll(() => {
  expectLocalSupabaseUrl(supabaseUrl);
});

afterAll(async () => {
  await sql`DELETE FROM invited_users WHERE email IN (${email}, ${otherEmail}, ${thirdEmail})`;
  if (newUserId) await admin.auth.admin.deleteUser(newUserId);
  await sql.end();
});

describe("Organization account (PP-t64an)", () => {
  it("allows only one invited Organization account", async () => {
    const [invited] = await sql<{ id: string }[]>`
      INSERT INTO invited_users (email, first_name, last_name, role, is_organization_account)
      VALUES (${email}, 'APC', '', 'member', true)
      RETURNING id
    `;
    invitedId = invited?.id;
    expect(invitedId).toBeDefined();

    await expect(sql`
      INSERT INTO invited_users (email, first_name, last_name, role, is_organization_account)
      VALUES (${otherEmail}, 'Other', 'Org', 'member', true)
    `).rejects.toThrow(/idx_invited_users_one_organization_account/);
  });

  it("keeps the mark when the invited account signs up", async () => {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { first_name: "APC", last_name: "" },
    });
    expect(error).toBeNull();
    newUserId = data.user?.id;
    expect(newUserId).toBeDefined();

    const rows = await sql<{ isOrganizationAccount: boolean }[]>`
      SELECT is_organization_account AS "isOrganizationAccount"
      FROM user_profiles WHERE id = ${newUserId ?? ""}
    `;
    expect(rows).toEqual([{ isOrganizationAccount: true }]);

    const leftover =
      await sql`SELECT 1 FROM invited_users WHERE id = ${invitedId ?? ""}`;
    expect(leftover).toHaveLength(0);
  });

  it("leaves an ordinary signup unmarked", async () => {
    const { data, error } = await admin.auth.admin.createUser({
      email: otherEmail,
      email_confirm: true,
      user_metadata: { first_name: "Plain", last_name: "Member" },
    });
    expect(error).toBeNull();
    const id = data.user?.id;
    expect(id).toBeDefined();
    try {
      const rows = await sql<{ isOrganizationAccount: boolean }[]>`
        SELECT is_organization_account AS "isOrganizationAccount"
        FROM user_profiles WHERE id = ${id ?? ""}
      `;
      expect(rows).toEqual([{ isOrganizationAccount: false }]);
    } finally {
      if (id) await admin.auth.admin.deleteUser(id);
    }
  });

  it("allows only one Organization account across both tables", async () => {
    // The signed-up account from the test above holds the mark.
    await expect(sql`
      INSERT INTO invited_users (email, first_name, last_name, role, is_organization_account)
      VALUES (${thirdEmail}, 'Third', 'Org', 'member', true)
    `).rejects.toThrow(/already the Organization account/);

    // Move the mark to an invite; now no other profile may take it.
    await sql`UPDATE user_profiles SET is_organization_account = false WHERE id = ${newUserId ?? ""}`;
    await sql`
      INSERT INTO invited_users (email, first_name, last_name, role, is_organization_account)
      VALUES (${thirdEmail}, 'Third', 'Org', 'member', true)
    `;
    await expect(sql`
      UPDATE user_profiles SET is_organization_account = true WHERE id = ${newUserId ?? ""}
    `).rejects.toThrow(/already the Organization account/);
  });
});
