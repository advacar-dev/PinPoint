/**
 * Print issues (PP-w87dy, PP-zfr7z.1, docs/feature-specs/issues-list.md §9).
 *
 * What only a browser and a running server prove: the Issues page's Print
 * action opens Print options with the list's own search and filters as
 * editable print filters, and Cancel returns to the list unchanged (9.2,
 * 9.3); removing or editing a print filter reloads the issues from the
 * server, replaces the list's filter rather than narrowing it, and survives
 * a reload through the URL (9.4, 9.5, 9.22); saved print defaults keep the
 * ordering and Include choices but never the filters (9.16, 9.17, 9.32);
 * print media shows only the sheets (9.20); the page fits from a small phone
 * to a laptop, with the phone preview a Back-able step (9.19).
 *
 * The settings, grouping, and sheet rules are unit-tested
 * (src/lib/issues/print/*.test.ts), the panel at the component layer
 * (src/components/issues/print/*.test.ts*), and the loader and save action at
 * the integration layer (src/test/integration/issue-print.test.ts). Only the
 * save test writes, and it writes to an account of its own.
 */

import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures.js";
import {
  assertNoA11yViolations,
  assertNoHorizontalOverflow,
  loginAs,
} from "../support/actions.js";
import { STORAGE_STATE } from "../support/auth-state.js";
import { cleanupTestEntities } from "../support/cleanup.js";
import { clickPrintAction } from "../support/page-actions.js";
import { createTestUser, deleteTestUser } from "../support/supabase-admin.js";
import { getTestEmail } from "../support/test-isolation.js";
import { DEV_SHOW_COOKIE_BANNER_KEY } from "~/lib/cookies/constants.js";

const DESKTOP = { width: 1440, height: 900 };
const COUNT_LINE = /^\d+ issues? · \d+ pages?$/;

/** The visible "N issues · M pages" line (9.18). */
function countLine(page: Page) {
  return page.getByText(COUNT_LINE).filter({ visible: true });
}

/** The issue count in a count line. */
async function issueCount(page: Page): Promise<number> {
  const text = (await countLine(page).textContent()) ?? "";
  return Number.parseInt(text, 10);
}

/** The total the Issues list reports, from its polite result count. */
async function listTotal(page: Page): Promise<number> {
  const status = page
    .getByRole("status")
    .filter({ hasText: /^Showing \d+ to \d+ of \d+/ });
  const text = (await status.textContent()) ?? "";
  const match = /of (\d+)/.exec(text);
  return match?.[1] === undefined ? Number.NaN : Number.parseInt(match[1], 10);
}

/** Opens Print options from the Issues list, as a person does (9.1). */
async function openPrintFromList(page: Page, listUrl: string) {
  await page.goto(listUrl);
  const total = await listTotal(page);
  await clickPrintAction(page, { item: "Issues", folded: "Print issues" });
  await expect(page).toHaveURL(/\/issues\/print\?/);
  await expect(countLine(page)).toBeVisible();
  return total;
}

/** The print filters section's entries (9.3). */
function printFilters(page: Page) {
  return page.getByRole("list", { name: "Print filters" });
}

