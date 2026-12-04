"""Tests for scripts/audit/check_layout_gated_pages.py — page-level auth guard gate."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "audit"))

from check_layout_gated_pages import (  # noqa: E402
    find_layout_gated_page_violations,
    find_repo_root,
    is_pure_redirect_page,
    main,
    strip_ts_comments,
)

ADMIN_LAYOUT = """\
import { redirect } from "next/navigation";
import { Forbidden } from "~/components/errors/Forbidden";
import { getViewer } from "~/lib/auth/viewer";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { getLoginUrl } from "~/lib/url";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { userId, role } = await getViewer();
  if (!userId) redirect(getLoginUrl("/admin"));
  if (!checkPermission("admin.access", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }
  return <>{children}</>;
}
"""

INTEGRATIONS_LAYOUT = """\
import { redirect } from "next/navigation";
import { Forbidden } from "~/components/errors/Forbidden";
import { getViewer } from "~/lib/auth/viewer";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { getLoginUrl } from "~/lib/url";

export default async function AdminIntegrationsLayout({ children }: { children: React.ReactNode }) {
  const { userId, role } = await getViewer();
  if (!userId) redirect(getLoginUrl("/admin/integrations"));
  if (!checkPermission("admin.integrations.manage", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }
  return <>{children}</>;
}
"""


def write_file(path: Path, content: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path


def test_current_repo_has_no_unguarded_layout_pages() -> None:
    """Verify the live repository checkout passes the layout-gated-pages audit."""
    repo_root = find_repo_root(Path(__file__).resolve().parent)
    violations = find_layout_gated_page_violations(repo_root)
    assert violations == []


def test_flags_page_missing_permission_guard_under_admin_layout(tmp_path: Path) -> None:
    """Reproduces PP-gun8n: page calls getViewer() but omits checkPermission()."""
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    page = write_file(
        tmp_path / "src/app/(app)/admin/users/page.tsx",
        """\
import { getViewer } from "~/lib/auth/viewer";
import { getUnifiedUsers } from "~/lib/users/queries";

export default async function AdminUsersPage() {
  const { userId } = await getViewer();
  if (!userId) return <></>;
  const users = await getUnifiedUsers({ includeEmails: true });
  return <div>{users.length}</div>;
}
""",
    )

    violations = find_layout_gated_page_violations(tmp_path)
    assert len(violations) == 1
    assert violations[0].page_path == page
    assert '"admin.access"' in violations[0].reason


def test_flags_nested_page_missing_innermost_layout_permission(tmp_path: Path) -> None:
    """Nested layout narrows admin.access to admin.integrations.manage; page must check it."""
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    inner_layout = write_file(
        tmp_path / "src/app/(app)/admin/integrations/layout.tsx",
        INTEGRATIONS_LAYOUT,
    )
    page = write_file(
        tmp_path / "src/app/(app)/admin/integrations/page.tsx",
        """\
import { getViewer } from "~/lib/auth/viewer";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";

export default async function AdminIntegrationsPage() {
  const { userId, role } = await getViewer();
  if (!userId || !checkPermission("admin.access", getAccessLevel(role))) return <></>;
  return <div>integrations</div>;
}
""",
    )

    violations = find_layout_gated_page_violations(tmp_path)
    assert len(violations) == 1
    assert violations[0].page_path == page
    assert violations[0].layout_path == inner_layout
    assert '"admin.integrations.manage"' in violations[0].reason


def test_accepts_properly_guarded_pages(tmp_path: Path) -> None:
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    write_file(
        tmp_path / "src/app/(app)/admin/integrations/layout.tsx",
        INTEGRATIONS_LAYOUT,
    )
    write_file(
        tmp_path / "src/app/(app)/admin/users/page.tsx",
        """\
import { getViewer } from "~/lib/auth/viewer";
import { Forbidden } from "~/components/errors/Forbidden";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";

export default async function AdminUsersPage() {
  const { userId, role } = await getViewer();
  if (!userId || !checkPermission("admin.access", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }
  return <div>users</div>;
}
""",
    )
    write_file(
        tmp_path / "src/app/(app)/admin/integrations/page.tsx",
        """\
import { getViewer } from "~/lib/auth/viewer";
import { Forbidden } from "~/components/errors/Forbidden";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";

export default async function AdminIntegrationsPage() {
  const { userId, role } = await getViewer();
  if (!userId || !checkPermission("admin.integrations.manage", getAccessLevel(role))) {
    return <Forbidden role={role} />;
  }
  return <div>integrations</div>;
}
""",
    )

    assert find_layout_gated_page_violations(tmp_path) == []


def test_accepts_pure_redirect_only_page(tmp_path: Path) -> None:
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    write_file(
        tmp_path / "src/app/(app)/admin/integrations/discord/page.tsx",
        """\
import { redirect } from "next/navigation";

export default function AdminDiscordIntegrationPage(): never {
  redirect("/admin/integrations");
}
""",
    )

    assert find_layout_gated_page_violations(tmp_path) == []


def test_rejects_async_redirect_page_with_loader_import(tmp_path: Path) -> None:
    """A page that imports a data loader before redirecting is NOT a pure redirect."""
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    page = write_file(
        tmp_path / "src/app/(app)/admin/legacy/page.tsx",
        """\
import { redirect } from "next/navigation";
import { loadSecret } from "./_data";

export default async function LegacyPage() {
  await loadSecret();
  redirect("/admin/users");
}
""",
    )

    violations = find_layout_gated_page_violations(tmp_path)
    assert [v.page_path for v in violations] == [page]


def test_ignores_commented_out_check_permission(tmp_path: Path) -> None:
    """Comments mentioning checkPermission() must not satisfy the gate."""
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    page = write_file(
        tmp_path / "src/app/(app)/admin/audit/page.tsx",
        """\
import { getViewer } from "~/lib/auth/viewer";

export default async function AuditPage() {
  await getViewer();
  // Layout already runs checkPermission("admin.access")
  return <div>audit</div>;
}
""",
    )

    violations = find_layout_gated_page_violations(tmp_path)
    assert [v.page_path for v in violations] == [page]


def test_ignores_non_gating_layout_that_only_passes_display_props(
    tmp_path: Path,
) -> None:
    """Layouts calling checkPermission() only for UI props (no Forbidden/redirect) are not gates."""
    write_file(
        tmp_path / "src/app/(app)/m/[initials]/(tabs)/layout.tsx",
        """\
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";

export default async function MachineLayout({ children }: { children: React.ReactNode }) {
  const canExport = checkPermission("machines.apron.export", getAccessLevel("member"));
  return <div data-export={canExport}>{children}</div>;
}
""",
    )
    write_file(
        tmp_path / "src/app/(app)/m/[initials]/(tabs)/page.tsx",
        """\
export default function MachineOverviewPage() {
  return <div>public overview</div>;
}
""",
    )

    assert find_layout_gated_page_violations(tmp_path) == []


def test_accepts_explicit_opt_out_comment(tmp_path: Path) -> None:
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    write_file(
        tmp_path / "src/app/(app)/admin/custom/page.tsx",
        """\
// layout-page-auth-allow: guarded by authorizeCustomAdmin()
export default async function CustomPage() {
  return <div>custom</div>;
}
""",
    )

    assert find_layout_gated_page_violations(tmp_path) == []


def test_flags_page_under_login_redirect_only_layout(tmp_path: Path) -> None:
    """A layout gating via redirect(getLoginUrl(...)) requires a viewer check in child pages."""
    write_file(
        tmp_path / "src/app/(app)/member-only/layout.tsx",
        """\
import { redirect } from "next/navigation";
import { getViewer } from "~/lib/auth/viewer";
import { getLoginUrl } from "~/lib/url";

export default async function MemberOnlyLayout({ children }: { children: React.ReactNode }) {
  const { userId } = await getViewer();
  if (!userId) redirect(getLoginUrl("/member-only"));
  return <>{children}</>;
}
""",
    )
    page = write_file(
        tmp_path / "src/app/(app)/member-only/page.tsx",
        """\
export default async function MemberOnlyPage() {
  return <div>secret</div>;
}
""",
    )

    violations = find_layout_gated_page_violations(tmp_path)
    assert len(violations) == 1
    assert violations[0].page_path == page
    assert "viewer/auth check" in violations[0].reason


def test_strip_ts_comments_preserves_urls_inside_strings() -> None:
    source = (
        'const url = "https://pinballmap.com/api"; // trailing comment\n/* block */\n'
    )
    stripped = strip_ts_comments(source)
    assert '"https://pinballmap.com/api"' in stripped
    assert "trailing comment" not in stripped
    assert "block" not in stripped


def test_is_pure_redirect_page_allows_type_imports() -> None:
    source = """\
import type { Metadata } from "next";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "Redirect" };
export default function Page(): never {
  redirect("/admin/integrations");
}
"""
    assert is_pure_redirect_page(source) is True


def test_main_exit_codes_and_error_output(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write_file(tmp_path / "src/app/(app)/admin/layout.tsx", ADMIN_LAYOUT)
    write_file(
        tmp_path / "src/app/(app)/admin/users/page.tsx",
        "export default function LeakyPage() { return <div>leaky</div>; }\n",
    )

    assert main(["--root", str(tmp_path)]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "CORE-SEC-001" in captured.err
    assert "src/app/(app)/admin/users/page.tsx" in captured.err
    assert "PP-gun8n" in captured.err
