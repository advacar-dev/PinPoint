/**
 * E2E: Member edits their profile (pronouns + bio) and sees changes reflected.
 *
 * Uses the ?edit=1 query param to open the inline editor. updateProfileAction
 * revalidates and then redirects back to /u/<id> on success, so the assertions
 * wait for that redirect rather than issuing their own page.goto — a manual
 * goto races the in-flight Server Action and can abort it, which is what made
 * this spec flaky under parallel load (PP-stut).
 *
 * NOTE: Hover-card reveal is intentionally NOT asserted — hover is flaky in E2E.
 */

import { test, expect } from "../support/fixtures.js";
import { loginAs } from "../support/actions.js";
import {
  createTestUser,
  deleteTestUser,
  updateUserRole,
} from "../support/supabase-admin.js";

test.describe("Profile edit", () => {
  test("member edits pronouns and bio", async ({ page }, testInfo) => {
    // Dedicated throwaway member user so concurrent browser projects never
    // race on the shared seeded member profile row. Uses `@example.com` so
    // global-setup's sweeper reclaims it if a worker dies mid-test.
    const testId = Math.random().toString(36).slice(2, 8);
    const email = `profile-edit-${testId}@example.com`;
    const password = "TestPassword123";
    const user = await createTestUser(email, password, {
      firstName: "Profile",
      lastName: `Tester${testId}`,
    });

    try {
      await updateUserRole(user.id, "member");
      await loginAs(page, testInfo, { email, password });

      // Navigate to settings to resolve the member's /u/<id> URL dynamically
      await page.goto("/settings");
      const profileLink = page.getByRole("link", {
        name: /view your public profile/i,
      });
      const profileHref = await profileLink.getAttribute("href");
      if (!profileHref)
        throw new Error("Profile link href not found on settings");

      // Open the inline editor via ?edit=1
      await page.goto(`${profileHref}?edit=1`);
      await expect(page).toHaveURL(/\/u\/.*\?edit=1/);

      // Fill pronouns and bio
      const pronouns = `they/them ${testId}`;
      await page.getByLabel(/^Pronouns$/i).fill(pronouns);
      await page.getByLabel(/^Bio$/i).fill("Loves drop targets");

      // Submit. On success the action redirects back to the read view, which
      // drops ?edit — waiting for that navigation is what proves the write
      // landed before we read it back.
      await page.getByRole("button", { name: /^Save$/i }).click();
      await expect(page).toHaveURL(new RegExp(`${profileHref}$`));

      // Scope the pronouns read-back to the profile hero (immune to hover card).
      await expect(
        page.getByTestId("profile-hero").getByText(pronouns, { exact: true })
      ).toBeVisible();
      await expect(page.getByText("Loves drop targets")).toBeVisible();
    } finally {
      await deleteTestUser(user.id).catch(() => undefined);
    }
  });
});
