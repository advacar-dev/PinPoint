import { test, expect } from "../support/fixtures.js";
import { STORAGE_STATE } from "../support/auth-state.js";
import { createTestUser, deleteTestUser } from "../support/supabase-admin.js";
import { openListSearch } from "../support/actions.js";

/*
 * The admin Users page journey (users-list §4.3, §5.1): find a person by
 * name, promote them to Admin through their ⋯ menu and its confirmation,
 * and see the change land. Menu contents, the self-demotion lock, and the
 * invite actions are covered by UserRowActions' unit tests; the role action
 * itself by the user-management integration tests.
 */
test.describe("Admin User Management", () => {
  test.use({ storageState: STORAGE_STATE.admin });

  let targetName: string;
  const createdUserIds: string[] = [];

  test.beforeAll(async () => {
    const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const lastName = `Target${Math.random().toString(36).slice(2, 8)}`;
    targetName = `Promo ${lastName}`;
    const targetUser = await createTestUser(
      `target_${uniqueSuffix}@example.com`,
      undefined,
      { firstName: "Promo", lastName }
    );
    createdUserIds.push(targetUser.id);
  });

  test.afterAll(async () => {
    for (const userId of createdUserIds) {
      await deleteTestUser(userId);
    }
  });

  test("admin finds a user by name and promotes them to Admin from the ⋯ menu", async ({
    page,
  }) => {
    await page.goto("/admin/users");
    await expect(
      page.getByRole("heading", { name: "Users", exact: true })
    ).toBeVisible();

    // Phones show search as an icon until it is opened.
    await (await openListSearch(page, "Search users")).fill(targetName);
    // Desktop shows a table row, phones a list item; the hidden layout is
    // out of the accessibility tree, so only the visible one matches. Main
    // excludes the toast, which is a list item naming the person too.
    const main = page.getByRole("main");
    const targetRow = main
      .getByRole("row")
      .or(main.getByRole("listitem"))
      .filter({ hasText: targetName });
    await expect(targetRow).toHaveCount(1);
    await expect(targetRow).toContainText("Guest");

    await targetRow
      .getByRole("button", { name: `${targetName} actions` })
      .click();
    await page.getByRole("menuitemradio", { name: "Admin" }).click();

    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(`Make ${targetName} an admin?`);
    await dialog.getByRole("button", { name: "Make admin" }).click();

    await expect(page.getByText(`${targetName} is now Admin`)).toBeVisible();
    await expect(targetRow).toContainText("Admin");
    await expect(targetRow).not.toContainText("Guest");
  });
});
