/**
 * Custom multi-recipient selection for Director Communications.
 * IDs only — never trusts client-supplied emails.
 * Does not mutate application statuses or interview assignments.
 */

import { createHash } from "node:crypto";
import {
  applyDirectorOperationalScope,
  chunkIdsForInFilter,
} from "./director-application-scope.js";
import { classifyDirectorApplications } from "./director-application-workflow.js";
import { loadDirectorAssignmentWorkflowMeta } from "./director-assignment-workflow-meta.js";
import {
  applicantSelectionKey,
  inviteeSelectionKey,
  parseSelectionKeys,
  INTERVIEW_INVITEES_TABLE,
  UNIVERSITY_INVITEE_LABEL,
  isMissingInviteeRelation,
} from "./director-interview-invitees.js";
import { INTERVIEW_SLOTS_TABLE } from "./director-interview-batches.js";
import { formatAssignedBatchLabel } from "./director-interview-assignment.js";
import {
  buildInviteeRecipientDescriptors,
  buildRecipientDescriptors,
  finalizeCommunicationRecipients,
} from "./director-communications.js";

export const CUSTOM_SELECTION_AUDIENCE = "custom_selection";
export const CUSTOM_SELECTION_MAX_RECIPIENTS = 500;
export const CUSTOM_SELECTION_PAGE_SIZE_DEFAULT = 25;
export const CUSTOM_SELECTION_PAGE_SIZE_MAX = 50;

/** Extended select for picker / custom resolve (drafts still excluded by scope). */
export const CUSTOM_SELECTION_APPLICATION_SELECT =
  "id, user_id, status, full_name, university, program, year_of_study, interview_slot_id, profiles!applications_user_id_fkey(full_name, email)";

export const CUSTOM_SELECTION_INVITEE_SELECT =
  "id, full_name, university, email, email_normalized, programme_of_study, interview_slot_id, source_type, published_at, invitation_sent_at";

/** Eligible special invitees for communications: published/sent and not on cancelled batches. */
export function isEligibleCommunicationInvitee(row, slotsById = {}) {
  if (!row) return false;
  if (!(row.published_at || row.invitation_sent_at)) return false;
  const slot = row.interview_slot_id ? slotsById[row.interview_slot_id] : null;
  if (slot && (slot.status || "") === "cancelled") return false;
  return true;
}

export function normalizeSelectionKeys(rawKeys = []) {
  const { application_ids, invitee_ids } = parseSelectionKeys(rawKeys);
  const keys = [
    ...application_ids.map((id) => applicantSelectionKey(id)),
    ...invitee_ids.map((id) => inviteeSelectionKey(id)),
  ];
  return [...new Set(keys.filter(Boolean))].sort();
}

