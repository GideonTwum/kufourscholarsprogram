/**
 * Panel dashboard candidate list: regular interview applicants + published
 * university special invitees. Pure helpers — no DB side effects.
 */

import { PANEL_INTERVIEW_STATUSES } from "./panel-applications.js";
import { UNIVERSITY_INVITEE_LABEL } from "./director-interview-invitees.js";
import { formatAssignedBatchLabel } from "./director-interview-assignment.js";

export const PANEL_CANDIDATE_TYPES = Object.freeze({
  APPLICANT: "applicant",
  SPECIAL_INVITEE: "special_invitee",
});

export const PANEL_CANDIDATE_TYPE_FILTERS = Object.freeze([
  "all",
  "applicant",
  "special_invitee",
]);

export const PANEL_EVALUATION_FILTERS = Object.freeze([
  "all",
  "pending",
  "evaluated",
]);

export const PANEL_CANDIDATE_TYPE_LABELS = Object.freeze({
  applicant: "Regular Applicant",
  special_invitee: "University Special Invitee",
});

/**
 * Invitees eligible for panel review once their batch has been published.
 * Draft/unpublished invitees stay hidden. Cancelled-batch invitees are excluded
 * when slot status is provided (or embedded on the invitee row).
 */
export function isSpecialInviteeEligibleForPanel(invitee, slot = null) {
  if (!invitee?.id) return false;
  if (!invitee.interview_slot_id) return false;
  if (!invitee.published_at) return false;
  const resolvedSlot = slot || invitee.slot || null;
  const status = resolvedSlot?.status || invitee.slot_status || null;
  if (status && status === "cancelled") return false;
  return true;
}

export function normalizePanelSearchQuery(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function parsePanelCandidateFilters(input = {}) {
  const q = normalizePanelSearchQuery(input.q ?? input.search ?? "");
  let candidateType = String(input.candidate_type ?? input.type ?? "all").toLowerCase();
  if (!PANEL_CANDIDATE_TYPE_FILTERS.includes(candidateType)) candidateType = "all";
  let evaluation = String(input.evaluation ?? input.eval ?? "all").toLowerCase();
  if (!PANEL_EVALUATION_FILTERS.includes(evaluation)) evaluation = "all";
  const batchId = String(input.batch ?? input.batch_id ?? "").trim() || null;
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);
  const pageSizeRaw = Number.parseInt(input.page_size ?? input.pageSize, 10);
  const pageSize = Math.min(100, Math.max(1, Number.isFinite(pageSizeRaw) ? pageSizeRaw : 50));
  return { q, candidateType, evaluation, batchId, page, pageSize };
}

export function buildPanelListHref(filters = {}) {
  const parsed = parsePanelCandidateFilters(filters);
  const params = new URLSearchParams();
  if (parsed.q) params.set("q", parsed.q);
  if (parsed.candidateType !== "all") params.set("type", parsed.candidateType);
  if (parsed.evaluation !== "all") params.set("eval", parsed.evaluation);
  if (parsed.batchId) params.set("batch", parsed.batchId);
  if (parsed.page > 1) params.set("page", String(parsed.page));
  const qs = params.toString();
  return qs ? `/panel?${qs}` : "/panel";
}

function slotLabel(slot) {
  if (!slot) return null;
  return formatAssignedBatchLabel(slot) || slot.batch_name || null;
}

/**
 * Present a regular application row for the panel list.
 * @param {object} app
 * @param {{ slotsById?: Record<string, object>, evaluationScore?: number|null }} opts
 */
