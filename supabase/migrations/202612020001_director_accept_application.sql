-- Restore final programme acceptance.
--
-- Cause: 202608060001 made protect_profile_privileged_columns() reject every
-- role/class_name change unless auth.role() = 'service_role'. accept_application()
-- runs under the Director's 'authenticated' JWT, so it always fails with
-- P0001 "Changing profile role is not allowed".
--
-- Fix: a service_role-only function, called by the update-status API after it has
-- authenticated the Director. The protection trigger is NOT changed or bypassed.
--
-- Apply BEFORE deploying the matching application code. No table data is changed.
-- Rollback: DROP FUNCTION public.director_accept_application(uuid, uuid, text, text);

BEGIN;

CREATE OR REPLACE FUNCTION public.director_accept_application(
  p_actor_id uuid,
  p_application_id uuid,
  p_class_name text,
  p_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_status text;
  v_role text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = p_actor_id
      AND role = 'director'
      AND COALESCE(is_active, true) = true
  ) THEN
    RAISE EXCEPTION 'Active director required' USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(p_class_name), '') IS NULL THEN
    RAISE EXCEPTION 'class_name is required' USING ERRCODE = '22023';
  END IF;

  -- Row lock serialises concurrent acceptances and competing status changes.
  SELECT user_id, status
  INTO v_user_id, v_status
  FROM public.applications
  WHERE id = p_application_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Application not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_status = 'accepted' THEN
    RAISE EXCEPTION 'Application already accepted' USING ERRCODE = 'KSP01';
  END IF;

  -- Same rule as STATUS_TRANSITIONS: only a completed interview may be accepted.
  IF v_status IS DISTINCT FROM 'interview' THEN
    RAISE EXCEPTION 'Interview not complete' USING ERRCODE = 'KSP02';
  END IF;

  SELECT role
  INTO v_role
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  -- Never turn a staff account into a scholar.
  IF v_role IS NULL OR v_role NOT IN ('applicant', 'scholar') THEN
    RAISE EXCEPTION 'Applicant profile missing or not eligible' USING ERRCODE = 'KSP03';
  END IF;

  UPDATE public.profiles
  SET role = 'scholar', class_name = btrim(p_class_name)
  WHERE id = v_user_id;

  UPDATE public.applications
  SET
    status = 'accepted',
    director_notes = COALESCE(p_notes, director_notes),
    rejection_reason = NULL,
    updated_at = now()
  WHERE id = p_application_id;
END;
$$;

COMMENT ON FUNCTION public.director_accept_application(uuid, uuid, text, text) IS
  'Atomic final programme acceptance. service_role only; the API authenticates the Director and passes p_actor_id.';

-- Supabase default privileges grant EXECUTE to anon/authenticated, so revoke explicitly.
REVOKE ALL ON FUNCTION public.director_accept_application(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.director_accept_application(uuid, uuid, text, text)
  TO service_role;

-- Retire the broken RPC: it has no status or is_active check and is currently
-- executable by anon and authenticated.
REVOKE ALL ON FUNCTION public.accept_application(uuid, text, text)
  FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
