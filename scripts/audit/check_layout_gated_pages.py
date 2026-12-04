#!/usr/bin/env python3
"""Gate: every page.tsx under an auth/permission-gating layout.tsx must guard itself.

Next.js App Router executes layout.tsx and page.tsx in parallel. Returning
<Forbidden /> or calling redirect() in a layout stops the DOM from rendering
children, but does NOT stop a sibling/descendant page.tsx from running its
server loaders and serializing its RSC Flight payload into the HTTP response
(PP-gun8n, CORE-SEC-001, CORE-SEC-007).

This audit finds every auth/permission-gating layout under src/app/ (any
layout.tsx that renders <Forbidden />, redirects via getLoginUrl(), or carries
a `layout-auth-gate:` marker) and verifies every descendant page.tsx also
enforces the innermost gating layout's permission/auth check directly.

Exemptions:
- Pure synchronous redirect-only pages (imports only from "next/navigation",
  no async/await, no JSX, calls redirect(...)).
- Explicit opt-out comment: `// layout-page-auth-allow: <reason>`
"""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass
from pathlib import Path

FORBIDDEN_JSX_RE = re.compile(r"<Forbidden\b")
LOGIN_REDIRECT_RE = re.compile(r"\bredirect\s*\(\s*getLoginUrl\b")
LAYOUT_GATE_MARKER_RE = re.compile(r"(?://|/\*)\s*layout-auth-gate:\s*\S")
PAGE_ALLOW_MARKER_RE = re.compile(r"(?://|/\*)\s*layout-page-auth-allow:\s*\S")
CHECK_PERMISSION_RE = re.compile(r"""\bcheckPermission\s*\(\s*["']([^"']+)["']""")
AUTH_READ_RE = re.compile(
    r"\b(?:getViewer|getHealedViewer|getUserAccessLevel)\s*\(|\bauth\.getUser\s*\("
)
REDIRECT_CALL_RE = re.compile(r"\bredirect\s*\(")
ASYNC_OR_AWAIT_RE = re.compile(r"\b(?:async|await)\b")
JSX_TAG_RE = re.compile(r"<[A-Za-z>/]")
IMPORT_FROM_RE = re.compile(
    r"""^\s*import\s+(?!type\b).*?\bfrom\s+["']([^"']+)["']""",
    re.MULTILINE | re.DOTALL,
)


@dataclass(frozen=True)
class GatingLayout:
    path: Path
    permissions: tuple[str, ...]
    checks_auth: bool


@dataclass(frozen=True)
class Violation:
    page_path: Path
    layout_path: Path
    reason: str


def find_repo_root(start: Path) -> Path:
    """Walk up until a directory containing package.json is found."""
    for candidate in (start, *start.parents):
        if (candidate / "package.json").is_file():
            return candidate
    return start


def strip_ts_comments(source: str) -> str:
    """Remove // and /* */ comments while preserving string/template literals."""
    out: list[str] = []
    i = 0
    n = len(source)
    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""

        if ch in ("'", '"', "`"):
            quote = ch
            out.append(ch)
            i += 1
            while i < n:
                c = source[i]
                out.append(c)
                if c == "\\" and i + 1 < n:
                    i += 1
                    out.append(source[i])
                elif c == quote:
                    i += 1
                    break
                i += 1
            continue

        if ch == "/" and nxt == "/":
            i += 2
            while i < n and source[i] != "\n":
                i += 1
            continue

        if ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                if source[i] == "\n":
                    out.append("\n")
                i += 1
            i = min(i + 2, n)
            continue

        out.append(ch)
        i += 1

    return "".join(out)


def parse_gating_layout(layout_path: Path) -> GatingLayout | None:
    """Return GatingLayout metadata if layout_path gates access, else None."""
    raw = layout_path.read_text(encoding="utf-8")
    stripped = strip_ts_comments(raw)

    renders_forbidden = bool(FORBIDDEN_JSX_RE.search(stripped))
    redirects_login = bool(LOGIN_REDIRECT_RE.search(stripped))
    has_marker = bool(LAYOUT_GATE_MARKER_RE.search(raw))

    if not (renders_forbidden or redirects_login or has_marker):
        return None

    permissions = tuple(dict.fromkeys(CHECK_PERMISSION_RE.findall(stripped)))
    return GatingLayout(
        path=layout_path,
        permissions=permissions,
        checks_auth=redirects_login or bool(permissions) or renders_forbidden,
    )


