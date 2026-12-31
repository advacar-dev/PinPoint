/**
 * Guards for text spacing and title size (CORE-UI-001, design-bible §6 and
 * §9), as a static scan:
 *
 * - `globals.css` gives no element a margin. A margin there is added to every
 *   flex/grid gap in the app, so a dialog that asks for 8px between its title
 *   and description gets 24px. The container (`gap-*`, `space-y-*`) or the
 *   element's own class sets the space. Rich text, which has no classes of its
 *   own, gets its paragraph margin from RICH_TEXT_CLASSES.
 * - Every title primitive in `src/components/ui` sets a font size. They render
 *   an `h2`, so one without a size takes the page-heading size from
 *   `globals.css` (30px).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";

import { RICH_TEXT_CLASSES } from "~/components/editor/rich-text-classes";

const GLOBALS = join(process.cwd(), "src/app/globals.css");
const UI_DIR = join(process.cwd(), "src/components/ui");

/** The page root is not laid out by a container, so it may reset its margin. */
const ROOT_ELEMENTS = new Set(["html", "body"]);

const MARGIN_UTILITY = /^!?-?(?:m[trblxyse]?|space-[xy])-/;

/** `not-first:mt-4` → `mt-4`. */
function utilityOf(token: string): string {
  return token.slice(token.lastIndexOf(":") + 1);
}

function setsMargin(rule: Rule): boolean {
  return rule.nodes.some(
    (node) =>
      (node.type === "decl" && node.prop.startsWith("margin")) ||
      (node.type === "atrule" &&
        node.name === "apply" &&
        node.params
          .split(/\s+/)
          .some((token) => MARGIN_UTILITY.test(utilityOf(token))))
  );
}

/** Whether the selector matches by element name alone: no class, id, or attribute. */
function isElementSelector(selector: string): boolean {
  const bare = selector.replace(/:[\w-]+\([^)]*\)/g, "");
  return !/[.#[&]/.test(bare) && !bare.startsWith(":");
}

/** Selectors in `css` that give a margin to every element of some kind. */
function elementMargins(css: string): string[] {
  const found: string[] = [];
  postcss.parse(css).walkRules((rule) => {
    if (!setsMargin(rule)) return;
    found.push(
      ...rule.selectors.filter(
        (selector) =>
          isElementSelector(selector) && !ROOT_ELEMENTS.has(selector)
      )
    );
  });
  return found;
}

/** Each `data-slot="…-title"` element's own class string, by slot name. */
function titleClasses(source: string): { slot: string; classes: string }[] {
  return [
    ...source.matchAll(
      /data-slot="([\w-]+-title)"[^>]*?className=\{cn\(\s*"([^"]*)"/g
    ),
  ].map(([, slot = "", classes = ""]) => ({ slot, classes }));
}

const FONT_SIZE = /(?:^|\s)text-(?:xs|sm|base|lg|[2-9]?xl)(?:\s|$)/;

const titles = readdirSync(UI_DIR)
  .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
  .flatMap((file) => titleClasses(readFileSync(join(UI_DIR, file), "utf8")));

describe("text spacing comes from the container (CORE-UI-001)", () => {
  it("recognises an element margin and ignores a class's own margin", () => {
    expect(elementMargins("p { @apply not-first:mt-4; }")).toEqual(["p"]);
    expect(
      elementMargins("@layer base { p + p { margin-top: 1rem; } }")
    ).toEqual(["p + p"]);
    expect(elementMargins("p:not(.lead), li { @apply text-sm my-2; }")).toEqual(
      ["p:not(.lead)", "li"]
    );
    expect(elementMargins("body { margin: 0; }")).toEqual([]);
    expect(elementMargins(".card p { margin-top: 1rem; }")).toEqual([]);
    expect(elementMargins("h2 { @apply text-3xl tracking-tight; }")).toEqual(
      []
    );
  });

  it("gives no element a margin in globals.css", () => {
    expect(
      elementMargins(readFileSync(GLOBALS, "utf8")),
      "Set the space with the container's gap or the element's own class, not for every element in globals.css."
    ).toEqual([]);
  });

  it("spaces rich text paragraphs, which have no container gap", () => {
    expect(RICH_TEXT_CLASSES.split(" ")).toContain(
      "[&_p:not(:first-child)]:mt-4"
    );
  });
});

describe("title primitives set their own size (design-bible §9)", () => {
  it("finds the title primitives it is meant to guard", () => {
    expect(titles.map(({ slot }) => slot)).toEqual(
      expect.arrayContaining([
        "alert-dialog-title",
        "card-title",
        "dialog-title",
        "drawer-title",
        "sheet-title",
      ])
    );
  });

  it.each(titles.map(({ slot, classes }) => [slot, classes] as const))(
    "%s has a font size",
    (slot, classes) => {
      expect(
        classes,
        `${slot} renders a heading, so without a text-* size it takes the 30px page-heading size from globals.css.`
      ).toMatch(FONT_SIZE);
    }
  );
});