test.describe("Print issues at desktop width", () => {
  test.use({ viewport: DESKTOP });

  test.describe("as a member", () => {
    test.use({ storageState: STORAGE_STATE.member });

    test("the list's filters open as print filters, and Cancel returns to the list unchanged", async ({
      page,
    }) => {
      const total = await openPrintFromList(page, "/issues?severity=major");

      await expect(page).toHaveURL(/\/issues\/print\?(.*&)?severity=major/);
      // The list's filters are the print filters, each removable (9.3).
      await expect(
        printFilters(page).getByRole("button", { name: "Severity: Major" })
      ).toBeVisible();
      await expect(
        printFilters(page).getByRole("button", {
          name: "Remove Severity filter",
        })
      ).toBeVisible();
      await expect(
        page.getByRole("list", { name: "From the list" })
      ).toHaveCount(0);
      // The print covers the same issues as the list (9.18).
      await expect.poll(() => issueCount(page)).toBe(total);

      await page.getByRole("link", { name: "Cancel" }).click();
      await expect(page).toHaveURL(/\/issues\?(.*&)?severity=major/);
      expect(await listTotal(page)).toBe(total);
    });

    test("removing a print filter widens the print beyond the list, and survives a reload", async ({
      page,
    }) => {
      const total = await openPrintFromList(page, "/issues?severity=major");

      await page
        .getByRole("button", { name: "Remove Severity filter" })
        .click();
      await expect(
        page.getByRole("button", { name: "Severity: Major" })
      ).toHaveCount(0);
      await expect(page).toHaveURL(/[?&]filters=/);

      // Print filters replace the list's: the issues reload from the server
      // and no longer stop at the list's Major (9.5, 9.22).
      const preview = page.getByRole("region", { name: "Print preview" });
      await expect.poll(() => issueCount(page)).toBeGreaterThan(total);
      await expect(preview).not.toHaveAttribute("aria-busy", "true");
      const widened = await issueCount(page);
      await expect(
        preview.getByText(`${widened} ${widened === 1 ? "issue" : "issues"}`, {
          exact: true,
        })
      ).toBeVisible();
      await expect(preview.getByText("Severity: Major")).toHaveCount(0);

      await page.reload();
      await expect(
        page.getByRole("button", { name: "Severity: Major" })
      ).toHaveCount(0);
      expect(await issueCount(page)).toBe(widened);

      // The list itself was never touched (9.2).
      await page.getByRole("link", { name: "Cancel" }).click();
      await expect(page).toHaveURL(/\/issues\?(.*&)?severity=major/);
      expect(await listTotal(page)).toBe(total);
    });

    test("editing a print filter reloads from the server and names it on the sheet", async ({
      page,
    }) => {
      const total = await openPrintFromList(page, "/issues?severity=major");

      await page.getByRole("button", { name: "Severity: Major" }).click();
      const picker = page.getByRole("dialog", { name: "Filter by severity" });
      await picker
        .getByRole("checkbox", { name: "Minor", exact: true })
        .check();
      await page.keyboard.press("Escape");

      await expect(
        page.getByRole("button", { name: /^Severity: .*Minor/ })
      ).toBeVisible();
      await expect.poll(() => issueCount(page)).toBeGreaterThan(total);
      const preview = page.getByRole("region", { name: "Print preview" });
      await expect(preview).not.toHaveAttribute("aria-busy", "true");
      await expect(preview.getByText(/Severity: .*Minor/)).toBeVisible();
      const edited = await issueCount(page);

      await page.reload();
      await expect(
        page.getByRole("button", { name: /^Severity: .*Minor/ })
      ).toBeVisible();
      expect(await issueCount(page)).toBe(edited);
    });
  });

  test.describe("as a fresh visitor", () => {
    // The cookie notice shows on screen, so print can be seen to hide it.
    test.use({
      storageState: {
        cookies: [
          {
            name: DEV_SHOW_COOKIE_BANNER_KEY,
            value: "true",
            domain: process.env["PLAYWRIGHT_HOST"] ?? "localhost",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: false,
            sameSite: "Lax",
          },
        ],
        origins: [],
      },
    });

    test("Print opens the browser's dialog, and paper shows only the sheets", async ({
      page,
    }) => {
      // Counts window.print calls instead of opening a real dialog.
      await page.addInitScript(() => {
        window.print = (): void => {
          const root = document.documentElement;
          root.dataset["printed"] = String(
            Number(root.dataset["printed"] ?? 0) + 1
          );
        };
      });
      await page.goto("/issues/print");
      await expect(countLine(page)).toBeVisible();

      const banner = page.getByRole("region", { name: /cookie consent/i });
      const toaster = page.getByRole("region", { name: /^Notifications/ });
      await expect(banner).toBeVisible();
      await expect(toaster).toHaveCount(1);

      // Print uses the browser's own dialog (9.20).
      await page.getByRole("button", { name: "Print", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("data-printed", "1");

      await page.emulateMedia({ media: "print" });
      // The printed sheets are aria-hidden on screen, so only a class finds
      // them.
      const sheets = page.locator(".issue-print__flow .issue-sheet");
      expect(await sheets.count()).toBeGreaterThan(0);
      for (const sheet of await sheets.all()) {
        await expect(sheet).toBeVisible();
      }
      await expect(
        page.getByRole("heading", { name: "Print issues" })
      ).toBeHidden();
      await expect(
        page.getByRole("region", { name: "Print preview" })
      ).toBeHidden();
      await expect(banner).toBeHidden();
      // Hidden from the accessibility tree only once display is none.
      await expect(toaster).toHaveCount(0);
    });
  });

  test("Print options has no serious accessibility violations", async ({
    page,
  }) => {
    await page.goto("/issues/print");
    await expect(countLine(page)).toBeVisible();
    await assertNoA11yViolations(page);
  });
});

test.describe("Saving print defaults", () => {
  test.use({ viewport: DESKTOP });

  // An account of its own: the defaults are per person, and every browser
  // project runs this test at once.
  const password = "TestPassword123";
  let email: string;
  let userId: string;

  test.beforeAll(async () => {
    email = getTestEmail(`print_defaults_${Date.now()}@example.com`);
    userId = (await createTestUser(email, password)).id;
  });

  test.afterAll(async () => {
    // Removes the profile, and with it user_profiles.print_issue_defaults.
    await cleanupTestEntities({ userEmails: [email] });
    await deleteTestUser(userId);
  });

  test("saved choices reopen the page and read as saved, without the filters", async ({
    page,
  }, testInfo) => {
    await loginAs(page, testInfo, { email, password });
    await openPrintFromList(page, "/issues?severity=major");
    const save = page.getByRole("button", { name: "Save as default" });
    await expect(save).toBeVisible();

    await page
      .getByRole("combobox", { name: "Group by" })
      .selectOption({ label: "Status" });
    await page.getByRole("checkbox", { name: "Issue description" }).check();
    await save.click();
    const saved = page.getByRole("button", { name: "Saved as default" });
    await expect(saved).toHaveAttribute("aria-disabled", "true");

    await page.reload();
    await expect(saved).toBeVisible();

    // From a differently filtered list the page opens with the saved
    // ordering and Include, and that list's filters: filters are never
    // saved (9.16, 9.32).
    await openPrintFromList(page, "/issues?severity=minor");
    await expect(
      page.getByRole("button", { name: "Severity: Minor" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Severity: Major" })
    ).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Group by" })).toHaveValue(
      "status"
    );
    await expect(
      page.getByRole("checkbox", { name: "Issue description" })
    ).toBeChecked();
    await expect(saved).toBeVisible();
  });
});

test.describe("Print issues layout", () => {
  for (const width of [320, 430, 1440]) {
    test(`fits ${width}px without horizontal overflow`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/issues/print?severity=major");
      await expect(countLine(page)).toBeVisible();
      const fits = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );
      expect(fits).toBe(true);
      await assertNoHorizontalOverflow(page);

      if (width !== 320) return;
      // On phones the preview is its own step, and Back returns to the
      // options without leaving the page (9.19).
      await page.getByRole("button", { name: "Preview" }).click();
      const preview = page.getByRole("region", { name: "Print preview" });
      await expect(
        preview.getByRole("heading", { name: "Issues", exact: true })
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Print issues" })
      ).toBeHidden();

      await page.goBack();
      await expect(
        page.getByRole("heading", { name: "Print issues" })
      ).toBeVisible();
      await expect(preview).toBeHidden();
      await expect(page).toHaveURL(/\/issues\/print(\?|$)/);
    });
  }
});
