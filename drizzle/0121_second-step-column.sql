-- The second sign-in step (accounts spec 4.1): whether a person turned it on,
-- and read access for the access-token hook that will ask for it. Nothing
-- reads the column yet; the hook changes in a later migration.
--
-- The hook runs as supabase_auth_admin, which has neither table access nor
-- BYPASSRLS, so it needs both a grant and a policy. The grant names columns so
-- it never covers email.
--
-- Rollback:
--   DROP POLICY "Auth hook reads who needs the second step" ON "user_profiles";
--   REVOKE SELECT (id, role, second_step_required) ON "user_profiles" FROM supabase_auth_admin;
--   ALTER TABLE "user_profiles" DROP COLUMN "second_step_required";
ALTER TABLE "user_profiles" ADD COLUMN "second_step_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
GRANT SELECT (id, role, second_step_required) ON "user_profiles" TO supabase_auth_admin;--> statement-breakpoint
CREATE POLICY "Auth hook reads who needs the second step"
ON "user_profiles" FOR SELECT
TO supabase_auth_admin
USING (true);
