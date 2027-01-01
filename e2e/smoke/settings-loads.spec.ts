/**
 * E2E smoke: Settings and Authentication & Accounts load for an authenticated
 * user, and Settings links to their public profile page, without 500s.
 *
 * Full OAuth round-trip behaviour is covered by unit tests (oauth-actions.test.ts,
 * connected-accounts-section.test.tsx); full profile editing is in
 * e2e/full/profile-edit.spec.ts.
 */

import { test, expect } from "../support/fixtures.js";
import { STORAGE_STATE } from "../support/auth-state.js";
import { assertNoA11yViolations } from "../support/actions.js";

test.describe("Settings page (smoke)", () => {
  test.use({ storageState: STORAGE_STATE.member });

  test("Settings links to Authentication & Accounts and to own profile", async ({
    page,
  }) => {
    await page.goto("/settings");
    await expect(
      page.getByRole("heading", { name: "App Preferences" })
    ).toBeVisible();
    await assertNoA11yViolations(page);

    await page.getByRole("link", { name: /manage how you sign in/i }).click();
    await expect(page).toHaveURL(/\/settings\/accounts$/);
    await expect(
      page.getByRole("heading", { name: "Connected Accounts" })
    ).toBeVisible();
    await assertNoA11yViolations(page);

    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Settings" })
      .click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole("link", { name: /view your public profile/i }).click();

    await expect(page).toHaveURL(/\/u\//);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
