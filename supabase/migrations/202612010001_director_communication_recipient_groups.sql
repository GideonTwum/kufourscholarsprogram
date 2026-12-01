-- Forward-only: saved Director communication recipient groups + invitee_id on recipients.
-- Does NOT mutate applications, enrolments, or interview assignments.
-- Do not apply to production automatically.

-- 1) Persist invitee identity on communication recipient snapshots (additive).
ALTER TABLE public.director_communication_recipients
  ADD COLUMN IF NOT EXISTS invitee_id uuid
    REFERENCES public.interview_special_invitees(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_director_comm_recipients_invitee
  ON public.director_communication_recipients (invitee_id)
  WHERE invitee_id IS NOT NULL;

COMMENT ON COLUMN public.director_communication_recipients.invitee_id IS
  'University special invitee subject when application_id is null. Additive; existing applicant rows unchanged.';

-- 2) Saved recipient groups (director-managed; service_role writes via Admin API).
CREATE TABLE IF NOT EXISTS public.director_communication_recipient_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT director_communication_recipient_groups_name_len
    CHECK (char_length(btrim(name)) >= 2 AND char_length(name) <= 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS director_communication_recipient_groups_name_uidx
  ON public.director_communication_recipient_groups (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.director_communication_recipient_group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL
    REFERENCES public.director_communication_recipient_groups(id) ON DELETE CASCADE,
  application_id uuid REFERENCES public.applications(id) ON DELETE CASCADE,
  invitee_id uuid REFERENCES public.interview_special_invitees(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT director_comm_group_members_subject_check
    CHECK (
      (application_id IS NOT NULL AND invitee_id IS NULL)
      OR (application_id IS NULL AND invitee_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS director_comm_group_members_app_uidx
  ON public.director_communication_recipient_group_members (group_id, application_id)
  WHERE application_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS director_comm_group_members_invitee_uidx
  ON public.director_communication_recipient_group_members (group_id, invitee_id)
  WHERE invitee_id IS NOT NULL;

ALTER TABLE public.director_communication_recipient_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.director_communication_recipient_group_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Directors read recipient groups"
  ON public.director_communication_recipient_groups;
CREATE POLICY "Directors read recipient groups"
  ON public.director_communication_recipient_groups
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role = 'director'
        AND COALESCE(p.is_active, true) = true
    )
  );

DROP POLICY IF EXISTS "Directors read recipient group members"
  ON public.director_communication_recipient_group_members;
CREATE POLICY "Directors read recipient group members"
  ON public.director_communication_recipient_group_members
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role = 'director'
        AND COALESCE(p.is_active, true) = true
    )
  );

-- Writes remain Admin/service_role only (same pattern as director_communications).

COMMENT ON TABLE public.director_communication_recipient_groups IS
  'Named Director communication recipient sets. Deleting a group never deletes applicants.';

COMMENT ON TABLE public.director_communication_recipient_group_members IS
  'Stable member IDs for recipient groups. Exactly one of application_id or invitee_id.';
