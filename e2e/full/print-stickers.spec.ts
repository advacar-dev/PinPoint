/**
 * Print stickers (PP-e0ra, docs/feature-specs/coin-door-stickers.md §4).
 *
 * What only a browser and a running server prove: the Machines list's ⋯
 * entry carries the list's search and filters to the page and Cancel
 * returns to it (4.1, 4.2, 4.4); unchecking a From filters machine and
 * adding one by hand change what prints and survive a reload through the
 * URL (4.5, 4.9, 4.12); unchecking an owner line takes it off that sticker
 * in the preview (4.18); saved defaults reopen the page (4.15); print media
 * shows only the sheets (4.14); the page fits from a small phone to a
 * laptop, with the phone preview a Back-able step (4.13).
 *
 * The print run, address, QR, and defaults rules are unit-tested
 * (src/lib/machines/stickers/*.test.ts), the page at the component layer
 * (src/components/machines/stickers/StickerPrintOptions.test.tsx), and the
 * loader and save action at the integration layer
 * (src/test/integration/sticker-print.test.ts). Only the save test writes,
 * and it writes to an account of its own.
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
import { seededMachines } from "../support/constants.js";
import { clickPrintAction } from "../support/page-actions.js";
import { createTestUser, deleteTestUser } from "../support/supabase-admin.js";
import { getTestEmail } from "../support/test-isolation.js";
import { DEV_SHOW_COOKIE_BANNER_KEY } from "~/lib/cookies/constants.js";

const DESKTOP = { width: 1440, height: 900 };
const COUNT_LINE = /^(\d+) stickers? · \d+ sheets? · \d+ spares?$/;
const GODZILLA = seededMachines.godzilla;
const MEDIEVAL = seededMachines.medievalMadness;
const OWNER_LINE = /^On loan from /;

/** The visible "N stickers · M sheets · K spares" line (4.12). */
function countLine(page: Page) {
  return page.getByText(COUNT_LINE).filter({ visible: true });
}

/** The sticker count in the count line, spares not counted. */
async function stickerCount(page: Page): Promise<number> {
  const text = (await countLine(page).textContent()) ?? "";
  return Number.parseInt(text, 10);
}

/** The preview of the sheet on screen. */
function preview(page: Page) {
  return page.getByRole("region", { name: "Print preview" });
}

test.describe("Print stickers at desktop width", () => {
  test.use({ viewport: DESKTOP });

  test.describe("as a member", () => {
    test.use({ storageState: STORAGE_STATE.member });

    test("the Machines list's entry carries its search, and Cancel returns to it", async ({
      page,
    }) => {
      await page.goto("/m?q=Godzilla");
      await clickPrintAction(page, {
        item: "Stickers",
        folded: "Print stickers",
      });

      await expect(page).toHaveURL(/\/m\/stickers\/print\?(.*&)?q=Godzilla/);
      await expect(
        page.getByRole("searchbox", { name: "Search machines" })
      ).toHaveValue("Godzilla");
      await expect(
        page.getByRole("list", { name: "From filters" }).getByRole("checkbox", {
          name: `${GODZILLA.name} ${GODZILLA.initials}`,
          exact: true,
        })
      ).toBeChecked();

      await page.getByRole("link", { name: "Cancel" }).click();
      await expect(page).toHaveURL(/\/m\?(.*&)?q=Godzilla/);
    });
  });

  test("unchecking a machine and adding one by hand change what prints, and survive a reload", async ({
    page,
  }) => {
    await page.goto("/m/stickers/print?q=Godzilla");
    await expect(countLine(page)).toBeVisible();
    const before = await stickerCount(page);
    expect(before).toBeGreaterThan(1);

    const godzilla = page.getByRole("checkbox", {
      name: `${GODZILLA.name} ${GODZILLA.initials}`,
      exact: true,
    });
    await godzilla.uncheck();
    await expect.poll(() => stickerCount(page)).toBe(before - 1);

    await page.getByRole("combobox", { name: "Add machines" }).click();
    await page.getByRole("option", { name: new RegExp(MEDIEVAL.name) }).click();
    await expect.poll(() => stickerCount(page)).toBe(before);
    const added = page.getByRole("list", { name: "Added by hand" });
    await expect(added).toContainText(MEDIEVAL.name);
    await expect
      .poll(() => new URL(page.url()).searchParams.get("add"))
      .toBe(MEDIEVAL.initials);

    await page.reload();
    await expect(godzilla).not.toBeChecked();
    await expect(added).toContainText(MEDIEVAL.name);
    expect(await stickerCount(page)).toBe(before);
  });

  test("unchecking an owner line takes it off that sticker in the preview", async ({
    page,
  }) => {
    // Medieval Madness alone, added by hand: From filters lists nothing
    // without a filter (4.7).
    await page.goto(
      `/m/stickers/print?presence=all&add=${MEDIEVAL.initials}&spares=off`
    );
    await expect(countLine(page)).toHaveText(/^1 sticker ·/);
    await expect(preview(page).getByText(OWNER_LINE)).toHaveCount(1);

    await page
      .getByRole("list", { name: "Added by hand" })
      .getByRole("checkbox", { name: OWNER_LINE })
      .uncheck();

    await expect(preview(page).getByText(OWNER_LINE)).toHaveCount(0);
    await expect(preview(page).getByText(MEDIEVAL.name)).toBeVisible();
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
      // One machine, one sheet: without a filter From filters lists none.
      await page.goto(
        `/m/stickers/print?presence=all&add=${MEDIEVAL.initials}`
      );
      await expect(countLine(page)).toBeVisible();
      const banner = page.getByRole("region", { name: /cookie consent/i });
      await expect(banner).toBeVisible();

      // Print uses the browser's own dialog (4.14).
      await page.getByRole("button", { name: "Print", exact: true }).click();
      await expect
        .poll(() =>
          page.evaluate(() => document.documentElement.dataset["printed"])
        )
        .toBe("1");

      await page.emulateMedia({ media: "print" });
      // The printed sheets are aria-hidden on screen, and text and role
      // locators skip them, so only a class finds them (as in Print issues).
      const sheets = page.locator(".sticker-print__flow .sticker-sheet");
      await expect(sheets).toHaveCount(1);
      await expect(sheets).toBeVisible();
      await expect(sheets).toContainText("Sheet 1 of 1 · Print at 100%");
      await expect(
        page.getByRole("heading", { name: "Print stickers" })
      ).toBeHidden();
      await expect(preview(page)).toBeHidden();
      await expect(banner).toBeHidden();
    });
  });
});

