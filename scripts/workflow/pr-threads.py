#!/usr/bin/env python3
"""Manage GitHub PR review threads via `gh` CLI (list, reply, resolve, unresolve).

Fills the gap where `gh` lacks built-in subcommands for inline review-comment
replies and GraphQL thread resolution (`PRRT_...`), inheriting whatever `gh`
identity (`GH_CONFIG_DIR` / `GH_TOKEN`) is active in the environment.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_WORKFLOW_DIR = str(Path(__file__).resolve().parent)
if _WORKFLOW_DIR not in sys.path:
    sys.path.insert(0, _WORKFLOW_DIR)

from gh_cli import run_gh  # noqa: E402

DEFAULT_REPO = "advacar-dev/PinPoint"

LIST_THREADS_QUERY = """
query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      reviewThreads(first: 100, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          comments(first: 50) {
            nodes {
              databaseId
              body
              createdAt
              author {
                login
              }
            }
          }
        }
      }
    }
  }
}
""".strip()

RESOLVE_THREAD_MUTATION = """
mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread {
      id
      isResolved
    }
  }
}
""".strip()

UNRESOLVE_THREAD_MUTATION = """
mutation($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) {
    thread {
      id
      isResolved
    }
  }
}
""".strip()


class PrThreadsError(RuntimeError):
    """Raised when a GitHub CLI call or response fails."""


def split_repo(repo: str) -> tuple[str, str]:
    parts = repo.strip().split("/")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise PrThreadsError(f"Invalid --repo value (expected owner/name): {repo!r}")
    return parts[0], parts[1]


def list_threads(
    pr: int,
    *,
    repo: str = DEFAULT_REPO,
    include_resolved: bool = False,
) -> list[dict[str, object]]:
    """Return review threads for `pr`, filtered to unresolved unless `include_resolved`."""
    owner, name = split_repo(repo)
    threads: list[dict[str, object]] = []
    cursor: str | None = None

    while True:
        args = [
            "api",
            "graphql",
            "-f",
            f"query={LIST_THREADS_QUERY}",
            "-F",
            f"owner={owner}",
            "-F",
            f"repo={name}",
            "-F",
            f"pr={pr}",
        ]
        if cursor:
            args.extend(["-F", f"after={cursor}"])

        raw = run_gh(*args, error=PrThreadsError)
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise PrThreadsError(f"Invalid JSON from gh api graphql: {exc}") from exc

        pr_node = ((payload.get("data") or {}).get("repository") or {}).get(
            "pullRequest"
        )
        if not pr_node:
            raise PrThreadsError(f"Pull request #{pr} not found in {repo}")

        conn = pr_node.get("reviewThreads") or {}
        for node in conn.get("nodes") or []:
            is_resolved = bool(node.get("isResolved"))
            if not include_resolved and is_resolved:
                continue
            comments = [
                {
                    "id": c.get("databaseId"),
                    "author": (c.get("author") or {}).get("login"),
                    "body": c.get("body", ""),
                    "created_at": c.get("createdAt"),
                }
                for c in (node.get("comments") or {}).get("nodes") or []
            ]
            threads.append(
                {
                    "thread_id": node.get("id"),
                    "is_resolved": is_resolved,
                    "is_outdated": bool(node.get("isOutdated")),
                    "path": node.get("path"),
                    "line": node.get("line"),
                    "comments": comments,
                }
            )

        page_info = conn.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            break
        cursor = page_info.get("endCursor")
        if not cursor:
            break

    return threads


def reply_to_comment(
    pr: int,
    comment_id: int,
    body: str,
    *,
    repo: str = DEFAULT_REPO,
) -> dict[str, object]:
    """Post an inline reply to review comment `comment_id` on `pr`."""
    if not body.strip():
        raise PrThreadsError("Reply body must not be empty")
    owner, name = split_repo(repo)
    raw = run_gh(
        "api",
        "-X",
        "POST",
        f"repos/{owner}/{name}/pulls/{pr}/comments/{comment_id}/replies",
        "-f",
        f"body={body}",
        error=PrThreadsError,
    )
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise PrThreadsError(f"Invalid JSON from gh api reply: {exc}") from exc
    return {
        "id": data.get("id"),
        "html_url": data.get("html_url"),
        "in_reply_to_id": data.get("in_reply_to_id"),
    }


def set_thread_resolved(thread_id: str, *, resolved: bool) -> dict[str, object]:
    """Resolve or unresolve a GraphQL review thread (`PRRT_...`)."""
    tid = thread_id.strip()
    if not tid.startswith("PRRT_"):
        raise PrThreadsError(f"Invalid thread ID (expected PRRT_...): {thread_id!r}")
    mutation = RESOLVE_THREAD_MUTATION if resolved else UNRESOLVE_THREAD_MUTATION
    key = "resolveReviewThread" if resolved else "unresolveReviewThread"
    raw = run_gh(
        "api",
        "graphql",
        "-f",
        f"query={mutation}",
        "-F",
        f"threadId={tid}",
        error=PrThreadsError,
    )
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise PrThreadsError(f"Invalid JSON from gh api graphql: {exc}") from exc
    thread = ((payload.get("data") or {}).get(key) or {}).get("thread")
    if not thread:
        raise PrThreadsError(f"Failed to update thread {tid}")
    return {
        "thread_id": thread.get("id"),
        "is_resolved": bool(thread.get("isResolved")),
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="List, reply to, and resolve GitHub PR review threads via gh CLI."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser(
        "list", help="List PR review threads (unresolved by default)"
    )
    p_list.add_argument("pr", type=int, help="Pull request number")
    p_list.add_argument("--all", action="store_true", help="Include resolved threads")
    p_list.add_argument("--repo", default=DEFAULT_REPO, help="owner/name repository")

    p_reply = sub.add_parser("reply", help="Reply to an inline PR review comment")
    p_reply.add_argument("pr", type=int, help="Pull request number")
    p_reply.add_argument("comment_id", type=int, help="Review comment database ID")
    p_reply.add_argument("body", help="Reply body text")
    p_reply.add_argument("--repo", default=DEFAULT_REPO, help="owner/name repository")

    p_resolve = sub.add_parser("resolve", help="Resolve a PRRT_... review thread")
    p_resolve.add_argument("thread_id", help="GraphQL thread node ID (PRRT_...)")

    p_unresolve = sub.add_parser("unresolve", help="Unresolve a PRRT_... review thread")
    p_unresolve.add_argument("thread_id", help="GraphQL thread node ID (PRRT_...)")

    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.command == "list":
            result: object = list_threads(
                args.pr, repo=args.repo, include_resolved=args.all
            )
        elif args.command == "reply":
            result = reply_to_comment(
                args.pr, args.comment_id, args.body, repo=args.repo
            )
        elif args.command == "resolve":
            result = set_thread_resolved(args.thread_id, resolved=True)
        elif args.command == "unresolve":
            result = set_thread_resolved(args.thread_id, resolved=False)
        else:
            raise PrThreadsError(f"Unknown command: {args.command}")
    except PrThreadsError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
