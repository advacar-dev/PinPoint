-- PP-w87dy: a person's saved print defaults for issue lists (issues-list 9.16).
-- Nullable, no default: null means the person has not saved defaults, and the
-- app falls back to the spec defaults (9.15). No RLS change: the app writes
-- user_profiles through Drizzle, and REST roles stay denied (0113).
--
-- Rollback: ALTER TABLE "user_profiles" DROP COLUMN "print_issue_defaults";
ALTER TABLE "user_profiles" ADD COLUMN "print_issue_defaults" jsonb;
