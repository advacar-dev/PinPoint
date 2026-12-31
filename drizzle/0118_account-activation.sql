-- Account activation: an account becomes active when its email address is
-- confirmed. Until then it is a plain guest; the invite's role, name, machines
-- and issues, and past guest reports, join it at that moment.
--
-- handle_new_user's claim steps (0117) move unchanged into
-- claim_account_history, which runs on insert for an already-confirmed account
-- and on confirmation otherwise. supabase/seed.sql carries the same bodies.
--
-- Rollback: a new migration that restores 0117's handle_new_user and replaces
-- the two handle_user_* bodies with RETURN NEW. (Dropping a trigger on
-- auth.users needs ownership of that table, which migrations do not have.)
--
-- Stop before changing anything if this role cannot do what the functions need.
DO $$
BEGIN
  IF NOT (
    has_table_privilege('auth.users', 'SELECT')
    AND has_table_privilege('auth.users', 'TRIGGER')
    AND has_table_privilege('auth.identities', 'SELECT')
    AND has_table_privilege('auth.identities', 'DELETE')
  ) THEN
    RAISE EXCEPTION 'migration role lacks a privilege on auth.users or auth.identities';
  END IF;
END;
$$;
--> statement-breakpoint
-- Gives an account what was waiting for its email address: the invite's role,
-- name, Organization mark, machines and issues, and past guest reports.
CREATE OR REPLACE FUNCTION public.claim_account_history(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_email text;
  v_metadata jsonb;
  v_invited public.invited_users%ROWTYPE;
  v_invited_user_id uuid;
  v_derived boolean;
  v_guest_issue_ids text[];
BEGIN
  SELECT au.email::text, au.raw_user_meta_data
  INTO v_email, v_metadata
  FROM auth.users au
  WHERE au.id = p_user_id AND au.email_confirmed_at IS NOT NULL;

  -- Without a profile there is nothing to attach to. ensureUserProfile creates
  -- a missing profile and claims for it on the person's next visit.
  IF v_email IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_profiles up WHERE up.id = p_user_id
  ) THEN
    RETURN;
  END IF;

  SELECT * INTO v_invited
  FROM public.invited_users
  WHERE lower(email) = lower(v_email)
  LIMIT 1;
  v_invited_user_id := v_invited.id;

  IF v_invited_user_id IS NOT NULL THEN
    -- The admin who sent the invite named this person; that beats a name
    -- derived from a provider, but not one the person typed themselves.
    SELECT d.derived INTO v_derived
    FROM public.derive_profile_name(v_metadata, v_email) d;

    -- Same lock as guard_one_organization_account, taken before the NOT EXISTS
    -- below, so a concurrent mark cannot slip in between check and update.
    IF v_invited.is_organization_account THEN
      PERFORM pg_advisory_xact_lock(hashtext('pinpoint.organization_account'));
    END IF;

    UPDATE public.user_profiles
    SET
      role = v_invited.role,
      first_name = CASE WHEN v_derived THEN v_invited.first_name ELSE first_name END,
      last_name = CASE WHEN v_derived THEN v_invited.last_name ELSE last_name END,
      -- Dropped, rather than failing the signup, if a profile already holds
      -- the mark: guard_one_organization_account normally makes that impossible.
      is_organization_account = v_invited.is_organization_account
        AND NOT EXISTS (
          SELECT 1 FROM public.user_profiles up WHERE up.is_organization_account
        )
    WHERE id = p_user_id;
  END IF;

  -- Transfer guest issues to the account, and make the account the
  -- reporter on those issues' machine-timeline issue_opened events: add the
  -- `reporter` person-reference and author_id (where unset) an account-backed
  -- open carries, and drop the typed guestReporterName it replaces
  -- (PP-0fg0.3). Mirrored by
  -- ensureUserProfile → attachSignedUpGuestReporter.
  WITH transferred AS (
    UPDATE public.issues
    SET
      reported_by = p_user_id,
      reporter_name = NULL,
      reporter_email = NULL
    WHERE lower(reporter_email) = lower(v_email)
      AND reported_by IS NULL
      AND invited_reported_by IS NULL
    RETURNING id
  )
  SELECT COALESCE(array_agg(id::text), '{}')
  INTO v_guest_issue_ids
  FROM transferred;

  IF cardinality(v_guest_issue_ids) > 0 THEN
    INSERT INTO public.timeline_event_people (event_id, role, user_id)
    SELECT te.id, 'reporter', p_user_id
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
      author_id = COALESCE(te.author_id, p_user_id)
    WHERE te.source_type = 'issue'
      AND te.event_data->>'kind' = 'issue_opened'
      AND te.event_data->>'issueId' = ANY (v_guest_issue_ids)
      AND (
        te.event_data->>'guestReporterName' IS NOT NULL
        OR te.author_id IS NULL
      );
  END IF;

  -- Convert the invite
  IF v_invited_user_id IS NOT NULL THEN
    UPDATE public.machines
    SET
      owner_id = p_user_id,
      invited_owner_id = NULL
    WHERE invited_owner_id = v_invited_user_id;

    UPDATE public.issues
    SET
      reported_by = p_user_id,
      invited_reported_by = NULL,
      reporter_name = NULL,
      reporter_email = NULL
    WHERE invited_reported_by = v_invited_user_id;

    -- Must run BEFORE the invited_users DELETE: the ON DELETE RESTRICT FK on
    -- timeline_event_people.invited_id makes the delete fail otherwise (PP-tv9l).
    UPDATE public.timeline_event_people
    SET
      user_id = p_user_id,
      invited_id = NULL
    WHERE invited_id = v_invited_user_id;

    DELETE FROM public.invited_users
    WHERE id = v_invited_user_id;
  END IF;
