#!/usr/bin/env python3
"""Gate: ensure all E2E test files under e2e/ use *.spec.ts and stay out of support/fixtures.

Playwright's unified `playwright.config.ts` collects `**/*.spec.ts` under `e2e/`.
Test files named with non-*.spec.ts patterns (e.g. *.test.ts, *.spec.tsx), or
specs misplaced inside `e2e/support/` or `e2e/fixtures/`, will either be skipped
silently or leak into helper directories.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

# Matches Playwright's default test file patterns: **/*.@(spec|test).?(c|m)[jt]s?(x)
TEST_FILE_PATTERN = re.compile(r"\.(spec|test)\.[cm]?[jt]sx?$")

DISALLOWED_DIRS = frozenset({"support", "fixtures"})


def find_repo_root(start: Path) -> Path:
    """Walk up until a directory containing package.json is found."""
    for candidate in (start, *start.parents):
        if (candidate / "package.json").is_file():
            return candidate
    return start


def find_spec_violations(root: Path) -> list[tuple[Path, str]]:
    """Find all test/spec files under e2e/ that violate location or naming rules."""
    e2e_dir = root / "e2e"
    if not e2e_dir.is_dir():
        return []

    violations: list[tuple[Path, str]] = []
    for path in sorted(e2e_dir.rglob("*")):
        if not path.is_file():
            continue
        if not TEST_FILE_PATTERN.search(path.name):
            continue

        rel = path.relative_to(e2e_dir)
        if len(rel.parts) >= 2 and rel.parts[0] in DISALLOWED_DIRS:
            violations.append(
                (path, f"inside disallowed directory e2e/{rel.parts[0]}/")
            )
        elif not path.name.endswith(".spec.ts"):
            violations.append(
                (
                    path,
                    "must end with .spec.ts to be collected by playwright.config.ts",
                )
            )

    return violations


def find_misplaced_specs(root: Path) -> list[Path]:
    """Find all test/spec files under e2e/ that violate location or naming rules."""
    return [path for path, _ in find_spec_violations(root)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify all E2E specs under e2e/ use *.spec.ts outside support/fixtures."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=None,
        help="Repository root (defaults to auto-detection from script location)",
    )
    args = parser.parse_args(argv)

    root = (
        args.root.resolve()
        if args.root
        else find_repo_root(Path(__file__).resolve().parent)
    )

    violations = find_spec_violations(root)
    if not violations:
        return 0

    print(
        f"ERROR: Found {len(violations)} invalid or misplaced E2E spec file(s):",
        file=sys.stderr,
    )
    for path, reason in violations:
        rel_path = path.relative_to(root)
        print(f"  - {rel_path}: {reason}", file=sys.stderr)

    print(
        "\nAll Playwright test files (*.spec.ts, *.test.ts, *.spec.tsx, etc.) under e2e/ must:\n"
        "  1. Live outside e2e/support/ and e2e/fixtures/\n"
        "  2. Use the .spec.ts extension so they are collected by playwright.config.ts.\n"
        "See PP-2g7m / PP-fux8a.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
