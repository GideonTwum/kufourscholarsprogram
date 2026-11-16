-- Forward-only: allow panel interview_evaluations for university special invitees
-- without inventing application rows. Does NOT modify applications or assignments.
-- Do not apply to production automatically.

ALTER TABLE public.interview_evaluations
  ALTER COLUMN application_id DROP NOT NULL;

ALTER TABLE public.interview_evaluations
  ADD COLUMN IF NOT EXISTS special_invitee_id uuid
    REFERENCES public.interview_special_invitees(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'interview_evaluations_subject_check'
  ) THEN
    ALTER TABLE public.interview_evaluations
      ADD CONSTRAINT interview_evaluations_subject_check
      CHECK (
        (application_id IS NOT NULL AND special_invitee_id IS NULL)
        OR (application_id IS NULL AND special_invitee_id IS NOT NULL)
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS interview_evaluations_evaluator_application_uidx
  ON public.interview_evaluations (evaluator_id, application_id)
  WHERE application_id IS NOT NULL AND evaluator_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS interview_evaluations_evaluator_invitee_uidx
  ON public.interview_evaluations (evaluator_id, special_invitee_id)
  WHERE special_invitee_id IS NOT NULL AND evaluator_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_interview_evaluations_special_invitee
  ON public.interview_evaluations (special_invitee_id)
  WHERE special_invitee_id IS NOT NULL;

COMMENT ON COLUMN public.interview_evaluations.special_invitee_id IS
  'University special invitee subject when application_id is null. Exactly one of application_id or special_invitee_id must be set.';

-- Panel may read own evaluations for published special invitees (or any own row).
DROP POLICY IF EXISTS "Panel can read evaluations for interview apps" ON public.interview_evaluations;
CREATE POLICY "Panel can read evaluations for interview apps"
  ON public.interview_evaluations
  FOR SELECT
  USING (
    public.is_panel()
    AND (
      evaluator_id = auth.uid()
      OR (
        application_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.applications a
          WHERE a.id = interview_evaluations.application_id
            AND a.status IN (
              'called_for_interview',
              'interview',
              'interview_review_pending'
            )
        )
      )
    )
  );

-- Inserts: active panel only; subject must be an interview applicant OR published invitee.
DROP POLICY IF EXISTS "Panel can insert own evaluations" ON public.interview_evaluations;
CREATE POLICY "Panel can insert own evaluations"
  ON public.interview_evaluations
  FOR INSERT
  WITH CHECK (
    evaluator_id = auth.uid()
    AND public.is_active_panel()
    AND (
      (
        application_id IS NOT NULL
        AND special_invitee_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.applications a
          WHERE a.id = application_id
            AND a.status IN ('called_for_interview', 'interview', 'interview_review_pending')
        )
      )
      OR (
        special_invitee_id IS NOT NULL
        AND application_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.interview_special_invitees i
          JOIN public.interview_slots s ON s.id = i.interview_slot_id
          WHERE i.id = special_invitee_id
            AND i.published_at IS NOT NULL
            AND i.interview_slot_id IS NOT NULL
            AND COALESCE(s.status, 'scheduled') <> 'cancelled'
        )
      )
    )
  );

-- Panel members cannot SELECT invitee rows via RLS (director-managed).
-- Panel APIs use the service-role Admin client for invitee visibility.