test.describe("Saving sticker print defaults", () => {
  test.use({ viewport: DESKTOP });

  // An account of its own: the defaults are per person, and every browser
  // project runs this test at once.
  const password = "TestPassword123";
  let email: string;
  let userId: string;

  test.beforeAll(async () => {
    email = getTestEmail(`sticker_defaults_${Date.now()}@example.com`);
    userId = (await createTestUser(email, password)).id;
  });

  test.afterAll(async () => {
    // Removes the profile, and with it user_profiles.print_sticker_defaults.
    await cleanupTestEntities({ userEmails: [email] });
    await deleteTestUser(userId);
  });

  test("saved Options reopen the page and read as saved", async ({
    page,
  }, testInfo) => {
    await loginAs(page, testInfo, { email, password });
    await page.goto("/m/stickers/print");
    const save = page.getByRole("button", { name: "Save as default" });
    await expect(save).toBeVisible();

    await page.getByRole("checkbox", { name: "Show owner" }).uncheck();
    await save.click();
    const saved = page.getByRole("button", { name: "Saved as default" });
    await expect(saved).toHaveAttribute("aria-disabled", "true");

    // Without the address's Options the page opens with the saved ones.
    await page.goto("/m/stickers/print");
    await expect(
      page.getByRole("checkbox", { name: "Show owner" })
    ).not.toBeChecked();
    await expect(
      page.getByRole("checkbox", { name: "Fill empty positions with spares" })
    ).toBeChecked();
    await expect(saved).toBeVisible();
  });
});

test.describe("Print stickers layout", () => {
  for (const viewport of [{ width: 320, height: 900 }, DESKTOP]) {
    test(`fits ${viewport.width}px with no accessibility violations`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/m/stickers/print?q=Godzilla&add=${MEDIEVAL.initials}`);
      await expect(countLine(page)).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await assertNoA11yViolations(page);

      if (viewport.width !== 320) return;
      // On phones the preview is its own step, and Back returns to the
      // options without leaving the page (4.13).
      await page.getByRole("button", { name: "Preview" }).click();
      // Spares repeat it across the sheet (3.7).
      await expect(
        preview(page).getByText(MEDIEVAL.name).first()
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Print stickers" })
      ).toBeHidden();
      await assertNoHorizontalOverflow(page);

      await page.goBack();
      await expect(
        page.getByRole("heading", { name: "Print stickers" })
      ).toBeVisible();
      await expect(preview(page)).toBeHidden();
      await expect(page).toHaveURL(/\/m\/stickers\/print\?/);
    });
  }
});