END;
$function$;
--> statement-breakpoint
-- Every new account starts as a guest with default preferences.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_first_name text;
  v_last_name text;
BEGIN
  -- Derive a usable name. Was COALESCE(...->>'first_name', ''), which no OAuth
  -- provider ever satisfies (PP-if48).
  SELECT d.first_name, d.last_name
  INTO v_first_name, v_last_name
  FROM public.derive_profile_name(NEW.raw_user_meta_data, NEW.email::text) d;

  INSERT INTO public.user_profiles (
    id, email, first_name, last_name, avatar_url, role
  )
  VALUES (
    NEW.id,
    lower(NEW.email),
    v_first_name,
    v_last_name,
    NEW.raw_user_meta_data->>'avatar_url',
    'guest'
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

  IF NEW.email_confirmed_at IS NOT NULL THEN
    PERFORM public.claim_account_history(NEW.id);
  END IF;

  RETURN NEW;
END;
$function$;
--> statement-breakpoint
-- Runs as an account's email address becomes confirmed. Only sign-in methods
-- that belong to the address carry over into the active account.
CREATE OR REPLACE FUNCTION public.handle_user_confirming()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- A provider vouches only for the address it reports.
  IF EXISTS (
    SELECT 1 FROM auth.identities i
    WHERE i.user_id = NEW.id
      AND i.provider NOT IN ('email', 'phone')
      AND COALESCE((i.identity_data->>'email_verified')::boolean, false)
      AND lower(i.identity_data->>'email') IS DISTINCT FROM lower(NEW.email)
  ) THEN
    RAISE EXCEPTION 'provider email does not match the account email'
      USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM auth.identities i
  WHERE i.user_id = NEW.id
    AND i.provider NOT IN ('email', 'phone')
    AND NOT COALESCE((i.identity_data->>'email_verified')::boolean, false);

  -- An emailed link activates the account; the person then chooses a password.
  -- Accounts created already confirmed (admin API, seeds) were never emailed
  -- and keep theirs.
  IF OLD.confirmation_sent_at IS NOT NULL OR OLD.recovery_sent_at IS NOT NULL THEN
    NEW.encrypted_password := NULL;
  END IF;

  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.handle_user_confirmed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.claim_account_history(NEW.id);
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.claim_account_history(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.handle_user_confirming() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.handle_user_confirmed() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER on_auth_user_confirming
  BEFORE UPDATE OF email_confirmed_at ON auth.users
  FOR EACH ROW
  WHEN (OLD.email_confirmed_at IS NULL AND NEW.email_confirmed_at IS NOT NULL)
  EXECUTE FUNCTION public.handle_user_confirming();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER on_auth_user_confirmed
  AFTER UPDATE OF email_confirmed_at ON auth.users
  FOR EACH ROW
  WHEN (OLD.email_confirmed_at IS NULL AND NEW.email_confirmed_at IS NOT NULL)
  EXECUTE FUNCTION public.handle_user_confirmed();
