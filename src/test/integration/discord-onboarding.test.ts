import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { notificationPreferences, userProfiles } from "~/server/db/schema";
import { createTestUser } from "~/test/helpers/factories";
import { getTestDb, setupTestDb } from "~/test/setup/pglite";

vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  return { db: await getTestDb() };
});

const { DISCORD_NOTICE_VERSION, syncDiscordIdentityAndClaimOnboarding } =
  await import("~/lib/discord/onboarding");

describe("Discord first-link onboarding", () => {
  setupTestDb();

  it("applies first-link defaults exactly once and preserves relink choices", async () => {
    const db = await getTestDb();
    const [user] = await db
      .insert(userProfiles)
      .values(createTestUser({ discordUserId: null }))
      .returning();
    await db.insert(notificationPreferences).values({
      userId: user.id,
      discordEnabled: false,
      discordNotifyOnAssigned: false,
      discordNotifyOnStatusChange: false,
      discordNotifyOnNewComment: false,
      discordNotifyOnMentioned: false,
      discordNotifyOnNewIssue: false,
      discordWatchNewIssuesGlobal: true,
      suppressOwnActions: false,
    });

    await expect(
      syncDiscordIdentityAndClaimOnboarding(user.id, "discord-first")
    ).resolves.toBe(true);
    const first = await db.query.notificationPreferences.findFirst({
      where: eq(notificationPreferences.userId, user.id),
    });
    expect(first).toMatchObject({
      discordEnabled: true,
      discordNotifyOnAssigned: true,
      discordNotifyOnStatusChange: true,
      discordNotifyOnNewComment: true,
      discordNotifyOnMentioned: true,
      discordNotifyOnNewIssue: true,
      discordWatchNewIssuesGlobal: false,
      suppressOwnActions: true,
      discordNoticeVersion: DISCORD_NOTICE_VERSION,
    });
    expect(first?.discordOnboardedAt).toBeInstanceOf(Date);

    await db
      .update(notificationPreferences)
      .set({ discordNotifyOnNewComment: false })
      .where(eq(notificationPreferences.userId, user.id));
    await expect(
      syncDiscordIdentityAndClaimOnboarding(user.id, "discord-relinked")
    ).resolves.toBe(false);
    const relinked = await db.query.notificationPreferences.findFirst({
      where: eq(notificationPreferences.userId, user.id),
    });
    expect(relinked?.discordNotifyOnNewComment).toBe(false);
    const profile = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.id, user.id),
    });
    expect(profile?.discordUserId).toBe("discord-relinked");
  });
});
