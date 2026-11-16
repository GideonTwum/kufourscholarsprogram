/**
 * Server-side loader for the panel candidate list (applications + invitees).
 */

import { PANEL_INTERVIEW_STATUSES } from "./panel-applications.js";
import {
  INTERVIEW_INVITEES_TABLE,
  isMissingInviteeRelation,
} from "./director-interview-invitees.js";
import { INTERVIEW_SLOTS_TABLE } from "./director-interview-batches.js";
import {
  filterPanelCandidates,
  isSpecialInviteeEligibleForPanel,
  parsePanelCandidateFilters,
  presentPanelApplicantCandidate,
  presentPanelInviteeCandidate,
} from "./panel-candidates.js";
import { isMissingEvaluationInviteeColumn } from "./panel-interview-evaluation.js";

async function loadSlotsById(admin) {
  const { data, error } = await admin
    .from(INTERVIEW_SLOTS_TABLE)
    .select("id, batch_name, interview_date, interview_time, end_time, status, location");
  if (error) {
    console.error("[panel-candidates] slots load failed:", error.message);
    return {};
  }
  return Object.fromEntries((data || []).map((slot) => [slot.id, slot]));
}

async function loadPanelApplications(admin) {
  const { data, error } = await admin
    .from("applications")
    .select("*, profiles!applications_user_id_fkey(full_name, email)")
    .in("status", PANEL_INTERVIEW_STATUSES)
    .order("submitted_at", { ascending: false });

  if (!error) return { applications: data || [], error: null };

  console.error("[panel-candidates] embed query failed:", error.message);
  const { data: fallback, error: fallbackError } = await admin
    .from("applications")
    .select("*")
    .in("status", PANEL_INTERVIEW_STATUSES)
    .order("submitted_at", { ascending: false });

  if (fallbackError) return { applications: [], error: fallbackError };
  return { applications: fallback || [], error: null };
}

async function loadEligibleInvitees(admin) {
  const { data, error } = await admin
    .from(INTERVIEW_INVITEES_TABLE)
    .select(
      "id, full_name, university, email, programme_of_study, interview_slot_id, interview_format, published_at"
    )
    .not("published_at", "is", null)
    .not("interview_slot_id", "is", null)
    .order("full_name", { ascending: true });

  if (error) {
    if (isMissingInviteeRelation(error)) {
      return { invitees: [], unavailable: true, error: null };
    }
    return { invitees: [], unavailable: false, error };
  }

  return { invitees: data || [], unavailable: false, error: null };
}

async function loadEvaluatorScores(admin, evaluatorId) {
  if (!evaluatorId) {
    return { byApplicationId: {}, byInviteeId: {}, inviteeColumnReady: true };
  }

  const withInvitee = await admin
    .from("interview_evaluations")
    .select("application_id, special_invitee_id, total_weighted_score")
    .eq("evaluator_id", evaluatorId);

  if (!withInvitee.error) {
    const byApplicationId = {};
    const byInviteeId = {};
    for (const row of withInvitee.data || []) {
      if (row.application_id) byApplicationId[row.application_id] = row.total_weighted_score;
      if (row.special_invitee_id) byInviteeId[row.special_invitee_id] = row.total_weighted_score;
    }
    return { byApplicationId, byInviteeId, inviteeColumnReady: true };
  }

  if (!isMissingEvaluationInviteeColumn(withInvitee.error)) {
    console.error("[panel-candidates] evaluations load failed:", withInvitee.error.message);
    return { byApplicationId: {}, byInviteeId: {}, inviteeColumnReady: false };
  }

  const legacy = await admin
    .from("interview_evaluations")
    .select("application_id, total_weighted_score")
    .eq("evaluator_id", evaluatorId);

  if (legacy.error) {
    console.error("[panel-candidates] legacy evaluations load failed:", legacy.error.message);
    return { byApplicationId: {}, byInviteeId: {}, inviteeColumnReady: false };
  }

  const byApplicationId = {};
  for (const row of legacy.data || []) {
    if (row.application_id) byApplicationId[row.application_id] = row.total_weighted_score;
  }
  return { byApplicationId, byInviteeId: {}, inviteeColumnReady: false };
}

/**
 * Load the full authorized candidate set, then filter/paginate in memory.
 * Panel cohorts are modest; searching the complete set avoids page-local misses.
 */
export async function loadPanelCandidates(admin, { evaluatorId, filters = {} } = {}) {
  const parsed = parsePanelCandidateFilters(filters);
  const [slotsById, appsResult, inviteesResult, evals] = await Promise.all([
    loadSlotsById(admin),
    loadPanelApplications(admin),
    loadEligibleInvitees(admin),
    loadEvaluatorScores(admin, evaluatorId),
  ]);

  if (appsResult.error) {
    return { ok: false, error: appsResult.error.message || "Failed to load applications" };
  }
  if (inviteesResult.error) {
    return {
      ok: false,
      error: inviteesResult.error.message || "Failed to load special invitees",
    };
  }

  const applicants = (appsResult.applications || []).map((app) =>
    presentPanelApplicantCandidate(app, {
      slotsById,
      evaluationScore: evals.byApplicationId[app.id] ?? null,
    })
  );

  const invitees = (inviteesResult.invitees || [])
    .filter((row) =>
      isSpecialInviteeEligibleForPanel(row, slotsById[row.interview_slot_id] || null)
    )
    .map((row) =>
      presentPanelInviteeCandidate(row, {
        slotsById,
        evaluationScore: evals.byInviteeId[row.id] ?? null,
      })
    );

  const all = [...applicants, ...invitees];
  const filtered = filterPanelCandidates(all, parsed);

  const batches = Object.values(slotsById)
    .filter((slot) => (slot.status || "scheduled") !== "cancelled")
    .map((slot) => ({
      id: slot.id,
      label: formatBatchOptionLabel(slot),
      batch_name: slot.batch_name || "Batch",
      interview_date: slot.interview_date || null,
    }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));

  return {
    ok: true,
    ...filtered,
    batches,
    invitees_unavailable: inviteesResult.unavailable === true,
    invitee_evaluations_ready: evals.inviteeColumnReady,
    // Backward-compatible shape for any callers expecting applications only
    applications: appsResult.applications || [],
  };
}

function formatBatchOptionLabel(slot) {
  const parts = [slot.batch_name || "Batch", slot.interview_date].filter(Boolean);
  return parts.join(" · ");
}
