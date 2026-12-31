/**
 * Guard for the app's typefaces (design-bible §9), as a static scan: Inter and
 * JetBrains Mono come from `src/app/fonts.ts` through `font-sans` and
 * `font-mono`, so no other file names a font. A file that sets its own font
 * looks different from the rest of the app and from the Figma library.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");

/** Files that may name a font, each with the reason. */
const ALLOWED = new Map([
  ["app/fonts.ts", "loads the app's typefaces"],
  ["app/globals.css", "maps the typefaces to font-sans and font-mono"],
  ["app/global-error.tsx", "replaces the root layout, so it sets Inter itself"],
  ["app/api/unsubscribe/route.ts", "standalone HTML with no app CSS"],
  ["lib/email/invite.ts", "email clients do not load web fonts"],
  ["components/issues/print/IssueSheet.tsx", "@page margins inherit no font"],
  ["components/machines/apron/fonts.ts", "Barlow, for apron cards"],
  ["components/machines/apron/apron-card.css", "Barlow, for apron cards"],
  ["components/machines/apron/ApronCardFace.tsx", "measures Barlow"],
  ["components/machines/stickers/sticker-print.css", "Barlow, for stickers"],
]);

/**
 * `font-family:`, `fontFamily:`, a `font:` shorthand with a size, a
 * `next/font` import, or a `font-[Family]`, `font-(--family)` or `font-serif`
 * class.
 */
const NAMES_A_FONT =
  /font-family\s*:|fontFamily\b|\bfont:\s*[^;"]*\d(?:px|pt|rem|em)\b|from ["']next\/font|\bfont-\[(?!\d)|\bfont-\(|\bfont-serif\b/;

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.(?:tsx?|css)$/.test(file))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !file.startsWith("test/"));

const naming = files.filter((file) =>
  NAMES_A_FONT.test(readFileSync(join(SRC, file), "utf8"))
);

describe("the app uses one pair of typefaces (design-bible §9)", () => {
  it("recognises each way to name a font", () => {
    for (const source of [
      "font-family: Arial;",
      'style={{ fontFamily: "Arial" }}',
      "font: 9pt Inter, sans-serif;",
      'import { Geist } from "next/font/google";',
      'className="font-[Georgia]"',
      'className="font-(--other-font)"',
      'className="font-serif"',
    ]) {
      expect(source).toMatch(NAMES_A_FONT);
    }
    expect('className="font-mono font-bold font-[450]"').not.toMatch(
      NAMES_A_FONT
    );
  });

  it("names a font only in the allowed files", () => {
    expect(
      naming.filter((file) => !ALLOWED.has(file)),
      "Drop the font, or use the font-mono class. Text inherits Inter from the page."
    ).toEqual([]);
  });

  it("has no stale allowance", () => {
    expect(
      [...ALLOWED.keys()].filter((file) => !naming.includes(file))
    ).toEqual([]);
  });
});