export function presentPanelApplicantCandidate(app, { slotsById = {}, evaluationScore = null } = {}) {
  const slotId = app?.interview_slot_id || app?.allocation_interview_slot_id || null;
  const slot = slotId ? slotsById[slotId] : null;
  const fullName = app?.profiles?.full_name || app?.full_name || "Unknown Applicant";
  const email = (app?.profiles?.email || app?.email || "").trim() || null;
  const university = app?.university || app?.institution || null;
  const programme =
    app?.programme_of_study || app?.programme || app?.course_of_study || null;
  return {
    id: app.id,
    candidate_type: PANEL_CANDIDATE_TYPES.APPLICANT,
    candidate_type_label: PANEL_CANDIDATE_TYPE_LABELS.applicant,
    application_id: app.id,
    special_invitee_id: null,
    full_name: fullName,
    email,
    university,
    programme_of_study: programme,
    interview_slot_id: slotId,
    interview_batch_label: slotLabel(slot),
    interview_format: app?.interview_format || null,
    status: app?.status || null,
    evaluated: evaluationScore != null,
    evaluation_score: evaluationScore,
    href: `/panel/${app.id}`,
    search_blob: [
      fullName,
      app.id,
      university,
      email,
      programme,
      slotLabel(slot),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  };
}

/**
 * Present a published special invitee for the panel list.
 * Never includes access tokens or invitation delivery internals.
 */
export function presentPanelInviteeCandidate(invitee, { slotsById = {}, evaluationScore = null } = {}) {
  const slotId = invitee?.interview_slot_id || null;
  const slot = slotId ? slotsById[slotId] : null;
  const fullName = invitee?.full_name || "University Special Invitee";
  const email = (invitee?.email || "").trim() || null;
  const university = invitee?.university || null;
  const programme = invitee?.programme_of_study || null;
  return {
    id: invitee.id,
    candidate_type: PANEL_CANDIDATE_TYPES.SPECIAL_INVITEE,
    candidate_type_label: PANEL_CANDIDATE_TYPE_LABELS.special_invitee,
    application_id: null,
    special_invitee_id: invitee.id,
    full_name: fullName,
    email,
    university,
    programme_of_study: programme,
    interview_slot_id: slotId,
    interview_batch_label: slotLabel(slot),
    interview_format: invitee?.interview_format || null,
    status: "published_invitee",
    evaluated: evaluationScore != null,
    evaluation_score: evaluationScore,
    href: `/panel/invitee/${invitee.id}`,
    search_blob: [
      fullName,
      invitee.id,
      university,
      email,
      programme,
      slotLabel(slot),
      UNIVERSITY_INVITEE_LABEL,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  };
}

export function candidateMatchesSearch(candidate, q) {
  if (!q) return true;
  return String(candidate.search_blob || "").includes(q);
}

export function filterPanelCandidates(candidates, filters = {}) {
  const parsed = parsePanelCandidateFilters(filters);
  let rows = Array.isArray(candidates) ? [...candidates] : [];

  if (parsed.candidateType !== "all") {
    rows = rows.filter((row) => row.candidate_type === parsed.candidateType);
  }
  if (parsed.evaluation === "pending") {
    rows = rows.filter((row) => !row.evaluated);
  } else if (parsed.evaluation === "evaluated") {
    rows = rows.filter((row) => row.evaluated);
  }
  if (parsed.batchId) {
    rows = rows.filter((row) => row.interview_slot_id === parsed.batchId);
  }
  if (parsed.q) {
    rows = rows.filter((row) => candidateMatchesSearch(row, parsed.q));
  }

  rows.sort((a, b) => {
    const nameCmp = String(a.full_name || "").localeCompare(String(b.full_name || ""), undefined, {
      sensitivity: "base",
    });
    if (nameCmp !== 0) return nameCmp;
    return String(a.id).localeCompare(String(b.id));
  });

  const total = rows.length;
  const start = (parsed.page - 1) * parsed.pageSize;
  const pageRows = rows.slice(start, start + parsed.pageSize);

  return {
    candidates: pageRows,
    total,
    page: parsed.page,
    page_size: parsed.pageSize,
    total_pages: Math.max(1, Math.ceil(total / parsed.pageSize)),
    filters: parsed,
    counts: {
      all: candidates.length,
      filtered: total,
      applicants: candidates.filter((c) => c.candidate_type === PANEL_CANDIDATE_TYPES.APPLICANT)
        .length,
      special_invitees: candidates.filter(
        (c) => c.candidate_type === PANEL_CANDIDATE_TYPES.SPECIAL_INVITEE
      ).length,
      pending: candidates.filter((c) => !c.evaluated).length,
      evaluated: candidates.filter((c) => c.evaluated).length,
    },
  };
}

export function panelEmptyStateMessage(filters = {}, totalAuthorized = 0) {
  const parsed = parsePanelCandidateFilters(filters);
  const hasFilters =
    Boolean(parsed.q) ||
    parsed.candidateType !== "all" ||
    parsed.evaluation !== "all" ||
    Boolean(parsed.batchId);

  if (totalAuthorized === 0) {
    return {
      title: "No interview candidates yet",
      detail:
        "Check back when the Director publishes interview batches. University special invitees appear here only after their batch is published.",
    };
  }
  if (hasFilters) {
    return {
      title: "No candidates match your filters",
      detail: "Try clearing search or filters to see the full authorized candidate list.",
    };
  }
  return {
    title: "No interview candidates yet",
    detail: "Check back later when applicants are scheduled for interview.",
  };
}

export { PANEL_INTERVIEW_STATUSES };
