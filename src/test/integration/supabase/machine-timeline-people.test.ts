/**
 * Integration test: the people on machine timeline events, read through the
 * real postgres.js driver (PP-90to2.1).
 *
 * `getMachineTimeline` reads each event's people as one `json_agg` subquery on
 * the event row. PGlite hands that back as parsed JSON, so only the real driver
 * shows what the production client does with it; this runs against real
 * Postgres (requires `pnpm supabase:start`).
 */

import { afterAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { invitedUsers, machines } from "~/server/db/schema";
import {
  createMachineTimelineEvent,
  getMachineTimeline,
} from "~/lib/timeline/machine-events";

const { client, db } = await vi.hoisted(async () => {
  const databaseUrl =
    process.env.POSTGRES_URL_NON_POOLING ?? process.env.POSTGRES_URL;
  if (!databaseUrl)
    throw new Error("Missing POSTGRES_URL for the timeline people test.");
  const { default: postgres } = await import("postgres");
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("~/server/db/schema");
  // Supavisor's transaction pooler does not support prepared statements.
  const client = postgres(databaseUrl, { prepare: false });
  return { client, db: drizzle(client, { schema }) };
});
vi.mock("server-only", () => ({}));
vi.mock("~/server/db", () => ({ db }));

const machineId = randomUUID();
const stamp = process.hrtime.bigint().toString();

afterAll(async () => {
  // Events and their people cascade from the machine; the invited row does not.
  await db.delete(machines).where(eq(machines.id, machineId));
  await db.delete(invitedUsers).where(eq(invitedUsers.email, email));
  await client.end();
});

const email = `people-${stamp}@example.com`;

describe("machine timeline people (real driver)", () => {
  it("reads the people on an event as a list, not text", async () => {
    await db.insert(machines).values({
      id: machineId,
      initials: `PP${stamp.slice(-4)}`,
      name: "People fixture",
    });
    const [invited] = await db
      .insert(invitedUsers)
      .values({ firstName: "Ivy", lastName: "Invited", email })
      .returning();
    if (!invited) throw new Error("invite insert failed");

    await createMachineTimelineEvent(
      machineId,
      {
        sourceType: "lifecycle",
        tag: "lifecycle",
        eventData: { kind: "owner_set" },
        people: [{ role: "to_owner", invitedId: invited.id }],
      },
      db
    );

    const rows = await getMachineTimeline(db, { machineId });
    const row = rows.find((r) => r.eventData?.kind === "owner_set");
    expect(row?.people).toEqual({
      to_owner: { displayName: "Ivy Invited", isInvited: true },
    });
  });
});
