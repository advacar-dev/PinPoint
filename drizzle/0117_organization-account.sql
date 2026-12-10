-- PP-t64an: the Organization account (users-list §1, §4.6). One account an
-- admin marks as standing for the organization running PinPoint; machines it
-- owns print "Part of the {name} collection" on coin door stickers
-- (coin-door-stickers §2.7). Additive: a NOT NULL DEFAULT false flag on both
-- account tables, and a partial unique index on each so a table holds at most
-- one. A BEFORE trigger on both tables (guard_one_organization_account)
-- keeps it to one across them; it lets a profile be marked while the invited
-- row with the same email is still marked, which is the signup conversion.
--
-- handle_new_user carries an invited Organization account's flag onto its new
-- user_profiles row (users-list §4.6: it "remains it after creating an
-- account"). The body is 0102's with only that change; supabase/seed.sql
-- carries the same body for local databases.
--
-- Rollback: restore 0102's handle_new_user, then
--   DROP TRIGGER guard_one_organization_account ON "user_profiles";
--   DROP TRIGGER guard_one_organization_account ON "invited_users";
--   DROP FUNCTION public.guard_one_organization_account();
--   DROP INDEX "idx_user_profiles_one_organization_account";
--   DROP INDEX "idx_invited_users_one_organization_account";
--   ALTER TABLE "user_profiles" DROP COLUMN "is_organization_account";
--   ALTER TABLE "invited_users" DROP COLUMN "is_organization_account";
ALTER TABLE "invited_users" ADD COLUMN "is_organization_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "is_organization_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_invited_users_one_organization_account" ON "invited_users" USING btree ("is_organization_account") WHERE is_organization_account;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_user_profiles_one_organization_account" ON "user_profiles" USING btree ("is_organization_account") WHERE is_organization_account;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_invited_user_id uuid;
  v_role text;
  v_is_organization_account boolean;
  v_first_name text;
  v_last_name text;
  v_derived boolean;
  v_guest_issue_ids text[];
BEGIN
  -- Handle legacy invited_users (if any exist) first to get role
  SELECT id, role, is_organization_account
  INTO v_invited_user_id, v_role, v_is_organization_account
  FROM public.invited_users
  WHERE lower(email) = lower(NEW.email)
  LIMIT 1;

  -- Derive a usable name. Was COALESCE(...->>'first_name', ''), which no OAuth
  -- provider ever satisfies (PP-if48).
  SELECT d.first_name, d.last_name, d.derived
  INTO v_first_name, v_last_name, v_derived
  FROM public.derive_profile_name(NEW.raw_user_meta_data, NEW.email::text) d;

  -- An invited user was named by the admin who invited them; that beats anything
  -- we could derive from the provider, but not a name the user typed themselves.
  IF v_invited_user_id IS NOT NULL AND v_derived THEN
    SELECT iu.first_name, iu.last_name
    INTO v_first_name, v_last_name
    FROM public.invited_users iu
    WHERE iu.id = v_invited_user_id;
  END IF;

  -- Same lock as guard_one_organization_account, taken before the NOT EXISTS
  -- below, so a concurrent mark cannot slip in between check and insert.
  IF v_is_organization_account THEN
    PERFORM pg_advisory_xact_lock(hashtext('pinpoint.organization_account'));
  END IF;

  INSERT INTO public.user_profiles (
    id, email, first_name, last_name, avatar_url, role, is_organization_account
  )
  VALUES (
    NEW.id,
    lower(NEW.email),
    v_first_name,
    v_last_name,
    NEW.raw_user_meta_data->>'avatar_url',
    COALESCE(v_role, 'guest'),
    -- Dropped, rather than failing the signup, if a profile already holds the
    -- mark: the guard below normally makes that impossible.
    COALESCE(v_is_organization_account, false)
      AND NOT EXISTS (
        SELECT 1 FROM public.user_profiles up WHERE up.is_organization_account
      )
  );

  -- Create default notification preferences
  -- New user defaults: only assigned + new issue on owned machines (email) are ON.
  -- Discord columns (discord_enabled, discord_notify_on_*, discord_watch_*) are
  -- intentionally omitted from this column list — they pick up DB-level
  -- DEFAULTs (added in 0031, with new_issue tweaked in 0032).
  INSERT INTO public.notification_preferences (
    user_id,
    email_enabled,
    in_app_enabled,
    suppress_own_actions,
    email_notify_on_assigned,
    in_app_notify_on_assigned,
    email_notify_on_status_change,
    in_app_notify_on_status_change,
    email_notify_on_new_comment,
    in_app_notify_on_new_comment,
    email_notify_on_new_issue,
    in_app_notify_on_new_issue,
    email_watch_new_issues_global,
    in_app_watch_new_issues_global
  )
  VALUES (
    NEW.id,
    true, true, -- Master switches
    false,      -- Suppress own actions (off by default)
    true, true, -- Assigned
    false, false, -- Status change
    false, false, -- New comment
    true, false,  -- New issue on owned machines (email on, in-app off)
    false, false  -- Global watch
  );

  -- Transfer guest issues to newly created account, and make the account the
  -- reporter on those issues' machine-timeline issue_opened events: add the
  -- `reporter` person-reference and author_id (where unset) an account-backed
  -- open carries, and drop the typed guestReporterName it replaces
  -- (PP-0fg0.3). Mirrored by
  -- ensureUserProfile → attachSignedUpGuestReporter.
  WITH transferred AS (
    UPDATE public.issues
    SET
      reported_by = NEW.id,
      reporter_name = NULL,
      reporter_email = NULL
    WHERE lower(reporter_email) = lower(NEW.email)
      AND reported_by IS NULL
      AND invited_reported_by IS NULL
    RETURNING id
  )
  SELECT COALESCE(array_agg(id::text), '{}')
  INTO v_guest_issue_ids
  FROM transferred;

  IF cardinality(v_guest_issue_ids) > 0 THEN
    INSERT INTO public.timeline_event_people (event_id, role, user_id)
    SELECT te.id, 'reporter', NEW.id
    FROM public.timeline_events te
    WHERE te.source_type = 'issue'
      AND te.event_data->>'kind' = 'issue_opened'
      AND te.event_data->>'issueId' = ANY (v_guest_issue_ids)
      AND NOT EXISTS (
        SELECT 1 FROM public.timeline_event_people tep
        WHERE tep.event_id = te.id AND tep.role = 'reporter'
      );

    UPDATE public.timeline_events te
    SET
      event_data = te.event_data - 'guestReporterName',
      author_id = COALESCE(te.author_id, NEW.id)
    WHERE te.source_type = 'issue'
      AND te.event_data->>'kind' = 'issue_opened'
      AND te.event_data->>'issueId' = ANY (v_guest_issue_ids)
      AND (
        te.event_data->>'guestReporterName' IS NOT NULL
        OR te.author_id IS NULL
      );
  END IF;

  -- Handle legacy invited_users transfer
  IF v_invited_user_id IS NOT NULL THEN
    UPDATE public.machines
    SET
      owner_id = NEW.id,
      invited_owner_id = NULL
    WHERE invited_owner_id = v_invited_user_id;

    UPDATE public.issues
    SET
      reported_by = NEW.id,
      invited_reported_by = NULL,
      reporter_name = NULL,
      reporter_email = NULL
    WHERE invited_reported_by = v_invited_user_id;

    -- Must run BEFORE the invited_users DELETE: the ON DELETE RESTRICT FK on
    -- timeline_event_people.invited_id makes the delete fail otherwise (PP-tv9l).
    UPDATE public.timeline_event_people
    SET
      user_id = NEW.id,
      invited_id = NULL
    WHERE invited_id = v_invited_user_id;

    DELETE FROM public.invited_users
    WHERE id = v_invited_user_id;
  END IF;

  RETURN NEW;
END;
$function$;
--> statement-breakpoint
-- 0035 locked handle_new_user down; re-assert after CREATE OR REPLACE.
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
-- At most one Organization account across both tables (users-list §1). The
-- partial unique indexes cover each table; this covers the pair. The advisory
-- lock serializes concurrent marks, so two transactions cannot each see the
-- other table unmarked.
CREATE OR REPLACE FUNCTION public.guard_one_organization_account()
RETURNS trigger
LANGUAGE plpgsql
-- DEFINER so the cross-table EXISTS sees the other table whatever RLS the
-- writer is under.
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT NEW.is_organization_account THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pinpoint.organization_account'));
  IF TG_TABLE_NAME = 'user_profiles' THEN
    -- The invited row with the same email is this person's own invite, still
    -- present while signup converts it (handle_new_user, ensureUserProfile).
    IF EXISTS (
      SELECT 1 FROM public.invited_users iu
      WHERE iu.is_organization_account
        AND lower(iu.email) IS DISTINCT FROM lower(NEW.email)
    ) THEN
      RAISE EXCEPTION 'another account is already the Organization account'
        USING ERRCODE = 'unique_violation';
    END IF;
  ELSE
    -- Likewise, a profile with this invite's email is the same person.
    IF EXISTS (
      SELECT 1 FROM public.user_profiles up
      WHERE up.is_organization_account
        AND lower(up.email) IS DISTINCT FROM lower(NEW.email)
    ) THEN
      RAISE EXCEPTION 'another account is already the Organization account'
        USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER guard_one_organization_account
  BEFORE INSERT OR UPDATE OF is_organization_account ON "user_profiles"
  FOR EACH ROW EXECUTE FUNCTION public.guard_one_organization_account();
--> statement-breakpoint
CREATE TRIGGER guard_one_organization_account
  BEFORE INSERT OR UPDATE OF is_organization_account ON "invited_users"
  FOR EACH ROW EXECUTE FUNCTION public.guard_one_organization_account();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_one_organization_account() FROM PUBLIC, anon, authenticated;