export function parseSelectionKeysFromBody(body = {}) {
  let raw = [];
  if (Array.isArray(body.selection_keys)) {
    raw = body.selection_keys;
  } else if (typeof body.selection_keys === "string" && body.selection_keys.trim()) {
    try {
      const parsed = JSON.parse(body.selection_keys);
      if (Array.isArray(parsed)) raw = parsed;
    } catch {
      raw = String(body.selection_keys)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } else {
    const appIds = Array.isArray(body.application_ids) ? body.application_ids : [];
    const inviteeIds = Array.isArray(body.invitee_ids) ? body.invitee_ids : [];
    raw = [
      ...appIds.map((id) => applicantSelectionKey(id)),
      ...inviteeIds.map((id) => inviteeSelectionKey(id)),
    ];
  }
  return normalizeSelectionKeys(raw);
}

/** @deprecated Keys-only helper — prefer fingerprintRecipientSnapshot for preview/send freeze. */
export function fingerprintSelectionKeys(keys = []) {
  const canonical = normalizeSelectionKeys(keys).join("|");
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function normalizeFingerprintEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

function recipientIdentityKey(row = {}) {
  if (row.selection_key) return String(row.selection_key);
  if (row.invitee_id) return inviteeSelectionKey(row.invitee_id);
  if (row.application_id) return applicantSelectionKey(row.application_id);
  const email = normalizeFingerprintEmail(row.email);
  return email ? `email:${email}` : "";
}

function snapshotOutcomeForDescriptor(row, sendableIds, excludedIds) {
  const id = recipientIdentityKey(row);
  if (id && sendableIds.has(id)) return "sendable";
  if (id && excludedIds.has(id)) return "excluded";
  return "deduped";
}

function formatRecipientSnapshotLine(outcome, row = {}) {
  const email = normalizeFingerprintEmail(row.email);
  const eligible = outcome === "sendable" ? "1" : "0";
  return [
    outcome,
    recipientIdentityKey(row),
    row.application_id || "",
    row.invitee_id || "",
    row.user_id || "",
    row.source_kind || "",
    email,
    String(row.full_name || "").trim(),
    String(row.university || "").trim(),
    eligible,
  ].join("\t");
}

/**
 * Fingerprint the authoritative custom-selection recipient snapshot used for preview/send.
 * Covers selection keys, candidate IDs, normalized emails, eligibility, dedupe outcomes,
 * and personalization fields (full_name / university).
 */
export function fingerprintRecipientSnapshot({
  selectionKeys = [],
  descriptors = [],
  sendable = [],
  excluded = [],
} = {}) {
  const keys = normalizeSelectionKeys(selectionKeys);
  const sendableIds = new Set((sendable || []).map(recipientIdentityKey).filter(Boolean));
  const excludedIds = new Set((excluded || []).map(recipientIdentityKey).filter(Boolean));

  const descriptorLines = (descriptors || []).map((row) =>
    formatRecipientSnapshotLine(snapshotOutcomeForDescriptor(row, sendableIds, excludedIds), row)
  );

  // Exact persist/send set (order-independent).
  const sendableLines = (sendable || []).map((row) =>
    formatRecipientSnapshotLine("sendable", row)
  );
  const excludedLines = (excluded || []).map((row) =>
    formatRecipientSnapshotLine("excluded", {
      ...row,
      // Invalid/missing email is the only post-dedupe exclusion today.
      reason: row.reason || "invalid_email",
    })
  );

  const canonical = [
    "custom_selection_snapshot_v1",
    `keys=${keys.join(",")}`,
    "descriptors",
    ...descriptorLines.sort(),
    "sendable",
    ...sendableLines.sort(),
    "excluded",
    ...excludedLines.sort(),
  ].join("\n");

  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function parseCustomSelectionFilters(input = {}) {
  const q = String(input.q || input.search || "")
    .trim()
    .slice(0, 200);
  const status = String(input.status || "").trim();
  const institution = String(input.institution || input.university || "").trim();
  const batchId = String(input.batch || input.batch_id || "").trim() || null;
  let candidateType = String(input.candidate_type || input.type || "all").toLowerCase();
  if (!["all", "applicant", "special_invitee"].includes(candidateType)) candidateType = "all";
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);
  const pageSizeRaw = Number.parseInt(input.page_size ?? input.pageSize, 10);
  const pageSize = Math.min(
    CUSTOM_SELECTION_PAGE_SIZE_MAX,
    Math.max(1, Number.isFinite(pageSizeRaw) ? pageSizeRaw : CUSTOM_SELECTION_PAGE_SIZE_DEFAULT)
  );
  const selectedOnly = input.selected_only === true || input.selected_only === "true";
  return { q, status, institution, batchId, candidateType, page, pageSize, selectedOnly };
}

function presentPickerApplicant(app, slotsById = {}) {
  const slotId = app.interview_slot_id || null;
  const slot = slotId ? slotsById[slotId] : null;
  const fullName =
    (typeof app.full_name === "string" && app.full_name.trim()) ||
    (typeof app.profiles?.full_name === "string" && app.profiles.full_name.trim()) ||
    "Applicant";
  const email = typeof app.profiles?.email === "string" ? app.profiles.email.trim() : "";
  return {
    selection_key: applicantSelectionKey(app.id),
    candidate_type: "applicant",
    candidate_type_label: "Regular Applicant",
    application_id: app.id,
    invitee_id: null,
    full_name: fullName,
    email,
    university: typeof app.university === "string" ? app.university.trim() : "",
    programme: typeof app.program === "string" ? app.program.trim() : "",
    academic_level: typeof app.year_of_study === "string" ? app.year_of_study.trim() : "",
    status: app.status || "",
    interview_slot_id: slotId,
    interview_batch_label: slot ? formatAssignedBatchLabel(slot) : null,
  };
}

function presentPickerInvitee(row, slotsById = {}) {
  const slotId = row.interview_slot_id || null;
  const slot = slotId ? slotsById[slotId] : null;
  return {
    selection_key: inviteeSelectionKey(row.id),
    candidate_type: "special_invitee",
    candidate_type_label: "University Special Invitee",
    application_id: null,
    invitee_id: row.id,
    full_name: (typeof row.full_name === "string" && row.full_name.trim()) || "Invitee",
    email:
      (typeof row.email === "string" && row.email.trim()) ||
      (typeof row.email_normalized === "string" && row.email_normalized.trim()) ||
      "",
    university: typeof row.university === "string" ? row.university.trim() : "",
    programme: typeof row.programme_of_study === "string" ? row.programme_of_study.trim() : "",
    academic_level: "",
    status: "university_invitee",
    interview_slot_id: slotId,
    interview_batch_label: slot ? formatAssignedBatchLabel(slot) : null,
  };
}

function rowMatchesFilters(row, filters) {
  if (filters.candidateType === "applicant" && row.candidate_type !== "applicant") return false;
  if (filters.candidateType === "special_invitee" && row.candidate_type !== "special_invitee") {
    return false;
  }
  if (filters.status && row.status !== filters.status) return false;
  if (filters.institution) {
    const inst = String(row.university || "").toLowerCase();
    if (!inst.includes(filters.institution.toLowerCase())) return false;
  }
  if (filters.batchId && row.interview_slot_id !== filters.batchId) return false;
  if (filters.q) {
    const q = filters.q.toLowerCase();
    const blob = [
      row.full_name,
      row.email,
      row.application_id,
      row.invitee_id,
      row.university,
      row.programme,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!blob.includes(q)) return false;
  }
  return true;
}

async function loadSlotsById(admin) {
  const { data } = await admin
    .from(INTERVIEW_SLOTS_TABLE)
    .select("id, batch_name, interview_date, interview_time, end_time, status");
  return Object.fromEntries((data || []).map((slot) => [slot.id, slot]));
}

/**
 * Load the authorized picker pool (operational applicants + invitees), then
 * filter/paginate in memory so search covers the full authorized set.
 */
export async function loadCustomSelectionPicker(admin, filtersInput = {}, selectedKeys = []) {
  const filters = parseCustomSelectionFilters(filtersInput);
  const selectedSet = new Set(normalizeSelectionKeys(selectedKeys));
  const slotsById = await loadSlotsById(admin);

  let appQuery = admin
    .from("applications")
    .select(CUSTOM_SELECTION_APPLICATION_SELECT)
    .order("full_name", { ascending: true, nullsFirst: false });
  appQuery = applyDirectorOperationalScope(appQuery);
  const { data: apps, error: appErr } = await appQuery;
  if (appErr) {
    return { ok: false, error: "Could not load applicants.", candidates: [], total: 0 };
  }

  const applicants = (apps || [])
    .filter((app) => app && app.status !== "draft")
    .map((app) => presentPickerApplicant(app, slotsById));

  let invitees = [];
  let inviteesUnavailable = false;
  if (filters.candidateType !== "applicant") {
    const { data, error } = await admin
      .from(INTERVIEW_INVITEES_TABLE)
      .select(CUSTOM_SELECTION_INVITEE_SELECT)
      .order("full_name", { ascending: true });
    if (error) {
      if (!isMissingInviteeRelation(error)) {
        return { ok: false, error: "Could not load special invitees.", candidates: [], total: 0 };
      }
      inviteesUnavailable = true;
    } else {
      invitees = (data || [])
        .filter((row) => isEligibleCommunicationInvitee(row, slotsById))
        .map((row) => presentPickerInvitee(row, slotsById));
    }
  }

  let rows = [...applicants, ...invitees];
  if (filters.selectedOnly) {
    rows = rows.filter((row) => selectedSet.has(row.selection_key));
  }
  rows = rows.filter((row) => rowMatchesFilters(row, filters));
  rows.sort((a, b) =>
    String(a.full_name).localeCompare(String(b.full_name), undefined, { sensitivity: "base" })
  );

  const total = rows.length;
  const start = (filters.page - 1) * filters.pageSize;
  const pageRows = rows.slice(start, start + filters.pageSize).map((row) => ({
    ...row,
    selected: selectedSet.has(row.selection_key),
  }));

  const batches = Object.values(slotsById)
    .filter((slot) => (slot.status || "scheduled") !== "cancelled")
    .map((slot) => ({
      id: slot.id,
      label: formatAssignedBatchLabel(slot) || slot.batch_name || "Batch",
    }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));

  const statuses = [...new Set(applicants.map((r) => r.status).filter(Boolean))].sort();

  return {
    ok: true,
    candidates: pageRows,
    total,
    page: filters.page,
    page_size: filters.pageSize,
    total_pages: Math.max(1, Math.ceil(total / filters.pageSize)),
    selected_count: selectedSet.size,
    filters,
    batches,
    statuses,
    invitees_unavailable: inviteesUnavailable,
  };
}

/**
 * Resolve custom selection keys against authoritative DB rows.
 */
export async function resolveCustomSelection(admin, rawKeys = []) {
  const keys = normalizeSelectionKeys(rawKeys);
  if (keys.length === 0) {
    return {
      ok: false,
      error: "Select at least one recipient.",
      sendable: [],
      excluded: [],
      totalMatched: 0,
      selection_keys: [],
      selection_fingerprint: fingerprintRecipientSnapshot({ selectionKeys: [] }),
    };
  }
  if (keys.length > CUSTOM_SELECTION_MAX_RECIPIENTS) {
    return {
      ok: false,
      error: `You can select at most ${CUSTOM_SELECTION_MAX_RECIPIENTS} recipients.`,
      sendable: [],
      excluded: [],
      totalMatched: 0,
      selection_keys: keys,
      selection_fingerprint: fingerprintRecipientSnapshot({ selectionKeys: keys }),
    };
  }

  const { application_ids, invitee_ids } = parseSelectionKeys(keys);
  const slotsById = await loadSlotsById(admin);

  const apps = [];
  for (const chunk of chunkIdsForInFilter(application_ids, 100)) {
    let query = admin
      .from("applications")
      .select(CUSTOM_SELECTION_APPLICATION_SELECT)
      .in("id", chunk);
    query = applyDirectorOperationalScope(query);
    const { data, error } = await query;
    if (error) {
      return {
        ok: false,
        error: "Could not load selected applicants.",
        sendable: [],
        excluded: [],
        totalMatched: 0,
        selection_keys: keys,
        selection_fingerprint: fingerprintRecipientSnapshot({ selectionKeys: keys }),
      };
    }
    for (const app of data || []) {
      if (app && app.status !== "draft") apps.push(app);
    }
  }

  const foundAppIds = new Set(apps.map((a) => a.id));
  const missingApps = application_ids.filter((id) => !foundAppIds.has(id));

  let inviteeRows = [];
  let inviteesUnavailable = false;
  if (invitee_ids.length) {
    for (const chunk of chunkIdsForInFilter(invitee_ids, 100)) {
      const { data, error } = await admin
        .from(INTERVIEW_INVITEES_TABLE)
        .select(CUSTOM_SELECTION_INVITEE_SELECT)
        .in("id", chunk);
      if (error) {
        if (isMissingInviteeRelation(error)) {
          inviteesUnavailable = true;
          break;
        }
        return {
          ok: false,
          error: "Could not load selected special invitees.",
          sendable: [],
          excluded: [],
          totalMatched: 0,
          selection_keys: keys,
          selection_fingerprint: fingerprintRecipientSnapshot({ selectionKeys: keys }),
        };
      }
      inviteeRows.push(...(data || []).filter((row) => isEligibleCommunicationInvitee(row, slotsById)));
    }
  }

  if (inviteesUnavailable && invitee_ids.length) {
    return {
      ok: false,
      error:
        "University special invitee storage is not available until the interview_special_invitees migration is applied.",
      sendable: [],
      excluded: [],
      totalMatched: 0,
      selection_keys: keys,
      selection_fingerprint: fingerprintRecipientSnapshot({ selectionKeys: keys }),
    };
  }

  const foundInviteeIds = new Set(inviteeRows.map((r) => r.id));
  const missingInvitees = invitee_ids.filter((id) => !foundInviteeIds.has(id));

  if (missingApps.length || missingInvitees.length) {
    return {
      ok: false,
      error: "One or more selected recipients are no longer available. Refresh your selection.",
      code: "SELECTION_STALE",
      sendable: [],
      excluded: [],
      totalMatched: 0,
      selection_keys: keys,
      selection_fingerprint: fingerprintRecipientSnapshot({ selectionKeys: keys }),
      missing_application_ids: missingApps,
      missing_invitee_ids: missingInvitees,
    };
  }

  const assignmentMap = await loadDirectorAssignmentWorkflowMeta(admin, apps, {
    logLabel: "director-communications-custom",
  });
  const classified = classifyDirectorApplications(apps, assignmentMap);
  const applicantDescriptors = buildRecipientDescriptors(classified).map((row) => {
    const app = apps.find((a) => a.id === row.application_id);
    const slot = app?.interview_slot_id ? slotsById[app.interview_slot_id] : null;
    return {
      ...row,
      programme: typeof app?.program === "string" ? app.program : "",
      academic_level: typeof app?.year_of_study === "string" ? app.year_of_study : "",
      assigned_batch_label: slot ? formatAssignedBatchLabel(slot) : null,
      selection_key: applicantSelectionKey(row.application_id),
    };
  });
  const inviteeDescriptors = buildInviteeRecipientDescriptors(inviteeRows, slotsById).map(
    (row) => ({
      ...row,
      programme:
        typeof inviteeRows.find((i) => i.id === row.invitee_id)?.programme_of_study === "string"
          ? inviteeRows.find((i) => i.id === row.invitee_id).programme_of_study
          : "",
      academic_level: "",
      selection_key: inviteeSelectionKey(row.invitee_id),
      source_label: row.source_label || UNIVERSITY_INVITEE_LABEL,
    })
  );

  const descriptors = [...applicantDescriptors, ...inviteeDescriptors];
  const finalized = finalizeCommunicationRecipients(descriptors);
  const fingerprint = fingerprintRecipientSnapshot({
    selectionKeys: keys,
    descriptors,
    sendable: finalized.sendable,
    excluded: finalized.excluded,
  });

  return {
    ok: true,
    audience: CUSTOM_SELECTION_AUDIENCE,
    audienceLabel: "Select Multiple Applicants",
    sendable: finalized.sendable,
    excluded: finalized.excluded,
    totalMatched: finalized.totalMatched,
    selection_keys: keys,
    selection_fingerprint: fingerprint,
    snapshot_descriptors: descriptors,
    applicant_count: applicantDescriptors.length,
    invitee_count: inviteeDescriptors.length,
    mutates_applications: false,
    mutates_interview_assignments: false,
  };
}

/**
 * Compare the client preview fingerprint to the freshly resolved authoritative snapshot.
 * Any drift (keys, emails, eligibility, dedupe, personalization fields) → SELECTION_STALE.
 *
 * @param {object|string[]} resolvedOrKeys — resolveCustomSelection result (preferred) or legacy keys
 * @param {string} fingerprint — preview selection_fingerprint
 */
export function assertSelectionFingerprintMatch(resolvedOrKeys, fingerprint) {
  const provided = String(fingerprint || "").trim().toLowerCase();
  if (!provided) {
    return {
      ok: false,
      error: "selection_fingerprint is required for custom selection sends.",
      code: "SELECTION_STALE",
    };
  }

  let expected;
  if (Array.isArray(resolvedOrKeys)) {
    expected = fingerprintRecipientSnapshot({ selectionKeys: resolvedOrKeys });
  } else if (resolvedOrKeys && typeof resolvedOrKeys === "object") {
    expected =
      resolvedOrKeys.selection_fingerprint ||
      fingerprintRecipientSnapshot({
        selectionKeys: resolvedOrKeys.selection_keys || [],
        descriptors: resolvedOrKeys.snapshot_descriptors || [],
        sendable: resolvedOrKeys.sendable || [],
        excluded: resolvedOrKeys.excluded || [],
      });
  } else {
    expected = fingerprintRecipientSnapshot({ selectionKeys: [] });
  }

  if (provided !== String(expected).toLowerCase()) {
    return {
      ok: false,
      error:
        "Recipient details changed since preview (selection, email, eligibility, or personalization). Refresh the recipient preview before sending.",
      code: "SELECTION_STALE",
      expected,
    };
  }
  return { ok: true, fingerprint: expected };
}
