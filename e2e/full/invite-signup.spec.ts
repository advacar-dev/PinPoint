/**
 * E2E Full Test: User Invitation and Signup Flow
 *
 * Verifies the complete lifecycle:
 * 1. Technician invites a user from the machine creation page.
 * 2. User receives invitation email in Mailpit.
 * 3. User follows signup link.
 * 4. User signs up and opens the emailed link.
 * 5. User chooses a password and lands on the dashboard.
 * 6. The invite's machine is theirs, and the password signs them in.
 */

import { test, expect } from "../support/fixtures.js";
import {
  ensureLoggedIn,
  loginAs,
  logout,
  openMachineManageTab,
  selectOwnerBySearch,
} from "../support/actions.js";
import { cleanupTestEntities } from "../support/cleanup.js";
import { TEST_USERS } from "../support/constants.js";
import { getAuthLink, getSignupLink } from "../support/mailpit.js";
import {
  createTestMachine,
  deleteTestMachine,
  getProfileIdByEmail,
} from "../support/supabase-admin.js";

const testEmails = new Set<string>();
let machineId: string | null = null;
let machineInitials = "";
let machineName = "";

test.describe("User Invitation & Signup Flow", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    machineId = null;
    const adminId = await getProfileIdByEmail(TEST_USERS.admin.email);
    const created = await createTestMachine(adminId);
    machineId = created.id;
    machineInitials = created.initials;
    machineName = created.name;

    // Login as technician — technicians can invite users (admin.users.invite)
    await ensureLoggedIn(page, testInfo, {
      email: TEST_USERS.technician.email,
      password: TEST_USERS.technician.password,
    });
  });

  test.afterEach(async () => {
    // Delete the isolated machine first so its owner FK never blocks user deletion.
    if (machineId !== null) {
      await deleteTestMachine(machineId).catch(() => undefined);
      machineId = null;
    }

    if (testEmails.size > 0) {
      await cleanupTestEntities({
        userEmails: Array.from(testEmails),
      });
      testEmails.clear();
    }
  });

  test("should complete invite-signup and transfer machine ownership", async ({
    page,
  }, testInfo) => {
    test.slow(); // Triple the timeout - complex multi-step flow
    const testId = Math.random().toString(36).substring(7);
    const userEmail = `owner-invite-${testId}@example.com`;
    testEmails.add(userEmail);

    // 1. Invite user via machine creation page
    await page.goto("/m/new");
    await page.getByRole("button", { name: /Invite New/i }).click();
    await page.getByLabel(/First Name/i).fill("Owner");
    // Unique last name: chromium, Mobile Chrome and firefox run this test
    // against one database, and the owner search below must match one user.
    const lastName = `Transfer${testId}`;
    await page.getByLabel(/Last Name/i).fill(lastName);
    await page.getByRole("textbox", { name: "Email" }).fill(userEmail);

    const inviteCheckbox = page.getByRole("checkbox", {
      name: /Send invitation email/i,
    });
    await inviteCheckbox.check();

    await page
      .getByRole("button", { name: /Invite User/i, includeHidden: false })
      .click();
    await expect(page.getByRole("dialog")).not.toBeVisible();

    // 2. Assign the invited user as owner of our isolated test machine
    await page.goto(`/m/${machineInitials}`);
    await expect(
      page.getByRole("heading", { name: machineName })
    ).toBeVisible();

    // Open the machine edit page (admin has edit permission)
    await openMachineManageTab(page);
    await expect(page).toHaveURL(/\/edit$/);

    // Ownership lives in the Danger zone behind a disclosure (PP-o355.19).
    // The click can land before React attaches the handler after the tab
    // navigation, so re-issue it until the owner dropdown mounts (PP-2b3r).
    const ownerSelect = page.getByTestId("owner-select");
    await expect(async () => {
      if (!(await ownerSelect.isVisible())) {
        await page.getByTestId("open-owner-transfer").click();
      }
      await expect(ownerSelect).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 30_000 });

    // Open the owner dropdown and pick the invited user by search, which also
    // reaches invited users without the "Show guests and invited users" toggle.
    await ownerSelect.click();
    await selectOwnerBySearch(page, `Owner ${lastName}`);

    await page.getByRole("button", { name: /^Transfer ownership$/ }).click();
    await expect(page.getByTestId("open-owner-transfer")).toBeVisible({
      timeout: 10000,
    });

    // 3. Logout and complete signup
    await logout(page, testInfo);

    const signupLink = await getSignupLink(userEmail);
    expect(signupLink).toContain("/signup");
    expect(signupLink).toContain(encodeURIComponent(userEmail));
    await page.goto(signupLink);

    // The link fills in the address it was sent to, and nothing else.
    await expect(page.getByLabel(/Email/i)).toHaveValue(userEmail);
    await expect(page.getByLabel(/First Name/i)).toHaveValue("");

    await page.getByLabel(/First Name/i).fill("Owner");
    await page.getByLabel(/Last Name/i).fill(lastName);
    await page.getByLabel(/terms of service/i).check();
    await page.getByRole("button", { name: /Create Account/i }).click();
    await expect(
      page.getByRole("heading", { name: "Check your email" })
    ).toBeVisible();

    await page.goto(await getAuthLink(userEmail));
    await expect(page).toHaveURL(/\/choose-password/, { timeout: 15000 });
    await expect(page.getByLabel(/First Name/i)).toHaveValue("Owner");
    await expect(page.getByLabel(/Last Name/i)).toHaveValue(lastName);
    const password = "TestPassword123!";
    await page.getByLabel(/^Password\s*\*?$/).fill(password);
    await page.getByLabel(/Confirm Password/i).fill(password);
    await page.getByRole("button", { name: "Finish" }).click();

    await expect(page).toHaveURL("/dashboard", { timeout: 15000 });
    await expect(
      page.getByRole("heading", { name: /Quick Stats/i })
    ).toBeVisible();

    // Verify user profile in menu (unified AppHeader — same testid on all viewports)
    const userMenu = page.getByTestId("user-menu-button");
    await expect(userMenu).toBeVisible();
    await userMenu.click();
    await expect(page.getByText(`Owner ${lastName}`)).toBeVisible();

    // 4. Verify machine ownership transferred
    await page.goto(`/m/${machineInitials}`);
    await expect(
      page.getByRole("heading", { name: machineName })
    ).toBeVisible();

    // The owner display should show the real user name without "(Invited)" suffix
    // Note: User is a member now, so they see the read-only owner display
    const ownerDisplay = page.getByTestId("machine-owner-card");
    await expect(ownerDisplay).toContainText("Owner Transfer");
    // After signup, the user is no longer "invited" - they're a real user.
    // Match case-insensitively: the redesigned owner card renders the marker
    // lowercase ("(invited)"), so a case-sensitive "(Invited)" check would pass
    // vacuously even if the marker leaked through.
    await expect(ownerDisplay).not.toContainText(/\(invited\)/i);

    // 5. The chosen password signs them in
    await logout(page, testInfo);
    await loginAs(page, testInfo, { email: userEmail, password });
  });
});
