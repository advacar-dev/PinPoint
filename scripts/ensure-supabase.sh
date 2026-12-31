#!/bin/bash
set -euo pipefail

# Guard: verify this checkout's Supabase stack is running before the dev server
# starts. Does NOT auto-start it: creating a stack is an explicit step.

if ! command -v supabase &>/dev/null; then
  echo "Error: supabase CLI is not installed." >&2
  exit 1
fi

# Written to .env.local by `pnpm supabase:start`, so unset means never started.
if [[ -z "${NEXT_PUBLIC_SUPABASE_URL:-}" ]]; then
  echo "Error: this checkout has no Supabase stack yet." >&2
  echo "  Create it with: pnpm supabase:start && pnpm run db:reset" >&2
  exit 1
fi

if ! curl -fsS --max-time 10 "${NEXT_PUBLIC_SUPABASE_URL}/auth/v1/health" >/dev/null 2>&1; then
  echo "Error: Supabase is not running at ${NEXT_PUBLIC_SUPABASE_URL}." >&2
  echo "  Start it with: pnpm supabase:start" >&2
  exit 1
fi

echo "Supabase is running at ${NEXT_PUBLIC_SUPABASE_URL}."
