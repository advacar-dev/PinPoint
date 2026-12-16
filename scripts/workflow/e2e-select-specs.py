#!/usr/bin/env python3
"""Plan and select affected E2E spec files from coarse dorny/paths-filter buckets.

Two modes:
1. `--plan` (used by `changes` job): given the JSON list of all changed code
   files (`--changed-code-files`), per-bucket matched files (`--bucket-files`),
   changed E2E spec files (`--changed-specs`), and flags (`--sensitive`,
   `--deps`, `--db`), prints `mode=all|subset` and `buckets=...` for
   `$GITHUB_OUTPUT`. Forces `mode=all` whenever ANY changed code file is not
   covered by a matched bucket or `e2e_specs` (mixed bucketed + unbucketed PRs).
2. Default (used by `test-e2e` job): given `--buckets` and `--changed-specs`,
   prints one Playwright `--test-list` path per line (relative to `e2e/`).
   Use `--exclude-query-budgets` to keep `smoke/query-budgets.spec.ts` out of
   the browser `--test-list` when it runs in its own clean pre-step.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

QUERY_BUDGETS_SPEC = "smoke/query-budgets.spec.ts"

# Coarse domain bucket -> E2E spec paths (relative to e2e/).
# Every `*.spec.ts` file under `e2e/` must belong to at least one bucket
# (enforced by scripts/tests/test_ci_change_detection.py).
BUCKET_SPECS: dict[str, tuple[str, ...]] = {
    "auth": (
        "smoke/auth-flows.spec.ts",
        "smoke/proxy-boundary.spec.ts",
        "full/change-password.spec.ts",
        "full/cookie-consent.spec.ts",
        "full/invite-signup.spec.ts",
        "full/privilege-reset.spec.ts",
    ),
    "machines": (
        "smoke/apron-card-stress.spec.ts",
        "smoke/legacy-resource-redirects.spec.ts",
        "smoke/machine-details-redesign.spec.ts",
        "smoke/machine-scan-hub.spec.ts",
        "smoke/owner-machines.spec.ts",
        "smoke/responsive-overflow-machines.spec.ts",
        "full/apron-card.spec.ts",
        "full/machine-details-extended.spec.ts",
        "full/machine-export.spec.ts",
        "full/machine-info.spec.ts",
        "full/machine-owner-picker.spec.ts",
        "full/machine-settings.spec.ts",
        "full/machine-timeline.spec.ts",
        "full/machine-with-invite.spec.ts",
        "full/machines-public-access.spec.ts",
        "full/print-stickers.spec.ts",
        "full/settings-sheets.spec.ts",
    ),
    "issues": (
        "smoke/image-upload.spec.ts",
        "smoke/issue-detail-permissions.spec.ts",
        "smoke/issue-list.spec.ts",
        "smoke/issues-crud.spec.ts",
        "smoke/public-reporting.spec.ts",
        "smoke/quick-report.spec.ts",
        "full/issue-detail-mobile-composer.spec.ts",
        "full/issue-list-extended.spec.ts",
        "full/issues-reassign-machine.spec.ts",
        "full/print-issues.spec.ts",
        "full/public-reporting-extended.spec.ts",
        "full/quick-report.spec.ts",
        "full/report-modes.spec.ts",
        "full/rich-text.spec.ts",
        "full/soft-keyboard-reflow.spec.ts",
        "full/status-overhaul.spec.ts",
    ),
    "collections": (
        "smoke/collections.spec.ts",
        "smoke/responsive-overflow-collections.spec.ts",
        "full/collection-descriptions.spec.ts",
        "full/collection-edit-sharing.spec.ts",
        "full/hand-tags.spec.ts",
        "full/machine-view-saved-views.spec.ts",
    ),
    "pinballmap": (
        "smoke/admin-discord-integration.spec.ts",
        "full/machine-pinballmap-abandoned-notice.spec.ts",
        "full/machine-pinballmap-comment-convert.spec.ts",
        "full/pinballmap-account-linking.spec.ts",
        "full/pinballmap-lineup.spec.ts",
    ),
    "notifications": (
        "smoke/admin-discord-integration.spec.ts",
        "full/discord-dm-preferences.spec.ts",
        "full/email-and-notifications.spec.ts",
    ),
    "admin_users": (
        "smoke/admin-discord-integration.spec.ts",
        "smoke/settings-loads.spec.ts",
        "full/admin-help.spec.ts",
        "full/admin-users.spec.ts",
        "full/change-password.spec.ts",
        "full/discord-dm-preferences.spec.ts",
        "full/pinballmap-account-linking.spec.ts",
        "full/profile-edit.spec.ts",
    ),
    "dashboard_site": (
        "smoke/landing-page.spec.ts",
        "smoke/navigation.spec.ts",
        QUERY_BUDGETS_SPEC,
        "smoke/responsive-overflow-core.spec.ts",
        "full/admin-help.spec.ts",
        "full/dashboard.spec.ts",
        "full/machine-timeline.spec.ts",
    ),
}


def plan_e2e_mode(
    *,
    changed_code_files: list[str],
    bucket_files: dict[str, list[str]],
    changed_specs: list[str],
    sensitive: bool,
    deps: bool,
    db: bool,
) -> tuple[str, list[str]]:
    """Return ('all' | 'subset', matched_buckets).

    Forces 'all' if sensitive/deps/db matched, if no changed code files were
    reported, or if ANY changed code file is outside the union of matched
    domain buckets and changed E2E specs (preventing mixed bucketed +
    unbucketed PRs from skipping coverage for the unbucketed file).
    """
    if sensitive or deps or db or not changed_code_files:
        return "all", []

    matched_buckets = sorted(
        name for name, files in bucket_files.items() if name in BUCKET_SPECS and files
    )
    covered: set[str] = set(changed_specs)
    for name in matched_buckets:
        covered.update(bucket_files[name])

    uncovered = [f for f in changed_code_files if f not in covered]
    if uncovered or (not matched_buckets and not changed_specs):
        return "all", []
    return "subset", matched_buckets


def select_specs(
    buckets: list[str],
    changed_specs: list[str],
    e2e_root: Path,
    *,
    exclude_query_budgets: bool = False,
) -> list[str]:
    """Resolve sorted existing spec paths relative to `e2e/` for the matched inputs."""
    selected: set[str] = set()
    for bucket in buckets:
        if bucket not in BUCKET_SPECS:
            raise ValueError(f"Unknown E2E bucket: {bucket!r}")
        for spec in BUCKET_SPECS[bucket]:
            if (e2e_root / spec).is_file():
                selected.add(spec)

    for raw in changed_specs:
        normalized = raw.removeprefix("./").removeprefix("e2e/")
        if normalized.endswith(".spec.ts") and (e2e_root / normalized).is_file():
            selected.add(normalized)

    if exclude_query_budgets:
        selected.discard(QUERY_BUDGETS_SPEC)

    return sorted(selected)


def _parse_json_list(raw: str, label: str) -> list[str]:
    if not raw.strip():
        return []
    parsed = json.loads(raw)
    if not isinstance(parsed, list):
        raise SystemExit(f"error: {label} must be a JSON array")
    return [str(x) for x in parsed]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Plan and resolve affected E2E specs from matched coarse buckets."
    )
    parser.add_argument(
        "--plan",
        action="store_true",
        help="Compute mode=all|subset and buckets=... from changed code and bucket file lists",
    )
    parser.add_argument("--changed-code-files", default="[]")
    parser.add_argument(
        "--bucket-files",
        action="append",
        default=[],
        metavar="BUCKET=JSON_ARRAY",
        help="Repeatable bucket=JSON_ARRAY mapping of matched files",
    )
    parser.add_argument("--sensitive", action="store_true")
    parser.add_argument("--deps", action="store_true")
    parser.add_argument("--db", action="store_true")
    parser.add_argument("--buckets", default="", help="Comma-separated bucket names")
    parser.add_argument(
        "--changed-specs",
        default="[]",
        help="JSON array of directly changed e2e/**/*.spec.ts paths",
    )
    parser.add_argument(
        "--exclude-query-budgets",
        action="store_true",
        help="Exclude smoke/query-budgets.spec.ts from stdout list",
    )
    parser.add_argument(
        "--e2e-root",
        type=Path,
        default=Path(__file__).resolve().parents[2] / "e2e",
        help="Path to the e2e directory",
    )
    args = parser.parse_args(argv)

    changed_specs = _parse_json_list(args.changed_specs, "--changed-specs")

    if args.plan:
        changed_code = _parse_json_list(args.changed_code_files, "--changed-code-files")
        bucket_files: dict[str, list[str]] = {}
        for item in args.bucket_files:
            name, sep, raw_json = item.partition("=")
            if not sep or not name:
                raise SystemExit(f"error: invalid --bucket-files entry {item!r}")
            bucket_files[name] = _parse_json_list(raw_json, f"--bucket-files {name}")
        mode, matched = plan_e2e_mode(
            changed_code_files=changed_code,
            bucket_files=bucket_files,
            changed_specs=changed_specs,
            sensitive=args.sensitive,
            deps=args.deps,
            db=args.db,
        )
        print(f"mode={mode}")
        print(f"buckets={','.join(matched)}")
        return 0

    buckets = [b.strip() for b in args.buckets.split(",") if b.strip()]
    specs = select_specs(
        buckets,
        changed_specs,
        args.e2e_root,
        exclude_query_budgets=args.exclude_query_budgets,
    )
    for spec in specs:
        print(spec)
    return 0


if __name__ == "__main__":
    sys.exit(main())
