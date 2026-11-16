/**
 * Shared interview rubric + evaluation payload helpers for panel scoring.
 * Supports regular applications and university special invitees.
 */

export const INTERVIEW_CRITERIA = Object.freeze([
  { key: "appearance_personality", label: "Appearance / Personality", weight: 5 },
  { key: "leadership_qualities", label: "Demonstrated leadership qualities", weight: 30 },
  { key: "writing_skills", label: "Writing Skills", weight: 10 },
  { key: "global_orientation", label: "Global orientation", weight: 5 },
  { key: "inter_personal_skills", label: "Inter-personal skills", weight: 10 },
  { key: "communication_skills", label: "Communication skills", weight: 10 },
  { key: "initiative", label: "Initiative", weight: 10 },
  { key: "integrity", label: "Integrity", weight: 10 },
  { key: "patriotism", label: "Patriotism", weight: 10 },
]);

export const SCORE_OPTIONS = Object.freeze([
  { value: 1, label: "1 (Low)" },
  { value: 2, label: "2" },
  { value: 3, label: "3" },
  { value: 4, label: "4" },
  { value: 5, label: "5 (High)" },
]);

export function computeWeightedInterviewScore(scores = {}) {
  const total = INTERVIEW_CRITERIA.reduce((sum, c) => {
    const s = scores[c.key];
    if (s == null || s === "") return sum;
    const n = Number(s);
    if (!Number.isFinite(n) || n < 1 || n > 5) return sum;
    return sum + (n / 5) * c.weight;
  }, 0);
  return Math.round(total * 100) / 100;
}

export function validateInterviewScorePayload(body = {}) {
  const scores = {};
  let scored = 0;
  for (const c of INTERVIEW_CRITERIA) {
    const raw = body[c.key];
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      return { ok: false, error: `${c.label} must be an integer from 1 to 5.` };
    }
    scores[c.key] = n;
    scored += 1;
  }
  if (scored === 0) {
    return { ok: false, error: "Enter at least one criterion score before saving." };
  }
  const notes = body.notes != null ? String(body.notes).slice(0, 4000) : "";
  return {
    ok: true,
    scores,
    notes,
    total_weighted_score: computeWeightedInterviewScore(scores),
  };
}

export function presentPanelEvaluation(row) {
  if (!row) return null;
  const scores = {};
  for (const c of INTERVIEW_CRITERIA) {
    scores[c.key] = row[c.key] ?? null;
  }
  return {
    id: row.id,
    application_id: row.application_id || null,
    special_invitee_id: row.special_invitee_id || null,
    evaluator_id: row.evaluator_id || null,
    evaluator_name_snapshot: row.evaluator_name_snapshot || null,
    evaluator_email_snapshot: row.evaluator_email_snapshot || null,
    total_weighted_score: row.total_weighted_score ?? null,
    notes: row.notes || "",
    scores,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

export function isMissingEvaluationInviteeColumn(error) {
  const text = `${error?.code || ""} ${error?.message || ""} ${error?.details || ""}`;
  return (
    /special_invitee_id/i.test(text) ||
    /42703|PGRST204/i.test(text) ||
    /column .* does not exist/i.test(text)
  );
}
