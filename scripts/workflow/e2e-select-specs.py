#!/usr/bin/env python3
"""Select affected E2E spec files from coarse dorny/paths-filter buckets.

Usage:
  e2e-select-specs.py --buckets auth,issues --changed-specs '["e2e/smoke/foo.spec.ts"]'

Prints one Playwright `--test-list` path per line (relative to `e2e/`).
Prints nothing and exits with code 0 when `--all` is requested or when no
specific bucket/spec matched (caller runs the whole suite as a fail-safe).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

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
        "smoke/query-budgets.spec.ts",
        "smoke/responsive-overflow-core.spec.ts",
        "full/admin-help.spec.ts",
        "full/dashboard.spec.ts",
        "full/machine-timeline.spec.ts",
    ),
}


def select_specs(
    buckets: list[str],
    changed_specs: list[str],
    e2e_root: Path,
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

    return sorted(selected)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Resolve affected E2E specs from matched coarse buckets."
    )
    parser.add_argument("--buckets", default="", help="Comma-separated bucket names")
    parser.add_argument(
        "--changed-specs",
        default="[]",
        help="JSON array of directly changed e2e/**/*.spec.ts paths",
    )
    parser.add_argument(
        "--e2e-root",
        type=Path,
        default=Path(__file__).resolve().parents[2] / "e2e",
        help="Path to the e2e directory",
    )
    args = parser.parse_args(argv)

    buckets = [b.strip() for b in args.buckets.split(",") if b.strip()]
    changed = json.loads(args.changed_specs) if args.changed_specs.strip() else []
    if not isinstance(changed, list):
        print("error: --changed-specs must be a JSON array", file=sys.stderr)
        return 2

    specs = select_specs(buckets, [str(x) for x in changed], args.e2e_root)
    for spec in specs:
        print(spec)
    return 0


if __name__ == "__main__":
    sys.exit(main())
