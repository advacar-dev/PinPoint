"""Unit tests for scripts/workflow/pr-threads.py."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from unittest.mock import patch

import pytest

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "workflow" / "pr-threads.py"
_SPEC = importlib.util.spec_from_file_location("pr_threads", SCRIPT_PATH)
assert _SPEC and _SPEC.loader
pr_threads = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(pr_threads)


def test_list_threads_paginates_and_filters_resolved():
    page_1 = {
        "data": {
            "repository": {
                "pullRequest": {
                    "reviewThreads": {
                        "pageInfo": {"hasNextPage": True, "endCursor": "CUR1"},
                        "nodes": [
                            {
                                "id": "PRRT_1",
                                "isResolved": True,
                                "isOutdated": False,
                                "path": "a.ts",
                                "line": 10,
                                "comments": {"nodes": []},
                            },
                            {
                                "id": "PRRT_2",
                                "isResolved": False,
                                "isOutdated": False,
                                "path": "b.ts",
                                "line": 22,
                                "comments": {
                                    "nodes": [
                                        {
                                            "databaseId": 555,
                                            "body": "Fix null guard",
                                            "createdAt": "2026-12-30T00:00:00Z",
                                            "author": {"login": "claude[bot]"},
                                        }
                                    ]
                                },
                            },
                        ],
                    }
                }
            }
        }
    }
    page_2 = {
        "data": {
            "repository": {
                "pullRequest": {
                    "reviewThreads": {
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                        "nodes": [
                            {
                                "id": "PRRT_3",
                                "isResolved": False,
                                "isOutdated": True,
                                "path": "c.ts",
                                "line": None,
                                "comments": {"nodes": []},
                            }
                        ],
                    }
                }
            }
        }
    }

    with patch.object(
        pr_threads, "run_gh", side_effect=[json.dumps(page_1), json.dumps(page_2)]
    ) as mock_gh:
        unresolved = pr_threads.list_threads(123)

    assert len(unresolved) == 2
    assert unresolved[0]["thread_id"] == "PRRT_2"
    assert unresolved[0]["comments"][0]["id"] == 555
    assert unresolved[1]["thread_id"] == "PRRT_3"
    assert mock_gh.call_count == 2
    assert "after=CUR1" in mock_gh.call_args_list[1].args


def test_list_threads_all_includes_resolved():
    payload = {
        "data": {
            "repository": {
                "pullRequest": {
                    "reviewThreads": {
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                        "nodes": [
                            {
                                "id": "PRRT_1",
                                "isResolved": True,
                                "isOutdated": False,
                                "path": "a.ts",
                                "line": 1,
                                "comments": {"nodes": []},
                            }
                        ],
                    }
                }
            }
        }
    }
    with patch.object(pr_threads, "run_gh", return_value=json.dumps(payload)):
        threads = pr_threads.list_threads(123, include_resolved=True)
    assert len(threads) == 1
    assert threads[0]["is_resolved"] is True


def test_reply_to_comment_posts_expected_endpoint():
    reply_resp = {
        "id": 999,
        "html_url": "https://github.com/advacar-dev/PinPoint/pull/123#discussion_r999",
        "in_reply_to_id": 555,
    }
    with patch.object(
        pr_threads, "run_gh", return_value=json.dumps(reply_resp)
    ) as mock_gh:
        res = pr_threads.reply_to_comment(123, 555, "Fixed in abc1234. —Antigravity")

    assert res["id"] == 999
    args = mock_gh.call_args.args
    assert "repos/advacar-dev/PinPoint/pulls/123/comments/555/replies" in args
    assert "body=Fixed in abc1234. —Antigravity" in args


def test_reply_rejects_blank_body():
    with pytest.raises(pr_threads.PrThreadsError, match="empty"):
        pr_threads.reply_to_comment(123, 555, "   ")


def test_resolve_and_unresolve_thread():
    resolve_resp = {
        "data": {
            "resolveReviewThread": {
                "thread": {"id": "PRRT_kwDO123", "isResolved": True}
            }
        }
    }
    with patch.object(
        pr_threads, "run_gh", return_value=json.dumps(resolve_resp)
    ) as mock_gh:
        res = pr_threads.set_thread_resolved("PRRT_kwDO123", resolved=True)
    assert res == {"thread_id": "PRRT_kwDO123", "is_resolved": True}
    assert "threadId=PRRT_kwDO123" in mock_gh.call_args.args

    with pytest.raises(pr_threads.PrThreadsError, match="PRRT_"):
        pr_threads.set_thread_resolved("not-a-thread", resolved=True)


def test_cli_main_prints_json_and_handles_errors(capsys):
    resolve_resp = {
        "data": {
            "resolveReviewThread": {"thread": {"id": "PRRT_abc", "isResolved": True}}
        }
    }
    with patch.object(pr_threads, "run_gh", return_value=json.dumps(resolve_resp)):
        code = pr_threads.main(["resolve", "PRRT_abc"])
    assert code == 0
    out = json.loads(capsys.readouterr().out)
    assert out["is_resolved"] is True

    code_err = pr_threads.main(["resolve", "BAD"])
    assert code_err == 1
    assert "PRRT_" in capsys.readouterr().err
