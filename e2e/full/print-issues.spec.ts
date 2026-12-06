/**
 * Print issues (PP-w87dy, docs/feature-specs/issues-list.md §9).
 *
 * What only a browser and a running server prove: the Issues page's Print
 * action carries the list to Print options and Cancel returns to it (9.2);
 * a print filter reloads the issues from the server and survives a reload
 * through the URL (9.4, 9.22); a print filter on a field the list sets offers
 * only the list's values (9.4); saved print defaults reopen the page (9.16,
 * 9.17); print media shows only the sheets (9.20); the page fits from a small
 * phone to a laptop, with the phone preview a Back-able step (9.19).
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
import { clickPageAction } from "../support/page-actions.js";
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

/** The print settings the URL carries. */
function printParam(page: Page): unknown {
  const raw = new URL(page.url()).searchParams.get("print");
  return raw === null ? null : JSON.parse(raw);
}

/** Adds a print filter; its control opens on its own (9.4, 9.5). */
async function addPrintFilter(page: Page, label: string) {
  await page.getByRole("button", { name: "Add filter" }).click();
  await page
    .getByRole("dialog", { name: "Add filter" })
    .getByRole("button", { name: label, exact: true })
    .click();
  const picker = page.getByRole("dialog", {
    name: `Filter by ${label.toLowerCase()}`,
  });
  await expect(picker).toBeVisible();
  return picker;
}

test.describe("Print issues at desktop width", () => {
  test.use({ viewport: DESKTOP });

  test.describe("as a member", () => {
    test.use({ storageState: STORAGE_STATE.member });

    test("Print carries the list, and Cancel returns to it", async ({
      page,
    }) => {
      await page.goto("/issues?severity=major");
      await clickPageAction(page, { button: "Print", entry: "Print issues" });

      await expect(page).toHaveURL(/\/issues\/print\?(.*&)?severity=major/);
      await expect(
        page.getByRole("list", { name: "From the list" })
      ).toContainText("Severity: Major");

      await page.getByRole("link", { name: "Cancel" }).click();
      await expect(page).toHaveURL(/\/issues\?(.*&)?severity=major/);
    });
  });

  test("a print filter narrows from the server and survives a reload", async ({
    page,
  }) => {
    await page.goto("/issues/print");
    await expect(countLine(page)).toBeVisible();
    const before = await issueCount(page);

    const picker = await addPrintFilter(page, "Severity");
    await picker.getByRole("checkbox", { name: "Major", exact: true }).check();
    await page.keyboard.press("Escape");

    await expect
      .poll(() => printParam(page))
      .toMatchObject({ filters: { severity: ["major"] } });
    await expect.poll(() => issueCount(page)).toBeLessThan(before);
    const preview = page.getByRole("region", { name: "Print preview" });
    await expect(preview).not.toHaveAttribute("aria-busy", "true");
    const after = await issueCount(page);
    expect(after).toBeGreaterThan(0);
    // The sheet header counts the server's issues and names the filter (9.22).
    await expect(
      preview.getByText(`${after} ${after === 1 ? "issue" : "issues"}`, {
        exact: true,
      })
    ).toBeVisible();
    await expect(preview.getByText("Severity: Major")).toBeVisible();

    await page.reload();
    await expect(
      page.getByRole("button", { name: "Severity: Major" })
    ).toBeVisible();
    expect(await issueCount(page)).toBe(after);
  });

  test("a Status print filter on the Open list offers only open statuses", async ({
    page,
  }) => {
    await page.goto("/issues/print");
    await expect(
      page.getByRole("list", { name: "From the list" })
    ).toContainText("Status: Open");

    const picker = await addPrintFilter(page, "Status");
    await expect(
      picker.getByRole("checkbox", { name: "New", exact: true })
    ).toBeVisible();
    for (const closed of ["Fixed", "As Intended", "Won't Fix", "Duplicate"]) {
      await expect(
        picker.getByRole("checkbox", { name: closed, exact: true })
      ).toHaveCount(0);
    }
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

  test("saved choices reopen the page and read as saved", async ({
    page,
  }, testInfo) => {
    await loginAs(page, testInfo, { email, password });
    await page.goto("/issues/print");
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

    // Without the URL's choices the page opens with the saved ones.
    await page.goto("/issues/print");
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
      await page.goto("/issues/print");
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