def is_pure_redirect_page(stripped: str) -> bool:
    """True when page.tsx only calls redirect(...) with no data fetching or JSX."""
    if not REDIRECT_CALL_RE.search(stripped):
        return False
    if ASYNC_OR_AWAIT_RE.search(stripped):
        return False
    if JSX_TAG_RE.search(stripped):
        return False

    # Every non-type runtime import must come from next/navigation.
    runtime_imports = IMPORT_FROM_RE.findall(stripped)
    return bool(runtime_imports) and all(
        module == "next/navigation" for module in runtime_imports
    )


def find_layout_gated_page_violations(root: Path) -> list[Violation]:
    """Return every page.tsx under an auth-gating layout that lacks a page-level guard."""
    app_dir = root / "src" / "app"
    if not app_dir.is_dir():
        return []

    gating_layouts_by_dir: dict[Path, GatingLayout] = {}
    for layout_path in sorted(app_dir.rglob("layout.tsx")):
        if not layout_path.is_file():
            continue
        gating = parse_gating_layout(layout_path)
        if gating is not None:
            gating_layouts_by_dir[layout_path.parent] = gating

    if not gating_layouts_by_dir:
        return []

    violations: list[Violation] = []
    for page_path in sorted(app_dir.rglob("page.tsx")):
        if not page_path.is_file():
            continue

        # Collect gating ancestors from innermost directory up to src/app.
        ancestors: list[GatingLayout] = []
        current = page_path.parent
        while True:
            if current in gating_layouts_by_dir:
                ancestors.append(gating_layouts_by_dir[current])
            if current == app_dir or current == current.parent:
                break
            current = current.parent

        if not ancestors:
            continue

        raw = page_path.read_text(encoding="utf-8")
        if PAGE_ALLOW_MARKER_RE.search(raw):
            continue

        stripped = strip_ts_comments(raw)
        if is_pure_redirect_page(stripped):
            continue

        # Enforce the innermost gating layout that specifies permissions;
        # otherwise enforce auth against the innermost gating layout.
        perm_layout = next((a for a in ancestors if a.permissions), None)
        target_layout = perm_layout or ancestors[0]

        if perm_layout is not None:
            page_perms = set(CHECK_PERMISSION_RE.findall(stripped))
            missing = [p for p in perm_layout.permissions if p not in page_perms]
            if missing:
                missing_list = ", ".join(f'"{p}"' for p in missing)
                violations.append(
                    Violation(
                        page_path=page_path,
                        layout_path=perm_layout.path,
                        reason=(
                            f"missing page-level checkPermission({missing_list}) "
                            "required by gating ancestor layout"
                        ),
                    )
                )
                continue

        if target_layout.checks_auth and not AUTH_READ_RE.search(stripped):
            violations.append(
                Violation(
                    page_path=page_path,
                    layout_path=target_layout.path,
                    reason=(
                        "missing page-level viewer/auth check (e.g. getViewer()) "
                        "required by gating ancestor layout"
                    ),
                )
            )

    return violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Verify every page.tsx under an auth/permission-gating layout.tsx "
            "enforces its own page-level guard (CORE-SEC-001)."
        )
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

    violations = find_layout_gated_page_violations(root)
    if not violations:
        return 0

    print(
        f"ERROR: Found {len(violations)} page(s) relying on a layout auth gate "
        "without a page-level guard (CORE-SEC-001):",
        file=sys.stderr,
    )
    for v in violations:
        rel_page = v.page_path.relative_to(root)
        rel_layout = v.layout_path.relative_to(root)
        print(f"  - {rel_page} (gated by {rel_layout}): {v.reason}", file=sys.stderr)

    print(
        "\nNext.js App Router runs layout.tsx and page.tsx in parallel, so returning\n"
        "<Forbidden /> or redirect() in a layout still executes page.tsx and leaks\n"
        "its RSC Flight payload (PP-gun8n).\n"
        "\n"
        "Fix: call getViewer() + checkPermission(...) at the top of page.tsx before\n"
        "any protected data fetch, or add `// layout-page-auth-allow: <reason>` if\n"
        "the page intentionally delegates authorization elsewhere.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
